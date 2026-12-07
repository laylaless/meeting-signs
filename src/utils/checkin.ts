import { pinyin } from 'pinyin-pro'
import type { CheckinPerson, Person } from '../types'

/* 姓氏模式：曾/单/解/查/仇/区/朴 等多音姓氏按姓氏读音；polyphonic 带回全部读音，用于兼容名字里的多音字 */
const PY_OPTS = { type: 'all', pattern: 'pinyin', toneType: 'none', nonZh: 'spaced', v: true, mode: 'surname', surname: 'head' } as const
const NON_ALNUM = /[^a-z0-9]/

/* 每个字：syls = 候选读音（常用读音在前），inis = 候选首字母 */
export interface NameKeys { syls: string[][]; inis: string[][]; nameLC: string }

const toneless = (s: string) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ü/g, 'v').toLowerCase()
const uniq = (a: string[]) => a.filter((x, i) => !!x && a.indexOf(x) === i)

function buildKeys(name: string): NameKeys {
  let items: { origin: string; pinyin: string; isZh: boolean; polyphonic?: string[] }[] = []
  try { items = pinyin(name, PY_OPTS) || [] } catch { items = [] }
  const syls: string[][] = [], inis: string[][] = []
  let buf = ''   // 连续的字母数字（英文名、编号）算作一个音节
  const flush = () => { if (buf) { syls.push([buf]); inis.push([buf[0]!]); buf = '' } }
  for (const it of items) {
    if (it.isZh) {
      flush()
      const cands = uniq([toneless(it.pinyin), ...(it.polyphonic || []).map(toneless)]).filter(s => /^[a-z]+$/.test(s))
      const all = uniq([...cands, ...cands.filter(s => s.includes('v')).map(s => s.replace(/v/g, 'u'))]) // ü 习惯上也可打 u
      syls.push(all)
      inis.push(uniq(all.map(s => s[0]!)))
    } else if (/[a-z0-9]/i.test(it.origin)) buf += it.origin.toLowerCase()
    else flush()
  }
  flush()
  return { syls, inis, nameLC: name.toLowerCase() }
}

/* 拼音索引按姓名缓存（同名只算一次；几千人的名单首次建索引约几百毫秒） */
const keyCache = new Map<string, NameKeys>()
export function keysOf(name: string): NameKeys {
  let k = keyCache.get(name)
  if (!k) { k = buildKeys(name); keyCache.set(name, k) }
  return k
}

/* 返回 2 = 首字母匹配，3 = 全拼/混合匹配，-1 = 不匹配。q 为小写字母数字，从姓名第一个字开始逐字消费 */
function matchRank(k: NameKeys, q: string): number {
  const L = q.length
  let reach = new Array<boolean>(L + 1).fill(false)
  reach[0] = true
  for (let i = 0; i < k.inis.length; i++) {
    const cands = k.inis[i]!, next = new Array<boolean>(L + 1).fill(false)
    next[L] = reach[L]!
    if (cands.length) {
      for (let j = 0; j < L; j++) if (reach[j]) for (let c = 0; c < cands.length; c++) if (cands[c] === q[j]) { next[j + 1] = true; break }
    } else for (let j = 0; j < L; j++) next[j] = reach[j]!
    if (next[L]) return 2
    reach = next
  }
  reach = new Array<boolean>(L + 1).fill(false)
  reach[0] = true
  for (let i = 0; i < k.syls.length; i++) {
    const cands = k.syls[i]!, next = new Array<boolean>(L + 1).fill(false)
    next[L] = reach[L]!
    if (cands.length) {
      for (let j = 0; j < L; j++) {
        if (!reach[j]) continue
        for (let c = 0; c < cands.length; c++) {
          const s = cands[c]!, max = Math.min(s.length, L - j)
          for (let n = 1; n <= max; n++) {
            if (s.charCodeAt(n - 1) !== q.charCodeAt(j + n - 1)) break
            next[j + n] = true
          }
        }
      }
    } else for (let j = 0; j < L; j++) next[j] = reach[j]!
    if (next[L]) return 3
    reach = next
  }
  return -1
}

/* 1 = 姓名包含；2/3 = 拼音；4 = 仅职务/部门包含；-1 = 不匹配（q 需先经 normQ） */
export function rankOf(p: CheckinPerson, k: NameKeys, q: string): number {
  if (k.nameLC.includes(q)) return 1
  if (NON_ALNUM.test(q)) return (p.title || '').toLowerCase().includes(q) ? 4 : -1
  return matchRank(k, q)
}

export const normQ = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '')

/* ---- 统计 ---- */
export interface DeptStat { name: string; total: number; arrived: number }
export function statsOf(people: CheckinPerson[], checks: Record<string, string>) {
  const byDept: DeptStat[] = [], byName = new Map<string, DeptStat>()
  let arrived = 0
  for (const p of people) {
    const ok = !!checks[p.id]
    if (ok) arrived++
    let d = byName.get(p.title)
    if (!d) { d = { name: p.title, total: 0, arrived: 0 }; byName.set(p.title, d); byDept.push(d) }
    d.total++
    if (ok) d.arrived++
  }
  return { total: people.length, arrived, absent: people.length - arrived, byDept }
}

/* 「① 名单」与签到表名单快照的差异（按人员 id 比对；id 随备份 JSON 保留，换一批名单即换一批 id） */
export function diffRoster(live: Person[], snap: CheckinPerson[], checks: Record<string, string>) {
  const old = new Map(snap.map(p => [p.id, p])), now = new Map(live.map(p => [p.id, p]))
  let added = 0, removed = 0, changed = 0, removedChecked = 0
  for (const p of live) {
    const o = old.get(p.id)
    if (!o) added++
    else if (o.name !== p.name || o.title !== (p.title || '')) changed++
  }
  for (const p of snap) if (!now.has(p.id)) { removed++; if (checks[p.id]) removedChecked++ }
  return { added, removed, changed, removedChecked, same: !added && !removed && !changed }
}
/* 差异的一句话描述：「新增 1、更新 2」——为 0 的项不提 */
export function describeDiff(d: { added: number; removed: number; changed: number }) {
  return [d.added && `新增 ${d.added}`, d.removed && `移除 ${d.removed}`, d.changed && `更新 ${d.changed}`].filter(Boolean).join('、')
}

/* ---- 时间与文件名 ---- */
const pad = (n: number) => String(n).padStart(2, '0')
export const fmtTime = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
export const fmtStamp = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || '签到表'
export const uid = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
