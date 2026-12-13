import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import AlertsPage from '@/app/(dashboard)/dashboard/courses/[id]/alerts/page';
import ConflictsPage from '@/app/(dashboard)/dashboard/courses/[id]/conflicts/page';
import { pickOption } from './helpers/select';

/**
 * 最小自动调度（优化方案 H1：全站没有定时任务，健康度、冲突全靠手点）。
 *
 * 约定（已定的决策）：打开预警 / 冲突页时，在后台自动重算一次。
 *   预警页：只重算「不新鲜」的组（freshness = stale / missing，由服务端判定），有界。
 *   冲突页：对当前组自动检测一次；切到别的组再检测那个组。
 * 两者都只在人来查看时触发，不做定时器；没变化时不出声，失败了要说明数据可能不是最新的。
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

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function group(groupId: number, freshness: 'fresh' | 'stale' | 'missing', overall: number | null) {
  return {
    groupId,
    name: `第 ${groupId - 500} 组`,
    groupStatus: 'active',
    overall,
    blocked: 0,
    idle: 0,
    overload: 0,
    diagnosis: null,
    snapshotAt: null,
    snapshotAgeHours: null,
    freshness
  };
}

/** 记录所有请求；读请求按应答函数处理，写请求统一按 writeReply 应答 */
function stubServer(read: (method: string, url: string) => Response | undefined, writeReply: (url: string) => Response = () => json(200, {})) {
  const requests: { method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      requests.push({ method, url });
      if (method !== 'GET') return writeReply(url);
      const res = read(method, url);
      if (res) return res;
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return requests;
}

const posts = (requests: { method: string; url: string }[]) => requests.filter((r) => r.method !== 'GET');
const reads = (requests: { method: string; url: string }[], url: string) =>
  requests.filter((r) => r.method === 'GET' && r.url === url).length;

async function renderPage(page: ReactNode) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(page, { wrapper });
  });
  return result;
}

/** 等在途的自动重算落地 */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('预警页：打开时自动重算不新鲜的组', () => {
  function healthOverview(freshness: Array<'fresh' | 'stale' | 'missing'>) {
    const groups = freshness.map((f, i) => group(501 + i, f, f === 'fresh' ? 85 : null));
    return { groups, coverage: { total: groups.length, neverComputed: 0, stale: 0, alerting: 0 } };
  }

  it('只重算过期与从未算过的组；新鲜的组不发请求；完成后重新取数并说明做了什么', async () => {
    let overviewReads = 0;
    const requests = stubServer(
      (_method, url) => {
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/health-overview') {
          overviewReads += 1;
          return json(200, healthOverview(['fresh', 'stale', 'missing']));
        }
        return undefined;
      },
      (url) => (url.endsWith('/health') ? json(200, { snapshot: { overall: 80 } }) : json(500, {}))
    );
    await renderPage(<AlertsPage params={PARAMS} />);

    expect(await screen.findByText('第 1 组', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(posts(requests)).toHaveLength(2));
    expect(posts(requests).map((r) => r.url)).toEqual([
      '/api/groups/502/health',
      '/api/groups/503/health'
    ]);
    // 自动重算后重新取一遍总览
    expect(await screen.findByText(/打开页面时已自动重算 2 个数据不新鲜的小组/, {}, { timeout: 5000 })).toBeTruthy();
    expect(overviewReads).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/打开页面时已自动重算 2 个/).closest('[role="status"]')).toBeTruthy();
  });

  it('所有组都是新鲜的：什么都不发（自动重算是有界的）', async () => {
    const requests = stubServer(
      (_method, url) => {
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/health-overview') {
          return json(200, healthOverview(['fresh', 'fresh']));
        }
        return undefined;
      },
      () => json(500, {})
    );
    await renderPage(<AlertsPage params={PARAMS} />);
    await screen.findByText('第 1 组', {}, { timeout: 5000 });
    await settle();

    expect(posts(requests)).toHaveLength(0);
    expect(screen.queryByText(/自动重算/)).toBeNull();
  });

  it('自动重算有失败：如实说有几个失败、为什么，并指回手动按钮', async () => {
    let calls = 0;
    stubServer(
      (_method, url) => {
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/health-overview') {
          return json(200, healthOverview(['stale', 'missing']));
        }
        return undefined;
      },
      () => {
        calls += 1;
        return calls === 1
          ? json(200, { snapshot: { overall: 80 } })
          : json(503, { error: '算法服务不可用' });
      }
    );
    await renderPage(<AlertsPage params={PARAMS} />);

    const banner = await screen.findByText(/打开页面时已自动重算 1 个数据不新鲜的小组/, {}, { timeout: 5000 });
    const row = banner.closest('div') as HTMLElement;
    expect(row.textContent).toContain('1 个失败');
    expect(row.textContent).toContain('首个失败：第 2 组：算法服务不可用');
    expect(row.textContent).toContain('重新计算全班健康度');
  });

  it('手动点「重新计算全班健康度」：算全班的每一个组', async () => {
    const requests = stubServer(
      (_method, url) => {
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/health-overview') {
          return json(200, healthOverview(['fresh', 'fresh']));
        }
        return undefined;
      },
      (url) => (url.endsWith('/health') ? json(200, { snapshot: { overall: 90 } }) : json(500, {}))
    );
    await renderPage(<AlertsPage params={PARAMS} />);
    await screen.findByText('第 1 组', {}, { timeout: 5000 });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新计算全班健康度' }));
    });

    await screen.findByText(/已重算 2 个组，无失败/, {}, { timeout: 5000 });
    expect(posts(requests).map((r) => r.url)).toEqual([
      '/api/groups/501/health',
      '/api/groups/502/health'
    ]);
  });
});

