'use client';

import useSWR from 'swr';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, ListChecks, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageShell, Panel } from '@/components/page-shell';
import { Skeleton } from '@/components/ui/skeleton';
import { Pager, usePagination } from '@/components/ui/pager';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import { apiSend, describeApiError, isApiError, swrFetcher } from '@/lib/api/client';
import {
  availableTransitions,
  RACI_LABEL,
  STATUS_LABEL,
  statusActionLabel
} from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-shared';

type Blocker = { id: number; code: string; title: string; status: string };

type MyTask = {
  assignment: { id: number; raci: string };
  task: {
    id: number;
    code: string;
    title: string;
    status: string;
    estHours: string;
    dueAt: string | null;
    deliverableType: string;
  };
  waitingOn: number;
  /** 还没交付的前置任务：只有一个个数的话，学生不知道该去找谁 */
  waitingOnTasks?: Blocker[];
  group?: { id: number; name: string } | null;
  course?: { id: number; name: string } | null;
};

/**
 * 「我的部分」（规格书 M-02）：每张卡回答三问——我负责什么/依赖谁/何时必须交。
 * 这个列表是跨课程的，所以每张卡都写明课程与小组，并能点进该课程的任务页。
 * 此前它是一张只读清单：不能改状态、不带课程名、「依赖谁」只有一个个数。
 */
export default function MyTasksPage() {
  const { data, error, isLoading, mutate } = useSWR<{ tasks: MyTask[] }>(
    '/api/me/tasks',
    swrFetcher
  );
  const tasks = data?.tasks ?? [];
  const [changing, setChanging] = useState<number | null>(null);
  const changingRef = useRef(false);
  /** 流转的回执：失败要看得见——服务端拒绝时会给出原因 */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // 分页：一个学生一学期会累积几十条任务。hook 紧贴数据推导，位于任何条件回报之前。
  const taskPager = usePagination(tasks, 10);

  async function changeStatus(item: MyTask, toStatus: string) {
    if (changingRef.current) return;
    changingRef.current = true;
    setChanging(item.task.id);
    setNotice(null);
    try {
      await apiSend(`/api/tasks/${item.task.id}/status`, {
        method: 'POST',
        body: { toStatus }
      });
      // 状态已落库：刷新失败不应被当成操作失败
      await mutate().catch(() => null);
      setNotice({
        ok: true,
        text: `「${item.task.title}」现在是「${STATUS_LABEL[toStatus] ?? toStatus}」`
      });
    } catch (err) {
      const body = isApiError(err) ? (err.body as { reason?: string; error?: string } | null) : null;
      setNotice({ ok: false, text: body?.reason ?? body?.error ?? describeApiError(err) });
    } finally {
      changingRef.current = false;
      setChanging(null);
    }
  }

  const crumbs = [{ label: '课程工作台', href: '/dashboard' }, { label: '我的部分' }];

  return (
    <PageShell
      title="我的部分"
      breadcrumbs={crumbs}
      description="我在各门课小组里的任务：负责什么、依赖谁、什么时候必须交。"
      width="wide"
    >
      <div className="space-y-4">
        {isLoading && <Skeleton className="h-40 w-full" />}

        {error && (
          <QueryError error={error} onRetry={() => void mutate()} title="我的任务加载失败" />
        )}

        {!isLoading && !error && tasks.length === 0 && (
          <Panel>
            <EmptyState
              icon={ListChecks}
              title="还没有分配给你的任务"
              hint="等队长完成任务拆解与分工后，这里会出现你的任务。"
            />
          </Panel>
        )}

        {notice && (
          <p
            role={notice.ok ? 'status' : 'alert'}
            className={`text-sm ${notice.ok ? 'text-success' : 'text-destructive'}`}
          >
            {notice.text}
          </p>
        )}

        {tasks.length > 0 && (
          <Panel title={`我的任务（${tasks.length}）`} hint="卡片灰掉 = 还在等前置任务交付">
            <div className="divide-y">
              {taskPager.pageItems.map((item) => {
                const { task, assignment, waitingOn } = item;
                const nexts = availableTransitions({
                  raci: assignment.raci,
                  waitingOn,
                  status: task.status
                });
                const waitingReview = assignment.raci === 'lead' && task.status === 'reviewing';
                // 审阅人的待办：任务在「审阅中」，等 TA 确认完成
                const awaitingMyReview =
                  assignment.raci === 'reviewer' && task.status === 'reviewing';
                return (
                  <article
                    key={assignment.id}
                    className={`flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3 first:pt-0 last:pb-0 ${
                      // 在等前置的只降字色：opacity 连背景一起压暗，深色模式下对比度不足
                      waitingOn > 0 ? 'text-muted-foreground' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      {/* 课程与小组：跨课程的列表里不写这个就分不清是哪门课的任务 */}
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        {item.course ? (
                          <Link
                            href={`/dashboard/courses/${item.course.id}/tasks?task=${task.id}`}
                            className="font-medium text-foreground underline-offset-4 hover:underline"
                          >
                            {item.course.name}
                          </Link>
                        ) : (
                          <span>未知课程</span>
                        )}
                        {item.group && <span>· {item.group.name}</span>}
                        <span className="font-mono">{task.code}</span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">{task.title}</span>
                        <Badge variant={task.status === 'done' ? 'default' : 'secondary'}>
                          {STATUS_LABEL[task.status] ?? task.status}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" aria-hidden />
                          我的角色：{RACI_LABEL[assignment.raci] ?? assignment.raci}
                        </span>
                        <span className="flex items-center gap-1">
                          <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                          {task.dueAt
                            ? `截止 ${new Date(task.dueAt).toLocaleDateString('zh-CN')}`
                            : '未设截止时间'}
                        </span>
                        <span className="tabular-nums">预估 {task.estHours}h</span>
                      </div>
                      {waitingOn > 0 && (
                        <p className="mt-1 text-xs">
                          <span className="text-warning">
                            等待 {waitingOn} 个前置任务交付后开始：
                          </span>
                          {(item.waitingOnTasks ?? []).map((b) => (
                            <span key={b.id} className="mr-3 inline-flex items-center gap-1">
                              <span className="font-mono">{b.code}</span>
                              {b.title}
                              <span className="text-muted-foreground">
                                （{STATUS_LABEL[b.status] ?? b.status}）
                              </span>
                            </span>
                          ))}
                        </p>
                      )}
                      {waitingOn === 0 && task.status === 'todo' && (
                        <p className="mt-1 text-xs text-success">依赖已就绪，可以开始</p>
                      )}
                      {waitingReview && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          等审阅人、队长或教师确认完成；需要修改就退回。
                        </p>
                      )}
                      {awaitingMyReview && (
                        <p className="mt-1 text-xs text-warning">
                          等你审阅：通过了点「确认完成」；不通过请让主责改回进行中。
                        </p>
                      )}
                    </div>

                    {nexts.length > 0 && (
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {nexts.map((s) => (
                          <Button
                            key={s}
                            size="sm"
                            variant={s === 'reviewing' ? 'default' : 'outline'}
                            disabled={changing !== null}
                            onClick={() => void changeStatus(item, s)}
                          >
                            {changing === task.id ? '提交中…' : statusActionLabel(task.status, s)}
                          </Button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
            <Pager {...taskPager.pagerProps} unit="条" />
          </Panel>
        )}
      </div>
    </PageShell>
  );
}
