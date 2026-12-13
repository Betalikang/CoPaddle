import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import CoursesHomePage from '@/app/(dashboard)/dashboard/page';
import CourseDetailPage from '@/app/(dashboard)/dashboard/courses/[id]/page';

/**
 * 「决策信息在决策处」的两个首页级入口（优化方案 H3-e）：
 *
 * 1. 学生打开课程工作台，第一眼要知道先做哪门课的什么——
 *    /api/me/tasks 已带课程 / 小组 / 任务状态，首页按课取最早到期的未完成项。
 * 2. 教师打开课程首页，「全班计划状态」一行一组：
 *    有没有任务计划、任务推进到哪、契约发没发（/api/courses/[id]/plan-overview，只读聚合）。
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

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
      <Suspense fallback={<div>加载中</div>}>{children}</Suspense>
    </SWRConfig>
  );
}

const PARAMS = Promise.resolve({ id: '7' });

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  // 夹具用的是固定日期（2026-12-01 / 12-08 / 12-10）：把「今天」钉在它们之后，
  // 否则真实日期一过 12-10，「逾期」判定就随运行日期漂移，测试会莫名其妙地红。
  // 只 fake Date，setTimeout/setInterval 保持真实，waitFor 不受影响。
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const COURSE = { id: 7, name: '数字图像处理', code: 'MED203', term: '2026 秋', status: 'active', myRole: 'member', memberCount: 36 };

function task(overrides: Partial<{ id: number; code: string; title: string; status: string; dueAt: string | null; courseId: number; waitingOn: number }>) {
  return {
    task: {
      id: overrides.id ?? 1,
      code: overrides.code ?? 'T-01',
      title: overrides.title ?? '撰写实验报告',
      status: overrides.status ?? 'doing',
      dueAt: overrides.dueAt ?? null
    },
    waitingOn: overrides.waitingOn ?? 0,
    course: { id: overrides.courseId ?? 7, name: overrides.courseId === 8 ? '数据分析基础' : '数字图像处理' }
  };
}

describe('课程工作台（学生）：现在要做的', () => {
  function stubHome(tasks: object[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        if (url === '/api/me/courses') return json(200, { courses: [COURSE, { ...COURSE, id: 8, name: '数据分析基础' }] });
        if (url === '/api/me/tasks') return json(200, { tasks });
        throw new Error(`测试未 stub 的请求：${url}`);
      })
    );
  }

  it('每门课取一条最早到期的未完成任务：课程名 + 任务 + 截止', async () => {
    stubHome([
      task({ dueAt: '2026-12-10T15:59:00.000Z' }),
      task({ id: 2, courseId: 8, code: 'T-05', title: '清洗数据集', dueAt: '2026-12-08T15:59:00.000Z' })
    ]);
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CoursesHomePage />, { wrapper });
    });

    const title = await screen.findByText('现在要做的', {}, { timeout: 5000 });
    const panel = title.closest('section') as HTMLElement;
    expect(panel.textContent).toContain('数字图像处理');
    expect(panel.textContent).toContain('T-01「撰写实验报告」还没完成');
    expect(panel.textContent).toContain('数据分析基础');
    expect(panel.textContent).toContain('T-05「清洗数据集」还没完成');
    // 跳转目标是该课程的任务页（待办链接；课程列表里还有同名的课程行链接，限定在面板里找）
    expect(
      within(panel).getByRole('link', { name: /数字图像处理/ }).getAttribute('href')
    ).toBe('/dashboard/courses/7/tasks');
  });

  it('逾期的排前面并标出来；阻塞与等前置的说明各自成形', async () => {
    stubHome([
      task({ dueAt: '2026-12-10T15:59:00.000Z' }),
      task({ id: 2, courseId: 8, code: 'T-02', title: '联系数据源', status: 'blocked' }),
      task({ id: 3, courseId: 8, code: 'T-03', title: '等上游', waitingOn: 2, status: 'todo' }),
      task({ id: 4, code: 'T-04', title: '昨天的活', status: 'todo', dueAt: '2026-12-01T15:59:00.000Z' })
    ]);
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CoursesHomePage />, { wrapper });
    });

    const items = await screen.findAllByRole('listitem', {}, { timeout: 5000 });
    const home = items.filter((li) => li.querySelector('a[href^="/dashboard/courses/"]'));
    // 逾期的那门课排第一，且是这一门课里最要紧的一条
    expect(home[0].textContent).toContain('昨天的活');
    expect(home[0].textContent).toContain('已逾期');
    // 阻塞比等前置更急：第二行是「被阻塞」而不是「在等前置」
    expect(home[1].textContent).toContain('被阻塞，需要处理');
    expect(home[1].textContent).not.toContain('在等');
  });

  it('全部完成（或没被分任务）的学生看到一句说明，而不是空板块', async () => {
    stubHome([task({ status: 'done' })]);
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CoursesHomePage />, { wrapper });
    });

    expect(
      await screen.findByText(/都没有待办任务——都完成了，或在等老师分组/, {}, { timeout: 5000 })
    ).toBeTruthy();
    expect(screen.queryByText('现在要做的')).toBeNull();
  });

  it('教师看不到学生待办板块（教师有自己的「准备情况」）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        if (url === '/api/me/courses') return json(200, { courses: [{ ...COURSE, myRole: 'teacher' }] });
        if (url === '/api/me/tasks') return json(200, { tasks: [] });
        throw new Error(`测试未 stub 的请求：${url}`);
      })
    );
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CoursesHomePage />, { wrapper });
    });

    await screen.findByText('数字图像处理', {}, { timeout: 5000 });
    expect(screen.queryByText('现在要做的')).toBeNull();
    expect(screen.queryByText(/都没有待办任务/)).toBeNull();
  });
});

describe('课程首页（教师）：全班计划状态总览', () => {
  function stubCourse(planGroups: object[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        if (url === '/api/courses/7') {
          return json(200, {
            course: { id: 7, name: '数字图像处理', code: 'MED203', term: '2026 秋', status: 'active', description: null },
            settings: {},
            myRole: 'teacher'
          });
        }
        if (url === '/api/courses/7/plan-overview') return json(200, { groups: planGroups });
        if (url === '/api/courses/7/readiness') {
          return json(200, {
            course: { id: 7, name: '数字图像处理', status: 'active' },
            students: { total: 36, skillCardFilled: 36, skillCardMissing: 0 },
            settings: { groupCount: 8, minGroupSize: 3, maxGroupSize: 6 },
            grouping: { planCount: 0, activeGroupCount: planGroups.length, latestRun: null },
            feasibility: { issues: [], mayFallBackToGreedy: false },
            stage: { stage: 'executing', title: '执行中', nextHref: null }
          });
        }
        throw new Error(`测试未 stub 的请求：${url}`);
      })
    );
  }

  const GROUPS = [
    { id: 501, name: '24-1-01', hasPlan: true, planValidated: true, contractPublished: true, taskTotal: 10, taskOpen: 4, taskDone: 6 },
    { id: 502, name: '24-1-02', hasPlan: true, planValidated: false, contractPublished: false, taskTotal: 8, taskOpen: 8, taskDone: 0 },
    { id: 503, name: '24-1-03', hasPlan: false, planValidated: false, contractPublished: false, taskTotal: 0, taskOpen: 0, taskDone: 0 }
  ];

  async function renderCourse() {
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CourseDetailPage params={PARAMS} />, { wrapper });
    });
    await screen.findByText('全班计划状态', {}, { timeout: 5000 });
    return result;
  }

  it('一行一组：进度、计划验证、契约发布一眼可见；点组名进该组任务页', async () => {
    stubCourse(GROUPS);
    await renderCourse();

    const panel = screen.getByText('全班计划状态').closest('section') as HTMLElement;
    expect(panel.textContent).toContain('24-1-01');
    expect(panel.textContent).toContain('4 项进行中 · 6/10 完成');
    expect(panel.textContent).toContain('60%');
    expect(panel.textContent).toContain('计划已验证');
    expect(panel.textContent).toContain('契约已发布');
    expect(panel.textContent).toContain('计划未验证');
    expect(panel.textContent).toContain('契约未发布');
    expect(panel.textContent).toContain('没有任务');
    // 组名是深链（教师直达某组的任务页）
    expect(screen.getByRole('link', { name: '24-1-02' }).getAttribute('href')).toBe('/dashboard/courses/7/tasks?group=502');
  });

  it('还没做计划的组被点名，不是只在行里藏着', async () => {
    stubCourse(GROUPS);
    await renderCourse();

    const summary = await screen.findByText(/还没有任务计划/, {}, { timeout: 5000 });
    expect(summary.textContent).toContain('24-1-03');
    expect(summary.textContent).toContain('1 个组还没有发布协作契约');
  });

  it('总览读失败：给出重试，页面其它部分不受影响', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        if (url === '/api/courses/7') {
          return json(200, {
            course: { id: 7, name: '数字图像处理', code: null, term: '2026 秋', status: 'active', description: null },
            settings: {},
            myRole: 'teacher'
          });
        }
        if (url === '/api/courses/7/plan-overview') return json(503, { error: '数据库连接失败' });
        if (url === '/api/courses/7/readiness') {
          return json(200, {
            course: { id: 7, name: '数字图像处理', status: 'active' },
            students: { total: 36, skillCardFilled: 36, skillCardMissing: 0 },
            settings: { groupCount: 8, minGroupSize: 3, maxGroupSize: 6 },
            grouping: { planCount: 0, activeGroupCount: 3, latestRun: null },
            feasibility: { issues: [], mayFallBackToGreedy: false },
            stage: { stage: 'executing', title: '执行中', nextHref: null }
          });
        }
        throw new Error(`测试未 stub 的请求：${url}`);
      })
    );
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<CourseDetailPage params={PARAMS} />, { wrapper });
    });

    expect(await screen.findByText('全班计划状态加载失败', {}, { timeout: 5000 })).toBeTruthy();
    // 「准备情况」与「下一步」都还在
    expect(screen.getByText('准备情况')).toBeTruthy();
    expect(screen.getByText('下一步')).toBeTruthy();
  });
});
