'use client';

import useSWR from 'swr';
import { use, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, GitMerge, Play, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Callout, PageShell, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Pager, usePagination } from '@/components/ui/pager';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { QueryError } from '@/components/query-state';
import { ConfirmDialog } from '@/components/confirm-dialog';
// 写操作统一走 apiSend：非 2xx 抛 ApiError（带分类文案），响应不是 JSON 也不会在解析处炸掉。
// 此前这里是裸 fetch + alert()：网络一断就是未捕获的异常，页面上什么都不显示。
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import {
  adoptConsequence,
  adoptResultNote,
  emptyOptionReason,
  optionIsEmpty,
  type ReplanOption
} from './replan-options';

type Option = ReplanOption;

type Event = {
  id: number;
  groupId: number;
  groupName?: string | null;
  triggerType: string;
  /** 延误 / 失联的对象：事件是哪个任务触发的（手动触发时为 null） */
  triggerTask?: { code: string; title: string } | null;
  triggerPayload: {
    trigger_label?: string;
    delay_days?: number;
    reject_reason?: string;
  } | null;
  status: string;
  createdAt: string;
  options: Option[];
};

const TRIGGER_LABEL: Record<string, string> = {
  critical_delay: '关键路径延误',
  member_idle: '成员失联',
  rework_overflow: '返工超限',
  deadline_changed: '截止变更',
  manual: '手动触发'
};

const ACTION_LABEL: Record<string, string> = {
  redistribute: '重新分配',
  scope_cut: '缩减范围',
  borrow_member: '组间补位'
};

