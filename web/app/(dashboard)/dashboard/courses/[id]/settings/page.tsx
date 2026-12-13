'use client';

import { TeacherGate } from '@/components/course-role-gate';
import useSWR from 'swr';
import { use, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { PageShell } from '@/components/page-shell';
import { QueryError } from '@/components/query-state';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import { COURSE_STATUS_LABEL } from '@/lib/labels';

type Settings = {
  groupCount: number;
  minGroupSize: number;
  maxGroupSize: number;
  /** 不允许时求解器按硬约束 H4 处理：同一组只能有一个行政班 */
  allowCrossClass?: boolean;
  wSkillCover: string;
  wWeakTie: string;
  wBalance: string;
  wHistoryAvoid: string;
  wArtifact: string;
  wProcess: string;
  wPeer: string;
  fairShareThreshold: string;
  delayTriggerDays: number;
  idleTriggerDays: number;
};

/**
 * 分组策略与权重。
 *
 * 原来一个设置表单拆成 4 张卡片 + 页面底部保存按钮（长屏要滚到底才知道有没有保存）。
 * 现在：一块面板、按「规模 / 目标权重 / 证据权重 / 阈值」分区，保存条吸底并显示未保存状态。
 */
function CourseSettingsBody({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, isLoading, mutate } = useSWR<{
    settings: Settings;
    myRole?: string;
  }>(`/api/courses/${id}/settings`, swrFetcher);

  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const saved = data?.settings ?? null;
  const current = form ?? saved;

  function patch(p: Partial<Settings>) {
    if (!current) return;
    // 一有改动，上一次的「已保存 / 保存失败」就不再代表当前状态
    setMessage('');
    setForm({ ...current, ...p });
  }

  const evidenceSum = current
    ? Number(current.wArtifact) + Number(current.wProcess) + Number(current.wPeer)
    : 0;
  const evidenceOk = Math.abs(evidenceSum - 1) <= 0.011;
  const sizeOk = current ? current.minGroupSize <= current.maxGroupSize : true;
  const dirty = form !== null && saved !== null && serialize(form) !== serialize(saved);
  const blocked = !evidenceOk || !sizeOk;

  async function save() {
    if (!current) return;
    setSaving(true);
    setMessage('');
    try {
      const body = await apiSend<{ settings?: Settings }>(`/api/courses/${id}/settings`, {
        method: 'PATCH',
        body: {
          groupCount: current.groupCount,
          minGroupSize: current.minGroupSize,
          maxGroupSize: current.maxGroupSize,
          allowCrossClass: current.allowCrossClass === true,
          wSkillCover: Number(current.wSkillCover),
          wWeakTie: Number(current.wWeakTie),
          wBalance: Number(current.wBalance),
          wHistoryAvoid: Number(current.wHistoryAvoid),
          wArtifact: Number(current.wArtifact),
          wProcess: Number(current.wProcess),
          wPeer: Number(current.wPeer),
          fairShareThreshold: Number(current.fairShareThreshold),
          delayTriggerDays: current.delayTriggerDays,
          idleTriggerDays: current.idleTriggerDays
        }
      });
      if (!body?.settings) {
        throw new Error('保存失败：服务端没有返回保存后的设置');
      }
      // 接口返回的就是落库后的整行，直接回填缓存。
      // 这里原来只调 router.refresh()：它不会让 SWR 重新取数，setForm(null) 之后
      // 表单会回到缓存里保存前的旧值，状态条却写着「已保存」。
      await mutate({ settings: body.settings, myRole: data?.myRole }, { revalidate: false });
      setMessage('已保存');
      setForm(null);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  if (isLoading) {
    return (
      <PageShell title="分组策略与权重" description="正在加载课程设置…">
        <Skeleton className="h-96" />
      </PageShell>
    );
  }

  // 读失败要说清是 403 还是 5xx，并给重试入口；原来的空 <span /> 等于白屏。
  if (error) {
    return (
      <PageShell
        title="分组策略与权重"
        description="这些参数直接进入分组求解的目标函数，改完下一次求解生效。"
      >
        <QueryError
          error={error}
          onRetry={() => void mutate()}
          title="分组策略加载失败"
          hint="可能没有这门课的管理权限。"
        />
      </PageShell>
    );
  }

  if (!current) {
    return (
      <PageShell title="分组策略与权重" description="设置加载失败，可能没有这门课的管理权限。">
        <span />
      </PageShell>
    );
  }

  return (
    <PageShell
      breadcrumbs={[
        { label: '课程工作台', href: '/dashboard' },
        { label: '课程', href: `/dashboard/courses/${id}` },
        { label: '分组策略' }
      ]}
      title="分组策略与权重"
      description="这些参数直接进入分组求解的目标函数，改完下一次求解生效。"
    >
      <CourseInfoSection courseId={id} />

      <div className="mt-4 rounded-lg border">
        <Section title="分组规模" hint="硬约束：每组人数必须落在区间内。">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="建议组数" htmlFor="settings-group-count">
              <Input
                id="settings-group-count"
                type="number"
                min={1}
                max={50}
                value={current.groupCount}
                onChange={(e) => patch({ groupCount: Number(e.target.value) })}
              />
            </Field>
            <Field label="每组最少" htmlFor="settings-min-size">
              <Input
                id="settings-min-size"
                type="number"
                min={1}
                max={8}
                value={current.minGroupSize}
                onChange={(e) => patch({ minGroupSize: Number(e.target.value) })}
              />
            </Field>
            <Field label="每组最多" htmlFor="settings-max-size">
              <Input
                id="settings-max-size"
                type="number"
                min={1}
                max={8}
                value={current.maxGroupSize}
                onChange={(e) => patch({ maxGroupSize: Number(e.target.value) })}
              />
            </Field>
          </div>
          {!sizeOk && (
            <p className="text-xs text-destructive">最少人数不能大于最多人数。</p>
          )}
          {/* 实时可行性预览（H3）：这三个数是求解器的硬约束，能不能行当场算给教师看，
              不用保存后跑一次求解才发现「人数装不下 / 组数对不上」。 */}
          <GroupCountPreview
            groupCount={current.groupCount}
            minGroupSize={current.minGroupSize}
            maxGroupSize={current.maxGroupSize}
            courseId={id}
          />
        </Section>

        <Section
          title="分组范围"
          hint="决定哪些学生可以被分到同一组；改完后下一次求解生效，已成立的组不变。"
        >
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={current.allowCrossClass === true}
              onChange={(e) => patch({ allowCrossClass: e.target.checked })}
            />
            <span>
              允许跨班分组
              <span className="block text-xs text-muted-foreground">
                不勾选时，同一组里只会有一个行政班的学生。
              </span>
            </span>
          </label>
        </Section>

        <Section title="目标函数权重" hint="四项之和不必为 1，求解时按相对大小加权（取值 0–2）。">
          <SliderRow
            label="技能覆盖度"
            value={Number(current.wSkillCover)}
            onChange={(v) => patch({ wSkillCover: String(v) })}
            max={2}
          />
          <SliderRow
            label="弱连接引入度"
            value={Number(current.wWeakTie)}
            onChange={(v) => patch({ wWeakTie: String(v) })}
            max={2}
          />
          <SliderRow
            label="组间均衡度"
            value={Number(current.wBalance)}
            onChange={(v) => patch({ wBalance: String(v) })}
            max={2}
          />
          <SliderRow
            label="历史搭档规避"
            value={Number(current.wHistoryAvoid)}
            onChange={(v) => patch({ wHistoryAvoid: String(v) })}
            max={2}
          />
        </Section>

        <Section title="三类证据权重" hint="贡献归因里三段证据的占比，合计必须为 1.00。">
          <SliderRow
            label="产出物证据"
            value={Number(current.wArtifact)}
            onChange={(v) => patch({ wArtifact: String(v) })}
            max={1}
          />
          <SliderRow
            label="过程证据"
            value={Number(current.wProcess)}
            onChange={(v) => patch({ wProcess: String(v) })}
            max={1}
          />
          <SliderRow
            label="同伴证据"
            value={Number(current.wPeer)}
            onChange={(v) => patch({ wPeer: String(v) })}
            max={1}
          />
          <p
            className={
              evidenceOk ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'
            }
          >
            当前合计 {evidenceSum.toFixed(2)}
            {evidenceOk ? '' : '，必须调整为 1.00 才能保存'}
          </p>
        </Section>

        <Section title="预警阈值" hint="调度与健康度判定用到的触发条件。">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="关键路径延误（天）">
              <Input
                type="number"
                min={0}
                max={30}
                value={current.delayTriggerDays}
                onChange={(e) => patch({ delayTriggerDays: Number(e.target.value) })}
              />
            </Field>
            <Field label="成员失联（天）">
              <Input
                type="number"
                min={1}
                max={30}
                value={current.idleTriggerDays}
                onChange={(e) => patch({ idleTriggerDays: Number(e.target.value) })}
              />
            </Field>
            <Field label="搭便车提示阈值">
              <Input
                type="number"
                min={0}
                max={1}
                step={0.01}
                value={Number(current.fairShareThreshold)}
                onChange={(e) => patch({ fairShareThreshold: String(e.target.value) })}
              />
            </Field>
          </div>
        </Section>
      </div>

      <div className="sticky bottom-4 z-10 mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-background/95 px-4 py-2.5 shadow-sm backdrop-blur">
        <span
          className={
            message && message !== '已保存' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
          }
        >
          {message || (dirty ? '有未保存的更改' : '已与保存值一致')}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {/* 页面上方还有一张「课程基本信息」表单：保存与重置都要说明管的是哪一张 */}
          <Button variant="ghost" disabled={!dirty || saving} onClick={() => { setForm(null); setMessage(''); }}>
            重置分组策略
          </Button>
          <Button disabled={saving || blocked || !dirty} onClick={save}>
            {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
            保存分组策略
          </Button>
        </div>
      </div>
    </PageShell>
  );
}

/** 已保存值与表单值的归一化比较（数字统一三位小数，避免 0.5 vs "0.5" 误判）。 */
function serialize(value: Settings): string {
  const keys: (keyof Settings)[] = [
    'groupCount',
    'minGroupSize',
    'maxGroupSize',
    'delayTriggerDays',
    'idleTriggerDays'
  ];
  const numeric = keys.map((key) => Number(value[key]).toFixed(3)).join('|');
  const weights = [
    value.wSkillCover,
    value.wWeakTie,
    value.wBalance,
    value.wHistoryAvoid,
    value.wArtifact,
    value.wProcess,
    value.wPeer,
    value.fairShareThreshold
  ]
    .map((item) => Number(item).toFixed(3))
    .join('|');
  return `${numeric}#${weights}#${value.allowCrossClass ? 1 : 0}`;
}

type CourseInfo = {
  id: number;
  name: string;
  code: string | null;
  term: string | null;
  description: string | null;
  status: string;
};

/**
 * 课程基本信息与状态。
 *
 * 改名、改学期、归档、恢复的 PATCH 接口一直都在，但界面上没有入口：
 * 课程概览页写着「需要继续上课就先把课程改回进行中」，全站却没有任何地方能改。
 * 这个接口刻意不带只读限制——归档的课程正是靠它恢复。
 */
function CourseInfoSection({ courseId }: { courseId: string }) {
  // 与页面级角色闸门（useCourseRole）是同一个 SWR key，不会多发一次请求
  const { data, error, isLoading, mutate } = useSWR<{ course: CourseInfo; myRole?: string }>(
    `/api/courses/${courseId}`,
    swrFetcher
  );
  const course = data?.course;
  const [form, setForm] = useState<Partial<CourseInfo> | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setForm(null);
    setMessage(null);
  }, [courseId]);

  const value = {
    name: form?.name ?? course?.name ?? '',
    code: form?.code ?? course?.code ?? '',
    term: form?.term ?? course?.term ?? '',
    description: form?.description ?? course?.description ?? ''
  };
  // 只提交改过的字段
  const changed: Record<string, string> = {};
  if (course) {
    if (value.name.trim() !== course.name) changed.name = value.name.trim();
    if (value.code.trim() !== (course.code ?? '')) changed.code = value.code.trim();
    if (value.term.trim() !== (course.term ?? '')) changed.term = value.term.trim();
    if (value.description.trim() !== (course.description ?? '')) changed.description = value.description.trim();
  }
  const dirty = Object.keys(changed).length > 0;
  const nameInvalid = value.name.trim().length === 0 || value.name.trim().length > 100;

  function field(name: keyof typeof value, next: string) {
    // 一有改动，上一次的「已保存 / 保存失败」就不再代表当前状态
    setMessage(null);
    setForm((prev) => ({ ...value, ...prev, [name]: next }));
  }

  async function patchCourse(body: Record<string, unknown>, doneText: string) {
    const saved = await apiSend<{ course: CourseInfo }>(`/api/courses/${courseId}`, {
      method: 'PATCH',
      body
    });
    // 接口返回的就是落库后的整行，直接回填缓存（这个 key 同时供角色闸门读取）
    await mutate(
      (current) => (current && saved.course ? { ...current, course: saved.course } : current),
      { revalidate: false }
    );
    setMessage({ ok: true, text: doneText });
  }

  async function save() {
    if (!course || !dirty || saving || nameInvalid) return;
    setSaving(true);
    setMessage(null);
    try {
      await patchCourse(changed, '已保存');
      setForm(null);
    } catch (err) {
      setMessage({ ok: false, text: describeApiError(err) });
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(status: 'active' | 'archived') {
    setStatusBusy(true);
    setMessage(null);
    try {
      await patchCourse(
        { status },
        status === 'archived' ? '课程已归档，现在是只读的' : '课程已恢复为进行中'
      );
    } catch (err) {
      setMessage({ ok: false, text: describeApiError(err) });
    } finally {
      setStatusBusy(false);
    }
  }

  if (isLoading) {
    return (
      <div className="rounded-lg border p-4">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  // 读失败要说清原因并给重试入口；不能显示成一张空表单（那会被当成「课程没有名称」）
  if (error || !course) {
    return (
      <div className="rounded-lg border p-4">
        <QueryError
          error={error ?? new Error('课程信息读取失败')}
          onRetry={() => void mutate()}
          title="课程信息加载失败"
          compact
        />
      </div>
    );
  }

  const statusLabel = COURSE_STATUS_LABEL[course.status] ?? course.status;

  return (
    <div className="rounded-lg border">
      <Section title="课程基本信息" hint="显示在侧栏、通知与成绩里的名称与学期。">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="课程名称" htmlFor="course-info-name">
            <Input
              id="course-info-name"
              value={value.name}
              maxLength={100}
              onChange={(e) => field('name', e.target.value)}
            />
          </Field>
          <Field label="课程代码" htmlFor="course-info-code">
            <Input
              id="course-info-code"
              value={value.code}
              maxLength={32}
              onChange={(e) => field('code', e.target.value)}
            />
          </Field>
          <Field label="学期" htmlFor="course-info-term">
            <Input
              id="course-info-term"
              value={value.term}
              maxLength={20}
              placeholder="如：2026 秋"
              onChange={(e) => field('term', e.target.value)}
            />
          </Field>
        </div>
        <Field label="课程简介" htmlFor="course-info-description">
          <Textarea
            id="course-info-description"
            rows={3}
            maxLength={2000}
            value={value.description}
            onChange={(e) => field('description', e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={!dirty || saving || nameInvalid} onClick={() => void save()}>
            {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
            {saving ? '保存中…' : '保存基本信息'}
          </Button>
          {dirty && !saving && (
            <Button size="sm" variant="ghost" onClick={() => { setForm(null); setMessage(null); }}>
              重置基本信息
            </Button>
          )}
          {nameInvalid && dirty && (
            <span className="text-xs text-destructive">课程名称不能为空，且不超过 100 字</span>
          )}
          {message && (
            <p
              role={message.ok ? 'status' : 'alert'}
              className={`text-sm ${message.ok ? 'text-success' : 'text-destructive'}`}
            >
              {message.text}
            </p>
          )}
        </div>
      </Section>

      <Section title="课程状态" hint="归档后全班只读；名单、分组、任务与成绩都保留。">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={course.status === 'active' ? 'default' : 'secondary'}>{statusLabel}</Badge>
          <span className="text-sm text-muted-foreground">
            {course.status === 'active'
              ? '学生可以正常提交、签署与互评。'
              : course.status === 'archived'
                ? '现在是只读的：所有写操作都会被拒绝，查看与导出不受影响。'
                : '还没有转为进行中。'}
          </span>
          {course.status === 'active' ? (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => setArchiveOpen(true)}>
              归档课程
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={statusBusy}
              onClick={() => void setStatus('active')}
            >
              {statusBusy && <Loader2 className="mr-1 size-4 animate-spin" />}
              {course.status === 'archived' ? '恢复为进行中' : '转为进行中'}
            </Button>
          )}
        </div>
      </Section>

      {/* 归档影响全班，先把后果说清 */}
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        tone="danger"
        title={`归档「${course.name}」？`}
        description="归档后课程变为只读：学生不能再提交任务、签署契约或提交互评，教师也不能再改设置、重新分组或指派。名单、分组、任务与成绩全部保留，随时可以恢复为进行中。"
        confirmLabel="归档课程"
        busy={statusBusy}
        onConfirm={() => {
          setArchiveOpen(false);
          void setStatus('archived');
        }}
      />
    </div>
  );
}

function Section({
  title,
  hint,
  children
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-4 border-b px-4 py-5 last:border-b-0 sm:grid-cols-[180px_1fr] sm:gap-6 sm:px-6">
      <div>
        <h2 className="text-sm font-medium">{title}</h2>
        {hint && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  children
}: {
  label: string;
  /** 传了就与控件关联：读屏点着标签能报出「哪个输入框、叫什么」 */
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

function SliderRow({
  label,
  value,
  onChange,
  max
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  max: number;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <Label className="text-sm font-normal">{label}</Label>
        <span className="text-xs tabular-nums text-muted-foreground">{value.toFixed(2)}</span>
      </div>
      <Slider
        min={0}
        max={max}
        step={0.05}
        value={[value]}
        onValueChange={(values: number[]) => onChange(values[0] ?? 0)}
      />
    </div>
  );
}

/** 页面级角色闸门：非教师/助教直链访问时给出明确说明，而不是渲染一堆 403。 */
export default function CourseSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <TeacherGate courseId={id} title="分组策略与权重">
      <CourseSettingsBody params={params} />
    </TeacherGate>
  );
}

/**
 * 分组规模的实时可行性预览（H3）。
 *
 * 三个数（组数 / 人数上下限）是求解器的硬约束 H1：
 *   min × 组数 ≤ 学生数 ≤ max × 组数 才可能有解（等号是「全部顶格」的极端情况）。
 * 学生数取自名单（在册成员，与求解器 prepareInput 的口径一致——教师/助教不计入）。
 * 读不到名单时不下结论：只说「读不到」，不猜。
 */
function GroupCountPreview({
  groupCount,
  minGroupSize,
  maxGroupSize,
  courseId
}: {
  groupCount: number;
  minGroupSize: number;
  maxGroupSize: number;
  courseId: string;
}) {
  const { data, error, isLoading } = useSWR<{ enrollments: { role: string }[] }>(
    `/api/courses/${courseId}/enrollments`,
    swrFetcher
  );
  // 求解器只分学生（member / captain）；教师与助教是教学团队，不进小组
  const students =
    data?.enrollments?.filter((e) => e.role === 'member' || e.role === 'captain').length ?? null;

  if (isLoading) {
    return <p className="text-xs text-muted-foreground">正在核对名单规模…</p>;
  }
  if (error) {
    return (
      <p className="text-xs text-muted-foreground">
        读不到名单规模，暂不判断可行性；保存后求解器仍会按硬约束校验。
      </p>
    );
  }
  if (students === null) return null;

  const groups = Math.max(0, Math.floor(groupCount));
  const feasible =
    groups > 0 && students >= minGroupSize * groups && students <= maxGroupSize * groups;
  const minPossible = students > 0 ? Math.ceil(students / maxGroupSize) : 0;
  const maxPossible = students > 0 ? Math.floor(students / minGroupSize) : 0;

  return (
    <p
      className={`text-xs ${feasible ? 'text-muted-foreground' : 'text-warning'}`}
      // 结论变了要能被读屏听到；只是一行灰字的话听不出「现在的数不行」
      role={feasible ? undefined : 'alert'}
    >
      {feasible
        ? `按在册学生 ${students} 人：${groups} 组 × 每组 ${minGroupSize}–${maxGroupSize} 人可行。`
        : `按在册学生 ${students} 人：${groups} 组 × 每组 ${minGroupSize}–${maxGroupSize} 人装不下（需要 ${minPossible}–${maxPossible} 组）。改组数或人数区间后再保存，求解器也会拒绝不可行的组合。`}
    </p>
  );
}
