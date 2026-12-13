import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import NotificationsPage from '@/app/(dashboard)/dashboard/notifications/page';

/**
 * 通知中心的已读与类型显示（优化方案 H1：无单条已读、未登记类型显示英文）。
 *
 * 接口契约（api/notifications/route.ts）：
 *   GET  → { items, unread }
 *   POST → body { ids: number[] | 'all' }，成功 { ok: true }；ids 不是数组也不是 'all' 时 400
 */

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : String(href)} {...rest}>
      {children}
    </a>
  )
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
      <Suspense fallback={<div>加载中</div>}>{children}</Suspense>
    </SWRConfig>
  );
}

const ITEM0 = {
  id: 1,
  type: 'task_assigned',
  title: '你被指派为「实验报告」的主责人',
  body: '任务编号 T-03，请查看「我的部分」。',
  link: '/dashboard/my-tasks',
  priority: 'normal',
  readAt: null as string | null,
  createdAt: '2026-12-01T00:00:00.000Z'
};

const ITEMS = [
  ITEM0,
  {
    id: 2,
    type: 'alert',
    title: '小组健康度下降',
    body: '关键路径任务延误，请查看预警与重规划方案',
    link: '/dashboard/courses/7/alerts',
    priority: 'urgent',
    readAt: null,
    createdAt: '2026-11-30T00:00:00.000Z'
  },
  {
    id: 3,
    type: 'mystery_kind',
    title: '一条类型没登记过的通知',
    body: null,
    link: null,
    priority: 'normal',
    readAt: '2026-11-29T00:00:00.000Z',
    createdAt: '2026-11-29T00:00:00.000Z'
  }
];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function stubServer(opts: { postFails?: boolean } = {}) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/notifications' && method === 'GET') {
        return json(200, { items: ITEMS, unread: 2 });
      }
      if (url === '/api/notifications' && method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init?.body)) });
        // 失败时 GET 仍返回未读：模拟重新取数后的回滚
        return opts.postFails
          ? json(500, { error: '数据库连接失败' })
          : json(200, { ok: true, updated: 1 });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return posts;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<NotificationsPage />, { wrapper });
  });
  return result;
}

const unreadDots = () => screen.queryAllByRole('img', { name: '未读' });
const MARK_ONE = '标为已读';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('通知中心：单条已读', () => {
  it('「标为已读」只标记这一条：圆点消失、未读数减一，另一条未读不动', async () => {
    const posts = stubServer();
    await renderPage();

    expect(await screen.findByText(ITEM0.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/2 条未读/)).toBeTruthy();
    expect(unreadDots()).toHaveLength(2);

    const buttons = screen.getAllByRole('button', { name: MARK_ONE });
    await act(async () => {
      fireEvent.click(buttons[0]);
    });

    await waitFor(() => expect(unreadDots()).toHaveLength(1));
    expect(screen.getByText(/1 条未读/)).toBeTruthy();
    expect(posts).toEqual([{ url: '/api/notifications', body: { ids: [1] } }]);
    expect(screen.getAllByRole('button', { name: MARK_ONE })).toHaveLength(1);
  });

  it('点「查看」也算看过：链接指向通知带的目标页，同时只标记这一条', async () => {
    const posts = stubServer();
    await renderPage();

    const view = (await screen.findAllByRole('link', { name: '查看' }, { timeout: 5000 }))[0];
    expect(view.getAttribute('href')).toBe('/dashboard/my-tasks');
    await act(async () => {
      fireEvent.click(view);
    });

    await waitFor(() => expect(posts).toEqual([{ url: '/api/notifications', body: { ids: [1] } }]));
    await waitFor(() => expect(unreadDots()).toHaveLength(1));
  });

  it('已读的通知没有「标为已读」，点查看也不再发请求', async () => {
    const posts = stubServer();
    await renderPage();

    await screen.findByText(ITEM0.title, {}, { timeout: 5000 });
    const row = screen.getByText('一条类型没登记过的通知').closest('li') as HTMLElement;
    expect(within(row).queryByRole('button', { name: MARK_ONE })).toBeNull();
    expect(within(row).queryByRole('img', { name: '未读' })).toBeNull();

    // 这条没有链接，页面上只有两条「查看」，都已读过的不在其中
    expect(screen.getAllByRole('link', { name: '查看' })).toHaveLength(2);
    expect(posts).toHaveLength(0);
  });

  it('标记失败：回到服务端的真实状态（圆点回来）并说明原因', async () => {
    stubServer({ postFails: true });
    await renderPage();

    expect(await screen.findByText(ITEM0.title, {}, { timeout: 5000 })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: MARK_ONE })[0]);
    });

    expect(await screen.findByText(/数据库连接失败/, {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(unreadDots()).toHaveLength(2));
    expect(screen.getByText(/2 条未读/)).toBeTruthy();
  });

  it('「全部已读」仍然按 ids: "all" 发', async () => {
    const posts = stubServer();
    await renderPage();

    await screen.findByText(ITEM0.title, {}, { timeout: 5000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /全部已读/ }));
    });

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toEqual({ ids: 'all' });
  });
});

describe('通知中心：类型显示', () => {
  it('登记过的类型显示中文名；没登记的不再把英文代码摆出来', async () => {
    stubServer();
    await renderPage();

    expect(await screen.findByText(ITEM0.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('任务指派')).toBeTruthy();
    expect(screen.getByText('预警')).toBeTruthy();
    expect(screen.getByText('系统通知')).toBeTruthy();
    expect(document.body.textContent).not.toContain('mystery_kind');
  });
});
