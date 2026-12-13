import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import type { Task } from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-shared';
import GroupTasksPage from '@/app/(dashboard)/dashboard/courses/[id]/tasks/page';
import { openSelect } from './helpers/select';

/**
 * 审阅环节（优化方案 H2，已定决策）：「审阅中 → 已完成」限审阅人、队长、教师。
 *
 * 此前主责可以把自己的任务从「审阅中」直接推到「已完成」，提交审阅和确认完成是同一个人，
 * 「审阅」这一环形同虚设。服务端与界面共用 lib/task-status.ts 的同一份规则：
 *   教师 / 助教 / 队长：状态机允许的都能做
 *   主责：都能做，唯独「审阅中 → 已完成」不行
 *   审阅人：只能做「审阅中 → 已完成」
 *
 * 接口：POST /api/tasks/[id]/status { toStatus }
 */

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : String(href)} {...rest}>
      {children}
    </a>
  )
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn()
  })
}));

// DAG 走 next/dynamic + reactflow，测试里换成占位
vi.mock('@/app/(dashboard)/dashboard/courses/[id]/tasks/task-dag', () => ({
  default: () => <div data-testid="task-dag" />
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
      <Suspense fallback={<div>加载中</div>}>{children}</Suspense>
    </SWRConfig>
  );
}

const PARAMS = Promise.resolve({ id: '7' });

const ME = 101;

function task(id: number, title: string, status: string): Task {
  return {
    id,
    code: `T-0${id}`,
    title,
    description: null,
    milestone: null,
    orderIndex: 0,
    status,
    estHours: '3.00',
    actualHours: null,
    dueAt: '2026-12-10T15:59:00.000Z',
    deliverableType: 'document',
    priority: 'normal',
    onCriticalPath: false,
    blockedReason: null
  };
}

const REVIEWING = task(42, '文献调研', 'reviewing');

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Assignment = { id: number; taskId: number; userId: number; raci: string };

/** 我（101）在这条任务上的身份。 */
function assignmentsFor(raci: string | null): Assignment[] {
  if (raci === null) return [{ id: 1, taskId: 42, userId: 102, raci: 'lead' }];
  return [{ id: 1, taskId: 42, userId: ME, raci }];
}

function stubPage(opts: { myRole: string; myRaci: string | null; tasks?: Task[] }) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7') return json(200, { myRole: opts.myRole });
      if (url === '/api/courses/7/groups') {
        return json(200, {
          groups: [
            {
              id: 501,
              name: '实践小组',
              members: [
                { userId: 101, name: '张三', studentNo: '2024001' },
                { userId: 102, name: '李四', studentNo: '2024002' }
              ]
            }
          ]
        });
      }
      if (url === '/api/auth/me') return json(200, { user: { id: ME } });
      if (url === '/api/groups/501/task-plan') {
        return json(200, {
          plan: { id: 1, validated: true, validateProblems: null, assignmentTitle: '小组作业', llmModel: null },
          tasks: opts.tasks ?? [REVIEWING],
          deps: [],
          assignments: (opts.tasks ?? [REVIEWING]).flatMap((t) =>
            t.id === REVIEWING.id ? assignmentsFor(opts.myRaci) : []
          )
        });
      }
      if (url === '/api/groups/501/contract') {
        return json(200, { latest: null, versions: [], glossary: [], acceptances: [] });
      }
      if (method === 'POST' && url === '/api/tasks/42/status') {
        writes.push({ method, url, body: JSON.parse(String(init?.body)) });
        return json(200, { ok: true, task: { ...REVIEWING, status: 'done' } });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return writes;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<GroupTasksPage params={PARAMS} />, { wrapper });
  });
  return result;
}

const rowOf = (id: number) => document.getElementById(`task-row-${id}`) as HTMLElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('任务清单：谁能把「审阅中」推到「已完成」', () => {
  it('主责：下拉里没有「已完成」，并说明在等谁确认', async () => {
    stubPage({ myRole: 'member', myRaci: 'lead' });
    await renderPage();
    await screen.findByText('文献调研', {}, { timeout: 5000 });

    const row = rowOf(42);
    expect(row.textContent).toContain('等审阅人、队长或老师确认完成');
    await openSelect(within(row).getByRole('combobox'));
    expect(await screen.findByRole('option', { name: '进行中' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: '已完成' })).toBeNull();
  });

  it('审阅人：一个「确认完成」按钮，点了按接口契约提交', async () => {
    const writes = stubPage({ myRole: 'member', myRaci: 'reviewer' });
    await renderPage();
    await screen.findByText('文献调研', {}, { timeout: 5000 });

    const row = rowOf(42);
    // 只有一件事可做：给直白的按钮，而不是只有一个选项的下拉
    expect(within(row).queryByRole('combobox')).toBeNull();
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '确认完成' }));
    });

    await waitFor(() =>
      expect(writes).toEqual([{ method: 'POST', url: '/api/tasks/42/status', body: { toStatus: 'done' } }])
    );
  });

  it('审阅人：任务还没到审阅中，没有可点的流转', async () => {
    const writes = stubPage({
      myRole: 'member',
      myRaci: 'reviewer',
      tasks: [task(42, '文献调研', 'doing')]
    });
    await renderPage();
    await screen.findByText('文献调研', {}, { timeout: 5000 });

    const row = rowOf(42);
    expect(within(row).queryByRole('button', { name: /完成/ })).toBeNull();
    expect(within(row).queryByRole('combobox')).toBeNull();
    expect(writes).toHaveLength(0);
  });

  it('协作角色：仍然不能流转', async () => {
    stubPage({ myRole: 'member', myRaci: 'contributor' });
    await renderPage();
    await screen.findByText('文献调研', {}, { timeout: 5000 });

    const row = rowOf(42);
    expect(row.textContent).toContain('无权限流转');
    expect(within(row).queryByRole('combobox')).toBeNull();
  });

  it('队长：审阅中的任务照旧可以流转到「已完成」', async () => {
    stubPage({ myRole: 'captain', myRaci: null });
    await renderPage();
    await screen.findByText('文献调研', {}, { timeout: 5000 });

    await openSelect(within(rowOf(42)).getByRole('combobox'));
    expect(await screen.findByRole('option', { name: '已完成' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '进行中' })).toBeTruthy();
  });
});
