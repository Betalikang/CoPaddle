import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Component, useState, type ReactNode } from 'react';
import RootError from '@/app/error';
import DashboardError from '@/app/(dashboard)/dashboard/error';
import { ConfirmDialog } from '@/components/confirm-dialog';

/**
 * 渲染出错时的兜底（优化方案 H0-6）。
 *
 * 没有这两处 error.tsx 时，一次渲染异常会把整个标签页变成 Next 默认的整屏报错。
 * 真实环境里由 Next 把 error/reset 交给它们；这里用一个最小的边界喂同样的 props，
 * 验证的是组件契约：说明发生了什么、重试会调 reset、有回得去的路。
 */

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // 每条用例都从「会崩」的状态开始：上一条点了重试后会把开关关掉
  shouldThrow = true;
  // 边界会把错误打到控制台（那是给开发者看的），测试里收起来
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 与 Next 的 error.tsx 约定一致：子树抛错时渲染 fallback(error, reset)，reset 后重新渲染子树。 */
class Boundary extends Component<
  { fallback: (error: Error, reset: () => void) => ReactNode; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    return error ? this.props.fallback(error, () => this.setState({ error: null })) : this.props.children;
  }
}

let shouldThrow = true;

function FragilePage() {
  if (shouldThrow) throw new Error('渲染炸了');
  return <div>页面恢复了</div>;
}

function mountBoundary(Fallback: typeof DashboardError | typeof RootError) {
  render(
    <Boundary fallback={(error, reset) => <Fallback error={error} reset={reset} />}>
      <FragilePage />
    </Boundary>
  );
}

describe('错误边界兜底', () => {
  it('工作台边界：说明出了问题、不甩错误原文，重试后页面回来', () => {
    mountBoundary(DashboardError);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('这个页面出了点问题');
    expect(alert.textContent).not.toContain('渲染炸了');
    // 错误仍然进控制台，方便排查
    expect(consoleError).toHaveBeenCalled();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(screen.getByText('页面恢复了')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('兜底里有回课程工作台的路：崩溃后不必关标签页重来', () => {
    mountBoundary(DashboardError);
    expect(screen.getByRole('link', { name: '返回课程工作台' }).getAttribute('href')).toBe('/dashboard');
  });

  it('根级边界与工作台边界是同一份兜底', () => {
    mountBoundary(RootError);
    expect(screen.getByRole('alert').textContent).toContain('这个页面出了点问题');
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });
});

describe('ConfirmDialog', () => {
  function Harness({ busy }: { busy: boolean }) {
    const [open, setOpen] = useState(true);
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        busy={busy}
        tone="danger"
        title="重新计算已锁定的终审结果？"
        description="本组有 2 条终审结果已锁定。"
        confirmLabel="重新计算"
        onConfirm={() => setOpen(false)}
      />
    );
  }

  it('标题说明「对什么做什么」，确认按钮是动词而不是「确定」', () => {
    render(<Harness busy={false} />);
    const dialog = screen.getByRole('dialog', { name: '重新计算已锁定的终审结果？' });
    expect(dialog.textContent).toContain('本组有 2 条终审结果已锁定。');
    expect(screen.getByRole('button', { name: '重新计算' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确定' })).toBeNull();
  });

  it('取消或按 Esc 关闭', async () => {
    render(<Harness busy={false} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('请求在途（busy）：取消、确认、Esc 都关不掉，避免返回后落到已卸载的组件', () => {
    render(<Harness busy={true} />);
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '重新计算' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
