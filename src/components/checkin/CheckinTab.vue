<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useAppStore } from '@/store'
import { CHECKIN_KEY } from '@/constants'
import { confirmDialog } from '@/composables/useConfirm'
import type { CheckinPerson, CheckinSession } from '@/types'
import { describeDiff, diffRoster, fileSafe, fmtTime, fmtStamp, keysOf, normQ, rankOf, statsOf, today, uid } from '@/utils/checkin'
import { cellWidth, exportXlsx } from '@/utils/xlsx'
import CheckinRoster from './CheckinRoster.vue'
import CheckinManageDialog from './CheckinManageDialog.vue'

const store = useAppStore()
const UNDO_MAX = 30, MAX_ROWS = 80, UNDO_TOAST = 'ck-undo'
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '')

const view = ref<'checkin' | 'roster'>('checkin')
const q = ref('')
const deptIdx = ref(-1)          // 右侧「按职务 / 部门」筛选的下标（-1 = 全部）
const hi = ref(0)                // 结果列表高亮行
const nav = ref(false)           // 「最近签到」列表里按过方向键后才显示高亮
const freshId = ref<string | null>(null)
const manageOpen = ref(false)
const searchRef = ref<HTMLInputElement>()
const resultsRef = ref<HTMLElement>()
const undoStack: { id: string; prev: string | undefined }[] = []
let freshTimer: ReturnType<typeof setTimeout> | undefined

const session = computed<CheckinSession | null>(() => store.checkin.sessions.find(s => s.id === store.checkin.currentId) || null)
const stats = computed(() => { const s = session.value; return s ? statsOf(s.people, s.checks) : null })
const rosterDiff = computed(() => { const s = session.value; return s ? diffRoster(store.people, s.people, s.checks) : null })
const deptName = computed(() => deptIdx.value >= 0 ? (stats.value?.byDept[deptIdx.value]?.name ?? null) : null)
const inDept = computed(() => deptName.value !== null)
const rate = computed(() => stats.value && stats.value.total ? stats.value.arrived / stats.value.total : 0)

/* 当前签到表下拉（v-model：切换后清空搜索、筛选与撤销栈） */
const currentIdModel = computed({ get: () => store.checkin.currentId ?? '', set: (v: string) => { if (v) switchSession(v) } })
function switchSession(id: string) {
  store.checkin.currentId = id
  resetUi()
  store.saveCheckin()
}
function resetUi() {
  q.value = ''; deptIdx.value = -1; hi.value = 0; nav.value = false; freshId.value = null
  undoStack.length = 0
}

/* ---- 结果列表：搜索「首字母 / 全拼 / 汉字」；否则部门筛选；否则最近签到 ---- */
interface Row { p: CheckinPerson; t: string }
interface RowList { kind: 'search' | 'dept' | 'recent'; rows: Row[]; more: number; title: string; count: string }
const list = computed<RowList>(() => {
  const s = session.value
  if (!s) return { kind: 'recent', rows: [], more: 0, title: '', count: '' }
  const query = normQ(q.value), dn = deptName.value, people = s.people
  const mk = (p: CheckinPerson): Row => ({ p, t: s.checks[p.id] || '' })
  let rows: Row[], kind: RowList['kind'], title = '', count = ''
  if (query) {
    const hits: { p: CheckinPerson; r: number; i: number; ok: boolean }[] = []
    for (let i = 0; i < people.length; i++) {
      const p = people[i]!
      if (dn !== null && p.title !== dn) continue
      const r = rankOf(p, keysOf(p.name), query)
      if (r > 0) hits.push({ p, r, i, ok: !!s.checks[p.id] })
    }
    // 未到的排前面，再按匹配度（汉字 > 首字母 > 全拼 > 部门），最后按名单顺序
    hits.sort((a, b) => Number(a.ok) - Number(b.ok) || a.r - b.r || a.i - b.i)
    rows = hits.map(h => mk(h.p))
    kind = 'search'; title = `搜索「${q.value.trim()}」`; count = `${rows.length} 人`
  } else if (dn !== null) {
    rows = people.filter(p => p.title === dn).map(mk)
    rows.sort((a, b) => Number(!!a.t) - Number(!!b.t))
    kind = 'dept'; title = dn || '未填写职务 / 部门'; count = `${rows.length} 人 · 已到 ${rows.filter(r => r.t).length}`
  } else {
    rows = people.filter(p => !!s.checks[p.id]).map(mk)
    rows.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0))
    kind = 'recent'; title = '最近签到'; count = rows.length ? `${rows.length} 人已到` : ''
  }
  return { kind, rows: rows.slice(0, MAX_ROWS), more: Math.max(0, rows.length - MAX_ROWS), title, count }
})
const hasHi = () => !!normQ(q.value) || nav.value

