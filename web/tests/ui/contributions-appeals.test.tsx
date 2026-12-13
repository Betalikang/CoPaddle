import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ContributionsPage from '@/app/(dashboard)/dashboard/courses/[id]/contributions/page';

/**
 * 贡献申诉的闭环（优化方案 H1：申诉无人处理）。
 *
 * 此前：学生能提交，但界面上没有处理入口；账本上不留痕迹，学生不知道有没有人看；
 * 提交与处理两端都没有通知。现在：
 *   GET  /api/appeals?courseId=&status=all        → 教师的处理列表（每条带申诉人、组、被申诉区间）
 *   POST /api/appeals/[id]/handle { status, resultNote } → 处理，resultNote 必填（1..2000）
 *   GET  /api/groups/[id]/contributions            → 每行带 appeal（最新一次申诉）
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

const GROUPS = [
  { id: 501, name: '第 1 组', members: MEMBERS },
  { id: 502, name: '第 2 组', members: [{ userId: 3, name: '王五', studentNo: '24321101431' }] }
];

const REVIEW = { id: 2, adjustedLow: '22.00', adjustedHigh: null, finalNote: '依据不足', isLocked: false };

function entry(userId: number, appeal: object | null = null) {
  return {
    userId,
    snapshotId: 900 + userId,
    comp: { 产出物: 60, 过程: 40 },
    low: 18.2,
    high: 34.5,
    confidence: 'medium',
    fairShareRatio: 0.9,
    warning: null,
    review: null,
    appeal
  };
}

const PENDING_APPEAL = {
  id: 9,
  snapshotId: 901,
  appellantId: 1,
  reason: '我负责的第三章没被统计到',
  evidenceText: '提交记录里有我合并的 PR #12',
  status: 'submitted',
  resultNote: null,
  createdAt: '2026-12-02T08:00:00.000Z',
  handledAt: null,
  appellant: { id: 1, name: '李烁', email: 'lishuo@example.edu' },
  group: { id: 502, name: '第 2 组' },
  course: { id: 7, name: '数字图像处理' },
  snapshot: { low: 18.2, high: 34.5 },
  review: REVIEW
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function ledger(entries: object[]) {
  return {
    snapshotAt: '2026-12-01T08:00:00.000Z',
    memberCount: entries.length,
    entries
  };
}

/**
 * 有状态的服务端：处理申诉后，申诉的状态与处理意见会出现在对应账本行上。
 */
function stubServer(opts: {
  myRole: string;
  meId: number;
  appeals?: object[];
  appealOnEntry?: object | null;
  handleFails?: boolean;
}) {
  const state = {
    appeals: (opts.appeals ?? []).map((a) => ({ ...(a as object) })),
    entryAppeal: opts.appealOnEntry ?? null
  };
  const writes: { method: string; url: string; body: unknown }[] = [];
  const reads: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        writes.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
      }
      if (url === '/api/courses/7') return json(200, { course: { name: '数字图像处理' }, myRole: opts.myRole });
      if (url === '/api/courses/7/groups') return json(200, { groups: GROUPS });
      if (url === '/api/auth/me') return json(200, { user: { id: opts.meId } });
      if (url.startsWith('/api/appeals?')) {
        reads.push(url);
        return json(200, { appeals: state.appeals });
      }
      if (url === '/api/groups/501/contributions' && method === 'GET') {
        // 学生用例的当前用户是 2 号：「我的申诉」挂在 2 号的账本行上
        return json(200, ledger([entry(1), entry(2, state.entryAppeal)]));
      }
      if (url === '/api/groups/502/contributions' && method === 'GET') {
        return json(200, ledger([entry(3)]));
      }
      if (method === 'POST' && url === '/api/appeals/9/handle') {
        if (opts.handleFails) return json(500, { error: '数据库连接失败' });
        const body = JSON.parse(String(init?.body)) as { status: string; resultNote: string };
        state.appeals = state.appeals.map((a) =>
          (a as { id: number }).id === 9 ? { ...a, status: body.status, resultNote: body.resultNote } : a
        );
        state.entryAppeal = { id: 9, status: body.status, resultNote: body.resultNote };
        return json(200, { appeal: { id: 9, ...body } });
      }
      if (method === 'POST' && url === '/api/contributions/902/appeal') {
        state.entryAppeal = { id: 12, status: 'submitted', resultNote: null };
        return json(201, { appeal: { id: 12 } });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return { writes, reads };
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ContributionsPage params={PARAMS} />, { wrapper });
  });
  return result;
}

