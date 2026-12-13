'use client';

import useSWR from 'swr';
import { useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Pager, usePagination } from '@/components/ui/pager';
import { Callout, PageShell, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import Link from 'next/link';

const PAGE_SIZE = 20;

type Item = {
  id: number;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  priority: string;
  readAt: string | null;
  createdAt: string;
};

const TYPE_LABEL: Record<string, string> = {
  task_assigned: '任务指派',
  contract_published: '契约发布',
  replan_pending: '重规划待决策',
  review_done: '教师终审',
  group_dissolved: '小组解散',
  // 演示数据里的预警：小组健康度下降
  alert: '预警',
  appeal_submitted: '学生申诉',
  appeal_handled: '申诉处理结果',
  password_reset: '口令重置'
};

/** 没登记过的类型不再把英文代码直接摆给用户看（检索仍按原始代码匹配） */
function typeLabel(type: string) {
  return TYPE_LABEL[type] ?? '系统通知';
}

/** 通知中心（规格书 P-26）：全部通知列表，按类型分 Tab，点击跳转关联对象。 */
export default function NotificationsPage() {
  const { data, isLoading, error, mutate } = useSWR<{ items: Item[]; unread: number }>(
    '/api/notifications',
    swrFetcher
  );
  const [kw, setKw] = useState('');
  const [pending, setPending] = useState(false);
  const [markError, setMarkError] = useState('');
  const items = data?.items ?? [];

  const filtered = useMemo(() => {
    const k = kw.trim().toLowerCase();
    if (!k) return items;
    return items.filter((n) =>
      [typeLabel(n.type), n.type, n.title, n.body ?? '']
        .join(' ')
        .toLowerCase()
        .includes(k)
    );
  }, [items, kw]);

  // 通知会持续累积，一页放不下；检索变化回到第一页
  const listPager = usePagination(filtered, PAGE_SIZE);
  const paged = listPager.pageItems;
  useEffect(() => {
    listPager.setPage(1);
  }, [kw, listPager.setPage]);
  const unread = data?.unread ?? 0;

  /**
   * 点开一条通知就算看过：只标这一条，其余未读保持不动。
   * 标记接口（POST /api/notifications）本来就接受 id 数组，此前页面上只有「全部已读」。
   */
  async function markOne(id: number) {
    const wasUnread = items.some((n) => n.id === id && !n.readAt);
    if (!wasUnread) return;
    // 乐观更新：未读圆点立刻消失，不用等一次往返
    await mutate(
      (current) =>
        current && {
          items: current.items.map((n) =>
            n.id === id && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n
          ),
          unread: Math.max(0, current.unread - 1)
        },
      { revalidate: false }
    );
    try {
      await apiSend('/api/notifications', { method: 'POST', body: { ids: [id] } });
    } catch (err) {
      // 没标成功就回到服务端的真实状态，并说明原因
      await mutate().catch(() => null);
      setMarkError(describeApiError(err));
    }
  }

  async function markAll() {
    if (pending) return;
    setPending(true);
    setMarkError('');
    try {
      await apiSend('/api/notifications', { method: 'POST', body: { ids: 'all' } });
      await mutate();
    } catch (err) {
      setMarkError(describeApiError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <PageShell
      breadcrumbs={[{ label: '课程工作台', href: '/dashboard' }, { label: '通知中心' }]}
      title="通知中心"
      description={
        unread > 0
          ? `${unread} 条未读。任务指派、契约发布、重规划决策都在这里提醒。`
          : '任务指派、契约发布、重规划决策会在这里提醒。'
      }
      actions={
        items.some((i) => !i.readAt) ? (
          <Button variant="outline" size="sm" onClick={() => void markAll()} disabled={pending}>
            <CheckCheck className="mr-1 h-4 w-4" />
            {pending ? '标记中…' : '全部已读'}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-2">
        {error && (
          <QueryError error={error} onRetry={() => void mutate()} title="通知加载失败" />
        )}
        {markError && <Callout tone="danger">{markError}</Callout>}

        <Panel
          title="通知"
          hint={filtered.length > 0 ? `共 ${filtered.length} 条` : undefined}
          actions={
            <div className="relative">
              <Search
                className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground"
                aria-hidden
              />
              <Input
                className="w-52 pl-8"
                placeholder="搜索通知（类型 / 标题）"
                aria-label="搜索通知（类型 / 标题）"
                value={kw}
                onChange={(e) => setKw(e.target.value)}
              />
            </div>
          }
          bodyClassName="p-0"
        >
          {isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : paged.length === 0 ? (
            <EmptyState
              icon={Bell}
              title={items.length === 0 ? '还没有通知' : '没有匹配的通知'}
              hint={items.length === 0 ? '任务指派、契约发布、重规划决策会在这里提醒。' : undefined}
            />
          ) : (
            <ul className="divide-y">
              {paged.map((n) => (
                <li
                  key={n.id}
                  className={`flex flex-wrap items-center gap-3 px-4 py-3 ${
                    // 已读只降字色不降透明度：opacity 会连背景一起压暗，深色模式下对比度不足
                    n.readAt ? 'text-muted-foreground' : ''
                  }`}
                >
                  <Badge variant="outline">{typeLabel(n.type)}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{n.title}</p>
                    {n.body && <p className="text-xs text-muted-foreground">{n.body}</p>}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {new Date(n.createdAt).toLocaleString('zh-CN')}
                  </span>
                  <div className="flex items-center gap-1">
                    {n.link && (
                      <Link href={n.link} onClick={() => void markOne(n.id)}>
                        <Button size="sm" variant="ghost">查看</Button>
                      </Link>
                    )}
                    {!n.readAt && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => void markOne(n.id)}>
                          标为已读
                        </Button>
                        <span
                          role="img"
                          aria-label="未读"
                          className="size-2 rounded-full bg-destructive"
                        />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Pager {...listPager.pagerProps} unit="条" className="px-4 pb-4" />
        </Panel>
      </div>
    </PageShell>
  );
}