/* ---- 签到 / 取消（每次操作可撤销：提示条按钮或 ⌘Z） ---- */
// guard：搜索状态下用键盘对「已到」的人按回车 / 数字键，只提醒不取消（防止手滑把已签到的人取消掉）
function togglePerson(id: string, clearQuery: boolean, guard: boolean) {
  const s = session.value
  const p = s?.people.find(x => x.id === id)
  if (!s || !p) return
  const prev = s.checks[id]
  if (prev && guard && normQ(q.value)) {
    toast.warning(`「${p.name}」已于 ${fmtTime(prev)} 签到，请勿重复签到。如需取消，请点击该行`)
    return
  }
  let msg: string
  if (prev) {
    delete s.checks[id]
    undoStack.push({ id, prev })
    msg = `已取消「${p.name}」的签到`
  } else {
    const t = new Date().toISOString()
    s.checks[id] = t
    undoStack.push({ id, prev: undefined })
    freshId.value = id
    clearTimeout(freshTimer)
    freshTimer = setTimeout(() => { freshId.value = null }, 1000)   // 刚签到的高亮只闪一次
    msg = `「${p.name}」已签到 ${fmtTime(t)}`
    if (clearQuery && q.value) q.value = ''
  }
  nav.value = false
  hi.value = 0
  if (undoStack.length > UNDO_MAX) undoStack.shift()
  store.saveCheckin()
  const undo = { label: '撤销', onClick: undoClick }
  if (prev) toast(msg, { id: UNDO_TOAST, duration: 4500, action: undo })
  else toast.success(msg, { id: UNDO_TOAST, duration: 4500, action: undo })
}
// 提示条始终复用同一个 id：新操作直接替换上一条的内容。点「撤销」后 toast 默认会关闭整条，
// 这里阻止默认关闭，让「已撤销」的确认留在原处；焦点交还搜索框，鼠标点完可以接着打字
function undoClick(e: MouseEvent) {
  e.preventDefault()
  doUndo()
  focusSearch()
}
function doUndo() {
  const a = undoStack.pop()
  const s = session.value, p = s && a && s.people.find(x => x.id === a.id)
  if (!s || !a || !p) return
  if (a.prev === undefined) delete s.checks[a.id]
  else s.checks[a.id] = a.prev
  store.saveCheckin()
  // 还有可撤销的操作就继续留着按钮；没有则显式传 undefined 盖掉旧按钮（同 id 更新是合并而不是替换）
  toast.info(`已撤销对「${p.name}」的操作`, { id: UNDO_TOAST, duration: 2500, action: undoStack.length ? { label: '撤销', onClick: undoClick } : undefined })
}

/* ---- 键盘 ---- */
function focusSearch() {
  if (store.activeTab === 'checkin' && view.value === 'checkin' && session.value) searchRef.value?.focus()
}
function scrollToHi() {
  nextTick(() => resultsRef.value?.querySelector('.ck-row.hi')?.scrollIntoView({ block: 'nearest' }))
}
function onSearchKeydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return   // 输入法组字中
  // 带修饰键的组合键（⌘Z 撤销、⌘1 切换浏览器标签页等）一律不在这里处理：
  // ⌘Z 由 onDocKeydown 统一接管——两处都处理会让同一次按键撤销两步
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const rows = list.value.rows
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!rows.length) return
    e.preventDefault()
    hi.value = hasHi() ? (hi.value + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length : (e.key === 'ArrowDown' ? 0 : rows.length - 1)
    nav.value = true
    scrollToHi()
  } else if (e.key === 'Enter') {
    const r = hasHi() ? rows[hi.value] : undefined
    if (r) { e.preventDefault(); togglePerson(r.p.id, true, true) }
  } else if (/^[1-9]$/.test(e.key)) {
    const r = hasHi() ? rows[Number(e.key) - 1] : undefined
    if (r) { e.preventDefault(); togglePerson(r.p.id, true, true) }
  } else if (e.key === 'Escape') {
    e.preventDefault()
    nav.value = false
    hi.value = 0
    if (q.value) q.value = ''
    else if (deptIdx.value >= 0) deptIdx.value = -1
  }
}
function onResultsClick(e: MouseEvent) {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.ck-row')
  if (row?.dataset.id) togglePerson(row.dataset.id, true, false)
}
function clearQuery() { q.value = ''; hi.value = 0; nav.value = false; focusSearch() }
function toggleDept(i: number) {
  deptIdx.value = deptIdx.value === i ? -1 : i
  q.value = ''; hi.value = 0; nav.value = false
  focusSearch()
}

