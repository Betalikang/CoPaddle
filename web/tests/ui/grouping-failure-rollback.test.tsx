import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import GroupingWorkbenchPage from '@/app/(dashboard)/dashboard/courses/[id]/grouping/page';

/**
 * 分组工作台「移动失败要回滚」的回归测试（优化计划 P0 / 第 8 项测试门禁）。
 *
 * 锁的是修复前那套 moveFlow 的三个缺陷：
 *
 *   1. `post()` 是 `return res.json()` 且调用方用 `res.ok` 判成败——
 *      而 HTTP 400/500 的 `{error}` 被当成正常响应体读出来，`res.ok` 恒为 undefined，
 *      于是「预演被拒」和「落库被拒」都是**静默**的：卡片没动、面板没变、也没有任何提示。
 *      现在非 2xx 一律抛 ApiError，页面必须把 describeApiError 的文案显示出来。
 *   2. 预演成功后立刻 `setLiveScores(previewRes.scores)`——卡片还停在原地，
 *      右侧「四维得分」已经显示移动后的分数。这是 P0 修的核心：
 *      面板只在 apply-move **落库成功**后才更新。
 *   3. 预演通过、落库失败时同样静默。现在要明确告知「移动未落库」，卡片与分数都不动。
 *
 * 这里不打桩 useSWR/页面内部函数，而是打桩 fetch，让真实的
 * swrFetcher → apiFetch、apiSend → ApiError 整条链路跑起来；
 * 断言的是「界面上看到了什么」，不是「组件里调了哪个 setState」。
 */

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : String(href)} {...rest}>
      {children}
    </a>
  )
}));

// 页面用 useRouter 在「选定方案」「解散分组」后跳转；测试环境没有 App Router。
const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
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

/**
 * 页面签名 `{ params: Promise<{id}> }` + React 19 的 `use(params)`：
 * promise 必须是同一实例（每次 re-render 新建会让 use() 永远挂起），
 * 且 render 必须包在 `await act(async () => …)` 里才能跑完挂起重试。
 */
const PARAMS = Promise.resolve({ id: '7' });

async function renderWorkbench() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<GroupingWorkbenchPage params={PARAMS} />, { wrapper });
  });
  // 骨架 → 真实界面：等分组卡片出现（对比表 / Tab 都会有「方案 A」字样，别用文本等）
  await screen.findByRole('group', { name: '第 1 组，2 人' }, { timeout: 5000 });
  return result;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function html(status: number, text: string) {
  return new Response(text, { status, headers: { 'Content-Type': 'text/html' } });
}

/**
 * 方案快照：四维与总分都是 90.0，组内是 101/102 与 103/104。
 * 移动 102 到第 2 组后若界面「显示」了 42.5 之类的新分数，就说明面板提前更新了。
 */
const PLAN = {
  id: 40,
  label: '方案 A',
  strategy: 'skill_first',
  totalScore: '90.0',
  scoreSkillCover: '90.0',
  scoreWeakTie: '90.0',
  scoreBalance: '90.0',
  scoreHistoryAvoid: '90.0',
  groups: [
    [101, 102],
    [103, 104]
  ]
};

const MEMBERS = [
  {
    userId: 101,
    name: '张三',
    studentNo: '2024001',
    className: '数媒本24-1',
    skills: { 编程: 5, 设计: 4, 写作: 2 }
  },
  {
    userId: 102,
    name: '李四',
    studentNo: '2024002',
    className: '数媒本24-1',
    skills: null
  },
  {
    userId: 103,
    name: '王五',
    studentNo: '2024003',
    className: '数媒本24-2',
    skills: { 调研: 3, 表达: 1 }
  },
  { userId: 104, name: '赵六', studentNo: '2024004', className: '数媒本24-2' }
];

/** 第二、三套候选方案：分维度各有强弱，供对比表用例区分「哪一维谁最好」。 */
const PLAN_B = {
  ...PLAN,
  id: 41,
  label: '方案 B',
  totalScore: '88.0',
  scoreSkillCover: '85.0',
  scoreWeakTie: '95.0'
};
const PLAN_C = {
  ...PLAN,
  id: 42,
  label: '方案 C',
  totalScore: '86.0',
  scoreBalance: '92.0'
};

