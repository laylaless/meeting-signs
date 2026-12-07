import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { CHECKIN_KEY, LS_KEY, VENUES_KEY } from './constants'
import type { Banner, BannersState, CheckinPerson, CheckinSession, CheckinState, Person, SignConfig, VenueLibItem, VenueState } from './types'

/* 首个会标 75/30 大字号，其余默认 32/24；所有默认样式与第一个一致 */
export function defaultBanner(titleSize?: number, dateSize?: number): Banner {
  const t = new Date()
  return {
    id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    title: 'XX街道工作会议',
    date: `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`,
    bg: '#A52615', fg: '#FFFF00', titleSize: titleSize || 32, dateSize: dateSize || 24,
    font: 'zhongsong', customFont: '', titleOff: 0, dateOff: 0, spacing: 0, lineH: 1.5, scaleX: 80,
    shadow: { color: '#000000', opacity: 60, angle: 45, dist: 8, blur: 3 },
  }
}

export function defaultSign(): SignConfig {
  return { mode: 'standard', perPage: 4, size: 0, font: 'xinwei', customFont: '', showTitle: false, bold: false, excluded: [] }
}

export function defaultVenue(): VenueState {
  return { tables: [], assign: {}, disabled: [], sel: null, selSeat: null, showNo: true, flipNames: false, zoom: 1, view: { x: 40, y: 30 } }
}

export function defaultBanners(): BannersState {
  return { list: [defaultBanner(75, 30), defaultBanner()], sel: 0 }
}

export function loadVenues(): VenueLibItem[] {
  try { return JSON.parse(localStorage.getItem(VENUES_KEY) || '') || [] } catch { return [] }
}
export function saveVenues(v: VenueLibItem[]) {
  try { localStorage.setItem(VENUES_KEY, JSON.stringify(v)) } catch { /* 忽略配额/隐私模式错误 */ }
}

/* ---- 签到：独立存一个键（CHECKIN_KEY）——不进撤销快照，旧版 index_v2.html 回写主键时也不会把它冲掉 ---- */
const emptyCheckin = (): CheckinState => ({ currentId: null, sessions: [] })

/* 校验并规整签到数据：坏掉的签到表 / 人员 / 时间逐条丢弃，坏一个不坏全部 */
export function normalizeCheckin(d: any): CheckinState {
  if (!d || typeof d !== 'object' || !Array.isArray(d.sessions)) return emptyCheckin()
  const sessions: CheckinSession[] = []
  for (const s of d.sessions) {
    if (!s || typeof s.id !== 'string' || !Array.isArray(s.people)) continue
    const people: CheckinPerson[] = []
    for (const p of s.people) {
      if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.name) continue
      people.push({ id: p.id, name: p.name, title: typeof p.title === 'string' ? p.title : '' })
    }
    const ids = new Set(people.map(p => p.id)), checks: Record<string, string> = {}
    if (s.checks && typeof s.checks === 'object') {
      for (const k of Object.keys(s.checks)) {
        const v = s.checks[k]
        if (ids.has(k) && typeof v === 'string' && !isNaN(Date.parse(v))) checks[k] = v
      }
    }
    sessions.push({
      id: s.id, title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : '未命名签到表',
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
      people, checks,
    })
  }
  return { currentId: sessions.some(s => s.id === d.currentId) ? d.currentId : (sessions[0]?.id ?? null), sessions }
}
export function loadCheckin(): CheckinState {
  try { return normalizeCheckin(JSON.parse(localStorage.getItem(CHECKIN_KEY) || '')) } catch { return emptyCheckin() }
}
export function saveCheckinState(v: CheckinState) {
  try { localStorage.setItem(CHECKIN_KEY, JSON.stringify(v)) } catch { /* 忽略配额/隐私模式错误 */ }
}

const UNDO_MAX = 50

export const useAppStore = defineStore('app', () => {
  const people = ref<Person[]>([])
  const sign = ref<SignConfig>(defaultSign())
  const venue = ref<VenueState>(defaultVenue())
  const banners = ref<BannersState>(defaultBanners())
  const checkin = ref<CheckinState>(loadCheckin())
  const nextPid = ref(1)
  const activeTab = ref<'list' | 'sign' | 'seat' | 'banner' | 'checkin'>('list')

  /* ---- 撤销/重做：状态快照栈（save 时若有变化，把前一版压栈；新操作清空重做栈） ---- */
  let undoStack: string[] = []
  let redoStack: string[] = []
  let lastSnap: string | null = null
  const undoLen = ref(0)
  const redoLen = ref(0)
  const canUndo = computed(() => undoLen.value > 0)
  const canRedo = computed(() => redoLen.value > 0)

  function stateJSON() {
    return JSON.stringify({ people: people.value, sign: sign.value, venue: venue.value, banners: banners.value, nextPid: nextPid.value })
  }
  function syncLens() { undoLen.value = undoStack.length; redoLen.value = redoStack.length }

  function save() {
    const now = stateJSON()
    if (lastSnap !== null && now !== lastSnap) {
      undoStack.push(lastSnap); redoStack = []
      if (undoStack.length > UNDO_MAX) undoStack.shift()
    }
    lastSnap = now
    syncLens()
    try { localStorage.setItem(LS_KEY, now) } catch { /* 忽略 */ }
  }

  function applyState(json: string) {
    const d = JSON.parse(json)
    people.value = d.people
    nextPid.value = d.nextPid || 1
    Object.assign(sign.value, d.sign || {})
    venue.value = d.venue
    if (d.banners && Array.isArray(d.banners.list) && d.banners.list.length) banners.value = d.banners
    lastSnap = stateJSON()
    try { localStorage.setItem(LS_KEY, lastSnap) } catch { /* 忽略 */ }
    syncLens()
  }

  function undo() { if (!undoStack.length) return; redoStack.push(stateJSON()); applyState(undoStack.pop()!) }
  function redo() { if (!redoStack.length) return; undoStack.push(stateJSON()); applyState(redoStack.pop()!) }

  /* v1→v4 旧数据迁移：v3 及更早只保名单+台签设置，会场 2.0 重新开始 */
  function load() {
    try {
      const v4 = localStorage.getItem(LS_KEY)
      const v3 = localStorage.getItem('meeting-signs-v3')
      const v2 = localStorage.getItem('meeting-signs-v2')
      const v1 = localStorage.getItem('meeting-signs-v1')
      const d = JSON.parse(v4 || v3 || v2 || v1 || '')
      if (d && d.people) {
        people.value = d.people
        nextPid.value = d.nextPid || d.people.length + 1
        if (v4) { Object.assign(sign.value, d.sign || {}); Object.assign(venue.value, d.venue || {}) }
        else if (v3) Object.assign(sign.value, d.sign || {})
      }
      if (d && d.banners && Array.isArray(d.banners.list) && d.banners.list.length) banners.value = d.banners
    } catch { /* 无数据或损坏：保持默认 */ }
  }

  function uid() { return 'p' + (nextPid.value++) }

  function saveCheckin() { saveCheckinState(checkin.value) }

  /* 除名单外的全部设置恢复默认（名单保留；签到记录是历史数据，同样保留） */
  function restoreDefaults() {
    sign.value = defaultSign()
    venue.value = defaultVenue()
    banners.value = defaultBanners()   // 会标恢复默认（日期=当天）
    save()
  }

  return {
    people, sign, venue, banners, checkin, nextPid, activeTab,
    canUndo, canRedo,
    save, load, undo, redo, uid, applyState, restoreDefaults, saveCheckin,
  }
})
