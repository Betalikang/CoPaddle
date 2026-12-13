import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ContributionsPage from '@/app/(dashboard)/dashboard/courses/[id]/contributions/page';

/**
 * 贡献账本「重新计算」的守卫（优化方案 H0-3 → H2 补全）与「锁定」的确认。
 *
 * 重算会插入全新一批快照，而账本只展示最新一批：旧快照上教师的终审调整与锁定
 * 会从账本上消失，新快照处于未锁定状态。原来任何人点一下就冲掉了，没有任何提示，
 * 队长也能触发。现在：
 *   - 这一批上有教师终审（不论是否锁定）→ 服务端 409 + code=REVIEW_CONFIRM_REQUIRED，
 *     页面先确认（写明真数字），再带 force 重发；
 *   - 队长只在本组还没有教师终审结果时能看到「重新计算」；队员看不到；
 *   - 「批量锁定终审」从原生 confirm 换成页面内的确认框。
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

const MEMBERS = [
  { userId: 1, name: '李烁', studentNo: '24321101404' },
  { userId: 2, name: '张心露', studentNo: '24321101430' }
];

function ledger(review: object | null) {
  return {
    snapshotAt: '2026-12-01T08:00:00.000Z',
    memberCount: MEMBERS.length,
    entries: [
      {
        userId: 1,
        snapshotId: 900,
        comp: { 产出物: 60, 过程: 40 },
        low: 18.2,
        high: 34.5,
        confidence: 'medium',
        fairShareRatio: 0.9,
        warning: null,
        review
      }
    ]
  };
}

const LOCKED = { id: 1, adjustedLow: '20.00', adjustedHigh: null, finalNote: null, isLocked: true };
const ADJUSTED = { id: 2, adjustedLow: '22.00', adjustedHigh: null, finalNote: '依据不足', isLocked: false };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type PostHandler = (init: RequestInit | undefined) => Response;

/** 服务端的确认要求：code + 真数字（与 api/groups/[id]/contributions/route.ts 的返回一致）。 */
function confirmRequired(reviewed: number, locked: number) {
  return json(409, {
    error: `本组这一批贡献上有 ${reviewed} 条教师终审调整。`,
    code: 'REVIEW_CONFIRM_REQUIRED',
    reviewed,
    locked
  });
}

function stubServer(opts: {
  myRole: string;
  meId: number;
  review: object | null;
  onPost: PostHandler;
  onLock?: PostHandler;
  onReview?: PostHandler;
  groupsFail?: boolean;
  meFail?: boolean;
}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7') return json(200, { course: { name: '数字图像' }, myRole: opts.myRole });
      if (url === '/api/courses/7/groups') {
        return opts.groupsFail
          ? json(503, { error: '小组服务暂不可用' })
          : json(200, { groups: [{ id: 501, name: '24-1-01', members: MEMBERS }] });
      }
      if (url === '/api/auth/me') {
        return opts.meFail ? json(500, { error: '会话服务异常' }) : json(200, { user: { id: opts.meId } });
      }
      // 教师视角下账本上方还有一栏申诉处理（优化方案 H1）
      if (url.startsWith('/api/appeals?')) return json(200, { appeals: [] });
      if (url === '/api/groups/501/contributions' && method === 'GET') {
        return json(200, ledger(opts.review));
      }
      if (url === '/api/groups/501/contributions' && method === 'POST') return opts.onPost(init);
      if (url === '/api/groups/501/contributions/lock' && method === 'POST') {
        return opts.onLock ? opts.onLock(init) : json(200, { locked: 1 });
      }
      if (/^\/api\/contributions\/\d+\/review$/.test(url) && method === 'POST') {
        return opts.onReview ? opts.onReview(init) : json(200, { review: { id: 1 } });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
}

async function renderPage(opts: { skipLedgerWait?: boolean } = {}) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ContributionsPage params={PARAMS} />, { wrapper });
  });
  if (!opts.skipLedgerWait) {
    await screen.findByText('贡献账本 · 24-1-01', {}, { timeout: 5000 });
  }
  return result;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('贡献账本：重新计算的守卫', () => {
  it('教师重算已锁定的组：先确认（写明几条、其中几条锁定），确认后带 force 重发', async () => {
    const posts: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: LOCKED,
      onPost: (init) => {
        posts.push(JSON.parse(String(init?.body ?? 'null')));
        return posts.length === 1 ? confirmRequired(2, 1) : json(201, { snapshotCount: 2, peerMissing: true });
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
    });

    // 只发了一次、且没带 force；先出现确认框而不是直接重算
    expect(posts).toEqual([{}]);
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    const text = dialog.textContent ?? '';
    expect(text).toContain('本组这一批贡献上有 2 条教师终审调整');
    expect(text).toContain('其中 1 条已锁定');
    expect(text).toContain('需要重新终审');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '重新计算' }));
    });

    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ force: true });
    expect(await screen.findByText('已重新计算贡献区间')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('只有未锁定的教师调整：同样要先确认——此前这种组点一下就冲掉了', async () => {
    const posts: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: ADJUSTED,
      onPost: (init) => {
        posts.push(JSON.parse(String(init?.body ?? 'null')));
        return posts.length === 1 ? confirmRequired(1, 0) : json(201, { snapshotCount: 2, peerMissing: false });
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
    });

    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    const text = dialog.textContent ?? '';
    expect(text).toContain('本组这一批贡献上有 1 条教师终审调整');
    // 没有锁定的就不说锁定：数字必须是真的
    expect(text).not.toContain('已锁定');
    expect(posts).toEqual([{}]);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '重新计算' }));
    });

    await waitFor(() => expect(posts).toEqual([{}, { force: true }]));
  });

  it('教师点「取消」：不重算，账本保持原样', async () => {
    const posts: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: LOCKED,
      onPost: (init) => {
        posts.push(JSON.parse(String(init?.body ?? 'null')));
        return confirmRequired(1, 1);
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
    });
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    });
    await settle();

    expect(posts).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    // 已锁定徽标还在
    expect(screen.getByText('已锁定')).toBeTruthy();
  });

  it('这一批上没有任何教师终审：教师重算不需要确认', async () => {
    const posts: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: null,
      onPost: (init) => {
        posts.push(JSON.parse(String(init?.body ?? 'null')));
        return json(201, { snapshotCount: 2, peerMissing: false });
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
    });

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('已重新计算贡献区间')).toBeTruthy();
  });

  it('队长：本组已有教师终审结果时没有「重新计算」', async () => {
    stubServer({ myRole: 'captain', meId: 1, review: ADJUSTED, onPost: () => json(201, {}) });
    await renderPage();

    expect(screen.queryByRole('button', { name: '重新计算' })).toBeNull();
  });

  it('队长：本组还没有教师终审结果时可以重算', async () => {
    stubServer({ myRole: 'captain', meId: 1, review: null, onPost: () => json(201, {}) });
    await renderPage();

    expect(screen.getByRole('button', { name: '重新计算' })).toBeTruthy();
  });

  it('队员：没有「重新计算」，也没有「批量锁定终审」', async () => {
    stubServer({ myRole: 'member', meId: 2, review: null, onPost: () => json(201, {}) });
    await renderPage();

    expect(screen.queryByRole('button', { name: '重新计算' })).toBeNull();
    expect(screen.queryByRole('button', { name: /批量锁定终审/ })).toBeNull();
  });

  it('小组列表读取失败：显示加载失败，而不是「还没有分组」', async () => {
    stubServer({ myRole: 'teacher', meId: 99, review: null, onPost: () => json(201, {}), groupsFail: true });
    await renderPage({ skipLedgerWait: true });

    expect(await screen.findByText('小组列表加载失败', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/还没有分组/)).toBeNull();
  });

  it('当前用户读取失败：说明无法确定所在的小组，可以重试', async () => {
    stubServer({ myRole: 'member', meId: 2, review: null, onPost: () => json(201, {}), meFail: true });
    await renderPage({ skipLedgerWait: true });

    expect(await screen.findByText('无法确定你所在的小组', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/还没有贡献快照/)).toBeNull();
  });
});