// 签到页随处可打字（焦点自动落到搜索框）；⌘Z / Ctrl+Z 撤销上一步签到
function onDocKeydown(e: KeyboardEvent) {
  if (store.activeTab !== 'checkin') return
  const t = e.target as HTMLElement | null
  const editing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
  const dialogOpen = !!document.querySelector('[role="dialog"]')
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
    // 搜索框内、或焦点不在输入控件上时接管；弹窗里的输入框（改名称等）交给浏览器
    if (undoStack.length && (t === searchRef.value || (!editing && !dialogOpen))) { e.preventDefault(); doUndo() }
    return
  }
  if (view.value !== 'checkin' || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
  if (editing || dialogOpen) return
  searchRef.value?.focus()
}

/* ---- 签到表管理 ---- */
function uniqueTitle(base: string) {
  let t = base, n = 2
  while (store.checkin.sessions.some(s => s.title === t)) t = `${base}（${n++}）`
  return t
}
// 新建 = 给「① 名单」的当前名单拍一张快照，所有人从「未到」开始；旧签到表的记录原样保留
function createSession(auto = false) {
  if (!store.people.length) { toast.warning('名单为空，请先到「① 名单」导入人员'); return }
  const cur = session.value
  if (cur && !Object.keys(cur.checks).length && diffRoster(store.people, cur.people, cur.checks).same) {
    toast.info('当前签到表就是这份名单，且还没有签到记录，可直接签到')
    return
  }
  const s: CheckinSession = {
    id: uid('s'), title: uniqueTitle(`签到表 ${today()}`), createdAt: new Date().toISOString(),
    people: store.people.map(p => ({ id: p.id, name: p.name, title: p.title || '' })), checks: {},
  }
  store.checkin.sessions.unshift(s)
  store.checkin.currentId = s.id
  resetUi()
  view.value = 'checkin'
  store.saveCheckin()
  toast.success(auto ? `已按当前名单新建「${s.title}」（${s.people.length} 人），输入姓名首字母即可签到` : `已新建「${s.title}」，共 ${s.people.length} 人`)
  nextTick(focusSearch)
}
function renameSession(title: string) {
  const s = session.value
  if (!s) return
  s.title = title
  store.saveCheckin()
  manageOpen.value = false
  toast.success('名称已保存')
}
// 按「① 名单」更新本签到表的名单，已有签到记录按人员 id 保留
async function syncRoster() {
  const s = session.value
  if (!s) return
  const d = diffRoster(store.people, s.people, s.checks)
  if (d.same) { toast.info('名单与签到表已一致，无需同步'); return }
  if (d.removed) {
    const ok = await confirmDialog('同步名单到签到表',
      `将按「① 名单」更新本签到表：新增 ${d.added} 人、移除 ${d.removed} 人${d.removedChecked ? `（其中已签到 ${d.removedChecked} 人，记录一并删除）` : ''}、更新 ${d.changed} 人的姓名 / 职务。\n已有签到记录保留，确定？`,
      { danger: d.removedChecked > 0, confirmText: '同步' })
    if (!ok) return
  }
  const checks: Record<string, string> = {}
  s.people = store.people.map(p => {
    if (s.checks[p.id]) checks[p.id] = s.checks[p.id]!
    return { id: p.id, name: p.name, title: p.title || '' }
  })
  s.checks = checks
  deptIdx.value = -1
  undoStack.length = 0
  manageOpen.value = false
  store.saveCheckin()
  toast.success('签到表名单已同步，已有签到记录保留')
}
function deleteSession() {
  const s = session.value
  if (!s) return
  store.checkin.sessions = store.checkin.sessions.filter(x => x.id !== s.id)
  store.checkin.currentId = store.checkin.sessions[0]?.id ?? null
  resetUi()
  manageOpen.value = false
  store.saveCheckin()
  toast.success(`已删除「${s.title}」`)
}

