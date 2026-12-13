'use client';

import useSWR from 'swr';
import { use, useRef, useState } from 'react';
import { Lock, MessageSquarePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Pager, usePagination } from '@/components/ui/pager';
import { Callout, PageShell, Panel } from '@/components/page-shell';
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
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
// 取数与写操作统一走 lib/api/client：非 2xx 抛 ApiError，页面才会走「加载失败」，而不是把错误
// JSON 当成空账本渲染。原先这里自带一份 fetcher + readBody，与其它页面重复，
// 也拿不到 401/403/404/5xx/网络/超时的分类文案。
import { QueryError } from '@/components/query-state';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { apiSend, describeApiError, isApiError, swrFetcher } from '@/lib/api/client';
import { canRequestRecompute, type RecomputeActorRole } from '@/lib/contribution-recompute';
import { TASK_STATUS_LABEL } from '@/lib/labels';
import { APPEAL_STATUS_LABEL, isAppealPending } from '@/lib/contribution-appeal';
import { AppealsPanel, type Appeal } from './appeals-panel';

/** 页内一行状态提示：成功用 emerald、失败用 destructive，与全站状态色一致。 */
function NoticeLine({ notice }: { notice: { ok: boolean; text: string } | null }) {
  if (!notice) return null;
  return (
    <p
      role="status"
      className={`text-sm ${notice.ok ? 'text-success' : 'text-destructive'}`}
    >
      {notice.text}
    </p>
  );
}

type Entry = {
  userId: number;
  snapshotId: number;
  comp: Record<string, number>;
  low: number;
  high: number;
  confidence: string;
  fairShareRatio: number;
  warning: string | null;
  review: {
    id: number;
    adjustedLow: string | null;
    adjustedHigh: string | null;
    finalNote: string | null;
    isLocked: boolean;
  } | null;
  /** 这条账本上最新的一次申诉；没有就是 null */
  appeal?: {
    id: number;
    status: string;
    resultNote: string | null;
  } | null;
};

const CONFIDENCE_LABEL: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低'
};

/**
 * 贡献账本（规格书 P-19 答辩杀手锏 2）+ 教师终审（P-20）合一：
 * 区间 + 置信度 + 构成 + 证据下钻抽屉；教师可直接调整区间并锁定。
 * 铁律：界面任何位置不出现单一分数。
 */
