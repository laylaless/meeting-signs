<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { CheckinPerson, CheckinSession } from '@/types'
import { fmtStamp, fmtTime, statsOf } from '@/utils/checkin'
import { esc } from '@/utils/misc'
import { setPageStyle } from '@/utils/page-style'

/* 签到明细：按职务 / 部门分组，可按「未到 / 已到」和部门筛选，点击行即切换签到状态，可打印 */
const props = defineProps<{ session: CheckinSession }>()
const emit = defineEmits<{ (e: 'toggle', id: string): void }>()

const NONE = '__none__'
const keyOf = (p: CheckinPerson) => p.title || NONE
const status = ref<'all' | 'absent' | 'arrived'>('all')
const dept = ref('')   // '' = 全部；NONE = 未填写职务 / 部门

const deptList = computed(() => {
  const seen = new Set<string>(), out: string[] = []
  for (const p of props.session.people) if (p.title && !seen.has(p.title)) { seen.add(p.title); out.push(p.title) }
  return out
})
const hasNone = computed(() => props.session.people.some(p => !p.title))

/* 当前部门范围内的人数（部门筛选计入、状态筛选不计入，分段按钮上显示） */
const counts = computed(() => {
  const s = props.session
  const inDept = dept.value ? s.people.filter(p => keyOf(p) === dept.value) : s.people
  let arrived = 0
  for (const p of inDept) if (s.checks[p.id]) arrived++
  return { total: inDept.length, arrived, absent: inDept.length - arrived }
})

interface RRow { p: CheckinPerson; t: string }
const groups = computed(() => {
  const s = props.session
  const inDept = dept.value ? s.people.filter(p => keyOf(p) === dept.value) : s.people
  const test = status.value === 'arrived' ? (t: string) => !!t : status.value === 'absent' ? (t: string) => !t : () => true
  const tot = new Map<string, [number, number]>()
  for (const p of inDept) {
    const e = tot.get(p.title) || [0, 0]
    e[0]++
    if (s.checks[p.id]) e[1]++
    tot.set(p.title, e)
  }
  const out: { name: string; total: number; arrived: number; start: number; rows: RRow[] }[] = []
  const byName = new Map<string, (typeof out)[number]>()
  for (const p of inDept) {
    const t = s.checks[p.id] || ''
    if (!test(t)) continue
    let g = byName.get(p.title)
    if (!g) {
      const [total, arrived] = tot.get(p.title)!
      g = { name: p.title, total, arrived, start: 0, rows: [] }
      byName.set(p.title, g); out.push(g)
    }
    g.rows.push({ p, t })
  }
  // 序号按分组后的显示顺序连编（同一部门的人在名单里不一定连续，不能在分组时顺手记）
  let n = 1
  for (const g of out) { g.start = n; n += g.rows.length }
  return out
})
const rowCount = computed(() => groups.value.reduce((n, g) => n + g.rows.length, 0))

// 换了签到表：筛选条件复位
watch(() => props.session.id, () => { status.value = 'all'; dept.value = '' })

/* 打印范围与屏幕上的筛选一致 */
function printRoster() {
  const s = props.session
  if (!s.people.length) { toast.warning('名单为空'); return }
  const inDept = dept.value ? s.people.filter(p => keyOf(p) === dept.value) : s.people
  const test = status.value === 'arrived' ? (t?: string) => !!t : status.value === 'absent' ? (t?: string) => !t : () => true
  let rows = '', n = 0
  for (const p of inDept) {
    const t = s.checks[p.id]
    if (!test(t)) continue
    n++
    rows += `<tr><td>${n}</td><td>${esc(p.title)}</td><td>${esc(p.name)}</td><td>${t ? '已到' : '未到'}</td><td>${t ? fmtTime(t) : ''}</td></tr>`
  }
  const st = statsOf(s.people, s.checks)
  const scope = (dept.value === NONE ? '职务 / 部门：（未填写）' : dept.value ? `职务 / 部门：${esc(dept.value)}` : '全部职务 / 部门')
    + '，' + (status.value === 'all' ? '全部人员' : status.value === 'arrived' ? '仅已到' : '仅未到')
  document.getElementById('print-area')!.innerHTML = `<div class="ck-print"><h1>${esc(s.title)}</h1>`
    + `<div class="p-meta">应到 ${st.total} 人　已到 ${st.arrived} 人　未到 ${st.absent} 人　　打印范围：${scope}（${n} 人）　　打印时间：${fmtStamp(new Date().toISOString())}</div>`
    + '<table><thead><tr><th style="width:8%">序号</th><th style="width:28%">职务 / 部门</th><th style="width:20%">姓名</th>'
    + '<th style="width:14%">签到状态</th><th style="width:30%">签到时间</th></tr></thead>'
    + `<tbody>${rows}</tbody></table></div>`
  setPageStyle('@page{size:A4 portrait;margin:14mm}')
  document.body.classList.remove('print-sign', 'print-seat')
  document.body.classList.add('print-checkin')
  window.print()
}
</script>

