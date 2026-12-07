<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/store'
import { describeDiff } from '@/utils/checkin'

/* 签到表管理弹窗：改名 / 新建 / 同步名单 / 删除（删除用二次确认，不叠弹窗）；动作本身由 CheckinTab 执行 */
interface RosterDiff { added: number; removed: number; changed: number; removedChecked: number; same: boolean }
const props = defineProps<{ diff?: RosterDiff }>()
const emit = defineEmits<{ (e: 'create'): void; (e: 'rename', title: string): void; (e: 'sync'): void; (e: 'delete'): void }>()
const open = defineModel<boolean>('open', { default: false })

const store = useAppStore()
const session = computed(() => store.checkin.sessions.find(s => s.id === store.checkin.currentId) || null)
const checkedCount = computed(() => session.value ? Object.keys(session.value.checks).length : 0)
const diffText = computed(() => {
  const d = props.diff
  if (!d || d.same) return '与「① 名单」一致'
  return `与「① 名单」不一致：${describeDiff(d)}（同步后已有签到记录保留）`
})

const name = ref('')
const confirmDelete = ref(false)
watch(open, v => { if (v) { name.value = session.value?.title || ''; confirmDelete.value = false } })

function saveName() {
  const v = name.value.trim()
  if (!v) { toast.warning('名称不能为空'); return }
  if (session.value && v === session.value.title) { open.value = false; return }
  emit('rename', v)
}
</script>

<template>
  <Dialog :open="open" @update:open="v => (open = v)">
    <DialogContent class="max-w-md" id="ck-manage-dialog">
      <DialogHeader>
        <DialogTitle>签到表管理</DialogTitle>
        <DialogDescription class="sr-only">修改签到表名称、同步名单、新建或删除签到表</DialogDescription>
      </DialogHeader>
      <div class="space-y-4 text-[13px]">
        <section class="space-y-2">
          <div class="flex gap-2">
            <Input id="ck-title" v-model="name" maxlength="60" aria-label="签到表名称" @keydown.enter.prevent="saveName" />
            <Button variant="outline" class="h-9" @click="saveName">保存名称</Button>
          </div>
          <p class="text-muted-foreground">
            {{ session?.title }}：{{ session?.people.length }} 人，已签到 {{ checkedCount }} 人
          </p>
        </section>

        <section class="space-y-2">
          <h4 class="font-semibold">名单</h4>
          <p class="text-muted-foreground">{{ diffText }}</p>
          <div class="flex flex-wrap gap-2">
            <Button id="ck-sync" variant="outline" size="sm" :disabled="!diff || diff.same" @click="emit('sync')">↻ 同步「① 名单」到本签到表</Button>
            <Button id="ck-create" variant="outline" size="sm" title="用「① 名单」的当前名单新建一张签到表（所有人从「未到」开始，本签到表的记录保留）"
              @click="emit('create')">＋ 新建签到表</Button>
          </div>
        </section>

        <section class="space-y-2">
          <h4 class="font-semibold">删除</h4>
          <Button v-if="!confirmDelete" id="ck-del" variant="destructive" size="sm" @click="confirmDelete = true">删除当前签到表</Button>
          <div v-else class="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-red-700">
            <span>将删除「{{ session?.title }}」及其 {{ checkedCount }} 条签到记录，无法恢复。</span>
            <Button id="ck-del-yes" variant="destructive" size="sm" @click="emit('delete')">确认删除</Button>
            <Button id="ck-del-no" variant="outline" size="sm" @click="confirmDelete = false">取消</Button>
          </div>
        </section>

        <p class="text-muted-foreground">数据只保存在当前浏览器。换电脑或清理浏览器数据前，请用右上角「导出备份」（签到记录随备份文件一起带走）。</p>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="open = false">关闭</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
