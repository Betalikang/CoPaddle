'use client';

import { useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import {
  RACI_LABEL,
  RACI_ORDER,
  STATUS_LABEL,
  type Assignment,
  type Dep,
  type Member,
  type Task
} from './task-shared';

/**
 * 任务页的三个对话框（手工新增 / 指派 / 依赖）。
 *
 * 组件本身不持页面级写操作：新增、指派、解绑、加依赖、删依赖都由 page.tsx 通过
 * props 传进来，对话框只负责表单状态与提交时序，便于页面的 SWR mutate 统一收口。
 */

/** 手工新建任务（AI 不可用 / 只想补一条时的入口）。失败时对话框不关，保留已填内容。 */
export function ManualTaskDialog({
  onClose,
  onCreate
}: {
  onClose: () => void;
  onCreate: (input: { title: string; estHours: number }) => Promise<string>;
}) {
  const [title, setTitle] = useState('');
  const [estHours, setEstHours] = useState('2');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const hours = Number(estHours);
  const hoursInvalid = !Number.isFinite(hours) || hours <= 0 || hours > 200;

  async function submit() {
    if (!title.trim() || hoursInvalid || busy) return;
    setBusy(true);
    setError('');
    const err = await onCreate({ title: title.trim(), estHours: hours });
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>手工新增任务</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="manual-task-title" className="text-xs">任务标题</Label>
            <Input
              id="manual-task-title"
              className="mt-1"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：整理访谈记录并做主题编码"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
            />
          </div>
          <div>
            <Label htmlFor="manual-task-hours" className="text-xs">预估工时（小时）</Label>
            <Input
              id="manual-task-hours"
              className="mt-1 w-28"
              inputMode="decimal"
              value={estHours}
              onChange={(e) => setEstHours(e.target.value)}
            />
            {hoursInvalid && (
              <p className="mt-1 text-xs text-destructive">工时需为 0–200 之间的正数</p>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            建好后可以在任务卡片里加依赖、指派主责人；依赖会做环检测。
          </p>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={busy || !title.trim() || hoursInvalid}
            onClick={() => void submit()}
          >
            {busy ? '创建中…' : '创建任务'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 优先级：与接口的枚举一致（lib/validation/tasks.ts 的 updateTaskSchema）。 */
export const PRIORITY_LABEL: Record<string, string> = {
  low: '低',
  normal: '普通',
  high: '高',
  critical: '紧急'
};

export type TaskEditPatch = {
  title?: string;
  description?: string;
  estHours?: number;
  dueAt?: string | null;
  priority?: string;
};

/** 把接口的 ISO 时间换成 datetime-local 输入框要的本地时间（YYYY-MM-DDTHH:mm）。 */
export function toDateTimeInputValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 编辑任务。PATCH 接口一直都在，此前界面上没有入口：标题写错、截止时间调整
 * 只能删了重建，而删除会连带删掉指派与状态记录。
 * 只提交改过的字段（接口对空补丁回 400）；失败时对话框不关，保留已填内容。
 */
export function EditTaskDialog({
  task,
  onClose,
  onSave
}: {
  task: Task;
  onClose: () => void;
  /** 返回错误文案；空串表示已保存 */
  onSave: (patch: TaskEditPatch) => Promise<string>;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [estHours, setEstHours] = useState(task.estHours);
  const [dueAt, setDueAt] = useState(toDateTimeInputValue(task.dueAt));
  const [priority, setPriority] = useState(task.priority);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const hours = Number(estHours);
  const hoursInvalid = !Number.isFinite(hours) || hours <= 0 || hours > 200;
  const titleTrimmed = title.trim();
  const titleInvalid = titleTrimmed.length === 0 || titleTrimmed.length > 200;
  const dueInvalid = dueAt !== '' && Number.isNaN(new Date(dueAt).getTime());

  // 与原值不同的字段才进补丁
  const patch: TaskEditPatch = {};
  if (titleTrimmed !== task.title) patch.title = titleTrimmed;
  if (description !== (task.description ?? '')) patch.description = description;
  if (!hoursInvalid && hours !== Number(task.estHours)) patch.estHours = hours;
  if (dueAt !== toDateTimeInputValue(task.dueAt)) {
    patch.dueAt = dueAt === '' ? null : new Date(dueAt).toISOString();
  }
  if (priority !== task.priority) patch.priority = priority;
  const dirty = Object.keys(patch).length > 0;

  async function submit() {
    if (busy || !dirty || titleInvalid || hoursInvalid || dueInvalid) return;
    setBusy(true);
    setError('');
    const err = await onSave(patch);
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑任务 {task.code}</DialogTitle>
          <DialogDescription>
            修改立即对全组生效；任务的状态、指派与依赖不受影响。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="edit-task-title" className="text-xs">标题</Label>
            <Input
              id="edit-task-title"
              className="mt-1"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            {titleTrimmed.length === 0 && (
              <p className="mt-1 text-xs text-destructive">标题不能为空</p>
            )}
          </div>
          <div>
            <Label htmlFor="edit-task-description" className="text-xs">描述</Label>
            <Textarea
              id="edit-task-description"
              className="mt-1 min-h-20"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="这项任务要交付什么、做到什么程度"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="edit-task-hours" className="text-xs">预估工时（小时）</Label>
              <Input
                id="edit-task-hours"
                className="mt-1"
                inputMode="decimal"
                value={estHours}
                onChange={(e) => setEstHours(e.target.value)}
              />
              {hoursInvalid && (
                <p className="mt-1 text-xs text-destructive">工时需为 0–200 之间的正数</p>
              )}
            </div>
            <div>
              <Label htmlFor="edit-task-due" className="text-xs">截止时间</Label>
              <Input
                id="edit-task-due"
                type="datetime-local"
                className="mt-1"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
              {task.dueAt !== null && dueAt === '' && (
                <p className="mt-1 text-xs text-muted-foreground">留空保存会清除截止时间</p>
              )}
            </div>
            <div>
              <Label htmlFor="edit-task-priority" className="text-xs">优先级</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger id="edit-task-priority" className="mt-1 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={busy || !dirty || titleInvalid || hoursInvalid || dueInvalid}
            onClick={() => void submit()}
          >
            {busy ? '保存中…' : '保存修改'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AssignDialog({
  task,
  members,
  assigned,
  onAssign,
  onUnassign,
  onClose
}: {
  task: Task;
  members: Member[];
  assigned: Assignment[];
  onAssign: (userId: number, raci: string) => Promise<void>;
  onUnassign: (userId: number) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const byUser = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const a of assigned) {
      const list = m.get(a.userId) ?? [];
      list.push(a.raci);
      m.set(a.userId, list);
    }
    return m;
  }, [assigned]);
  const leadCount = assigned.filter((a) => a.raci === 'lead').length;

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(true);
    setPending(key);
    try {
      await fn();
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            指派：{task.code} {task.title}
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          主责人可自己流转状态；协作与审阅只用于分工与贡献判定。
          {leadCount > 1 && (
            <span className="ml-1 text-warning">
              当前有 {leadCount} 个主责，建议只留一个。
            </span>
          )}
        </p>
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {members.map((m) => {
            const raciList = byUser.get(m.userId) ?? [];
            return (
              <div key={m.userId} className="flex items-center justify-between gap-2">
                <span className="text-sm">
                  {m.name ?? `#${m.userId}`}
                  {m.studentNo ? ` · ${m.studentNo}` : ''}
                  {raciList.length > 0 && (
                    <span className="ml-1 text-xs text-muted-foreground">
                      （{raciList.map((r) => RACI_LABEL[r] ?? r).join('、')}）
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 gap-1">
                  {RACI_ORDER.map((raci) => {
                    const active = raciList.includes(raci);
                    const key = `${m.userId}-${raci}`;
                    return (
                      <Button
                        key={raci}
                        size="sm"
                        variant={active ? 'default' : 'outline'}
                        className="h-7 px-2 text-xs"
                        disabled={busy || active}
                        onClick={() => void run(key, () => onAssign(m.userId, raci))}
                      >
                        {pending === key ? '…' : RACI_LABEL[raci]}
                      </Button>
                    );
                  })}
                  {raciList.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-destructive"
                      disabled={busy}
                      onClick={() =>
                        void run(`${m.userId}-remove`, () => onUnassign(m.userId))
                      }
                    >
                      移除
                    </Button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={onClose}>
            完成
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DepDialog({
  task,
  tasks,
  deps,
  depName,
  onAdd,
  onRemove,
  onClose
}: {
  task: Task;
  tasks: Task[];
  deps: Dep[];
  depName: Map<number, Task>;
  onAdd: (dependsOnId: number) => Promise<boolean>;
  onRemove: (dependsOnId: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');
  const existing = new Set(deps.map((d) => d.dependsOnId));
  const candidates = tasks.filter((t) => t.id !== task.id && !existing.has(t.id));

  async function add() {
    const target = Number(pick);
    if (!Number.isFinite(target)) return;
    setBusy(true);
    try {
      if (await onAdd(target)) setPick('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            依赖：{task.code} {task.title}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <p className="mb-1 text-xs text-muted-foreground">当前前置（必须先完成这些）</p>
            {deps.length === 0 ? (
              <p className="rounded border border-dashed px-2 py-3 text-center text-xs text-muted-foreground">
                没有前置任务，可以随时开工。
              </p>
            ) : (
              <ul className="space-y-1">
                {deps.map((d) => {
                  const up = depName.get(d.dependsOnId);
                  return (
                    <li
                      key={d.dependsOnId}
                      className="flex items-center justify-between gap-2 rounded border px-2 py-1.5 text-sm"
                    >
                      <span>
                        <span className="font-mono text-xs text-muted-foreground">{up?.code}</span>{' '}
                        {up?.title ?? `#${d.dependsOnId}`}
                        {up && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            （{STATUS_LABEL[up.status] ?? up.status}）
                          </span>
                        )}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 shrink-0 px-2 text-xs text-destructive"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onRemove(d.dependsOnId);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        删除
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-1 text-xs text-muted-foreground">新增前置任务（会做环检测，成环会被拒绝）</p>
            <div className="flex items-center gap-2">
              <Select value={pick} onValueChange={setPick}>
                <SelectTrigger className="h-8 flex-1 text-xs">
                  <SelectValue placeholder="选择任务" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.length === 0 ? (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">没有可选任务</div>
                  ) : (
                    candidates.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.code} {c.title}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <Button size="sm" className="h-8" disabled={busy || !pick} onClick={() => void add()}>
                <Link2 className="mr-1 h-3.5 w-3.5" />
                添加
              </Button>
            </div>
          </div>
        </div>
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={onClose}>
            完成
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}