<template>
  <Card class="gap-0 overflow-hidden py-0">
    <CardContent class="flex flex-wrap items-center gap-3 border-b py-3">
      <div class="ck-seg">
        <button data-status="all" :class="{ active: status === 'all' }" @click="status = 'all'">全部<b>{{ counts.total }}</b></button>
        <button data-status="absent" :class="{ active: status === 'absent' }" @click="status = 'absent'">未到<b>{{ counts.absent }}</b></button>
        <button data-status="arrived" :class="{ active: status === 'arrived' }" @click="status = 'arrived'">已到<b>{{ counts.arrived }}</b></button>
      </div>
      <select id="ck-roster-dept" v-model="dept" aria-label="按职务 / 部门筛选" class="h-8 max-w-[260px] rounded-md border border-input bg-background px-2 text-[13px]">
        <option value="">全部职务 / 部门</option>
        <option v-if="hasNone" :value="NONE">（未填写职务 / 部门）</option>
        <option v-for="d in deptList" :key="d" :value="d">{{ d }}</option>
      </select>
      <span class="ml-auto text-[13px] text-muted-foreground">点击行即切换签到状态</span>
      <Button id="ck-print" size="sm" @click="printRoster">🖨 打印签到表</Button>
    </CardContent>

    <div class="overflow-x-auto">
      <table id="ck-roster" class="w-full text-sm">
        <thead>
          <tr class="border-b bg-muted/50 text-left text-xs text-muted-foreground">
            <th class="w-[54px] py-2 pl-6 font-medium"></th>
            <th class="w-[64px] py-2 font-medium">序号</th>
            <th class="py-2 font-medium">姓名</th>
            <th class="py-2 pl-4 font-medium">签到状态</th>
            <th class="w-[150px] py-2 pr-6 font-medium">签到时间</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in groups" :key="g.name">
            <tr class="border-b bg-muted/30 text-[13px]">
              <td colspan="5" class="px-6 py-2 font-semibold">
                {{ g.name || '（未填写职务 / 部门）' }}
                <span class="float-right font-normal text-muted-foreground tabular-nums">已到 {{ g.arrived }} / 应到 {{ g.total }}</span>
              </td>
            </tr>
            <tr v-for="(r, i) in g.rows" :key="r.p.id" class="ck-rrow border-b last:border-b-0" :class="{ arrived: !!r.t }" :data-id="r.p.id"
              :aria-label="`${r.p.name}，${r.t ? '已到' : '未到'}`" @click="emit('toggle', r.p.id)">
              <td class="py-2.5 pl-6"><span class="ck-cb" :class="{ on: !!r.t }" role="checkbox" :aria-checked="!!r.t">✓</span></td>
              <td class="py-2.5 text-muted-foreground tabular-nums">{{ g.start + i }}</td>
              <td class="py-2.5 text-[15px] font-medium">{{ r.p.name }}</td>
              <td class="py-2.5 pl-4"><span class="ck-status" :class="r.t ? 'ok' : 'no'">{{ r.t ? '已到' : '未到' }}</span></td>
              <td class="py-2.5 pr-6 tabular-nums" :class="r.t ? 'text-green-700' : 'text-zinc-400'">{{ r.t ? fmtTime(r.t) : '—' }}</td>
            </tr>
          </template>
          <tr v-if="!rowCount">
            <td colspan="5" class="px-6 py-10 text-center text-muted-foreground">没有符合条件的人员</td>
          </tr>
        </tbody>
      </table>
    </div>
  </Card>
</template>
