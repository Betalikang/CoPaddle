import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ConflictsPage from '@/app/(dashboard)/dashboard/courses/[id]/conflicts/page';
import { pickOption } from './helpers/select';

/**
 * 冲突中心（优化方案 H1：冲突中心对教师永远只显示第一个组）。
 *
 * 接口事实（api/groups/[id]/conflicts/route.ts）：
 *   GET  四种角色都能读，但必须是本组在册成员；
 *   POST 检测只放开 teacher/assistant/captain；resolve 同样不含 member。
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

const GROUPS = [
  { id: 501, name: '第 1 组', members: [{ userId: 11 }] },
  { id: 502, name: '第 2 组', members: [{ userId: 22 }] }
];

const OPEN_CONFLICT = {
  id: 1,
  type: 'dependency',
  severity: 'high',
  status: 'open',
  detectedBy: 'auto',
  title: '「实验报告」已延期，影响下游的「成果展示」',
  summary: null,
  detectedAt: '2026-12-01T00:00:00.000Z'
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function stubServer(opts: {
  myRole: string;
  meId: number;
  groupsFail?: boolean;
  meFail?: boolean;
  courseFail?: boolean;
  /** 501 组返回的冲突；默认一条待处理 */
  conflicts?: object[];
}) {
  const requests: { method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      requests.push({ method, url });
      if (url === '/api/courses/7') {
        return opts.courseFail ? json(500, { error: '读取课程失败' }) : json(200, { course: { name: '数字图像处理' }, myRole: opts.myRole });
      }
      if (url === '/api/courses/7/groups') {
        return opts.groupsFail ? json(500, { error: '数据库连接失败' }) : json(200, { groups: GROUPS });
      }
      if (url === '/api/user') {
        return opts.meFail ? json(500, { error: '会话服务异常' }) : json(200, { id: opts.meId });
      }
      if (url === '/api/groups/501/conflicts' && method === 'GET') {
        return json(200, { conflicts: opts.conflicts ?? [OPEN_CONFLICT] });
      }
      if (url === '/api/groups/502/conflicts' && method === 'GET') {
        return json(200, { conflicts: [] });
      }
      if (method === 'POST' && url.startsWith('/api/groups/')) return json(200, { created: 0 });
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return requests;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ConflictsPage params={PARAMS} />, { wrapper });
  });
  return result;
}