export default function ContributionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const {
    data: groupsData,
    error: groupsError,
    isLoading: groupsLoading,
    mutate: mutateGroups
  } = useSWR<{
    groups: { id: number; name: string; members: { userId: number; name: string | null; studentNo: string | null }[] }[];
  }>(`/api/courses/${id}/groups`, swrFetcher);
  const { data: courseData, error: courseError, mutate: mutateCourse } = useSWR<{
    course: { name: string };
    myRole: string;
  }>(`/api/courses/${id}`, swrFetcher);
  const { data: meData, error: meError, mutate: mutateMe } = useSWR<{ user: { id: number } }>(
    '/api/auth/me',
    swrFetcher
  );

  const myRole = courseData?.myRole ?? 'member';
  const isTeacher = myRole === 'teacher';
  const isTeacherSide = myRole === 'teacher' || myRole === 'assistant';

  const [pickedGroupId, setPickedGroupId] = useState<number | null>(null);
  const [evidenceSnapId, setEvidenceSnapId] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState<Entry | null>(null);
  const [appealing, setAppealing] = useState<Entry | null>(null);
  /** 页级动作（计算 / 锁定）的回执：失败要看得见，不能静默吞掉 */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [computing, setComputing] = useState(false);
  const computingRef = useRef(false);
  /**
   * 服务端要求显式确认：这一批上有教师终审（不论是否锁定），重算会让它们从账本消失。
   * 条数用服务端给的真数字，不在页面上另数一遍。
   */
  const [recomputeConfirm, setRecomputeConfirm] = useState<{ reviewed: number; locked: number } | null>(null);
  /** 批量锁定前先确认：锁定后不可再调整，是整页唯一一个撤不回来的操作 */
  const [lockConfirm, setLockConfirm] = useState(false);

  const allGroups = groupsData?.groups ?? [];
  // 教师/助教可切换查看任一组；队长/队员固定本组（与任务页同口径）
  const group = isTeacherSide
    ? (allGroups.find((g) => g.id === pickedGroupId) ?? allGroups[0])
    : (allGroups.find((g) => g.members.some((m) => m.userId === meData?.user?.id)) ?? allGroups[0]);

  const { data: ledgerData, error, isLoading, mutate } = useSWR<{
    snapshotAt: string | null;
    memberCount: number;
    entries: Entry[];
  }>(group ? `/api/groups/${group.id}/contributions` : null, swrFetcher);

  const entries = ledgerData?.entries ?? [];
  const memberMap = new Map((group?.members ?? []).map((m) => [m.userId, m]));
  // 均分线：每人完全平均时应得的份额（100 / 人数）。有终审调整的按终审区间中点比对，
  // 没有的按系统区间中点——教师一眼看出谁偏离了均分（H3）。
  const fairShare = entries.length > 0 ? 100 / entries.length : null;

  // 队员只看自己的区间（规格书 S5：他人区间默认不可见）
  const myId = meData?.user?.id;
  const visibleEntries = isTeacher || myRole === 'assistant' || myRole === 'captain'
    ? entries
    : entries.filter((e) => e.userId === myId);

  async function lockAll() {
    if (!group || computingRef.current) return;
    // 重算一次最长 60 秒：禁用按钮要等重渲染，快速双击靠 ref 挡住第二次
    computingRef.current = true;
    setComputing(true);
    setNotice(null);
    try {
      const body = await apiSend<{ locked?: number }>(
        `/api/groups/${group.id}/contributions/lock`,
        { method: 'POST' }
      );
      const locked = typeof body?.locked === 'number' ? body.locked : null;
      await mutate().catch(() => null);
      setNotice({ ok: true, text: locked === null ? '已锁定本组终审结果' : `已锁定 ${locked} 条终审结果` });
    } catch (err) {
      setNotice({ ok: false, text: describeApiError(err) });
    } finally {
      computingRef.current = false;
      setComputing(false);
    }
  }

  // 触发计算：谁能点由与服务端同一份规则决定（lib/contribution-recompute）——
  // 队长只在本组还没有教师终审结果时可以；队员没有权限。
  // 重算会生成新一批快照，旧快照上的教师调整与锁定随之从账本消失——所以不能让队长冲掉教师的终审。
  const actorRole: RecomputeActorRole | null =
    myRole === 'teacher' || myRole === 'assistant' || myRole === 'captain' ? myRole : null;
  const canCompute =
    actorRole !== null && canRequestRecompute(actorRole, entries.filter((e) => e.review !== null).length);

  async function compute(force = false) {
    if (!group || computingRef.current) return;
    // 重算一次最长 60 秒：禁用按钮要等重渲染，快速双击靠 ref 挡住第二次
    computingRef.current = true;
    setComputing(true);
    setNotice(null);
    try {
      await apiSend(`/api/groups/${group.id}/contributions`, {
        method: 'POST',
        body: force ? { force: true } : {}
      });
      await mutate().catch(() => null);
      setNotice({ ok: true, text: '已重新计算贡献区间' });
    } catch (err) {
      // 这一批上有教师终审：服务端要求显式确认，先问，确认后带 force 重发
      const body = isApiError(err)
        ? (err.body as { code?: string; locked?: number; reviewed?: number } | null)
        : null;
      if (isApiError(err) && err.status === 409 && body?.code === 'REVIEW_CONFIRM_REQUIRED') {
        setRecomputeConfirm({
          reviewed: Number(body.reviewed ?? 0),
          locked: Number(body.locked ?? 0)
        });
        return;
      }
      setNotice({ ok: false, text: describeApiError(err) });
    } finally {
      computingRef.current = false;
      setComputing(false);
    }
  }

  const crumbs = [
    { label: '课程工作台', href: '/dashboard' },
    { label: '课程', href: `/dashboard/courses/${id}` },
    { label: '贡献账本' }
  ];

  const groupSwitcher =
    isTeacherSide && allGroups.length > 1 ? (
      <Select
        value={group ? String(group.id) : undefined}
        onValueChange={(v) => setPickedGroupId(Number(v))}
      >
        <SelectTrigger aria-label="选择小组" className="h-8 w-40 text-xs">
          <SelectValue placeholder="选择小组" />
        </SelectTrigger>
        <SelectContent>
          {allGroups.map((g) => (
            <SelectItem key={g.id} value={String(g.id)}>
              {g.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null;

  /**
   * 教师的申诉处理栏。只对授课教师渲染：列表与处理接口都不对助教开放，
   * 渲染出来只会是一栏点不动的条目（或一个 200 空列表，看起来像「没人申诉」）。
   * 选中的组还没有快照时也要显示——申诉挂在这门课上，不挂在当前这个组上。
   */
  const appealsPanel = isTeacher ? (
    <AppealsPanel
      courseId={id}
      onHandled={async (appeal: Appeal) => {
        // 采纳之后教师多半要顺手调整这位学生的区间：直接切到那个组的账本
        setPickedGroupId(appeal.group.id);
        await mutate().catch(() => null);
      }}
    />
  ) : null;

  if (groupsLoading || isLoading) {
    return (
      <PageShell title="贡献账本" breadcrumbs={crumbs}>
        <Skeleton className="h-64 w-full" />
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell title="贡献账本" breadcrumbs={crumbs}>
        <QueryError error={error} onRetry={() => void mutate()} title="贡献账本加载失败" />
      </PageShell>
    );
  }

  // 下面三条都是「请求没成功」：读不到数据时不能落到「还没有快照 / 还没有分组」的空态，
  // 否则 403 / 5xx 会被说成「数据不存在」。
  if (groupsError) {
    return (
      <PageShell title="贡献账本" breadcrumbs={crumbs}>
        <QueryError error={groupsError} onRetry={() => void mutateGroups()} title="小组列表加载失败" />
      </PageShell>
    );
  }

  if (meError) {
    return (
      <PageShell title="贡献账本" breadcrumbs={crumbs}>
        <QueryError
          error={meError}
          onRetry={() => void mutateMe()}
          title="无法确定你所在的小组"
          hint="读不到当前用户时，队长/队员没法定位自己的组与「只看自己的区间」。"
        />
      </PageShell>
    );
  }

  // 角色读不到时按「成员」处理（看不到重算与锁定按钮），但要让人知道可以重试
  const roleFallback = courseError ? (
    <QueryError
      error={courseError}
      onRetry={() => void mutateCourse()}
      title="课程角色读取失败"
      hint="角色未知时按成员处理：不显示重新计算与锁定。"
      compact
    />
  ) : null;

  if (!group || !ledgerData?.snapshotAt) {
    return (
      <PageShell
        title="贡献账本"
        breadcrumbs={crumbs}
        description="系统只输出区间与证据，最终评分与锁定权在教师。"
        actions={groupSwitcher}
      >
        {appealsPanel}
        {roleFallback}
        <Panel>
          <div className="space-y-3">
            <NoticeLine notice={notice} />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {group
                  ? '这个小组还没有贡献快照。成员撰写交付物并汇编后，点右侧按钮生成。'
                  : '本课程还没有分组。'}
              </p>
              {group && canCompute && (
                <Button size="sm" disabled={computing} onClick={() => void compute()}>
                  {computing ? '计算中…最长约 1 分钟' : '计算贡献'}
                </Button>
              )}
            </div>
          </div>
        </Panel>
      </PageShell>
    );
  }

  return (
    <PageShell
      title={`贡献账本 · ${group.name}`}
      breadcrumbs={crumbs}
      description={
        isTeacherSide
          ? '系统只输出区间与证据，最终评分与锁定权在你。'
          : '你所在的小组：只显示你自己的区间，证据可逐条下钻。'
      }
      actions={groupSwitcher}
    >
      {appealsPanel}
      {roleFallback}
      <Panel
        title={`成员区间（${visibleEntries.length} 人）`}
        hint={`快照于 ${new Date(ledgerData.snapshotAt).toLocaleString('zh-CN')} · 全页不出现单一分数`}
        actions={
          <>
            {canCompute && (
              <Button size="sm" disabled={computing} onClick={() => void compute()}>
                {computing ? '计算中…最长约 1 分钟' : '重新计算'}
              </Button>
            )}
            {isTeacher && (
              <Button size="sm" variant="outline" disabled={computing} onClick={() => setLockConfirm(true)}>
                <Lock className="mr-1 h-4 w-4" />
                批量锁定终审
              </Button>
            )}
          </>
        }
        bodyClassName="p-0"
      >
        {/* 计算 / 锁定的回执贴在列表上方，失败时不会被列表盖住 */}
        {notice && (
          <div className="border-b px-4 py-2.5">
            <NoticeLine notice={notice} />
          </div>
        )}
        {visibleEntries.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            这次快照没有可显示给你的成员区间。
          </p>
        ) : (
          <ul className="divide-y">
            {visibleEntries.map((e) => {
              const m = memberMap.get(e.userId);
              const compEntries = Object.entries(e.comp).sort((a, b) => b[1] - a[1]);
              return (
                <li key={e.userId} className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">
                      {m?.name ?? `#${e.userId}`}
                      {m?.studentNo ? ` · ${m.studentNo}` : ''}
                    </span>
                    <Badge variant="outline">
                      置信度 {CONFIDENCE_LABEL[e.confidence] ?? e.confidence}
                    </Badge>
                    {e.review?.isLocked && <Badge>已锁定</Badge>}
                    {e.review && !e.review.isLocked && <Badge variant="secondary">教师已调</Badge>}
                    {/* 我的申诉走到哪一步：此前提交之后账本上不留任何痕迹，学生不知道有没有人看 */}
                    {e.appeal && (
                      <Badge variant={isAppealPending(e.appeal.status) ? 'default' : 'secondary'}>
                        {APPEAL_STATUS_LABEL[e.appeal.status] ?? '已申诉'}
                      </Badge>
                    )}
                  </div>

                  {e.appeal?.resultNote && (
                    <p className="rounded bg-muted p-2 text-xs">
                      <span className="text-muted-foreground">教师对申诉的处理意见：</span>
                      {e.appeal.resultNote}
                    </p>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    {/* 区间可视化（无单一分数） */}
                    <div>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">系统区间</span>
                        <span className="tabular-nums font-medium">
                          {e.low.toFixed(1)}% – {e.high.toFixed(1)}%
                        </span>
                      </div>
                      <div className="relative mt-1 h-2 rounded bg-muted">
                        <div
                          className="h-2 rounded bg-brand/80"
                          style={{ marginLeft: `${e.low}%`, width: `${Math.max(e.high - e.low, 0.5)}%` }}
                        />
                        {/* 均分线：虚线立在条上；区间含不住它时也在，教师能看出差距有多大 */}
                        {fairShare !== null && (
                          <span
                            aria-hidden
                            className="absolute top-[-2px] h-3 w-px border-l border-dashed border-foreground/50"
                            style={{ left: `${Math.min(fairShare, 99.5)}%` }}
                          />
                        )}
                      </div>
                      {fairShare !== null && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          均分线 {fairShare.toFixed(1)}%（{entries.length} 人均摊）
                        </p>
                      )}
                      {e.review && (e.review.adjustedLow || e.review.adjustedHigh) && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          教师终审区间：
                          {e.review.adjustedLow ?? e.low.toFixed(1)}% – {e.review.adjustedHigh ?? e.high.toFixed(1)}%
                          {e.review.finalNote ? `（${e.review.finalNote}）` : ''}
                        </p>
                      )}
                    </div>

                    {/* 构成 */}
                    <div className="space-y-1">
                      {compEntries.map(([k, v]) => (
                        <div key={k} className="flex items-center gap-2 text-xs">
                          <span className="w-20 shrink-0 text-muted-foreground">{k}</span>
                          <div className="h-1.5 flex-1 rounded bg-muted">
                            <div className="h-1.5 rounded bg-primary/70" style={{ width: `${Math.min(v, 100)}%` }} />
                          </div>
                          <span className="w-12 shrink-0 tabular-nums text-right">{v.toFixed(1)}%</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {e.warning && (
                    <p className="rounded bg-warning/10 p-2 text-xs text-warning">
                      {e.warning}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setEvidenceSnapId(e.snapshotId)}>
                      查看证据
                    </Button>
                    {isTeacher && !e.review?.isLocked && (
                      <Button size="sm" variant="outline" onClick={() => setReviewing(e)}>
                        终审调整
                      </Button>
                    )}
                    {/* 一条账本只申诉一次：已提交的显示状态徽标（见上），不再给第二个入口 */}
                    {(myRole === 'captain' || myRole === 'member') && e.userId === myId && !e.appeal && (
                      <Button size="sm" variant="ghost" onClick={() => setAppealing(e)}>
                        <MessageSquarePlus className="mr-1 h-3.5 w-3.5" />
                        我要申诉
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {/* 证据下钻抽屉 */}
      {evidenceSnapId !== null && (
        <EvidenceDrawer snapshotId={evidenceSnapId} onClose={() => setEvidenceSnapId(null)} />
      )}

      {/* 教师终审 */}
      {reviewing && (
        <ReviewDialog
          entry={reviewing}
          onClose={() => setReviewing(null)}
          onDone={async () => {
            setReviewing(null);
            // 终审已成功落库：刷新失败不应被当成保存失败
            await mutate().catch(() => null);
          }}
        />
      )}

      {/* 学生申诉 */}
      {appealing && (
        <AppealDialog
          entry={appealing}
          onClose={() => setAppealing(null)}
          onDone={async () => {
            await mutate().catch(() => null);
          }}
        />
      )}

      {/* 重算会冲掉教师的终审调整（不论是否锁定）：先把后果说清 */}
      <ConfirmDialog
        open={recomputeConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setRecomputeConfirm(null);
        }}
        tone="danger"
        busy={computing}
        title="重新计算会冲掉教师的终审调整？"
        description={
          <>
            本组这一批贡献上有 {recomputeConfirm?.reviewed ?? 0} 条教师终审调整
            {recomputeConfirm && recomputeConfirm.locked > 0
              ? `（其中 ${recomputeConfirm.locked} 条已锁定）`
              : ''}
            。重新计算会生成新的快照，这些调整与锁定将不再显示在账本上，需要重新终审。
            此操作会记入审计流水。
          </>
        }
        confirmLabel="重新计算"
        onConfirm={() => {
          setRecomputeConfirm(null);
          void compute(true);
        }}
      />

      {/* 锁定后撤不回来：从原生 confirm 换成页面内的确认框，文案说清后果 */}
      <ConfirmDialog
        open={lockConfirm}
        onOpenChange={setLockConfirm}
        tone="danger"
        busy={computing}
        title="锁定本组终审结果？"
        description="锁定后不能再调整任何成员的贡献区间。要改只能「重新计算」并重新终审，而重新计算会冲掉这一批上的全部调整。此操作会记入审计流水。"
        confirmLabel="锁定"
        onConfirm={() => {
          setLockConfirm(false);
          void lockAll();
        }}
      />
    </PageShell>
  );
}

function EvidenceDrawer({ snapshotId, onClose }: { snapshotId: number; onClose: () => void }) {
  const { data, isLoading } = useSWR<{ items: any[] }>(
    `/api/contributions/${snapshotId}/evidence`,
    swrFetcher
  );
  const items = data?.items ?? [];
  // 一学期下来单个成员可累积上百条证据，抽屉内分页；标题里的总数仍是全量
  const evidencePage = usePagination<any>(items, 20);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>证据下钻（{items.length} 条）</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          每条结论都可下钻到段落原文 / 任务事件 / 互评原文（规格书 P-19）。
        </p>
        {isLoading && <Skeleton className="h-40" />}
        {!isLoading && items.length === 0 && (
          <p className="text-sm text-muted-foreground">该成员暂无证据条目。</p>
        )}
        <ul className="space-y-2">
          {evidencePage.pageItems.map((i: any) => (
            <li key={i.id} className="rounded border p-2 text-sm">
              <div className="flex items-center gap-2">
                <Badge variant="outline">
                  {i.source === 'artifact' ? '产出物' : i.source === 'peer' ? '同伴' : '过程'}
                </Badge>
                <span className="text-muted-foreground">{i.note}</span>
                <span className="ml-auto tabular-nums text-muted-foreground">{i.value} 字/次</span>
              </div>
              {i.segment && (
                <div className="mt-1 rounded bg-muted p-2 text-xs text-muted-foreground">
                  <p className="mb-1 font-medium text-foreground">
                    段落 #{i.segment.seq} · 作者 {i.authorName ?? `#${i.segment.authorId}`} · {i.segment.wordCount} 字
                  </p>
                  <p className="whitespace-pre-wrap">{i.segment.content}</p>
                </div>
              )}
              {i.task && (
                <p className="mt-1 text-xs text-muted-foreground">
                  任务 {i.task.code} {i.task.title}（{TASK_STATUS_LABEL[i.task.status] ?? i.task.status}）
                </p>
              )}
              {i.peerReview && (
                <div className="mt-1 rounded bg-muted p-2 text-xs text-muted-foreground">
                  <p className="mb-1 font-medium text-foreground">
                    互评原文 · 评价人 {i.reviewerName ?? `#${i.peerReview.reviewerId}`}
                  </p>
                  <p>
                    维度分：
                    {Object.entries(i.peerReview.scores ?? {})
                      .map(([k, v]) => `${k} ${v}`)
                      .join('、') || '（无）'}
                  </p>
                  {i.peerReview.comment && <p className="mt-1 whitespace-pre-wrap">{i.peerReview.comment}</p>}
                </div>
              )}
            </li>
          ))}
        </ul>
        <Pager {...evidencePage.pagerProps} unit="条" />
      </DialogContent>
    </Dialog>
  );
}

function ReviewDialog({
  entry,
  onClose,
  onDone
}: {
  entry: Entry;
  onClose: () => void;
  onDone: () => void;
}) {
  const [low, setLow] = useState(String(entry.low.toFixed(1)));
  const [high, setHigh] = useState(String(entry.high.toFixed(1)));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  /**
   * 终审偏离系统建议超过 20 个百分点时评语必填（H3）：
   * 大幅调整没有一句理由，学生申诉时账本上也只有两个数字。
   * 阈值是产品判断：±20pp 以内视为微调（四舍五入、边界顺一下），之外就要说依据。
   */
  const REVIEW_DEVIATION_THRESHOLD = 20;
  const lowNum = Number(low);
  const highNum = Number(high);
  const deviation =
    Number.isFinite(lowNum) && Number.isFinite(highNum)
      ? Math.max(
          Math.abs(lowNum - entry.low),
          Math.abs(highNum - entry.high)
        )
      : 0;
  const noteRequired = deviation > REVIEW_DEVIATION_THRESHOLD;

  async function save() {
    if (saving) return;
    const lowNum = Number(low);
    const highNum = Number(high);
    // 先做本地校验：区间倒挂或越界就地提示，不发请求，也不关弹窗
    if (!Number.isFinite(lowNum) || !Number.isFinite(highNum)) {
      setError('请输入 0–100 之间的数字');
      return;
    }
    if (lowNum < 0 || highNum > 100) {
      setError('下限和上限都必须在 0–100 之间');
      return;
    }
    if (lowNum > highNum) {
      setError('下限不能大于上限');
      return;
    }
    if (noteRequired && !note.trim()) {
      setError('终审区间偏离系统建议超过 20 个百分点，请填写调整依据（学生与你都能看到）');
      return;
    }
    setSaving(true);
    setError('');
    try {
      // 服务端拒绝时保持弹窗打开并显示原因，避免「假成功」（表格还停在旧值）
      await apiSend(`/api/contributions/${entry.snapshotId}/review`, {
        method: 'POST',
        body: {
          adjustedLow: lowNum,
          adjustedHigh: highNum,
          finalNote: note || undefined
        }
      });
      await onDone();
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>终审调整（#{entry.userId}）</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            系统建议区间 {entry.low.toFixed(1)}% – {entry.high.toFixed(1)}%。系统只给依据，最终值由你确定。
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="review-low">下限 %</Label>
              <Input
                id="review-low"
                type="number"
                min={0}
                max={100}
                step={0.1}
                value={low}
                onChange={(e) => {
                  setLow(e.target.value);
                  setError('');
                }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="review-high">上限 %</Label>
              <Input
                id="review-high"
                type="number"
                min={0}
                max={100}
                step={0.1}
                value={high}
                onChange={(e) => {
                  setHigh(e.target.value);
                  setError('');
                }}
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="space-y-1">
            <Label htmlFor="review-note">
              评语
              {noteRequired && <span className="text-destructive">（必填）</span>}
            </Label>
            <Textarea
              id="review-note"
              rows={3}
              value={note}
              aria-required={noteRequired}
              placeholder={noteRequired ? '调整依据（偏离系统建议超过 20 个百分点，学生与你都能看到）' : '调整依据（可选）'}
              onChange={(e) => {
                setNote(e.target.value);
                setError('');
              }}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button disabled={saving} onClick={save}>{saving ? '保存中…' : '保存终审'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AppealDialog({
  entry,
  onClose,
  onDone
}: {
  entry: Entry;
  onClose: () => void;
  /** 提交成功后刷新账本：行上要出现申诉徽标，「我要申诉」的入口要收起 */
  onDone: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [evidenceText, setEvidenceText] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit() {
    if (saving) return;
    setSaving(true);
    try {
      await apiSend(`/api/contributions/${entry.snapshotId}/appeal`, {
        method: 'POST',
        body: { reason, evidenceText: evidenceText || undefined }
      });
      // 账本刷新失败不应让提交看起来失败
      await onDone().catch(() => null);
      setMsg({
        ok: true,
        text: '申诉已提交，教师已收到通知；处理后你会收到结果，这里也会显示处理意见。'
      });
    } catch (err) {
      // 失败时把服务端原因直接显示出来，并保持输入内容，让用户能改后重提
      setMsg({ ok: false, text: describeApiError(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>对贡献区间提出申诉</DialogTitle>
        </DialogHeader>
        {msg ? (
          <NoticeLine notice={msg} />
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>申诉理由</Label>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>补充证据</Label>
              <Textarea rows={3} value={evidenceText} onChange={(e) => setEvidenceText(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>取消</Button>
              <Button disabled={saving || !reason.trim()} onClick={submit}>
                {saving ? '提交中…' : '提交申诉'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
