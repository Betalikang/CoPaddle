import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ReplansPage from '@/app/(dashboard)/dashboard/courses/[id]/replans/page';

/**
 * 重规划页「触发重规划」的目标组（优化方案 H0-5）。
 *
 * 原来对所有角色都取全班第一个 activeGroups[0]，而组选择器只对教师渲染；
 * 接口只允许队长给自己组生成决策包（guardGroup），所以不在一组的队长点下去必然被拒。
 * 队员本来就没有权限，却同样能看到这个按钮。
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

const PARAMS = Promise.resolve({ id: '7' });

/** 两个组，队长在第二组——如果目标组仍然取「第一个组」，请求会打到 24-1-01。 */
const GROUPS = [
  { id: 501, name: '24-1-01', status: 'active', members: [{ userId: 11 }] },
  { id: 502, name: '24-1-02', status: 'active', members: [{ userId: 22 }] }
];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function stubServer(opts: { myRole: string; meId: number }) {
  const posts: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7') return json(200, { myRole: opts.myRole });
      if (url === '/api/courses/7/groups') return json(200, { groups: GROUPS });
      if (url === '/api/courses/7/replans' && method === 'GET') return json(200, { events: [] });
      if (url === '/api/user') return json(200, { id: opts.meId });
      if (method === 'POST' && url.startsWith('/api/groups/')) {
        posts.push(url);
        return json(201, { triggered: true, eventId: 1 });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return posts;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ReplansPage params={PARAMS} />, { wrapper });
  });
  return result;
}

const TRIGGER = '触发重规划';

async function triggerButton(): Promise<HTMLButtonElement> {
  const button = (await screen.findByRole('button', { name: TRIGGER }, { timeout: 5000 })) as HTMLButtonElement;
  // 身份与角色读到之前按钮保持禁用（此时还没有确定的目标组）
  await waitFor(() => expect(button.disabled).toBe(false), { timeout: 5000 });
  return button;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('重规划：触发目标组', () => {
  it('队长：请求打到本人所在的组，而不是全班第一个组', async () => {
    const posts = stubServer({ myRole: 'captain', meId: 22 });
    await renderPage();
    const button = await triggerButton();

    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toBe('/api/groups/502/replans');
  });

  it('教师：默认取第一个组（可由组选择器切换）', async () => {
    const posts = stubServer({ myRole: 'teacher', meId: 99 });
    await renderPage();
    const button = await triggerButton();

    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toBe('/api/groups/501/replans');
  });

  it('队员：没有「触发重规划」按钮', async () => {
    stubServer({ myRole: 'member', meId: 22 });
    await renderPage();
    await screen.findByText('还没有重规划事件', {}, { timeout: 5000 });

    expect(screen.queryByRole('button', { name: TRIGGER })).toBeNull();
  });

  it('没有被分到组的队长：按钮保持禁用，不会打到别组', async () => {
    const posts = stubServer({ myRole: 'captain', meId: 777 });
    await renderPage();
    const button = (await screen.findByRole('button', { name: TRIGGER }, { timeout: 5000 })) as HTMLButtonElement;
    // 让所有请求落地
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });

    expect(button.disabled).toBe(true);
    expect(posts).toHaveLength(0);
  });
});
