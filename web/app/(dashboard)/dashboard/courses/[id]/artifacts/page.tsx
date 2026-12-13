'use client';

import useSWR from 'swr';
import { use, useMemo, useRef, useState } from 'react';
import { AlignLeft, FilePlus2, FileText, Save, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { Callout, PageShell, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { Pager, usePagination } from '@/components/ui/pager';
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
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog';
import { QueryError } from '@/components/query-state';
import { ConfirmDialog } from '@/components/confirm-dialog';
// 取数与写操作统一走 lib/api/client：非 2xx 抛 ApiError（带分类文案），响应不是 JSON 也不会在解析处炸掉。
// 原先这里自带一份 fetcher 与四段几乎相同的 fetch + res.json()。
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import { useUnsavedGuard } from '@/lib/use-unsaved-guard';

const KIND_LABEL: Record<string, string> = {
  heading: '标题',
  paragraph: '段落',
  figure: '图表',
  table: '表格',
  code: '代码',
  formula: '公式'
};

/** 交付物状态文案：列表里原来直接印英文 draft/submitted，与全站中文不一致 */
const ARTIFACT_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  review: '待修改',
  submitted: '已提交',
  approved: '已通过',
  rejected: '已退回'
};

type Segment = { seq: number; kind: string; content: string };

type Group = {
  id: number;
  name: string;
  members?: { userId: number; name: string | null }[];
};

type Artifact = { id: number; title: string; status: string; isFinalDeliverable?: boolean };

/**
 * 页内提示：成功 / 失败分两种 tone。
 * 审计 #49：原来失败也走 `text-green-700`，红色警报被渲染成绿色成功。
 */
type Notice = { tone: 'ok' | 'error'; text: string };

/**
 * 交付物编辑器（规格书 M-05）：分段在线撰写，保存时服务端 diff 记录归属。
 *
 * 几处与实现核对过的口径（页面文案按实际行为写）：
 *   - 「提交终稿」只把状态标成「已提交」（lib/services/artifacts.ts submitFinal）。提交后仍然可以
 *     继续修改与保存，贡献归属按最新版本计算——页面原先写的「提交后归属冻结」并没有实现。
 *   - 「提交终稿」「汇编终稿」两个接口只放开给教师 / 助教 / 队长，普通成员看得到也点不动。
 *   - 保存要求至少一个段落（versions 接口 .min(1)）。
 */
export default function ArtifactsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  const {
    data: groupsData,
    error: groupsError,
    isLoading: groupsLoading,
    mutate: mutateGroups
  } = useSWR<{ groups: Group[] }>(`/api/courses/${id}/groups`, swrFetcher);
  // 当前用户取 /api/user：它在 app/layout.tsx 里已由服务端预取进 SWR fallback，
  // 首帧就有 id，不会像现取的接口那样先按「查不到所在组」渲染出组选择器再跳回来。
  const { data: me, error: meError, mutate: mutateMe } = useSWR<{ id: number } | null>(
    '/api/user',
    swrFetcher
  );
  // 课程角色：区分「教师/助教可切换小组」与「学生只能停在自己的组」
  const { data: courseData, error: courseError, mutate: mutateCourse } = useSWR<{
    myRole?: string;
  }>(`/api/courses/${id}`, swrFetcher);
  const myRole = courseData?.myRole ?? '';
  const isTeacherSide = myRole === 'teacher' || myRole === 'assistant';
  // 提交终稿 / 汇编终稿的接口口径：教师、助教、队长
  const canSubmit = isTeacherSide || myRole === 'captain';

  const allGroups = groupsData?.groups ?? [];
  const myUserId = me?.id ?? null;

  const [pickedGroupId, setPickedGroupId] = useState<number | null>(null);

  /**
   * 审计 #17：原来固定 `groups[0]`（listGroups 按小组 id 升序 = 建组顺序），
   * 非最小组的成员看到的是别人的组：列表因 403 变空，新建的交付物还会落到别人组里。
   * 现在按成员身份定位自己的组；教师/助教才给切换入口，默认第一组。
   */
  const myGroup = allGroups.find(
    (g) => myUserId !== null && (g.members ?? []).some((m) => m.userId === myUserId)
  );
  const pickedGroup = allGroups.find((g) => g.id === pickedGroupId);
  const group = myGroup ?? (isTeacherSide ? (pickedGroup ?? allGroups[0]) : undefined);

  const {
    data: artifactsData,
    error,
    isLoading,
    mutate
  } = useSWR<{ artifacts: Artifact[] }>(
    group ? `/api/groups/${group.id}/artifacts` : null,
    swrFetcher
  );

  const [openId, setOpenId] = useState<number | null>(null);
  const {
    data: detail,
    error: detailError,
    mutate: mutateDetail
  } = useSWR<{ segments: Segment[]; authorStats?: any; status?: string }>(
    openId ? `/api/artifacts/${openId}` : null,
    swrFetcher
  );

  /**
   * 本地编辑：null = 与已保存的版本一致（没有未保存的修改）。
   * 只要动过就是非 null，保存成功或换一个交付物时回到 null。
   */
  const [segments, setSegments] = useState<Segment[] | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitConfirm, setSubmitConfirm] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const compilingRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<Notice | null>(null);
  const [newTitle, setNewTitle] = useState('');
  // 新建失败要留在弹窗里显示：弹窗盖住了页面内的提示条
  const [createError, setCreateError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  // 交付物左栏一学期会累积到几十个，10 个一页；放在条件 return 之前以固定 hook 顺序
  const artifacts = artifactsData?.artifacts ?? [];
  const artifactPager = usePagination(artifacts, 10);

  const authorStats = detail?.authorStats;
  const totalWords = authorStats?.totalWords ?? 0;

  // byAuthor 过 JSON 后是普通对象（服务端已把 Map 转成 Record），两种形态都兼容
  const authorRows = useMemo(() => {
    const raw = authorStats?.byAuthor as
      | Map<number, number>
      | Record<string, number>
      | undefined;
    if (!raw) return [] as [number, number][];
    if (raw instanceof Map) return [...raw.entries()].sort((a, b) => b[1] - a[1]);
    return Object.entries(raw)
      .map(([k, v]) => [Number(k), Number(v)] as [number, number])
      .sort((a, b) => b[1] - a[1]);
  }, [authorStats]);

  const memberName = useMemo(() => {
    const m = new Map<number, string | null>();
    for (const g of allGroups) {
      for (const e of g.members ?? []) m.set(e.userId, e.name);
    }
    return m;
  }, [allGroups]);

  // 打开编辑器时用当前版本段落初始化
  const currentSegments = useMemo(() => {
    if (segments) return segments;
    if (detail?.segments) {
      return detail.segments.map((s: any) => ({ seq: s.seq, kind: s.kind, content: s.content }));
    }
    return [];
  }, [segments, detail]);

  const dirty = openId !== null && segments !== null;
  /**
   * 段落还没读到之前不能编辑：此时「添加段」会把一个空列表变成唯一的内容，
   * 一保存就把已有段落全部覆盖掉；详情读取失败时同理。所以编辑动作一律等详情到位。
   */
  const editorReady = openId !== null && detail !== undefined && !detailError;
  const editing = saving || submitting;

  // 离开保护：换交付物、换小组、点站内链接、关标签页
  const guard = useUnsavedGuard(dirty, { what: '这个交付物' });

  function openArtifact(artifactId: number) {
    setOpenId(artifactId);
    setSegments(null);
    setMsg(null);
  }

  function updateSegment(seq: number, patch: Partial<Segment>) {
    setSegments(
      currentSegments.map((s: Segment) => (s.seq === seq ? { ...s, ...patch } : s))
    );
  }

  function addSegment() {
    const maxSeq = currentSegments.reduce((m: number, s: Segment) => Math.max(m, s.seq), -1);
    setSegments([...currentSegments, { seq: maxSeq + 1, kind: 'paragraph', content: '' }]);
  }

  function removeSegment(seq: number) {
    setSegments(currentSegments.filter((s: Segment) => s.seq !== seq));
  }

  /** 保存当前段落为一个新版本。返回是否成功：调用方（提交终稿）据此决定要不要继续。 */
  async function save(): Promise<boolean> {
    if (!openId || savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setMsg(null);
    try {
      const body = await apiSend<{ versionNo: number; diffSummary: string }>(
        `/api/artifacts/${openId}/versions`,
        { body: { segments: currentSegments } }
      );
      setMsg({ tone: 'ok', text: `已保存 v${body.versionNo}：${body.diffSummary}` });
      setSegments(null);
      // 详情缓存也要刷：只刷列表的话编辑器会退回上一版正文
      await Promise.all([mutate(), mutateDetail()]);
      return true;
    } catch (err) {
      // 修改保留在编辑器里，状态仍是「有未保存的修改」
      setMsg({ tone: 'error', text: `保存失败：${describeApiError(err)}` });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function createArtifact() {
    const title = newTitle.trim();
    if (!group || !title) return;
    setCreating(true);
    setCreateError('');
    try {
      await apiSend(`/api/groups/${group.id}/artifacts`, { body: { title } });
      setNewTitle('');
      setCreateOpen(false);
      setMsg({ tone: 'ok', text: `已创建「${title}」，从左栏打开即可开始撰写。` });
      await mutate();
    } catch (err) {
      // 审计 #50：原来只有 if (res.ok)，失败连一句提示都没有
      setCreateError(describeApiError(err));
    } finally {
      // 成败都要复位，否则按钮会一直卡在「创建中…」
      setCreating(false);
    }
  }

  /**
   * 提交终稿（确认框之后才走这里）。有未保存的修改时先保存成一个版本，
   * 否则提交的是上一版内容；保存失败就停在那里，不提交。
   */
  async function submitFinal() {
    if (!openId) return;
    setSubmitting(true);
    try {
      if (segments !== null) {
        const saved = await save();
        if (!saved) return;
      }
      setMsg(null);
      await apiSend(`/api/artifacts/${openId}/submit`, { method: 'POST' });
      // 如实表述：提交只是改状态，之后仍可修改，归属按最新版本计算
      setMsg({
        tone: 'ok',
        text: '已标记为「已提交」。提交后仍可继续修改与保存，贡献归属按最新版本计算。'
      });
      await Promise.all([mutate(), mutateDetail()]);
    } catch (err) {
      setMsg({ tone: 'error', text: `提交失败：${describeApiError(err)}` });
    } finally {
      setSubmitting(false);
    }
  }

  async function compile() {
    if (!group || compilingRef.current) return;
    compilingRef.current = true;
    setCompiling(true);
    setMsg(null);
    try {
      await apiSend(`/api/groups/${group.id}/compile`, { method: 'POST' });
      setMsg({ tone: 'ok', text: '已汇编：组内各交付物的最新版本合成了小组终稿，在左栏可以打开。' });
      await mutate();
    } catch (err) {
      setMsg({ tone: 'error', text: `汇编失败：${describeApiError(err)}` });
    } finally {
      compilingRef.current = false;
      setCompiling(false);
    }
  }

  const crumbs = [
    { label: '课程工作台', href: '/dashboard' },
    { label: '课程', href: `/dashboard/courses/${id}` },
    { label: '交付物与溯源' }
  ];

  // 教师/助教没有「自己的组」，给出组切换；学生锁定本组，不提供跨组入口
  const groupSwitcher =
    isTeacherSide && allGroups.length > 1 ? (
      <Select
        value={group ? String(group.id) : undefined}
        onValueChange={(v) => {
          const switchTo = () => {
            setPickedGroupId(Number(v));
            // 换组后旧的交付物与编辑器内容都不再适用
            setOpenId(null);
            setSegments(null);
            setMsg(null);
          };
          guard.confirmLeave(switchTo);
        }}
      >
        <SelectTrigger className="h-8 w-40 text-xs" aria-label="查看的小组">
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

  // 自己的组还没确定之前先别下结论，否则会闪一下教师才有的组选择器。
  // /api/user 的 fallback 是服务端预取的 Promise，解析出来之前 me 还不是对象。
  const meLoading = !(me && typeof me.id === 'number') && !meError;
  // 角色没回来之前不能判定「能否切组」，否则学生会闪一下组选择器
  const roleLoading = !courseData && !courseError;

  if (groupsLoading || isLoading || meLoading || roleLoading) {
    return (
      <PageShell title="交付物与溯源" breadcrumbs={crumbs} width="wide">
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </PageShell>
    );
  }

  // 下面三条都是「请求没成功」，不能落到「还没有分组 / 你还没有被分到小组」——那是在替服务端编原因
  if (groupsError) {
    return (
      <PageShell title="交付物与溯源" breadcrumbs={crumbs} width="wide">
        <QueryError error={groupsError} onRetry={() => void mutateGroups()} title="小组列表加载失败" />
      </PageShell>
    );
  }

  if (meError) {
    return (
      <PageShell title="交付物与溯源" breadcrumbs={crumbs} width="wide">
        <QueryError
          error={meError}
          onRetry={() => void mutateMe()}
          title="无法确定你所在的小组"
          hint="读不到当前用户，所以不知道该显示哪个组的交付物。"
        />
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell title="交付物与溯源" breadcrumbs={crumbs} width="wide">
        <QueryError error={error} onRetry={() => void mutate()} title="交付物加载失败" />
        {guard.dialog}
      </PageShell>
    );
  }

  // 没有分组时下面会取 group.name，也免得「新建交付物」变成点不动的静默按钮
  if (!group) {
    return (
      <PageShell title="交付物与溯源" breadcrumbs={crumbs} width="wide">
        {isTeacherSide ? (
          <Callout tone="warn">本课程还没有分组，需要先完成分组才能撰写交付物。</Callout>
        ) : (
          // 学生不在任何小组：绝不回落到别组的交付物（审计 #17）
          <Callout tone="warn">你还没有被分到小组，请联系教师。</Callout>
        )}
      </PageShell>
    );
  }

  const openTitle = artifacts.find((a) => a.id === openId)?.title ?? '';

  return (
    <PageShell
      title="交付物与溯源"
      breadcrumbs={crumbs}
      description="分段撰写，保存时服务端按 diff 记录每段归属。「提交终稿」只是把状态标为已提交，之后仍可继续修改。"
      width="wide"
      actions={
        <>
          {groupSwitcher}
          {canSubmit && (
            <Button variant="outline" size="sm" disabled={compiling} onClick={() => void compile()}>
              {compiling ? '汇编中…' : '汇编终稿'}
            </Button>
          )}
          <NewArtifactButton
            open={createOpen}
            onOpenChange={(v) => {
              setCreateOpen(v);
              if (!v) setCreateError('');
            }}
            onCreate={() => void createArtifact()}
            title={newTitle}
            setTitle={(v) => {
              setNewTitle(v);
              setCreateError('');
            }}
            creating={creating}
            error={createError}
          />
        </>
      }
    >
      {/* 提示条放在页级：新建/汇编时编辑器可能还没打开，塞进编辑器里就等于没提示 */}
      {msg && (
        <p
          role={msg.tone === 'ok' ? 'status' : 'alert'}
          className={`mb-3 text-sm ${
            // 深色模式下 rose-700 / green-700 对比度只有 3~4:1（AA 小字要 4.5:1），必须给暗色变体
            msg.tone === 'ok' ? 'text-success' : 'text-danger'
          }`}
        >
          {msg.text}
        </p>
      )}
      {/* 角色读不到时按学生处理（保守），但要让人知道可以重试 */}
      {courseError && (
        <div className="mb-3">
          <QueryError
            error={courseError}
            onRetry={() => void mutateCourse()}
            title="课程角色读取失败"
            hint="角色未知时按学生处理：不显示组切换与「提交终稿」。"
            compact
          />
        </div>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[260px_1fr]">
        {/* 交付物列表 */}
        <Panel
          title="交付物"
          hint={`正在查看：${group.name}${artifacts.length > 0 ? ` · 共 ${artifacts.length} 个` : ''}`}
          bodyClassName="p-0"
        >
          {artifacts.length === 0 ? (
            <EmptyState
              className="mx-4 my-4"
              icon={FileText}
              title="还没有交付物"
              hint="用右上角「新建交付物」开始撰写。"
            />
          ) : (
            <ul className="divide-y">
              {artifactPager.pageItems.map((a: Artifact) => (
                <li key={a.id}>
                  <button
                    type="button"
                    aria-pressed={openId === a.id}
                    onClick={() => guard.confirmLeave(() => openArtifact(a.id))}
                    className={`flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 ${
                      openId === a.id ? 'bg-muted/60 font-medium' : ''
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{a.title}</span>
                    {a.isFinalDeliverable && <Badge variant="default">终稿</Badge>}
                    <Badge variant="outline">{ARTIFACT_STATUS_LABEL[a.status] ?? a.status}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Pager {...artifactPager.pagerProps} unit="个" className="flex-col items-stretch gap-1 px-3 pb-3" />
        </Panel>

        {/* 编辑器 */}
        <Panel
          title={
            openId
              ? `编辑器 · 第 ${currentSegments.length} 段${dirty ? ' · 有未保存的修改' : ''}`
              : '编辑器'
          }
          hint={openId ? (dirty ? '修改还没保存，离开前记得「保存版本」' : '保存时按段落 diff 记录归属') : undefined}
          actions={
            openId && editorReady ? (
              <>
                <Button size="sm" variant="ghost" disabled={editing} onClick={addSegment}>
                  <FilePlus2 className="mr-1 h-4 w-4" />
                  添加段
                </Button>
                <Button size="sm" disabled={editing || !dirty} onClick={() => void save()}>
                  <Save className="mr-1 h-4 w-4" />
                  {saving ? '保存中…' : '保存版本'}
                </Button>
                {canSubmit && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={editing}
                    onClick={() => setSubmitConfirm(true)}
                  >
                    <Send className="mr-1 h-4 w-4" />
                    {submitting ? '提交中…' : '提交终稿'}
                  </Button>
                )}
              </>
            ) : null
          }
        >
          {!openId ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              从左栏选一个交付物开始编辑，或先新建一个。
              {!canSubmit && ' 写完后请队长或老师「提交终稿」。'}
            </p>
          ) : !editorReady ? (
            detailError ? (
              <div className="space-y-2 py-6">
                <QueryError
                  error={detailError}
                  onRetry={() => void mutateDetail()}
                  title="段落加载失败"
                  hint="读不到已有段落，所以暂时不能编辑——此时保存会把已有内容覆盖掉。"
                  compact
                />
                {/* 关闭编辑器：在详情读不到的情况下不让任何写操作发生 */}
                <div>
                  <Button size="sm" variant="ghost" onClick={() => setOpenId(null)}>
                    先关掉这个交付物
                  </Button>
                </div>
              </div>
            ) : (
              <Skeleton className="h-40 w-full" />
            )
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{openTitle}</p>
              {totalWords > 0 && (
                <div className="rounded bg-muted/50 p-2 text-xs text-muted-foreground">
                  当前版本共 {totalWords} 字；各成员主责占比：
                  {authorRows.map(([uid, n]) => (
                    <span key={uid} className="ml-2">
                      {memberName.get(uid) ?? `成员 #${uid}`}{' '}
                      <span className="tabular-nums">{((n / totalWords) * 100).toFixed(0)}%</span>
                    </span>
                  ))}
                </div>
              )}
              {currentSegments.length === 0 && (
                <EmptyState compact icon={AlignLeft} title="这个交付物还没有段落，点「添加段」开始写。" />
              )}
              {currentSegments.map((s: Segment, i: number) => (
                <div key={s.seq} className="rounded border p-2">
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">#{i + 1}</span>
                    <Select
                      value={s.kind}
                      onValueChange={(v) => updateSegment(s.seq, { kind: v })}
                      disabled={editing}
                    >
                      <SelectTrigger className="h-7 w-24 text-xs" aria-label={`第 ${i + 1} 段的类型`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(KIND_LABEL).map(([k, label]) => (
                          <SelectItem key={k} value={k}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto h-7 text-destructive"
                      aria-label={`删除第 ${i + 1} 段`}
                      disabled={editing}
                      onClick={() => removeSegment(s.seq)}
                    >
                      删除
                    </Button>
                  </div>
                  <Textarea
                    rows={3}
                    aria-label={`第 ${i + 1} 段内容`}
                    disabled={editing}
                    value={s.content}
                    onChange={(e) => updateSegment(s.seq, { content: e.target.value })}
                  />
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* 提交会改状态且页面上撤不回；有未保存修改时先说清「会先保存」 */}
      <ConfirmDialog
        open={submitConfirm}
        onOpenChange={setSubmitConfirm}
        title={`提交「${openTitle}」为终稿？`}
        description={
          <>
            这份交付物的状态会变成「已提交」。提交后仍然可以继续修改和保存，贡献归属按最新版本计算；
            状态在页面上无法撤回。
            {dirty && '你有未保存的修改，提交前会先保存为一个新版本。'}
          </>
        }
        confirmLabel="提交终稿"
        busy={submitting}
        onConfirm={() => {
          setSubmitConfirm(false);
          void submitFinal();
        }}
      />
      {guard.dialog}
    </PageShell>
  );
}

function NewArtifactButton({
  open,
  onOpenChange,
  onCreate,
  title,
  setTitle,
  creating,
  error
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreate: () => void;
  title: string;
  setTitle: (v: string) => void;
  creating: boolean;
  error: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm">
          <FilePlus2 className="mr-1 h-4 w-4" />
          新建交付物
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>新建交付物</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <input
            className="w-full rounded border px-2 py-1.5 text-sm"
            aria-label="交付物标题"
            placeholder="标题，如：调研报告 / 数据分析脚本"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end">
            <Button size="sm" disabled={!title.trim() || creating} onClick={onCreate}>
              {creating ? '创建中…' : '创建'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