/** 让在途请求落地 */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('冲突中心：看哪个组', () => {
  it('教师：有组切换器，切换后加载的是所选组的冲突', async () => {
    const requests = stubServer({ myRole: 'teacher', meId: 99 });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    const switcher = screen.getByRole('combobox', { name: '查看的小组' }) as HTMLElement;
    expect(switcher.textContent).toContain('第 1 组');
    expect(screen.getByText(/第 1 组 · 1 条待处理/)).toBeTruthy();

    await pickOption(switcher, '第 2 组');
    await settle();

    // 读请求至少一次：切组后页面还会自动检测一次、并在检测后刷新，所以可能不止一次
    expect(
      requests.filter((r) => r.method === 'GET' && r.url === '/api/groups/502/conflicts').length
    ).toBeGreaterThanOrEqual(1);
    await screen.findByText(/第 2 组 · 没有待处理项/, {}, { timeout: 5000 });
    expect(screen.queryByText(OPEN_CONFLICT.title)).toBeNull();
  });

  it('教师切换组时，上一组没提交的备注不会跟过去', async () => {
    stubServer({ myRole: 'teacher', meId: 99 });
    await renderPage();

    const note = (await screen.findByPlaceholderText('处理备注（可选）', {}, { timeout: 5000 })) as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: '写了一半的备注' } });
    expect(note.value).toBe('写了一半的备注');

    await pickOption(screen.getByRole('combobox', { name: '查看的小组' }) as HTMLElement, '第 2 组');
    await settle();
    await pickOption(screen.getByRole('combobox', { name: '查看的小组' }) as HTMLElement, '第 1 组');
    await settle();

    const again = (await screen.findByPlaceholderText('处理备注（可选）', {}, { timeout: 5000 })) as HTMLTextAreaElement;
    expect(again.value).toBe('');
  });

  it('队长：没有切换器，直接看本组', async () => {
    const requests = stubServer({ myRole: 'captain', meId: 22 });
    await renderPage();

    await screen.findByText(/第 2 组 · 没有待处理项/, {}, { timeout: 5000 });
    expect(screen.queryByRole('combobox', { name: '查看的小组' })).toBeNull();
    expect(requests.some((r) => r.url === '/api/groups/501/conflicts')).toBe(false);
  });

  it('没被分组的学生：说明还没分组，而不是兜底到别组再报「加载失败」', async () => {
    const requests = stubServer({ myRole: 'member', meId: 777 });
    await renderPage();

    expect(await screen.findByText(/你还没有被分到小组/, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/加载失败/)).toBeNull();
    expect(requests.some((r) => r.url.includes('/conflicts'))).toBe(false);
  });

  it('小组列表读取失败：显示加载失败，而不是「还没有分组」', async () => {
    stubServer({ myRole: 'teacher', meId: 99, groupsFail: true });
    await renderPage();

    expect(await screen.findByText('小组列表加载失败', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/还没有分组/)).toBeNull();
  });

  it('当前用户读取失败：说明无法确定所在的小组，可以重试', async () => {
    stubServer({ myRole: 'member', meId: 11, meFail: true });
    await renderPage();

    expect(await screen.findByText('无法确定你所在的小组', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/你还没有被分到小组/)).toBeNull();
  });

  it('课程角色读取失败：按队员处理并给出重试入口，页面还在', async () => {
    stubServer({ myRole: 'member', meId: 11, courseFail: true });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('课程角色读取失败')).toBeTruthy();
    // 角色未知：不显示检测与处理按钮
    expect(screen.queryByRole('button', { name: /立即检测/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '退回对齐契约' })).toBeNull();
  });
});

describe('冲突中心：谁能操作', () => {
  it('队员：看得到本组冲突，但没有检测与处理按钮，并说明由谁处理', async () => {
    stubServer({ myRole: 'member', meId: 11 });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /立即检测/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '退回对齐契约' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重指派' })).toBeNull();
    expect(screen.queryByRole('button', { name: '忽略' })).toBeNull();
    expect(screen.getByText(/冲突由队长或教师处理/)).toBeTruthy();
  });

  it('队长：可以检测与处理', async () => {
    const requests = stubServer({ myRole: 'captain', meId: 11 });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /立即检测/ }));
    });

    await screen.findByText('检测完成，新增 0 条', {}, { timeout: 5000 });
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/groups/501/conflicts')).toBe(true);
    expect(screen.getByRole('button', { name: '退回对齐契约' })).toBeTruthy();
  });
});

describe('冲突中心：默认只看待处理（H3）', () => {
  const RESOLVED = {
    ...OPEN_CONFLICT,
    id: 2,
    status: 'resolved',
    title: '已解决的那条旧冲突'
  };

  it('已解决的历史默认不出现；点「显示已处理」才出现', async () => {
    stubServer({ myRole: 'captain', meId: 11, conflicts: [OPEN_CONFLICT, RESOLVED] });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText('已解决的那条旧冲突')).toBeNull();
    expect(screen.getByRole('button', { name: '显示已处理（1）' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示已处理（1）' }));
    });

    expect(screen.getByText('已解决的那条旧冲突')).toBeTruthy();
    expect(screen.getByRole('button', { name: '只看待处理' })).toBeTruthy();
    // 标题如实地反映了当前列表
    expect(screen.getByText('全部冲突（2）')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '只看待处理' }));
    });
    expect(screen.queryByText('已解决的那条旧冲突')).toBeNull();
    expect(screen.getByText('待处理冲突（1）')).toBeTruthy();
  });

  it('没有历史记录时不显示切换按钮', async () => {
    stubServer({ myRole: 'captain', meId: 11, conflicts: [OPEN_CONFLICT] });
    await renderPage();

    expect(await screen.findByText(OPEN_CONFLICT.title, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /显示已处理/ })).toBeNull();
  });
});
