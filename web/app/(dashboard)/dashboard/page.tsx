'use client';

import useSWR from 'swr';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useState } from 'react';
import { BookOpen, ChevronRight, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Callout, PageShell, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import { Pager, usePagination } from '@/components/ui/pager';
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import { COURSE_STATUS_LABEL as STATUS_LABEL } from '@/lib/labels';

type CourseCard = {
  id: number;
  name: string;
  code: string | null;
  term: string;
  status: string;
  myRole: string;
  memberCount: number;
};

const ROLE_LABEL: Record<string, string> = {
  teacher: '教师',
  assistant: '助教',
  captain: '队长',
  member: '队员'
};

/**
 * 一门课一行：课程名 + 状态 + 一行元信息。
 *
 * 原来每门课一张三行卡片（标题/人数/学期/角色/「点击进入」提示），
 * 四列网格一屏就是十几张卡。现在压成列表项，一屏能看完所有课。
 */
function CourseRow({ course }: { course: CourseCard }) {
  const router = useRouter();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState('');

  async function open() {
    setSwitching(true);
    setError('');
    try {
      // 进入课程前先切上下文：角色随课程切换（规格书 B-01）。
      // 必须核对响应：切换失败还照跳，进去后看到的会是上一门课的角色视图，
      // 页面上一切正常、只是权限和数据和课程对不上——最难查的那种 bug。
      await apiSend<{ courseId?: number }>('/api/me/switch-context', {
        body: { courseId: course.id }
      });
      router.push(`/dashboard/courses/${course.id}`);
      // 成功后不 setSwitching(false)：组件马上随路由卸载，提前复位会让按钮闪一下
    } catch (e) {
      setError(describeApiError(e));
      setSwitching(false);
    }
  }

  return (
    <div>
      {/* 链接语义（H4）：原来是 button + router.push，右键「在新标签页打开」、
          中键点击都不工作——课程入口本质上就是链接。上下文切换放进 onClick；
          修饰键点击（新标签）放行默认行为，新会话按默认课程回退，不会串权限。 */}
      <Link
        href={`/dashboard/courses/${course.id}`}
        onClick={(e) => {
          if (switching) {
            e.preventDefault();
            return;
          }
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          void open();
        }}
        aria-busy={switching}
        className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 aria-busy:opacity-60"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{course.name}</span>
            {course.code && (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{course.code}</span>
            )}
            <Badge variant={course.status === 'active' ? 'default' : 'secondary'}>
              {STATUS_LABEL[course.status] ?? course.status}
            </Badge>
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {course.term} · {course.memberCount} 人 · 我的角色：
            {ROLE_LABEL[course.myRole] ?? course.myRole}
          </span>
        </span>
        {switching ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
            aria-hidden
          />
        )}
      </Link>
      {error && (
        <p role="alert" className="px-4 pb-2 text-xs text-destructive">
          无法进入《{course.name}》：{error}
        </p>
      )}
    </div>
  );
}