/* ---- 导出 Excel：签到明细 + 部门统计两个工作表 ---- */
function exportExcel() {
  const s = session.value
  if (!s) return
  if (!s.people.length) { toast.warning('名单为空'); return }
  const st = stats.value!
  const detail: (string | number)[][] = [['序号', '姓名', '职务/部门', '签到状态', '签到时间']]
  s.people.forEach((p, i) => {
    const t = s.checks[p.id]
    detail.push([i + 1, p.name, p.title, t ? '已到' : '未到', t ? fmtStamp(t) : ''])
  })
  const line = (name: string, total: number, arrived: number) => [name, total, arrived, total - arrived, total ? arrived / total : 0]
  const summary: (string | number)[][] = [['部门', '应到', '已到', '未到', '签到率'], line('合计', st.total, st.arrived),
    ...st.byDept.map(d => line(d.name || '（未填写职务/部门）', d.total, d.arrived))]
  const widths = (rows: (string | number)[][]) => rows[0]!.map((_, c) => Math.min(42, Math.max(...rows.slice(0, 300).map(r => cellWidth(r[c]))) + 2))
  exportXlsx([
    { name: '签到明细', rows: detail, widths: widths(detail) },
    { name: '部门统计', rows: summary, widths: [24, 8, 8, 8, 10], percentCols: [4] },
  ], `${fileSafe(s.title)}.xlsx`)
  toast.success(`已导出「${s.title}」（签到明细 + 部门统计）`)
}

/* ---- 进入页签：首次使用直接按当前名单建表；之后把焦点放进搜索框并预热拼音索引 ---- */
// 「首次」以签到键从未写入过为准：用户删光签到表后再次进入不会又自动建一张
let firstUse = false
try { firstUse = localStorage.getItem(CHECKIN_KEY) === null } catch { /* 浏览器禁用本地存储 */ }
watch(() => store.activeTab, t => {
  if (t !== 'checkin') return
  if (firstUse && !store.checkin.sessions.length && store.people.length) { firstUse = false; createSession(true) }
  else nextTick(focusSearch)
  setTimeout(() => session.value?.people.forEach(p => keysOf(p.name)), 0)
}, { immediate: true })
watch(() => [store.checkin.currentId, store.checkin], () => { undoStack.length = 0 })

