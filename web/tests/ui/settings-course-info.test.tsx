import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import CourseSettingsPage from '@/app/(dashboard)/dashboard/courses/[id]/settings/page';

/**
 * 课程基本信息、状态与跨班开关（优化方案 H1：课程不能改名、激活、归档）。
 *
 * 接口事实：
 *   PATCH /api/courses/[id]        teacher/assistant；{ name?, code?, term?, description?, status? } → { course }
 *                                  刻意不带只读限制，归档的课程正是靠它恢复。
 *   PATCH /api/courses/[id]/settings 的 allowCrossClass 会传给求解器（不允许时是硬约束 H4：
 *                                  同一组只能有一个行政班）。
 * 课程概览页写着「需要继续上课就先把课程改回进行中」，此前全站没有任何地方能改。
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

const COURSE = {
  id: 7,
  name: '数字图像处理',
  code: 'CS3620',
  term: '2026 秋',
  description: '图像增强、复原与分割',
  status: 'active'
};

const SETTINGS = {
  groupCount: 8,
  minGroupSize: 3,
  maxGroupSize: 6,
  allowCrossClass: false,
  wSkillCover: '1.20',
  wWeakTie: '0.80',
  wBalance: '1.00',
  wHistoryAvoid: '1.00',
  wArtifact: '0.50',
  wProcess: '0.30',
  wPeer: '0.20',
  fairShareThreshold: '0.14',
  delayTriggerDays: 2,
  idleTriggerDays: 3
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type CoursePatch = Record<string, unknown>;

/** 模拟服务端：有状态，保存后的值之后的 GET 能读回来。 */
function stubServer(opts: { course?: typeof COURSE; coursePatchFails?: boolean; students?: number; rosterFail?: boolean } = {}) {
  let course = { ...COURSE, ...(opts.course ?? {}) };
  let settings = { ...SETTINGS };
  const coursePatches: CoursePatch[] = [];
  const settingsPatches: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      const body = method === 'GET' ? null : JSON.parse(String(init?.body ?? 'null'));
      if (url === '/api/courses/7' && method === 'GET') {
        return json(200, { course, settings, myRole: 'teacher' });
      }
      if (url === '/api/courses/7' && method === 'PATCH') {
        coursePatches.push(body as CoursePatch);
        if (opts.coursePatchFails) return json(500, { error: '数据库连接失败' });
        course = { ...course, ...(body as object) };
        return json(200, { course });
      }
      if (url === '/api/courses/7/settings' && method === 'GET') {
        return json(200, { settings, myRole: 'teacher' });
      }
      if (url === '/api/courses/7/settings' && method === 'PATCH') {
        settingsPatches.push(body as Record<string, unknown>);
        settings = { ...settings, ...(body as object) };
        return json(200, { settings });
      }
      if (url === '/api/courses/7/enrollments') {
        if (opts.rosterFail) return json(503, { error: '名单服务暂不可用' });
        const students = opts.students ?? 36;
        return json(200, { enrollments: Array.from({ length: students }, (_, i) => ({ id: i, role: 'member' })) });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return { coursePatches, settingsPatches };
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<CourseSettingsPage params={PARAMS} />, { wrapper });
  });
  await screen.findByDisplayValue('数字图像处理', {}, { timeout: 5000 });
  return result;
}