describe('冲突页：打开时自动检测当前组', () => {
  const GROUPS = [
    { id: 501, name: '第 1 组', members: [{ userId: 11 }] },
    { id: 502, name: '第 2 组', members: [{ userId: 22 }] }
  ];

  function stubConflicts(opts: { myRole: string; meId: number; created?: number; fail?: boolean }) {
    let conflictReads = 0;
    const requests = stubServer(
      (_method, url) => {
        if (url === '/api/courses/7') return json(200, { myRole: opts.myRole });
        if (url === '/api/courses/7/groups') return json(200, { groups: GROUPS });
        if (url === '/api/user') return json(200, { id: opts.meId });
        if (url.startsWith('/api/groups/') && url.endsWith('/conflicts')) {
          conflictReads += 1;
          return json(200, { conflicts: [] });
        }
        return undefined;
      },
      () => (opts.fail ? json(503, { error: '算法服务不可用' }) : json(200, { created: opts.created ?? 0 }))
    );
    return { requests, conflictReads: () => conflictReads };
  }

  it('教师打开：对当前组自动检测一次；没有新增就不出声；切到别的组再检测那个组', async () => {
    const { requests } = stubConflicts({ myRole: 'teacher', meId: 99, created: 0 });
    await renderPage(<ConflictsPage params={PARAMS} />);

    await screen.findByText(/第 1 组 · 没有待处理项/, {}, { timeout: 5000 });
    await waitFor(() => expect(posts(requests)).toHaveLength(1));
    expect(posts(requests)[0].url).toBe('/api/groups/501/conflicts');
    await settle();
    // 没有新增：不弹任何回执（页头的说明文字里本来就有「自动检测」四个字，所以按角色找）
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await pickOption(screen.getByRole('combobox', { name: '查看的小组' }) as HTMLElement, '第 2 组');
    await screen.findByText(/第 2 组 · 没有待处理项/, {}, { timeout: 5000 });
    await waitFor(() => expect(posts(requests).map((r) => r.url)).toEqual([
      '/api/groups/501/conflicts',
      '/api/groups/502/conflicts'
    ]));
  });

  it('自动检测发现了新冲突：说一声新增了几条', async () => {
    stubConflicts({ myRole: 'teacher', meId: 99, created: 2 });
    await renderPage(<ConflictsPage params={PARAMS} />);

    expect(await screen.findByText('打开页面时自动检测，新增 2 条冲突', {}, { timeout: 5000 })).toBeTruthy();
  });

  it('自动检测失败：提示列表可能不是最新的，并给出原因', async () => {
    stubConflicts({ myRole: 'teacher', meId: 99, fail: true });
    await renderPage(<ConflictsPage params={PARAMS} />);

    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert.textContent).toContain('自动检测没有成功');
    expect(alert.textContent).toContain('列表可能不是最新的');
  });

  it('队长也可以触发自动检测；队员没有检测权限，打开页面不发任何写请求', async () => {
    const captain = stubConflicts({ myRole: 'captain', meId: 22 });
    await renderPage(<ConflictsPage params={PARAMS} />);
    await screen.findByText(/第 2 组 · 没有待处理项/, {}, { timeout: 5000 });
    await waitFor(() => expect(posts(captain.requests)).toHaveLength(1));
    expect(posts(captain.requests)[0].url).toBe('/api/groups/502/conflicts');
  });

  it('队员：不发写请求', async () => {
    const member = stubConflicts({ myRole: 'member', meId: 11 });
    await renderPage(<ConflictsPage params={PARAMS} />);
    await screen.findByText(/第 1 组 · 没有待处理项/, {}, { timeout: 5000 });
    await settle();

    expect(posts(member.requests)).toHaveLength(0);
  });
});