onMounted(() => document.addEventListener('keydown', onDocKeydown))
onUnmounted(() => {
  document.removeEventListener('keydown', onDocKeydown)
  clearTimeout(freshTimer)
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- 还没有签到表 -->
    <Card v-if="!session" class="mx-auto max-w-xl py-10">
      <CardContent class="flex flex-col items-center gap-3 text-center">
        <template v-if="store.people.length">
          <p class="text-[15px] font-medium">还没有签到表</p>
          <p class="text-[13px] text-muted-foreground">用「① 名单」里的 {{ store.people.length }} 人新建一张，输入姓名首字母即可签到。</p>
          <Button id="ck-new-empty" @click="createSession(true)">用当前名单新建签到表</Button>
        </template>
        <template v-else>
          <p class="text-[15px] font-medium">名单为空，无法新建签到表</p>
          <p class="text-[13px] text-muted-foreground">请先在「① 名单」里导入人员（姓名｜职务/部门），再回到这里签到。</p>
          <Button variant="outline" @click="store.activeTab = 'list'">去「① 名单」</Button>
        </template>
      </CardContent>
    </Card>

    <template v-else>
      <!-- 工具栏 -->
      <Card class="py-3">
        <CardContent class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4">
          <div class="flex min-w-0 items-center gap-1.5">
            <select id="ck-session" v-model="currentIdModel" aria-label="切换签到表" title="切换签到表（每场会议一张，旧记录保留）"
              class="h-8 max-w-[230px] rounded-md border border-input bg-background px-2 text-[13px] font-medium">
              <option v-for="s in store.checkin.sessions" :key="s.id" :value="s.id">{{ s.title }}（{{ s.people.length }} 人）</option>
            </select>
            <Button id="ck-new" variant="outline" size="sm" title="用「① 名单」的当前名单新建一张签到表（所有人从「未到」开始，旧签到表的记录保留）"
              @click="createSession()">＋ 新建签到表</Button>
            <Button id="ck-manage" variant="outline" size="sm" title="签到表管理：改名、同步名单、删除"
              @click="manageOpen = true">管理</Button>
          </div>
          <span v-if="rosterDiff && !rosterDiff.same" class="inline-flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 py-1 pl-2 pr-1 text-xs text-amber-900"
            title="建表后「① 名单」有改动。同步后签到表的名单与「① 名单」一致，已有签到记录保留">
            ⚠ 名单已变动：{{ describeDiff(rosterDiff) }}
            <button id="ck-sync-roster" class="rounded border border-amber-300 bg-white px-1.5 py-0.5 font-medium hover:bg-amber-100"
              @click="syncRoster">同步</button>
          </span>
          <div class="ck-seg">
            <button id="ck-view-checkin" :class="{ active: view === 'checkin' }" @click="view = 'checkin'; nextTick(focusSearch)">签到</button>
            <button id="ck-view-roster" :class="{ active: view === 'roster' }" @click="view = 'roster'">签到明细</button>
          </div>
          <div class="ml-auto flex items-center gap-1.5">
            <!-- 宽屏右侧就是实时统计卡片，这三个数只在窄屏（统计卡片在下方）时显示 -->
            <span class="flex items-center gap-1.5 xl:hidden">
              <span class="ck-pill">应到<b>{{ stats?.total ?? 0 }}</b></span>
              <span class="ck-pill ok">已到<b>{{ stats?.arrived ?? 0 }}</b></span>
              <span class="ck-pill warn">未到<b>{{ stats?.absent ?? 0 }}</b></span>
              <span class="w-1"></span>
            </span>
            <Button id="ck-export" size="sm" title="导出为 Excel：签到明细 + 部门统计两个工作表" @click="exportExcel">📥 导出 Excel</Button>
          </div>
        </CardContent>
      </Card>

      <!-- 签到 -->
      <div v-show="view === 'checkin'" class="ck-main">
        <Card class="ck-search gap-0 overflow-hidden py-0">
          <div class="ck-searchbox">
            <svg class="ck-s-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></svg>
            <input id="ck-q" ref="searchRef" v-model="q" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
              placeholder="输入姓名首字母签到，如 zs → 张三" aria-label="按姓名首字母搜索" @input="hi = 0; nav = false" @keydown="onSearchKeydown">
            <button v-if="q" class="ck-q-clear" aria-label="清空搜索" @mousedown.prevent @click="clearQuery">×</button>
          </div>
          <div class="ck-list-head">
            <span class="t">{{ list.title }}</span>
            <span v-if="inDept" class="ck-chip">职务 / 部门：{{ deptName || '未填写' }}<button aria-label="取消部门筛选" @mousedown.prevent @click="deptIdx = -1; focusSearch()">×</button></span>
            <span class="ck-count">{{ list.count }}</span>
          </div>
          <div id="ck-results" ref="resultsRef" class="ck-results" role="listbox" aria-label="签到结果" @mousedown.prevent @click="onResultsClick">
            <div v-for="(r, i) in list.rows" :key="r.p.id" class="ck-row" :data-id="r.p.id" role="option"
              :class="{ arrived: !!r.t, hi: i === hi && hasHi(), fresh: r.p.id === freshId }" :aria-selected="i === hi && hasHi()"
              :aria-label="`${r.p.name}，${r.t ? '已到 ' + fmtTime(r.t) : '未到'}${r.p.title ? '，' + r.p.title : ''}`">
              <span class="ck-cb" :class="{ on: !!r.t }" role="checkbox" :aria-checked="!!r.t">✓</span>
              <span class="ck-name">{{ r.p.name }}</span>
              <span v-if="r.p.title" class="ck-tag">{{ r.p.title }}</span>
              <span class="ck-time">{{ r.t ? fmtTime(r.t) : '' }}</span>
            </div>
            <div v-if="list.more" class="ck-more">还有 {{ list.more }} 人未显示，请继续输入缩小范围</div>
            <div v-if="!session.people.length" class="ck-empty">
              <div class="t">当前签到表还没有名单</div>
              <div class="s">{{ store.people.length ? '点工具栏的「同步到签到表」，按「① 名单」更新' : '请先到「① 名单」导入人员' }}</div>
            </div>
            <div v-else-if="!list.rows.length" class="ck-empty">
              <template v-if="list.kind === 'search'">
                <div class="t">没有找到「{{ q.trim() }}」{{ inDept ? '（当前仅在「' + (deptName || '未填写') + '」中查找）' : '' }}</div>
                <div class="s">可只输入姓氏首字母、输入完整拼音（如 zhang），或直接输入汉字</div>
              </template>
              <template v-else-if="list.kind === 'dept'">
                <div class="t">{{ deptName || '未填写职务 / 部门' }}还没有人签到</div>
                <div class="s">在上方输入到达人员的姓名首字母（输入法保持英文状态）</div>
              </template>
              <template v-else>
                <div class="t">还没有人签到</div>
                <div class="s">在上方输入到达人员的姓名首字母（输入法保持英文状态），点列表里的人即签到</div>
              </template>
            </div>
          </div>
          <div class="ck-kbd"><b>↑↓</b> 选择　<b>Enter</b> 签到　<b>1-9</b> 快速选择　<b>Esc</b> 清空　<b>{{ IS_MAC ? '⌘' : 'Ctrl+' }}Z</b> 撤销</div>
        </Card>

        <Card class="gap-0 overflow-hidden py-0">
          <CardContent class="mx-auto flex w-full min-h-0 max-w-2xl flex-1 flex-col px-4 py-4">
            <h3 class="mb-3 text-[15px] font-semibold">实时统计</h3>
            <div class="ck-tiles">
              <div class="ck-tile"><div class="n">{{ stats?.total ?? 0 }}</div><div class="l">应到</div></div>
              <div class="ck-tile ok"><div class="n">{{ stats?.arrived ?? 0 }}</div><div class="l">已到</div></div>
              <div class="ck-tile warn"><div class="n">{{ stats?.absent ?? 0 }}</div><div class="l">未到</div></div>
            </div>
            <div class="ck-progress"><i :style="{ width: (rate * 100).toFixed(1) + '%' }"></i></div>
            <div class="flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>{{ stats?.total ? `签到率 ${(rate * 100).toFixed(1)}%` : '暂无名单' }}</span>
              <span v-if="stats?.total">{{ stats.arrived }} / {{ stats.total }}</span>
            </div>
            <div class="mb-1 mt-3 flex justify-between px-2.5 text-xs text-zinc-400"><span>按职务 / 部门查看（点击筛选）</span><span>已到 / 应到</span></div>
            <div id="ck-depts" class="ck-depts">
              <button v-for="(d, i) in stats?.byDept ?? []" :key="i" class="ck-dept" :data-i="i"
                :class="{ active: deptIdx === i, full: d.arrived === d.total }"
                :title="`${d.name || '未填写职务 / 部门'}：应到 ${d.total} · 已到 ${d.arrived} · 未到 ${d.total - d.arrived}，点击筛选`"
                @click="toggleDept(i)">
                <span class="d-name" :class="{ none: !d.name }">{{ d.name || '未填写职务 / 部门' }}</span>
                <span class="d-frac"><b>{{ d.arrived }}</b>/{{ d.total }}</span>
                <span class="d-bar"><i :style="{ width: (d.total ? d.arrived / d.total * 100 : 0).toFixed(1) + '%' }"></i></span>
              </button>
              <div v-if="!stats?.byDept.length" class="ck-empty">名单为空</div>
            </div>
          </CardContent>
        </Card>
      </div>

      <!-- 签到明细 -->
      <CheckinRoster v-show="view === 'roster'" :session="session" @toggle="id => togglePerson(id, false, false)" />

      <CheckinManageDialog v-model:open="manageOpen" :diff="rosterDiff ?? undefined" @create="createSession()" @rename="renameSession"
        @sync="syncRoster" @delete="deleteSession" />
    </template>
  </div>
</template>