export default function CoursesHomePage() {
  const { data, error, isLoading, mutate } = useSWR<{ courses: CourseCard[] }>(
    '/api/me/courses',
    swrFetcher
  );
  // 学生的「现在该做什么」：/api/me/tasks 带课程 / 小组 / 任务状态（H3）。
  // 只取前几条按截止排序的未完成项，每门课给一行「下一步」。
  const { data: myTasks } = useSWR<{
    tasks: {
      task: { id: number; code: string; title: string; status: string; dueAt: string | null };
      waitingOn: number;
      course?: { id: number; name: string } | null;
    }[];
  }>('/api/me/tasks', swrFetcher);

  const courses = data?.courses ?? [];
  // 分页：一位老师多年下来会攒下几十门课。hook 紧贴数据推导，位于任何条件回报之前。
  const coursePager = usePagination(courses, 12);
  const isEmpty = !isLoading && !error && courses.length === 0;

  /**
   * 学生视角的「下一步」：每门课挑最要紧的一条——逾期 > 阻塞 > 等前置 > 最早到期，
   * 没有任务的课不占位置（同一门课列五条待办只会淹没课程名）。
   */
  const urgency = (t: { task: { status: string }; waitingOn: number; due: Date | null }) => {
    if (t.due && t.due.getTime() < Date.now()) return 0;
    if (t.task.status === 'blocked') return 1;
    if (t.waitingOn > 0) return 2;
    return 3;
  };
  const nextByCourse = new Map<
    number,
    { course: { id: number; name: string }; text: string; overdue: boolean; sort: number; due: Date | null }
  >();
  for (const t of myTasks?.tasks ?? []) {
    if (!t.course || t.task.status === 'done' || t.task.status === 'cancelled') continue;
    const due = t.task.dueAt ? new Date(t.task.dueAt) : null;
    const overdue = due !== null && due.getTime() < Date.now();
    const level = urgency({ task: t.task, waitingOn: t.waitingOn, due });
    const existing = nextByCourse.get(t.course.id);
    // 同一门课里挑更要紧的（序号小的优先）；同级的比截止时间：更早到期的优先，没有截止的排最后。
    // 不能只按「已逾期」保留先遇到的一条：两条都逾期时，晚到期的会盖住早到期的。
    if (existing) {
      if (existing.sort < level) continue;
      if (
        existing.sort === level &&
        (existing.due?.getTime() ?? Infinity) <= (due?.getTime() ?? Infinity)
      ) {
        continue;
      }
    }
    const text =
      t.task.status === 'blocked'
        ? `${t.task.code}「${t.task.title}」被阻塞，需要处理`
        : t.waitingOn > 0
          ? `${t.task.code}「${t.task.title}」在等 ${t.waitingOn} 个前置任务`
          : `${t.task.code}「${t.task.title}」还没完成`;
    nextByCourse.set(t.course.id, {
      course: t.course,
      text: due ? `${text}，截止 ${due.toLocaleDateString('zh-CN')}` : text,
      overdue,
      sort: level,
      due
    });
  }
  const nextList = [...nextByCourse.values()].sort((a, b) =>
    a.sort === b.sort ? (a.overdue === b.overdue ? 0 : a.overdue ? -1 : 1) : a.sort - b.sort
  );
  // 学生有课、但没有一条「下一步」：所有任务都完成了，也值得说一句（不是没数据）
  const studentCourses = courses.filter((c) => c.myRole === 'member' || c.myRole === 'captain');

  return (
    <PageShell
      title="课程工作台"
      description="选一门课进去；课程内的导航都在左侧栏。"
      actions={
        <Button asChild>
          <Link href="/dashboard/courses/new">
            <Plus className="mr-1 h-4 w-4" />
            新建课程
          </Link>
        </Button>
      }
    >
      <div className="space-y-4">
        {isLoading && (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}

        {error && (
          <QueryError error={error} onRetry={() => void mutate()} title="课程列表加载失败" />
        )}

        {isEmpty && (
          <Panel title="我的课程" bodyClassName="p-0">
            <EmptyState
              icon={BookOpen}
              title="还没有课程"
              hint="建一门课，导入名单，就能开始分组与协作调度。"
              action={
                <Button asChild variant="outline" size="sm">
                  <Link href="/dashboard/courses/new">去建课</Link>
                </Button>
              }
            />
          </Panel>
        )}

        {/* 学生视角的「下一步」（H3）：打开工作台第一眼就知道先做哪门课的什么 */}
        {!isLoading && !error && nextList.length > 0 && (
          <Panel title="现在要做的" hint="按课程取最早到期的未完成任务" bodyClassName="p-0">
            <ul className="divide-y">
              {nextList.map(({ course, text, overdue }) => (
                <li key={course.id}>
                  <Link
                    href={`/dashboard/courses/${course.id}/tasks`}
                    className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50"
                  >
                    <span className={`size-1.5 shrink-0 rounded-full ${overdue ? 'bg-destructive' : 'bg-primary'}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{course.name}</span>
                      <span className={`block truncate text-xs ${overdue ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {text}
                        {overdue ? ' · 已逾期' : ''}
                      </span>
                    </span>
                    <ChevronRight
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
            </ul>
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              完整清单在
              <Link href="/dashboard/my-tasks" className="underline underline-offset-2 hover:text-foreground">
                「我的部分」
              </Link>
              。
            </p>
          </Panel>
        )}
        {/* 有课但没有任何待办：说清楚，别让学生以为自己没被分组 */}
        {!isLoading && !error && nextList.length === 0 && studentCourses.length > 0 && (
          <Callout tone="success">你在 {studentCourses.length} 门课里都没有待办任务——都完成了，或在等老师分组。</Callout>
        )}

        {!isLoading && !error && courses.length > 0 && (
          <Panel title="我的课程" hint={`共 ${courses.length} 门`} bodyClassName="p-0">
            <ul className="divide-y">
              {coursePager.pageItems.map((c) => (
                <li key={c.id}>
                  <CourseRow course={c} />
                </li>
              ))}
            </ul>
            <Pager {...coursePager.pagerProps} unit="门" className="px-4 pb-4" />
          </Panel>
        )}
      </div>
    </PageShell>
  );
}
