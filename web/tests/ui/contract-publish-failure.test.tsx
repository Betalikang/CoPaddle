import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import TaskContract from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-contract';

/**
 * 契约发布的反馈（优化方案 H0-4）。
 *
 * 以前这里是裸 fetch 且不判结果：403/500 也照样刷新，按钮恢复原样、没有任何提示，
 * 发布失败完全静默；而且按钮对所有角色都显示，队员点了只会得到一次没有回音的 403。
 */

const MEMBERS = [
  { userId: 1, name: '李烁', studentNo: '24321101404' },
  { userId: 2, name: '张心露', studentNo: '24321101430' }
];

const CONTRACT = {
  latest: { id: 5, version: 1, publishedAt: null },
  versions: [{ id: 5, version: 1, publishedAt: null }],
  glossary: [{ id: 1, term: '完成', definition: '指合并进主分支且通过评审', unit: null }],
  acceptances: []
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Props = Parameters<typeof TaskContract>[0];

function renderContract(overrides: Partial<Props> = {}) {
  const onPublished = vi.fn();
  const props: Props = {
    contract: CONTRACT,
    error: null,
    members: MEMBERS,
    groupId: 501,
    canPublish: true,
    onRetry: vi.fn(),
    onPublished,
    ...overrides
  };
  render(<TaskContract {...props} />);
  return { onPublished };
}

const PUBLISH = '发布契约，通知成员确认';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TaskContract 发布', () => {
  it('发布失败（403）：原因显示在面板里，不触发刷新，按钮可重试', async () => {
    let calls = 0;
    vi.mocked(fetch).mockImplementation(async () => {
      calls += 1;
      return json(403, { error: '课程已归档，只读。' });
    });
    const { onPublished } = renderContract();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: PUBLISH }));
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('发布失败：课程已归档，只读。');
    expect(onPublished).not.toHaveBeenCalled();
    // 仍是草稿，按钮恢复可点
    expect(screen.getByText('草稿')).toBeTruthy();
    const retry = screen.getByRole('button', { name: PUBLISH }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(retry);
    });
    await waitFor(() => expect(calls).toBe(2));
  });

  it('服务端返回非 JSON（网关错误页）：也能给出提示，而不是卡在发布中', async () => {
    vi.mocked(fetch).mockImplementation(
      async () => new Response('<html>bad gateway</html>', { status: 502 })
    );
    const { onPublished } = renderContract();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: PUBLISH }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('发布失败');
    expect(onPublished).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: PUBLISH }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('发布成功：显示回执并通知页面刷新', async () => {
    vi.mocked(fetch).mockImplementation(async () => json(200, { contract: { id: 5 } }));
    const { onPublished } = renderContract();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: PUBLISH }));
    });

    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    const status = await screen.findByText('契约 v1 已发布。');
    expect(status.closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('快速连点只发一次请求', async () => {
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
      const button = screen.getByRole('button', { name: PUBLISH });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await act(async () => {
      resolve(json(200, { contract: {} }));
    });

    expect(calls).toBe(1);
  });

  it('没有发布权限（队员）：不渲染发布按钮', () => {
    renderContract({ canPublish: false });
    expect(screen.queryByRole('button', { name: PUBLISH })).toBeNull();
    expect(screen.queryByRole('button', { name: /重新发布/ })).toBeNull();
  });
});