/** 页面级数据（三个 GET）：角色 / 最近求解 / 已落库小组。 */
function baseRoutes(): Route[] {
  return [
    { match: /^\/api\/courses\/7$/, handler: () => json(200, { myRole: 'teacher' }) },
    {
      match: /^\/api\/courses\/7\/grouping\/latest$/,
      handler: () =>
        json(200, {
          run: { id: 9, status: 'ok', degraded: false },
          plans: [PLAN],
          synthesizedPlanIds: []
        })
    },
    {
      match: /^\/api\/courses\/7\/groups$/,
      handler: () =>
        json(200, {
          groups: [{ id: 501, name: '实践小组', status: 'active', members: MEMBERS }]
        })
    }
  ];
}

type Route = { match: RegExp; handler: (url: string, init: RequestInit) => Response };

/**
 * 按 URL 分流返回真实 Response；未 stub 的请求直接炸掉，避免静默走过默认分支。
 * `overrides` 排在 baseRoutes 前面，所以同名 URL 由用例覆盖。
 */
function stubRoutes(overrides: Route[] = [], extraRoutes: Route[] = []) {
  const routes = [...overrides, ...baseRoutes(), ...extraRoutes];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const hit = routes.find((r) => r.match.test(url));
    if (!hit) throw new Error(`测试未 stub 的请求：${url}`);
    return hit.handler(url, (init ?? {}) as RequestInit);
  });
}

/** 「点选成员 → 点目标组『移至此处』」，这是页面提供的键盘替代交互路径。 */
async function moveSelectedToGroup2() {
  fireEvent.click(screen.getByRole('button', { name: /^李四 · 2024002/ }));
  const receive = await screen.findByRole('button', { name: '把 李四 移到第 2 组' });
  await act(async () => {
    fireEvent.click(receive);
  });
}

/** 分组卡片的位置快照（aria-label 里带组号与人数）。 */
function tileLabels() {
  return screen
    .getAllByRole('group')
    .map((el) => el.getAttribute('aria-label'))
    .filter((label): label is string => Boolean(label));
}

/**
 * 「刚才的操作被拒绝」提示条里的条目文本。
 * 同一条消息在 sr-only 的 role=alert 播报区里也会出现一次，
 * 所以断言必须限定在可见提示条内，用 getByText 会撞到两份。
 */
function visibleViolations(): string[] {
  const title = screen.queryByText('刚才的操作被拒绝');
  if (!title) return [];
  const callout = title.parentElement as HTMLElement;
  return within(callout)
    .queryAllByRole('listitem')
    .map((li) => (li.textContent ?? '').replace(/\s+/g, ' ').trim());
}

beforeEach(() => {
  pushMock.mockClear();
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('分组工作台：成员资料就绪后再显示分组卡片', () => {
  it('方案先返回、成员资料稍后返回时不渲染 #id 占位卡片', async () => {
    let releaseGroups!: (response: Response) => void;
    const pendingGroups = new Promise<Response>((resolve) => {
      releaseGroups = resolve;
    });
    stubRoutes();
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/^\/api\/courses\/7\/groups$/.test(url)) return pendingGroups;
      return baseFetch(input, init);
    });

    await act(async () => {
      render(<GroupingWorkbenchPage params={PARAMS} />, { wrapper });
    });
    expect(screen.queryByRole('group', { name: /第 1 组/ })).toBeNull();
    expect(screen.queryByText('#101')).toBeNull();

    await act(async () => {
      releaseGroups(
        json(200, {
          groups: [{ id: 501, name: '实践小组', status: 'active', members: MEMBERS }]
        })
      );
    });
    expect(await screen.findByRole('group', { name: '第 1 组，2 人' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^张三 · 2024001/ })).toBeTruthy();
  });

  it('成员资料读取失败时显示独立错误与重试入口，而非匿名占位卡片', async () => {
    stubRoutes([
      {
        match: /^\/api\/courses\/7\/groups$/,
        handler: () => json(503, { error: '小组服务暂不可用' })
      }
    ]);
    await act(async () => {
      render(<GroupingWorkbenchPage params={PARAMS} />, { wrapper });
    });
    expect(await screen.findByText('加载分组成员失败')).toBeTruthy();
    expect(screen.queryByRole('group', { name: /第 1 组/ })).toBeNull();
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
  });
});