/** 教师默认落在第一个组；等账本出来 */
async function waitForLedger() {
  await screen.findByText(/成员区间（1 人）|成员区间（2 人）/, {}, { timeout: 5000 });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('教师：处理申诉', () => {
  it('账本上方列出待处理的申诉，带上学生、组、被申诉区间与此前的终审', async () => {
    const { reads } = stubServer({ myRole: 'teacher', meId: 99, appeals: [PENDING_APPEAL] });
    await renderPage();

    expect(await screen.findByText('1 条待处理', {}, { timeout: 5000 })).toBeTruthy();
    expect(reads[0]).toContain('/api/appeals?courseId=7');
    // 范围限定在申诉这一条里：账本的区间行也会出现同样的数字
    const item = screen.getByText('我负责的第三章没被统计到').closest('li') as HTMLElement;
    expect(within(item).getByText('李烁')).toBeTruthy();
    expect(within(item).getByText('第 2 组')).toBeTruthy();
    expect(within(item).getByText('申诉待处理')).toBeTruthy();
    expect(within(item).getByText('18.2% – 34.5%')).toBeTruthy();
    expect(within(item).getByText(/此前的终审 22\.0% – 34\.5%/)).toBeTruthy();
  });

  it('处理：结论与意见都必填；提交到 handle 接口；成功后从待处理里消失并切到该组账本', async () => {
    const { writes } = stubServer({ myRole: 'teacher', meId: 99, appeals: [PENDING_APPEAL] });
    await renderPage();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: '处理' }, { timeout: 5000 }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('处理意见会显示在这位学生的贡献账本上');

    const submit = within(dialog).getByRole('button', { name: '提交处理结果' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    // 只写了意见、没选结论：仍然不能提交
    fireEvent.change(within(dialog).getByLabelText('处理意见'), {
      target: { value: '核对了提交记录，第三章确有遗漏' }
    });
    expect((within(dialog).getByRole('button', { name: '提交处理结果' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('radio', { name: '部分采纳' }));
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '提交处理结果' }));
    });

    await waitFor(() =>
      expect(writes).toEqual([
        {
          method: 'POST',
          url: '/api/appeals/9/handle',
          body: { status: 'partially_accepted', resultNote: '核对了提交记录，第三章确有遗漏' }
        }
      ])
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 待处理清零；页面切到了申诉所在的组
    await screen.findByText('没有待处理的申诉', {}, { timeout: 5000 });
    await screen.findByText(/贡献账本 · 第 2 组/, {}, { timeout: 5000 });
    expect(screen.getByRole('button', { name: '查看已处理（1）' })).toBeTruthy();
  });

  it('处理失败：原因留在对话框里，已选的结论与已写的意见不丢', async () => {
    stubServer({ myRole: 'teacher', meId: 99, appeals: [PENDING_APPEAL], handleFails: true });
    await renderPage();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: '处理' }, { timeout: 5000 }));
    });
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('radio', { name: '不予采纳' }));
    });
    fireEvent.change(within(dialog).getByLabelText('处理意见'), { target: { value: '证据不足以支持调整' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '提交处理结果' }));
    });

    expect(await within(dialog).findByText('处理失败：数据库连接失败')).toBeTruthy();
    expect((within(dialog).getByRole('radio', { name: '不予采纳' }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText('处理意见') as HTMLTextAreaElement).value).toBe('证据不足以支持调整');
  });

  it('没有申诉：说明这里会出现什么，而不是一片空白', async () => {
    stubServer({ myRole: 'teacher', meId: 99 });
    await renderPage();

    expect(await screen.findByText('没有待处理的申诉。', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '处理' })).toBeNull();
  });

  it('助教：没有申诉栏（列表与处理接口都不对助教开放）', async () => {
    const { reads } = stubServer({ myRole: 'assistant', meId: 98 });
    await renderPage();
    await waitForLedger();

    expect(screen.queryByText('贡献申诉')).toBeNull();
    expect(reads.some((r) => r.startsWith('/api/appeals'))).toBe(false);
  });
});

describe('学生：我的申诉', () => {
  it('提交后账本行出现「申诉待处理」，申诉入口收起', async () => {
    const { writes } = stubServer({ myRole: 'member', meId: 2 });
    await renderPage();
    await waitForLedger();

    expect(screen.queryByText('申诉待处理')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '我要申诉' }));
    });
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: '我合并的 PR #12 没被计入' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '提交申诉' }));
    });

    await waitFor(() =>
      expect(writes).toEqual([
        {
          method: 'POST',
          url: '/api/contributions/902/appeal',
          body: { reason: '我合并的 PR #12 没被计入', evidenceText: undefined }
        }
      ])
    );
    // 对话框里的回执说的是真实会发生的事
    expect(await within(dialog).findByText(/教师已收到通知/)).toBeTruthy();
    // 账本刷新后：行上有徽标，「我要申诉」不再出现
    await waitFor(() => expect(screen.getAllByText('申诉待处理').length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole('button', { name: '我要申诉' })).toBeNull());
  });

  it('教师已处理：显示结论与处理意见', async () => {
    stubServer({
      myRole: 'member',
      meId: 2,
      appealOnEntry: { id: 12, status: 'partially_accepted', resultNote: '第三章的段落已补计入' }
    });
    await renderPage();
    await waitForLedger();

    expect(screen.getByText('申诉部分采纳')).toBeTruthy();
    // 标签与意见在同一段里，分属两个节点
    const note = screen.getByText('第三章的段落已补计入').closest('p') as HTMLElement;
    expect(note.textContent).toContain('教师对申诉的处理意见：');
    expect(screen.queryByRole('button', { name: '我要申诉' })).toBeNull();
    // 队员只看自己的区间：别人行上的申诉不该出现在页面上
    expect(screen.queryByText('李烁')).toBeNull();
  });
});