const input = (id: string) => document.getElementById(id) as HTMLInputElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('课程基本信息', () => {
  it('只提交改过的字段；保存后值留在屏幕上；再改动时「已保存」让位', async () => {
    const { coursePatches } = stubServer();
    await renderPage();

    expect(input('course-info-code').value).toBe('CS3620');
    const save = screen.getByRole('button', { name: '保存基本信息' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(input('course-info-name'), { target: { value: '数字图像处理（2026 秋）' } });
    expect((screen.getByRole('button', { name: '保存基本信息' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存基本信息' }));
    });

    await waitFor(() => expect(coursePatches).toEqual([{ name: '数字图像处理（2026 秋）' }]));
    expect(await screen.findByText('已保存')).toBeTruthy();
    // 保存后的值留在屏幕上，不回弹
    expect(input('course-info-name').value).toBe('数字图像处理（2026 秋）');

    fireEvent.change(input('course-info-term'), { target: { value: '2027 春' } });
    expect(screen.queryByText('已保存')).toBeNull();
  });

  it('名称清空：不能保存，并说明原因', async () => {
    const { coursePatches } = stubServer();
    await renderPage();

    fireEvent.change(input('course-info-name'), { target: { value: '  ' } });
    expect(screen.getByText(/课程名称不能为空/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '保存基本信息' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '重置基本信息' }));
    expect(input('course-info-name').value).toBe('数字图像处理');
    expect(coursePatches).toHaveLength(0);
  });

  it('保存失败：原因就地显示，已填的内容不丢', async () => {
    stubServer({ coursePatchFails: true });
    await renderPage();

    fireEvent.change(input('course-info-description'), { target: { value: '新增了分割一章' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存基本信息' }));
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('数据库连接失败');
    expect(input('course-info-description').value).toBe('新增了分割一章');
  });
});

describe('课程状态', () => {
  it('归档前先确认并说明后果；取消不发起请求', async () => {
    const { coursePatches } = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '归档课程' }));
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('归档「数字图像处理」？');
    expect(dialog.textContent).toContain('学生不能再提交任务');
    expect(dialog.textContent).toContain('随时可以恢复为进行中');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(coursePatches).toHaveLength(0);
  });

  it('确认归档：状态变成已归档，入口换成「恢复为进行中」', async () => {
    const { coursePatches } = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '归档课程' }));
    });
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '归档课程' }));
    });

    await waitFor(() => expect(coursePatches).toEqual([{ status: 'archived' }]));
    expect(await screen.findByText('已归档', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('课程已归档，现在是只读的')).toBeTruthy();
    expect(screen.getByRole('button', { name: '恢复为进行中' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '归档课程' })).toBeNull();
  });

  it('已归档的课程：一键恢复为进行中，不需要确认', async () => {
    const { coursePatches } = stubServer({ course: { ...COURSE, status: 'archived' } });
    await renderPage();

    expect(screen.getByText('已归档')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '恢复为进行中' }));
    });

    await waitFor(() => expect(coursePatches).toEqual([{ status: 'active' }]));
    expect(await screen.findByText('课程已恢复为进行中', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: '归档课程' })).toBeTruthy();
  });
});

describe('允许跨班分组', () => {
  it('随分组策略一起保存，保存后保持勾选', async () => {
    const { settingsPatches } = stubServer();
    await renderPage();

    const box = screen.getByRole('checkbox', { name: /允许跨班分组/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    await act(async () => {
      fireEvent.click(box);
    });
    expect((screen.getByRole('button', { name: '保存分组策略' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存分组策略' }));
    });

    await waitFor(() => expect(settingsPatches).toHaveLength(1));
    expect(settingsPatches[0].allowCrossClass).toBe(true);
    await waitFor(() => expect((screen.getByRole('checkbox', { name: /允许跨班分组/ }) as HTMLInputElement).checked).toBe(true));
  });
});

describe('分组规模可行性预览（H3）', () => {
  it('按在册学生数当场算：可行的组合说明可行', async () => {
    stubServer({ students: 36 });
    await renderPage();

    // 8 组 × 每组 3–6 人：36 人在 24–48 之间 → 可行
    expect(
      await screen.findByText('按在册学生 36 人：8 组 × 每组 3–6 人可行。', {}, { timeout: 5000 })
    ).toBeTruthy();
  });

  it('装不下的组合当场指出，并给出可行的组数范围', async () => {
    stubServer({ students: 10 });
    await renderPage();

    // 8 组 × 每组 3–6 人：最少要 24 人，装不下；可行组数 2–3
    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert.textContent).toContain('10 人');
    expect(alert.textContent).toContain('8 组 × 每组 3–6 人装不下');
    expect(alert.textContent).toContain('需要 2–3 组');
  });

  it('读不到名单时不下结论，只说明读不到', async () => {
    stubServer({ rosterFail: true });
    await renderPage();

    expect(await screen.findByText(/读不到名单规模/, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