describe('分组工作台：移动失败必须回滚且说话', () => {
  it('预演 400 被拒时显示违规原因，卡片与面板分数都不动', async () => {
    stubRoutes([
      {
        match: /^\/api\/grouping\/plans\/40\/preview-move$/,
        handler: () => json(400, { error: '组内人数不符合约束（至少 2 人）' })
      }
    ]);

    await renderWorkbench();
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);

    await moveSelectedToGroup2();

    // 修复前：非 2xx 的 {error} 被当成成功体读出来，界面一声不响。
    await waitFor(() => {
      expect(visibleViolations().join('\n')).toContain('组内人数不符合约束');
    });
    // H3 起条目不再带 [PREVIEW] / [H1] 代码前缀：只说人能看懂的原因
    expect(visibleViolations().join('\n')).not.toMatch(/\[(PREVIEW|H\d|APPLY)\]/);
    // 读屏播报区也要说出「未生效」
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent ?? '').toContain('未生效');
    });

    // 卡片没动（预览失败不算移动）
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    // 面板仍是库内快照的 90.0，不能出现任何「移动后」的分数
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    expect(screen.queryByText('上次拖动的影响')).toBeNull();
  });

  it('预演服务异常（500 非 JSON 错误）也要给出可见失败反馈', async () => {
    stubRoutes([
      {
        match: /^\/api\/grouping\/plans\/40\/preview-move$/,
        handler: () => html(500, '<html><body>Internal Server Error</body></html>')
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();

    // 服务端没给 error 字段时用状态码兜底文案，而不是空白
    await waitFor(() => {
      expect(visibleViolations().join('\n')).toContain('服务暂时不可用（HTTP 500）');
    });
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    expect(screen.queryByText('上次拖动的影响')).toBeNull();
  });

  /**
   * P0 核心：预演成功 ≠ 移动成功。
   * 修复前 preview 一成功就 setLiveScores(previewRes.scores)，
   * 于是「卡片没动，但面板已显示移动后的分数」。apply 失败后界面停在
   * 那个从没生效过的分数上，教师会以为已经调过了。
   */
  it('预演成功但落库失败时：面板不显示预演分数，并明确「移动未落库」', async () => {
    stubRoutes([
      {
        match: /^\/api\/grouping\/plans\/40\/preview-move$/,
        handler: () =>
          json(200, {
            ok: true,
            deltas: { balance: -12.5, total: -47.5 },
            totalBefore: 90,
            totalAfter: 42.5,
            // 预演也会带回「移动后」的分数——页面**不允许**拿它去更新主面板
            scores: {
              skill_cover: 42.5,
              weak_tie: 42.5,
              balance: 42.5,
              history_avoid: 42.5,
              total: 42.5
            }
          })
      },
      {
        match: /^\/api\/grouping\/plans\/40\/apply-move$/,
        handler: () => json(500, { error: '写库失败' })
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();

    await waitFor(() => {
      expect(visibleViolations().join('\n')).toContain('写库失败（移动未落库）');
    });
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent ?? '').toContain('没有落库');
    });

    // 卡片仍停在原组
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    // 主面板仍是 90.0，且预演的影响面板被清掉（不允许留下「移动后」的 42.5）
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    expect(screen.queryByText(/42\.5/)).toBeNull();
  });

  it('预演与落库都成功时才更新卡片与面板（防止测试只会变红）', async () => {
    stubRoutes([
      {
        match: /^\/api\/grouping\/plans\/40\/preview-move$/,
        handler: () =>
          json(200, { ok: true, deltas: {}, totalBefore: 90, totalAfter: 88, scores: null })
      },
      {
        match: /^\/api\/grouping\/plans\/40\/apply-move$/,
        handler: (_url, init) => {
          // 落库请求必须带上这次移动的三个字段（服务端靠它重算分数）
          const body = JSON.parse(String(init.body ?? '{}'));
          expect(body).toEqual({ userId: 102, fromGroup: 0, toGroup: 1 });
          return json(200, {
            ok: true,
            groups: [[101], [102, 103, 104]],
            totalScore: 88,
            scores: {
              skill_cover: 88,
              weak_tie: 88,
              balance: 88,
              history_avoid: 88,
              total: 88
            }
          });
        }
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();

    await waitFor(() => {
      expect(tileLabels()).toEqual(['第 1 组，1 人', '第 2 组，3 人']);
    });
    expect(screen.getByText(/综合得分 88\.0/)).toBeTruthy();
    // 播报「已移动」而不是「被拒绝」
    expect(screen.getByTestId('grouping-status-live').textContent ?? '').toContain('已移动');
  });

  /*
   * 下面两条用的是服务端**真实**的拒绝形状：硬约束违规不返回非 2xx。
   *   previewMove() → { ok:false, violations, deltas, totalBefore, totalAfter, scores, groups }，HTTP 200
   *   apply-move   → { ok:false, violations }，HTTP 200
   * 上面四条只打桩了 400/500 与 ok:true，于是提交 6a08d8b 删掉 `ok:false` 判断时
   * 这份测试仍然是绿的，而违规移动会让整页崩溃（演示脚本 1:05 正好是这一幕）。
   */
  const H1_VIOLATION = { code: 'H1', message: '第 2 组人数 3 超出 [1, 2]' };

  it('预演返回 200 + ok:false（硬约束违规）：显示原因、卡片不动、不再调落库', async () => {
    let applyCalls = 0;
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: () =>
          json(200, {
            ok: false,
            violations: [H1_VIOLATION],
            deltas: { balance: -10 },
            totalBefore: 90,
            totalAfter: 80,
            scores: null,
            groups: [[101], [102, 103, 104]]
          })
      },
      {
        match: /\/apply-move$/,
        handler: () => {
          applyCalls += 1;
          return json(200, { ok: false, violations: [H1_VIOLATION] });
        }
      }
    ]);

    await renderWorkbench();
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);

    await moveSelectedToGroup2();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 原因是服务端给的人话（不带 [H1] 代码），并且贴在了出问题的那张卡片上
    expect(visibleViolations().join('\n')).toContain('第 2 组人数 3 超出 [1, 2]');
    expect(visibleViolations().join('\n')).not.toContain('[H1]');
    expect(tileLabels()[1]).toContain('存在硬约束违规');
    // 预演就没过：不允许继续落库
    expect(applyCalls).toBe(0);
    // 卡片没动（人数不变），也没有出现「上次拖动的影响」——被拒的移动不该像一次有效预演
    expect(tileLabels().map(stripViolationFlag)).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    expect(screen.queryByText('上次拖动的影响')).toBeNull();
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    // 读屏听到的是「被拒绝」，绝不是「已移动」
    expect(screen.getByRole('alert').textContent ?? '').toContain('未生效');
    expect(screen.getByTestId('grouping-status-live').textContent ?? '').not.toContain('已移动');
  });

  it('预演通过但落库返回 200 + ok:false：卡片与面板不动，明确「没有落库」', async () => {
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: () => json(200, { ok: true, deltas: {}, totalBefore: 90, totalAfter: 88, scores: null })
      },
      {
        match: /\/apply-move$/,
        handler: () => json(200, { ok: false, violations: [H1_VIOLATION] })
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(visibleViolations().join('\n')).toContain('第 2 组人数 3 超出 [1, 2]');
    // 页面还在、卡片还是原来的两组两人（修复前这里直接渲染崩溃，页面上什么都不剩）
    expect(tileLabels().map(stripViolationFlag)).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    // 被提到的那张卡片带违规标记（演示里的「卡片描红」），另一张不带
    expect(tileLabels()[1]).toContain('存在硬约束违规');
    expect(tileLabels()[0]).not.toContain('存在硬约束违规');
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent ?? '').toContain('没有落库');
    expect(screen.getByTestId('grouping-status-live').textContent ?? '').not.toContain('已移动');
  });

  /** 去掉卡片 aria-label 末尾的违规标记，只留「第 N 组，M 人」用于比对人数。 */
  function stripViolationFlag(label: string) {
    return label.replace('，存在硬约束违规', '');
  }
});

