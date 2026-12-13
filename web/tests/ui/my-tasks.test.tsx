import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import MyTasksPage from '@/app/(dashboard)/dashboard/my-tasks/page';
import {
  availableTransitions,
  statusActionLabel
} from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-shared';

/**
 * 「我的部分」（优化方案 H1：只读列表，不能改状态、不带课程名、「依赖谁」只有个数）。
 *
 * 接口事实：
 *   GET  /api/me/tasks → 跨课程的任务，带 course / group / waitingOnTasks（本次补上）
 *   POST /api/tasks/[id]/status { toStatus } → 队员只能改自己主责（lead）的任务；
 *        非法迁移回 400 { ok:false, reason }，成员越权回 403。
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

function item(overrides: Partial<Parameters<typeof availableTransitions>[0] & {
  id: number;
  title: string;
  waitingOnTasks: { id: number; code: string; title: string; status: string }[];
}> = {}) {
  const { raci, waitingOn, status, id, title, waitingOnTasks, ...rest } = overrides as typeof overrides;
  return {
    assignment: { id: 900 + (id ?? 1), raci: raci ?? 'lead' },
    task: {
      id: id ?? 1,
      code: `T-0${id ?? 1}`,
      title: title ?? '撰写实验报告',
      status: status ?? 'todo',
      estHours: '3.00',
      dueAt: '2026-12-10T15:59:00.000Z',
      deliverableType: 'document'
    },
    waitingOn: waitingOn ?? 0,
    waitingOnTasks: waitingOnTasks ?? [],
    group: { id: 501, name: '第 1 组' },
    course: { id: 7, name: '数字图像处理' },
    ...rest
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function stubServer(opts: { tasks: object[]; onStatus?: Response }) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/me/tasks') {
        reads += 1;
        return json(200, { tasks: opts.tasks });
      }
      if (method === 'POST' && url === '/api/tasks/1/status') {
        writes.push({ method, url, body: JSON.parse(String(init?.body)) });
        return opts.onStatus ?? json(200, { ok: true });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return { writes, reads: () => reads };
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<MyTasksPage />, { wrapper });
  });
  return result;
}

const cardOf = (title: string) => screen.getByText(title).closest('article') as HTMLElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('availableTransitions：谁能把任务推到哪一步', () => {
  it('主责、依赖已就绪：可以推进；审阅中不能自己点「完成」', () => {
    expect(availableTransitions({ raci: 'lead', waitingOn: 0, status: 'todo' })).toEqual(['doing', 'blocked']);
    expect(availableTransitions({ raci: 'lead', waitingOn: 0, status: 'doing' })).toEqual(['reviewing', 'blocked']);
    expect(availableTransitions({ raci: 'lead', waitingOn: 0, status: 'blocked' })).toEqual(['doing']);
    // 完成要由审阅人、队长或教师确认
    expect(availableTransitions({ raci: 'lead', waitingOn: 0, status: 'reviewing' })).toEqual(['doing']);
    expect(availableTransitions({ raci: 'lead', waitingOn: 0, status: 'done' })).toEqual([]);
  });

  it('审阅人：只能把「审阅中」确认为完成；协作角色、或还在等前置任务：不能流转（接口会拒）', () => {
    expect(availableTransitions({ raci: 'reviewer', waitingOn: 0, status: 'reviewing' })).toEqual(['done']);
    expect(availableTransitions({ raci: 'reviewer', waitingOn: 0, status: 'doing' })).toEqual([]);
    expect(availableTransitions({ raci: 'reviewer', waitingOn: 0, status: 'todo' })).toEqual([]);
    expect(availableTransitions({ raci: 'contributor', waitingOn: 0, status: 'todo' })).toEqual([]);
    expect(availableTransitions({ raci: 'lead', waitingOn: 2, status: 'todo' })).toEqual([]);
  });

  it('按钮文案是动词短语', () => {
    expect(statusActionLabel('todo', 'doing')).toBe('开始进行');
    expect(statusActionLabel('doing', 'reviewing')).toBe('提交审阅');
    expect(statusActionLabel('doing', 'blocked')).toBe('标记阻塞');
    expect(statusActionLabel('blocked', 'doing')).toBe('恢复进行');
    expect(statusActionLabel('reviewing', 'done')).toBe('确认完成');
  });
});

describe('「我的部分」', () => {
  it('卡片写明课程与小组，点课程名进入该课程的任务页并定位到这一条（深链）', async () => {
    stubServer({ tasks: [item()] });
    await renderPage();

    expect(await screen.findByText('撰写实验报告', {}, { timeout: 5000 })).toBeTruthy();
    const card = cardOf('撰写实验报告');
    const link = within(card).getByRole('link', { name: '数字图像处理' });
    expect(link.getAttribute('href')).toBe('/dashboard/courses/7/tasks?task=1');
    expect(card.textContent).toContain('第 1 组');
  });

  it('在等的前置任务有明细：编号、标题、状态，而不只是一个数', async () => {
    stubServer({
      tasks: [
        item({
          waitingOn: 2,
          waitingOnTasks: [
            { id: 11, code: 'T-01', title: '文献调研', status: 'doing' },
            { id: 12, code: 'T-02', title: '数据采集', status: 'todo' }
          ]
        })
      ]
    });
    await renderPage();


    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(card.textContent).toContain('等待 2 个前置任务交付后开始');
    expect(card.textContent).toContain('T-01');
    expect(card.textContent).toContain('文献调研（进行中）');
    expect(card.textContent).toContain('数据采集（待启动）');
    // 还在等的时候没有「开始进行」
    expect(within(card).queryByRole('button', { name: '开始进行' })).toBeNull();
  });

  it('主责、依赖已就绪：点「提交审阅」按接口契约流转，并刷新列表', async () => {
    const { writes, reads } = stubServer({ tasks: [item({ status: 'doing' })] });
    await renderPage();


    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(within(card).getByRole('button', { name: '提交审阅' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: '标记阻塞' })).toBeTruthy();

    const readsBefore = reads();
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '提交审阅' }));
    });

    await waitFor(() =>
      expect(writes).toEqual([{ method: 'POST', url: '/api/tasks/1/status', body: { toStatus: 'reviewing' } }])
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
    expect((await screen.findByRole('status')).textContent).toContain('「撰写实验报告」现在是「审阅中」');
  });

  it('主责在审阅中：没有「完成」，说明由谁确认；可以退回', async () => {
    stubServer({ tasks: [item({ status: 'reviewing' })] });
    await renderPage();


    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(within(card).queryByRole('button', { name: /完成/ })).toBeNull();
    expect(within(card).getByRole('button', { name: '开始进行' })).toBeTruthy();
    expect(card.textContent).toContain('等审阅人、队长或教师确认完成');
  });

  it('协作角色：没有流转按钮', async () => {
    stubServer({ tasks: [item({ raci: 'contributor' })] });
    await renderPage();


    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(card.textContent).toContain('我的角色：协作');
  });

  it('审阅人：审阅中的任务可以「确认完成」，按接口契约提交；并说明不通过怎么办', async () => {
    const { writes } = stubServer({ tasks: [item({ raci: 'reviewer', status: 'reviewing' })] });
    await renderPage();

    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(card.textContent).toContain('等你审阅');
    expect(card.textContent).toContain('让主责改回进行中');
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '确认完成' }));
    });

    await waitFor(() =>
      expect(writes).toEqual([{ method: 'POST', url: '/api/tasks/1/status', body: { toStatus: 'done' } }])
    );
    expect((await screen.findByRole('status')).textContent).toContain('「撰写实验报告」现在是「已完成」');
  });

  it('审阅人：任务还没到审阅中，没有按钮可点', async () => {
    stubServer({ tasks: [item({ raci: 'reviewer', status: 'doing' })] });
    await renderPage();

    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('服务端拒绝流转：原因直接显示，不假装成功', async () => {
    stubServer({
      tasks: [item({ status: 'doing' })],
      onStatus: json(400, { ok: false, reason: '前置任务尚未完成，不能提交审阅' })
    });
    await renderPage();


    await screen.findByText('撰写实验报告', {}, { timeout: 5000 });

    const card = cardOf('撰写实验报告');
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '提交审阅' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('前置任务尚未完成，不能提交审阅');
    // 状态没有变：按钮还在，可以处理完再试
    expect(within(card).getByRole('button', { name: '提交审阅' })).toBeTruthy();
  });

  it('没有任务：说明下一步要等谁', async () => {
    stubServer({ tasks: [] });
    await renderPage();

    expect(await screen.findByText('还没有分配给你的任务', {}, { timeout: 5000 })).toBeTruthy();
  });
});