describe('贡献账本：批量锁定终审', () => {
  it('先在页面内确认（不是原生弹窗），说清撤不回来；确认后才发请求', async () => {
    // happy-dom 没有 confirm：补一个「一调用就炸」的，原生弹窗只要出现这条用例就会失败
    vi.stubGlobal('confirm', () => {
      throw new Error('用了原生 confirm');
    });
    const locks: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: ADJUSTED,
      onPost: () => json(201, {}),
      onLock: () => {
        locks.push('called');
        return json(200, { locked: 2 });
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /批量锁定终审/ }));
    });
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    expect(dialog.textContent).toContain('锁定后不能再调整任何成员的贡献区间');
    expect(locks).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '锁定' }));
    });

    await waitFor(() => expect(locks).toHaveLength(1));
    expect(await screen.findByText('已锁定 2 条终审结果')).toBeTruthy();
  });

  it('取消：不发请求，调整还能继续改', async () => {
    const locks: unknown[] = [];
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: ADJUSTED,
      onPost: () => json(201, {}),
      onLock: () => {
        locks.push('called');
        return json(200, { locked: 2 });
      }
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /批量锁定终审/ }));
    });
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    });
    await settle();

    expect(locks).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('锁定失败：原因显示出来，不假装成功', async () => {
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: ADJUSTED,
      onPost: () => json(201, {}),
      onLock: () => json(409, { error: '课程已归档，只读。' })
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /批量锁定终审/ }));
    });
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '锁定' }));
    });

    expect(await screen.findByText(/课程已归档，只读。/)).toBeTruthy();
    expect(screen.queryByText(/已锁定 \d+ 条终审结果/)).toBeNull();
  });
});

describe('贡献账本：终审与证据（H3）', () => {
  it('均分线：按人数均摊显示在区间条旁', async () => {
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: null,
      onPost: () => json(201, {})
    });
    await renderPage();

    // 两条账目（fixture 里 memberCount 2、entries 1——页面按 entries.length 算）
    expect(await screen.findByText(/均分线 \d+\.\d+%（\d+ 人均摊）/, {}, { timeout: 5000 })).toBeTruthy();
  });

  it('终审偏离系统建议超过 20 个百分点：评语必填，不填不能保存', async () => {
    stubServer({
      myRole: 'teacher',
      meId: 99,
      review: null,
      onPost: () => json(201, {}),
      onReview: () => json(200, { review: { id: 1 } })
    });
    await renderPage();

    // 打开终审（系统建议 18.2 – 34.5）
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '终审调整' }));
    });
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 });

    // 微调（±5）：评语仍是可选
    fireEvent.change(within(dialog).getByLabelText('上限 %'), { target: { value: '30' } });
    expect(within(dialog).queryByText(/（必填）/)).toBeNull();

    // 大幅偏离（上限提到 60，偏离 25.5）：评语变必填，保存被拦
    fireEvent.change(within(dialog).getByLabelText('上限 %'), { target: { value: '60' } });
    expect(await within(dialog).findByText(/（必填）/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '保存终审' }));
    });
    expect(
      await within(dialog).findByText(/偏离系统建议超过 20 个百分点，请填写调整依据/)
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();

    // 填了依据后可以保存
    fireEvent.change(within(dialog).getByRole('textbox', { name: /评语/ }), { target: { value: '多次缺勤，证据不足' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '保存终审' }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