describe('分组工作台：人数约束被拒后可以改为交换', () => {
  /**
   * 各组满员时「移动」永远过不了 H1；人数不变的交换是唯一还能微调的办法。
   * swap 接口与它的预演一直在（preview-move 同时接受 { userA, userB }），此前界面上没有任何入口。
   *
   * 接口事实（lib/services/grouping.ts）：
   *   preview-move { userA, userB } → 200 + { ok, violations, deltas, scores, groups }
   *   swap          { userA, userB } → 200 + { ok:true, groups, scores } 或 200 + { ok:false, violations }
   * H1 是求解器的「组规模」约束：目标组超员、原组少于下限都报它，交换两种情况都不改变人数。
   */
  const H1 = { code: 'H1', message: '第 2 组人数 3 超出 [1, 2]' };
  const H4 = { code: 'H4', message: '第 1 组包含多个班级：数媒本24-1、数媒本24-2' };
  /** 李四（102）与王五（103）对调后的分组。 */
  const SWAPPED = [
    [101, 103],
    [102, 104]
  ];
  const SWAP_SCORES = { skill_cover: 92, weak_tie: 92, balance: 92, history_avoid: 92, total: 92 };
  const OFFER_TITLE = '直接移动会违反人数约束，可以改为交换';
  const PREVIEW = '/api/grouping/plans/40/preview-move';
  const SWAP = '/api/grouping/plans/40/swap';

  type Call = { method: string; url: string; body: unknown };

  /** 记下所有写请求（预演 / 落库 / 交换），用来断言「发了什么、没发什么」。 */
  function recordWrites(): Call[] {
    const calls: Call[] = [];
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        calls.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
      }
      return base(input, init);
    });
    return calls;
  }

  async function settle() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  const tile = (name: RegExp) => screen.getByRole('group', { name });
  /**
   * 成员 chip 的 title 是「姓名 学号 · 技能：…」：技能摘要追加在后面（H3），
   * 所以按前缀匹配，不受技能卡内容影响。
   */
  const hasMember = (tileEl: HTMLElement, title: string) =>
    Array.from(tileEl.querySelectorAll('button[title]')).some((b) =>
      (b.getAttribute('title') ?? '').startsWith(title)
    );
  const offerCallout = () => screen.getByText(OFFER_TITLE).parentElement as HTMLElement;
  const alertText = () => screen.getByRole('alert').textContent ?? '';
  const statusText = () => screen.getByTestId('grouping-status-live').textContent ?? '';

  /** 预演只认「交换」形状时被拒，其余照常。 */
  function rejectSwapPreview(violations: unknown[]) {
    return {
      match: /\/preview-move$/,
      handler: (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        return 'userA' in body
          ? json(200, { ok: false, violations, deltas: {}, totalBefore: 90, totalAfter: 90, scores: null, groups: SWAPPED })
          : json(200, { ok: false, violations: [H1], deltas: {}, totalBefore: 90, totalAfter: 80, scores: null, groups: [[101], [102, 103, 104]] });
      }
    };
  }

  it('预演因人数被拒：引用服务端原因，目标组的成员变成「与某人交换」', async () => {
    stubRoutes([rejectSwapPreview([])]);
    const calls = recordWrites();

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();

    expect(screen.getByText(OFFER_TITLE)).toBeTruthy();
    expect(offerCallout().textContent).toContain(H1.message);
    expect(offerCallout().textContent).toContain('点第 2 组里的一名成员');
    // 目标组卡片进入交换模式：成员按钮按「它实际会做的事」来命名
    const target = tile(/^第 2 组/);
    expect(within(target).getByText('点一名成员，与 李四 交换')).toBeTruthy();
    expect(within(target).getByRole('button', { name: '让 王五 与 李四 交换' })).toBeTruthy();
    expect(within(target).getByRole('button', { name: '让 赵六 与 李四 交换' })).toBeTruthy();
    // 原组不受影响：还是普通的成员按钮
    expect(within(tile(/^第 1 组/)).getByRole('button', { name: /^张三 · 2024001/ })).toBeTruthy();
    // 被拒的移动没有落库
    expect(calls.map((c) => c.url)).toEqual([PREVIEW]);
    expect(alertText()).toContain('可以改为交换');
    // 预演被拒后页面不能停在「忙碌」：此前这里漏了收尾，还原 / 移至此处 / 交换入口全被禁用
    expect((within(offerCallout()).getByRole('button', { name: '不换了' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '让 王五 与 李四 交换' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: /^还原/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '把 李四 移到第 2 组' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('点目标组里的一名成员：先预演再落库，两人对调、人数不变、播报「已交换」', async () => {
    let swapped = false;
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: (_url, init) => {
          const body = JSON.parse(String(init.body));
          return 'userA' in body
            ? json(200, { ok: true, deltas: { balance: 2 }, totalBefore: 90, totalAfter: 92, scores: SWAP_SCORES, groups: SWAPPED })
            : json(200, { ok: false, violations: [H1], deltas: {}, totalBefore: 90, totalAfter: 80, scores: null, groups: [[101], [102, 103, 104]] });
        }
      },
      {
        match: /\/swap$/,
        handler: () => {
          swapped = true;
          return json(200, { ok: true, groups: SWAPPED, totalScore: 92, scores: SWAP_SCORES });
        }
      },
      {
        // 落库后页面会重新拉取：此时方案快照应该已经是交换后的
        match: /^\/api\/courses\/7\/grouping\/latest$/,
        handler: () =>
          json(200, {
            run: { id: 9, status: 'ok', degraded: false },
            plans: [swapped ? { ...PLAN, groups: SWAPPED, totalScore: '92.0' } : PLAN],
            synthesizedPlanIds: []
          })
      }
    ]);
    const calls = recordWrites();

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '让 王五 与 李四 交换' }));
    });
    await settle();

    // 交换走的还是预演 → 落库两步，带的都是两名成员
    expect(calls).toEqual([
      { method: 'POST', url: PREVIEW, body: { userId: 102, fromGroup: 0, toGroup: 1 } },
      { method: 'POST', url: PREVIEW, body: { userA: 102, userB: 103 } },
      { method: 'POST', url: SWAP, body: { userA: 102, userB: 103 } }
    ]);
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    expect(hasMember(tile(/^第 1 组/), '王五 2024003')).toBe(true);
    expect(hasMember(tile(/^第 1 组/), '李四 2024002')).toBe(false);
    expect(hasMember(tile(/^第 2 组/), '李四 2024002')).toBe(true);
    expect(hasMember(tile(/^第 2 组/), '王五 2024003')).toBe(false);
    // 交换入口与违规提示一起收起，面板显示落库后的分数
    expect(screen.queryByText(OFFER_TITLE)).toBeNull();
    expect(screen.queryByText('刚才的操作被拒绝')).toBeNull();
    expect(screen.getByText(/综合得分 92\.0/)).toBeTruthy();
    expect(statusText()).toContain('已交换：李四 与 王五 对调');
    expect(alertText()).toBe('');
  });

  it('这一对换不了（预演被拒）：不落库、两人不动，入口保留并提示换一个人', async () => {
    stubRoutes([rejectSwapPreview([H4])]);
    const calls = recordWrites();

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '让 王五 与 李四 交换' }));
    });
    await settle();

    expect(calls.map((c) => c.url)).toEqual([PREVIEW, PREVIEW]);
    expect(hasMember(tile(/^第 1 组/), '李四 2024002')).toBe(true);
    expect(hasMember(tile(/^第 2 组/), '王五 2024003')).toBe(true);
    expect(visibleViolations().join('\n')).toContain(H4.message);
    expect(alertText()).toContain('交换被拒绝：李四 与 王五 没有交换');
    expect(alertText()).toContain('换一个人再试');
    expect(statusText()).not.toContain('已交换');
    // 入口还在：换一个人（赵六）仍然可以
    expect(screen.getByRole('button', { name: '让 赵六 与 李四 交换' })).toBeTruthy();
  });

  it('交换落库返回 200 + ok:false：两人都没动，明说「没有落库」', async () => {
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: (_url, init) => {
          const body = JSON.parse(String(init.body));
          return 'userA' in body
            ? json(200, { ok: true, deltas: {}, totalBefore: 90, totalAfter: 92, scores: SWAP_SCORES, groups: SWAPPED })
            : json(200, { ok: false, violations: [H1], deltas: {}, totalBefore: 90, totalAfter: 80, scores: null, groups: [[101], [102, 103, 104]] });
        }
      },
      { match: /\/swap$/, handler: () => json(200, { ok: false, violations: [H4] }) }
    ]);
    const calls = recordWrites();

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '让 王五 与 李四 交换' }));
    });
    await settle();

    expect(calls.map((c) => c.url)).toEqual([PREVIEW, PREVIEW, SWAP]);
    expect(tileLabels().map((l) => l.replace('，存在硬约束违规', ''))).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    expect(hasMember(tile(/^第 1 组/), '李四 2024002')).toBe(true);
    expect(hasMember(tile(/^第 2 组/), '王五 2024003')).toBe(true);
    // 预演算出的分数不能当成结果：面板还是方案库里的
    expect(screen.getByText(/综合得分 90\.0/)).toBeTruthy();
    expect(alertText()).toContain('没有落库，分组未改变');
    expect(alertText()).toContain('换一个人再试');
    expect(statusText()).not.toContain('已交换');
    expect(screen.getByText(OFFER_TITLE)).toBeTruthy();
  });

  it('交换服务异常（503 非 JSON）：同样明确「未落库」，不吞掉', async () => {
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: (_url, init) => {
          const body = JSON.parse(String(init.body));
          return 'userA' in body
            ? json(200, { ok: true, deltas: {}, totalBefore: 90, totalAfter: 92, scores: SWAP_SCORES, groups: SWAPPED })
            : json(200, { ok: false, violations: [H1], deltas: {}, totalBefore: 90, totalAfter: 80, scores: null, groups: [[101], [102, 103, 104]] });
        }
      },
      { match: /\/swap$/, handler: () => html(503, 'Bad Gateway') }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '让 王五 与 李四 交换' }));
    });
    await settle();

    expect(tileLabels().map((l) => l.replace('，存在硬约束违规', ''))).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    expect(hasMember(tile(/^第 1 组/), '李四 2024002')).toBe(true);
    expect(hasMember(tile(/^第 2 组/), '王五 2024003')).toBe(true);
    expect(alertText()).toContain('交换被拒绝：李四 与 王五 没有落库，分组未改变');
    expect(statusText()).not.toContain('已交换');
  });

  it('「不换了」：收起入口并播报；之后点目标组成员只是普通选中，不发请求', async () => {
    stubRoutes([rejectSwapPreview([])]);
    const calls = recordWrites();

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();
    await act(async () => {
      fireEvent.click(within(offerCallout()).getByRole('button', { name: '不换了' }));
    });

    expect(screen.queryByText(OFFER_TITLE)).toBeNull();
    expect(screen.queryByRole('button', { name: '让 王五 与 李四 交换' })).toBeNull();
    expect(statusText()).toContain('已取消交换');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^王五 · 2024003/ }));
    });
    expect(calls).toHaveLength(1);
    expect(statusText()).toContain('已选中 王五');
  });

  it('不是因为人数被拒（如跨班）：不提供交换入口', async () => {
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: () => json(200, { ok: false, violations: [H4], deltas: {}, totalBefore: 90, totalAfter: 80, scores: null, groups: [[101], [102, 103, 104]] })
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();

    expect(visibleViolations().join('\n')).toContain(H4.message);
    expect(screen.queryByText(OFFER_TITLE)).toBeNull();
    expect(screen.queryByRole('button', { name: /^让 .* 与 .* 交换$/ })).toBeNull();
    expect(alertText()).toContain('移动被拒绝');
    expect(alertText()).not.toContain('可以改为交换');
  });

  it('预演通过但落库因人数被拒：同样给出交换入口', async () => {
    stubRoutes([
      { match: /\/preview-move$/, handler: () => json(200, { ok: true, deltas: {}, totalBefore: 90, totalAfter: 88, scores: null }) },
      { match: /\/apply-move$/, handler: () => json(200, { ok: false, violations: [H1] }) }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();
    await settle();

    expect(screen.getByText(OFFER_TITLE)).toBeTruthy();
    expect(offerCallout().textContent).toContain(H1.message);
    expect(alertText()).toContain('没有落库');
    expect(alertText()).toContain('可以改为交换');
  });
});
describe('分组工作台：决策信息就在决策处（H3）', () => {
  function multiPlanRoutes() {
    return [
      {
        match: /^\/api\/courses\/7\/grouping\/latest$/,
        handler: () =>
          json(200, {
            run: { id: 9, status: 'ok', degraded: false },
            plans: [PLAN, PLAN_B, PLAN_C],
            synthesizedPlanIds: []
          })
      }
    ];
  }

  it('三套方案并排对比：每一维的数值可见，并列最好的那一维有标记；点方案名即切换', async () => {
    stubRoutes(multiPlanRoutes());
    await renderWorkbench();

    // 表头与首行数值
    expect(screen.getByRole('table', { name: '各候选方案的四维得分与总分对比' })).toBeTruthy();
    const table = screen.getByRole('table', { name: '各候选方案的四维得分与总分对比' });
    const text = table.textContent ?? '';
    expect(text).toContain('技能覆盖');
    expect(text).toContain('弱连接');
    expect(text).toContain('组间均衡');
    expect(text).toContain('历史规避');
    expect(text).toContain('90.0');
    expect(text).toContain('88.0');
    // 弱连接上方案 B 最好（95），均衡上方案 C 最好（92）
    expect(within(table).getAllByText('95.0').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('92.0').length).toBeGreaterThan(0);

    // 点方案 B 的名字：切换过去，行标出「当前查看」；Tab 里也有同名按钮，所以限定在表内
    await act(async () => {
      fireEvent.click(within(table).getByRole('button', { name: '方案 B' }));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(tileLabels()).toEqual(['第 1 组，2 人', '第 2 组，2 人']);
    // 可访问名里 sr-only 前有个空格（「方案 B （当前查看）」），用正则匹配
    expect(within(table).getByRole('button', { name: /方案 B\s*（当前查看）/ })).toBeTruthy();
    expect(within(table).queryByRole('button', { name: /方案 A\s*（当前查看）/ })).toBeNull();
  });

  it('只有一个方案时不显示对比表（没有可比性）', async () => {
    stubRoutes();
    await renderWorkbench();

    expect(screen.queryByRole('table', { name: '各候选方案的四维得分与总分对比' })).toBeNull();
  });

  it('成员 chip 显示技能卡上最突出的两项（自评 ≥3），没填技能卡的不显示', async () => {
    stubRoutes();
    await renderWorkbench();

    // 张三：编程 5、设计 4 → 首字「编」「设」；悬停全文含技能名
    const chip = screen.getByRole('button', { name: /^张三 · 2024001/ });
    expect(chip.textContent).toContain('编');
    expect(chip.textContent).toContain('设');
    expect(chip.getAttribute('title')).toContain('技能：编程、设计');
    // 王五：调研 3 → 只显示「调」（表达 1 低于阈值）
    const wang = screen.getByRole('button', { name: /^王五 · 2024003/ });
    expect(wang.textContent).toContain('调');
    expect(wang.textContent).not.toContain('表');
    // 李四没填技能卡：没有任何技能首字
    const li = screen.getByRole('button', { name: /^李四 · 2024002/ });
    expect(li.getAttribute('title')).not.toContain('技能：');
  });

  it('违规原因贴在出问题的那张卡片上，页顶汇总不再出现 [H1] 这类代码', async () => {
    const H1 = { code: 'H1', message: '第 2 组人数 3 超出 [1, 2]' };
    stubRoutes([
      {
        match: /\/preview-move$/,
        handler: () =>
          json(200, {
            ok: false,
            violations: [H1],
            deltas: {},
            totalBefore: 90,
            totalAfter: 80,
            scores: null,
            groups: [[101], [102, 103, 104]]
          })
      }
    ]);

    await renderWorkbench();
    await moveSelectedToGroup2();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 出问题的卡片（第 2 组）正文里有原因，没出问题的卡片没有
    const tiles = screen.getAllByRole('group');
    const tile2 = tiles.find((t) => t.getAttribute('aria-label')?.startsWith('第 2 组')) as HTMLElement;
    expect(tile2.textContent).toContain('第 2 组人数 3 超出 [1, 2]');
    const tile1 = tiles.find((t) => t.getAttribute('aria-label')?.startsWith('第 1 组')) as HTMLElement;
    expect(tile1.textContent).not.toContain('超出');
    // 页顶的汇总是人话，不是 [H1] 代码
    expect(visibleViolations().join('\n')).not.toContain('[H1]');
  });
});