/** 重规划中心（规格书 P-18）：全班事件流 + 三方案对比 + 采纳/拒绝。 */
export default function ReplansPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const {
    data: groupsData,
    error: groupsError,
    mutate: mutateGroups
  } = useSWR<{
    groups: { id: number; name: string; status?: string; members?: { userId: number }[] }[];
  }>(`/api/courses/${id}/groups`, swrFetcher);
  // 当前用户：队长没有组选择器，触发目标只能是本人所在的组
  const { data: me } = useSWR<{ id: number } | null>('/api/user', swrFetcher);
  const {
    data: courseData,
    error: courseError,
    mutate: mutateCourse
  } = useSWR<{ myRole: string }>(`/api/courses/${id}`, swrFetcher);
  const myRole = courseData?.myRole ?? 'member';
  const isTeacher = myRole === 'teacher' || myRole === 'assistant';

  // 课程级事件流：不再只挂第 0 组（旧逻辑落在 smooth 组上永远为空）
  const { data, error, isLoading, mutate } = useSWR<{ events: Event[] }>(
    `/api/courses/${id}/replans`,
    swrFetcher
  );

  const activeGroups = useMemo(
    () => (groupsData?.groups ?? []).filter((g) => g.status !== 'dissolved'),
    [groupsData]
  );
  // 深链 ?groupId=：预警页「去处理」带着组跳过来，页头的触发目标直接选上那个组
  const [targetGroupId, setTargetGroupId] = useState<string>('');
  useEffect(() => {
    const deepLink = new URLSearchParams(window.location.search).get('groupId');
    if (deepLink) {
      setTargetGroupId(deepLink);
      // 深链只消费一次：之后正常导航回来时不带着旧参数
      window.history.replaceState({}, '', `/dashboard/courses/${id}/replans`);
    }
  }, [id]);
  // 队长/队员所在的组。教师/助教没有「自己的组」，目标由页头的组选择器决定。
  const myGroup = useMemo(
    () => (groupsData?.groups ?? []).find((g) => (g.members ?? []).some((m) => m.userId === me?.id)),
    [groupsData, me?.id]
  );
  // 只有教师与队长能触发（接口口径）；队员不该看到一个点了必然被拒的按钮
  const canTrigger = isTeacher || myRole === 'captain';
  // 教师：选中的组，未选时取第一个组；队长：固定为本人所在的组。
  // 这里原来对所有角色都取全班第一个组，而接口只允许队长给自己组生成决策包，
  // 于是不在一组的队长点下去必然被拒。身份或角色还没读到时为空串，按钮保持禁用。
  const generateGroupId = isTeacher
    ? targetGroupId || String(activeGroups[0]?.id ?? '')
    : String(myGroup?.id ?? '');

  const [triggering, setTriggering] = useState(false);
  const triggeringRef = useRef(false);
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** 页头「触发重规划」的回执：按钮在页头，提示就贴在页面最上面 */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  /** 某一条事件上采纳 / 拒绝的失败：贴在那条事件里，不放到页面顶部 */
  const [actionError, setActionError] = useState<{ eventId: number; text: string } | null>(null);
  /** 采纳成功后的回执（同一事件内），尤其是「有几项没能取消」 */
  const [adoptedNote, setAdoptedNote] = useState<{ eventId: number; text: string } | null>(null);
  /** 采纳前先确认：选中的方案与所属事件 */
  const [adopting, setAdopting] = useState<{ eventId: number; option: Option } | null>(null);

  const events = useMemo(() => {
    const list = data?.events ?? [];
    // 待决策优先，其次按时间倒序
    return [...list].sort((a, b) => {
      const pa = a.status === 'pending' ? 0 : 1;
      const pb = b.status === 'pending' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [data]);

  const pendingCount = events.filter((e) => e.status === 'pending').length;

  // 分页：每条事件带三个方案卡，全展开会让页面拉出上万像素
  const replansPager = usePagination(events, 3);

  /**
   * 生成决策包。两种「没生成」都不是异常，要把服务端的原因原样说出来：
   *   200 + { triggered:false, reason }（未达到触发阈值）；
   *   非 2xx（无权 / 归档课程 / 算法服务不可用）→ apiSend 抛 ApiError。
   */
  async function generate() {
    if (!generateGroupId || triggeringRef.current) return;
    triggeringRef.current = true;
    setTriggering(true);
    setNotice(null);
    try {
      // 注意：生成接口是 POST /api/groups/:id/replans（无 /generate 后缀）
      const body = await apiSend<{ triggered?: boolean; reason?: string; eventId?: number }>(
        `/api/groups/${generateGroupId}/replans`,
        { body: { triggerType: 'manual', delayDays: 2 } }
      );
      if (body.triggered === false) {
        setNotice({ ok: false, text: `没有生成决策包：${body.reason ?? '服务端没有说明原因'}` });
      } else {
        setNotice({ ok: true, text: '已生成这一组的决策包，排在下面「待决策」的第一条。' });
      }
      await mutate().catch(() => null);
    } catch (err) {
      setNotice({ ok: false, text: `没有生成决策包：${describeApiError(err)}` });
    } finally {
      triggeringRef.current = false;
      setTriggering(false);
    }
  }

  /** 确认框里点了「采纳」。失败时框不关：原因留在框里，可以换一个方案或取消。 */
  async function adopt() {
    const target = adopting;
    if (!target || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const body = await apiSend<{ ok?: boolean; action?: string; blocked?: string[] }>(
        `/api/replans/${target.eventId}/options/${target.option.id}/adopt`,
        { method: 'POST' }
      );
      setAdoptedNote({ eventId: target.eventId, text: adoptResultNote(target.option, body.blocked) });
      setAdopting(null);
      await mutate().catch(() => null);
    } catch (err) {
      setActionError({ eventId: target.eventId, text: `没有采纳：${describeApiError(err)}` });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /** 拒绝全部方案。失败时理由框不收起、已写的理由不丢。 */
  async function reject(eventId: number) {
    if (!rejectReason.trim() || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend(`/api/replans/${eventId}/reject`, {
        method: 'POST',
        body: { reason: rejectReason.trim() }
      });
      setRejecting(null);
      setRejectReason('');
      setAdoptedNote({ eventId, text: '已拒绝这一事件的全部方案，理由已记入审计流水。' });
      await mutate().catch(() => null);
    } catch (err) {
      setActionError({ eventId, text: `没有拒绝：${describeApiError(err)}` });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function openReject(eventId: number) {
    // 每条事件的理由各自独立：换一条事件时不带上一个事件写到一半的理由
    setRejectReason('');
    setActionError(null);
    setRejecting(eventId);
  }

  const crumbs = [
    { label: '课程工作台', href: '/dashboard' },
    { label: '课程', href: `/dashboard/courses/${id}` },
    { label: '重规划中心' }
  ];

  if (isLoading) {
    return (
      <PageShell title="重规划中心" breadcrumbs={crumbs}>
        <Skeleton className="h-64 w-full" />
      </PageShell>
    );
  }

  // 事件流读失败要说「取不到事件」，不能落到下面的「还没有重规划事件」空态：
  // 403 被当成空列表会让人以为系统从没开过单，实际是没有权限。
  if (error) {
    return (
      <PageShell title="重规划中心" breadcrumbs={crumbs}>
        <QueryError error={error} onRetry={() => void mutate()} title="重规划事件加载失败" />
      </PageShell>
    );
  }

  const adoptingError = adopting && actionError?.eventId === adopting.eventId ? actionError.text : null;

  return (
    <PageShell
      title="重规划中心"
      breadcrumbs={crumbs}
      // 如实表述：全站没有定时任务，决策包目前只会由这里的手动触发生成
      description={`共 ${events.length} 条事件${pendingCount > 0 ? ` · ${pendingCount} 条待决策` : ''}。关键路径延误、成员失联、返工超限时，需要在这里手动触发，才会生成决策包。`}
      actions={
        activeGroups.length > 0 && canTrigger ? (
          <>
            {isTeacher && activeGroups.length > 1 && (
              <Select value={generateGroupId} onValueChange={setTargetGroupId}>
                <SelectTrigger className="h-8 w-40 text-xs" aria-label="为哪个小组触发重规划">
                  <SelectValue placeholder="选择小组" />
                </SelectTrigger>
                <SelectContent>
                  {activeGroups.map((g) => (
                    <SelectItem key={g.id} value={String(g.id)}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button size="sm" disabled={triggering || !generateGroupId} onClick={() => void generate()}>
              <Play className="mr-1 h-4 w-4" />
              {triggering ? '生成中…' : '触发重规划'}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {/* 「触发重规划」在页头，它的回执放在页面最上面，离按钮最近 */}
        {notice && (
          <Callout tone={notice.ok ? 'success' : 'danger'}>
            <span role={notice.ok ? 'status' : 'alert'}>{notice.text}</span>
          </Callout>
        )}

        {/* 小组列表读失败时不能显示「还没有分组」——那会把 403 说成数据为空 */}
        {groupsError && (
          <QueryError
            error={groupsError}
            onRetry={() => void mutateGroups()}
            title="小组列表加载失败"
            compact
          />
        )}
        {courseError && (
          <QueryError
            error={courseError}
            onRetry={() => void mutateCourse()}
            title="课程角色读取失败"
            hint="角色未知时按「成员」处理权限。"
            compact
          />
        )}

        {!groupsError && activeGroups.length === 0 && (
          <Callout tone="info">本课程还没有分组，先到分组工作台生成并选定方案。</Callout>
        )}

        {events.length === 0 && activeGroups.length > 0 && (
          <Panel>
            <EmptyState
              icon={CalendarClock}
              title="还没有重规划事件"
              hint="目前需要手动触发：出现关键路径延误、成员失联或返工超限时，点页头的按钮生成决策包。"
            />
          </Panel>
        )}

        {events.length > 0 && (
          <Panel
            title="决策事件"
            hint="待决策的排在前面；采纳「重新分配」会改派主责，「缩减范围」会取消任务；没有具体内容的方案不能采纳"
          >
            <div className="divide-y">
              {replansPager.pageItems.map((ev) => {
                const hereError = actionError?.eventId === ev.id ? actionError.text : null;
                const hereNote = adoptedNote?.eventId === ev.id ? adoptedNote.text : null;
                const rejectReasonSaved = ev.triggerPayload?.reject_reason;
                return (
                  <article key={ev.id} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-medium">
                        {TRIGGER_LABEL[ev.triggerType] ?? ev.triggerType}
                        {ev.triggerPayload?.delay_days
                          ? ` · 延期 ${ev.triggerPayload.delay_days} 天`
                          : ''}
                      </h3>
                      {ev.groupName && <Badge variant="secondary">{ev.groupName}</Badge>}
                      <Badge
                        variant={
                          ev.status === 'adopted'
                            ? 'default'
                            : ev.status === 'rejected'
                              ? 'secondary'
                              : 'outline'
                        }
                      >
                        {ev.status === 'adopted' ? '已采纳' : ev.status === 'rejected' ? '已拒绝' : '待决策'}
                      </Badge>
                      <span className="text-xs text-muted-foreground">
                        {new Date(ev.createdAt).toLocaleString('zh-CN')}
                      </span>
                    </div>

                    {/* 触发对象（H3）：是什么任务延期 / 失联才触发的，界面上要写「因为什么」 */}
                    {ev.triggerTask && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        触发任务：
                        <span className="font-mono">{ev.triggerTask.code}</span>
                        {ev.triggerTask.title}
                      </p>
                    )}

                    {/* 拒绝时写的理由以前只在库里，界面上再也看不到 */}
                    {ev.status === 'rejected' && rejectReasonSaved && (
                      <p className="mt-1 text-xs text-muted-foreground">拒绝理由：{rejectReasonSaved}</p>
                    )}
                    {hereNote && (
                      <p role="status" className="mt-1 text-sm text-success">
                        {hereNote}
                      </p>
                    )}
                    {/* 失败原因只出现一次：拒绝时贴在理由框旁，其余贴在这条事件顶部；采纳时留在确认框里 */}
                    {hereError && rejecting !== ev.id && !adoptingError && (
                      <p role="alert" className="mt-1 text-sm text-destructive">
                        {hereError}
                      </p>
                    )}

                    <div className="mt-3 grid gap-3 lg:grid-cols-3">
                      {(ev.options ?? []).map((opt) => {
                        const teacherOnly = opt.action !== 'redistribute';
                        // 没有内容的方案采纳了也不改变任何东西：不给「采纳」，把原因写在卡片上
                        const empty = optionIsEmpty(opt);
                        const canAdopt =
                          ev.status === 'pending' && !busy && !empty && (teacherOnly ? isTeacher : true);
                        return (
                          <div key={opt.id} className="flex h-full flex-col rounded-md border p-3 text-sm">
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="font-medium">{opt.label}</span>
                              <Badge variant="outline">{ACTION_LABEL[opt.action] ?? opt.action}</Badge>
                            </div>
                            <p className="mb-2 text-xs text-muted-foreground">{opt.costSummary}</p>
                            {Array.isArray(opt.payload) && opt.payload.length > 0 && (
                              <ul className="mb-2 space-y-1 text-xs text-muted-foreground">
                                {opt.payload.slice(0, 4).map((item, i) => (
                                  <li key={i}>
                                    {String(item.task_code ?? item.task_id ?? '')}{' '}
                                    {String(item.title ?? item.chunk ?? item.to_member_name ?? '')}
                                    {item.hours ? ` · ${item.hours}h` : ''}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {ev.status === 'pending' && empty && (
                              <p className="mb-1 text-xs text-muted-foreground">{emptyOptionReason(opt)}</p>
                            )}
                            {teacherOnly && !empty && (
                              <p className="mb-1 text-xs text-warning">需教师采纳</p>
                            )}
                            {ev.status === 'pending' && (
                              // mt-auto：把「采纳」压到卡片底部，三张卡高度不同也能对齐
                              <div className="mt-auto flex gap-1 pt-1">
                                <Button
                                  size="sm"
                                  disabled={!canAdopt}
                                  onClick={() => {
                                    setActionError(null);
                                    setAdopting({ eventId: ev.id, option: opt });
                                  }}
                                >
                                  采纳
                                </Button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {ev.status === 'pending' && (
                      <div className="mt-2">
                        {rejecting === ev.id ? (
                          <div className="space-y-2">
                            {/* 与冲突中心的处理备注框保持一致：占满剩余宽度、至少四行高，按钮组靠右底对齐 */}
                            <Textarea
                              rows={3}
                              aria-label="拒绝理由"
                              className="min-h-24 min-w-[14rem] flex-1 resize-y"
                              placeholder="拒绝理由（必填，进审计）"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                            />
                            {hereError && (
                              <p role="alert" className="text-sm text-destructive">
                                {hereError}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || !rejectReason.trim()}
                                onClick={() => void reject(ev.id)}
                              >
                                {busy ? '提交中…' : '确认拒绝'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                  setRejecting(null);
                                  setRejectReason('');
                                  setActionError(null);
                                }}
                              >
                                取消
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive"
                            onClick={() => openReject(ev.id)}
                          >
                            <XCircle className="mr-1 h-3.5 w-3.5" />
                            拒绝全部方案
                          </Button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>

            <Pager {...replansPager.pagerProps} />
          </Panel>
        )}

        <p className="text-xs text-muted-foreground">
          <GitMerge className="mr-1 inline h-3 w-3" />
          采纳「重新分配」会把任务的主责改派给方案里的人；「缩减范围」会取消方案里列出的任务；
          「组间补位」目前只是方案说明，不会自动借调成员，也不会通知队长。
        </p>
      </div>

      {/* 采纳会改派主责或取消任务，且不能撤销：先把对象与数量摆出来 */}
      <ConfirmDialog
        open={adopting !== null}
        onOpenChange={(open) => {
          if (!open) {
            setAdopting(null);
            setActionError(null);
          }
        }}
        tone="danger"
        busy={busy}
        title={`采纳${adopting ? `「${adopting.option.label}」` : '这个方案'}？`}
        description={
          <>
            {adopting && adoptConsequence(adopting.option)}
            {adoptingError && (
              <span role="alert" className="mt-2 block text-destructive">
                {adoptingError}
              </span>
            )}
          </>
        }
        confirmLabel="采纳"
        onConfirm={() => void adopt()}
      />
    </PageShell>
  );
}
