import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import TaskContract from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-contract';

/**
 * 契约签署（优化方案 H1：契约无处签署）。
 *
 * 签署的 PUT 接口一直都在，但界面上没有入口：成员只能看到「0 / N 人已签署」，而且这个数字不会变。
 * 接口契约（api/groups/[id]/contract/route.ts PUT）：
 *   body { contractId }；只能签本组已发布的版本，草稿回 400「契约尚未发布」；成功 { ok: true }。
 */

const MEMBERS = [
  { userId: 1, name: '李烁', studentNo: '24321101404' },
  { userId: 2, name: '张心露', studentNo: '24321101430' },
  { userId: 3, name: '王五', studentNo: '24321101431' }
];

const PUBLISHED = {
  latest: { id: 5, version: 2, publishedAt: '2026-12-01T08:00:00.000Z' },
  versions: [{ id: 5, version: 2, publishedAt: '2026-12-01T08:00:00.000Z' }],
  glossary: [{ id: 1, term: '完成', definition: '指合并进主分支且通过评审', unit: null }],
  acceptances: [{ userId: 1, acceptedAt: '2026-12-01T09:00:00.000Z' }]
};

const DRAFT = {
  ...PUBLISHED,
  latest: { ...PUBLISHED.latest, publishedAt: null }
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Props = Parameters<typeof TaskContract>[0];

function renderContract(overrides: Partial<Props> = {}) {
  const onSigned = vi.fn();
  const props: Props = {
    contract: PUBLISHED,
    error: null,
    members: MEMBERS,
    groupId: 501,
    myUserId: 2,
    onRetry: vi.fn(),
    onPublished: vi.fn(),
    onSigned,
    ...overrides
  };
  const view = render(<TaskContract {...props} />);
  return { onSigned, ...view };
}

/** 记录写请求的方法、地址与请求体 */
function recordWrites(respond: (url: string, body: unknown) => Response) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String((input as Request).url);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    writes.push({ method, url, body });
    return respond(url, body);
  });
  return writes;
}

const SIGN = '我已阅读，签署确认';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TaskContract 签署', () => {
  it('已发布、我是还没签的组员：提示待确认，点一下按接口契约签署，签署计数立刻更新', async () => {
    const writes = recordWrites(() => json(200, { ok: true }));
    const { onSigned } = renderContract();

    expect(screen.getByText('契约 v2 待你确认')).toBeTruthy();
    expect(screen.getByText(/待你签署，另有王五未签/)).toBeTruthy();
    // 头部计数是已签 / 全组
    expect(screen.getByText('1 / 3 人已签署')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SIGN }));
    });

    await waitFor(() => expect(onSigned).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([{ method: 'PUT', url: '/api/groups/501/contract', body: { contractId: 5 } }]);
    // 契约还没重新取回来，但界面已经按「已签」显示，不用等一次往返
    await waitFor(() => expect(screen.queryByRole('button', { name: SIGN })).toBeNull());
    expect(screen.getByText('2 / 3 人已签署')).toBeTruthy();
    expect(screen.getByText(/你已签署 · 发布于 .* · 待签署：王五/)).toBeTruthy();
    // 读屏也能知道签好了
    expect(screen.getByText('已签署协作契约 v2').closest('[role="status"]')).toBeTruthy();
  });

  it('我已经签过：没有签署按钮，待签名单里也没有我', () => {
    renderContract({ myUserId: 1 });

    expect(screen.queryByRole('button', { name: SIGN })).toBeNull();
    expect(screen.queryByText(/待你确认/)).toBeNull();
    expect(screen.getByText(/你已签署 · 发布于 .* · 待签署：张心露、王五/)).toBeTruthy();
  });

  it('全员都已签署：不再列名单', () => {
    renderContract({
      myUserId: 1,
      contract: {
        ...PUBLISHED,
        acceptances: [
          ...PUBLISHED.acceptances,
          { userId: 2, acceptedAt: '2026-12-01T10:00:00.000Z' },
          { userId: 3, acceptedAt: '2026-12-01T11:00:00.000Z' }
        ]
      }
    });

    expect(screen.getByText(/你已签署 · 发布于 .* · 全员已签署。/)).toBeTruthy();
  });

  it('教师/助教不是组员：看得到面板，但没有可签的东西', () => {
    renderContract({ myUserId: 99 });

    expect(screen.queryByRole('button', { name: SIGN })).toBeNull();
    expect(screen.queryByText(/待你/)).toBeNull();
    expect(screen.getByText(/发布于 .* · 待签署：张心露、王五/)).toBeTruthy();
  });

  it('草稿不能签：没有签署按钮', () => {
    renderContract({ contract: DRAFT });

    expect(screen.queryByRole('button', { name: SIGN })).toBeNull();
    expect(screen.getByText('草稿')).toBeTruthy();
  });

  it('签署失败（接口 400）：原因留在提示里，可以重试', async () => {
    let calls = 0;
    const writes = recordWrites(() => {
      calls += 1;
      return json(calls === 1 ? 400 : 200, calls === 1 ? { error: '契约尚未发布' } : { ok: true });
    });
    const { onSigned } = renderContract();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SIGN }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('签署失败：契约尚未发布');
    expect(onSigned).not.toHaveBeenCalled();
    // 失败后仍在待确认状态，按钮可重试
    const retry = screen.getByRole('button', { name: SIGN }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(retry);
    });
    await waitFor(() => expect(onSigned).toHaveBeenCalledTimes(1));
    expect(writes).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('快速连点只发一次签署请求', async () => {
    let resolve!: (res: Response) => void;
    let calls = 0;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((r) => {
          calls += 1;
          resolve = r;
        })
    );
    renderContract();

    await act(async () => {
      const button = screen.getByRole('button', { name: SIGN });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await act(async () => {
      resolve(json(200, { ok: true }));
    });

    expect(calls).toBe(1);
  });
});
