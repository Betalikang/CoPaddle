import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { EditTaskDialog, type TaskEditPatch } from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-dialogs';
import type { Task } from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-shared';
import GroupTasksPage from '@/app/(dashboard)/dashboard/courses/[id]/tasks/page';
import { pickOption } from './helpers/select';

/**
 * 任务编辑（优化方案 H1：任务建后不可编辑）。
 *
 * PATCH /api/tasks/[id] 一直都在，但界面上没有任何入口：标题写错、截止时间调整
 * 只能删了重建，而删除会连带删掉指派与状态记录。
 *
 * 接口契约（lib/validation/tasks.ts updateTaskSchema）：
 *   title 1..200；description ≤5000；estHours (0, 200]；dueAt 为 ISO 时间或 null；
 *   空补丁被拒（400「没有需要修改的字段」）——所以对话框只提交改过的字段。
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

// DAG 走 next/dynamic + reactflow，测试里换成占位
vi.mock('@/app/(dashboard)/dashboard/courses/[id]/tasks/task-dag', () => ({
  default: () => <div data-testid="task-dag" />
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
      <Suspense fallback={<div>加载中</div>}>{children}</Suspense>
    </SWRConfig>
  );
}

const PARAMS = Promise.resolve({ id: '7' });

const TASK: Task = {
  id: 42,
  code: 'T-01',
  title: '文献调研',
  description: '梳理近五年的相关论文',
  milestone: null,
  orderIndex: 0,
  status: 'todo',
  estHours: '3.00',
  actualHours: null,
  dueAt: '2026-12-10T15:59:00.000Z',
  deliverableType: 'document',
  priority: 'normal',
  onCriticalPath: false,
  blockedReason: null
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const SAVE = '保存修改';

function renderDialog(task: Task = TASK, save: (patch: TaskEditPatch) => Promise<string> = async () => '') {
  const onClose = vi.fn();
  const onSave = vi.fn(save);
  render(<EditTaskDialog task={task} onClose={onClose} onSave={onSave} />);
  return { onClose, onSave };
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('EditTaskDialog', () => {
  it('预填原值；什么都没改时不能保存（接口拒绝空补丁）', () => {
    const { onSave } = renderDialog();

    expect(field('edit-task-title').value).toBe('文献调研');
    expect(field('edit-task-description').value).toBe('梳理近五年的相关论文');
    expect(field('edit-task-hours').value).toBe('3.00');
    expect(field('edit-task-due').value).not.toBe('');
    expect((screen.getByRole('button', { name: SAVE }) as HTMLButtonElement).disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('只改标题：补丁里只有标题，保存成功后关闭', async () => {
    const { onClose, onSave } = renderDialog();

    fireEvent.change(field('edit-task-title'), { target: { value: '文献调研与综述' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    expect(onSave).toHaveBeenCalledWith({ title: '文献调研与综述' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('改截止时间：按本地时间填，提交 ISO 时间，其他字段不进补丁', async () => {
    const { onSave } = renderDialog();

    fireEvent.change(field('edit-task-due'), { target: { value: '2026-12-20T18:00' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    expect(onSave).toHaveBeenCalledWith({ dueAt: new Date('2026-12-20T18:00').toISOString() });
  });

  it('把原有截止时间清空：提交 null，并事先说明「留空会清除」', async () => {
    const { onSave } = renderDialog();

    fireEvent.change(field('edit-task-due'), { target: { value: '' } });
    expect(screen.getByText('留空保存会清除截止时间')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    expect(onSave).toHaveBeenCalledWith({ dueAt: null });
  });

  it('改工时、描述、优先级：各自进补丁（工时转成数字）', async () => {
    const { onSave } = renderDialog();

    fireEvent.change(field('edit-task-hours'), { target: { value: '4.5' } });
    fireEvent.change(field('edit-task-description'), { target: { value: '梳理近十年' } });
    await pickOption(screen.getByRole('combobox', { name: '优先级' }) as HTMLElement, '高');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    expect(onSave).toHaveBeenCalledWith({ description: '梳理近十年', estHours: 4.5, priority: 'high' });
  });

  it('保存失败：原因留在对话框里，已填的内容不丢，可以重试', async () => {
    let calls = 0;
    const { onClose, onSave } = renderDialog(TASK, async () => {
      calls += 1;
      return calls === 1 ? '课程已归档，只读。' : '';
    });

    fireEvent.change(field('edit-task-title'), { target: { value: '改名后的任务' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('课程已归档，只读。');
    expect(dialog.querySelector('[role="alert"]')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(field('edit-task-title').value).toBe('改名后的任务');

    const retry = screen.getByRole('button', { name: SAVE }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(retry);
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('校验与接口一致：标题清空、工时为 0 时不能保存，并说明原因', () => {
    renderDialog();

    fireEvent.change(field('edit-task-title'), { target: { value: '   ' } });
    expect(screen.getByText('标题不能为空')).toBeTruthy();
    expect((screen.getByRole('button', { name: SAVE }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(field('edit-task-title'), { target: { value: '文献调研' } });
    fireEvent.change(field('edit-task-hours'), { target: { value: '0' } });
    expect(screen.getByText('工时需为 0–200 之间的正数')).toBeTruthy();
    expect((screen.getByRole('button', { name: SAVE }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('任务页：编辑入口', () => {
  function stubPage(opts: { myRole: string; patchStatus?: number }) {
    const writes: { method: string; url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        const method = init?.method ?? 'GET';
        if (url === '/api/courses/7') return json(200, { myRole: opts.myRole });
        if (url === '/api/courses/7/groups') {
          return json(200, {
            groups: [
              {
                id: 501,
                name: '实践小组',
                members: [
                  { userId: 101, name: '张三', studentNo: '2024001' },
                  { userId: 102, name: '李四', studentNo: '2024002' }
                ]
              }
            ]
          });
        }
        if (url === '/api/auth/me') return json(200, { user: { id: 101 } });
        if (url === '/api/groups/501/task-plan') {
          return json(200, {
            plan: { id: 1, validated: true, validateProblems: null, assignmentTitle: '小组作业', llmModel: null },
            tasks: [TASK],
            deps: [],
            assignments: []
          });
        }
        if (url === '/api/groups/501/contract') {
          return json(200, { latest: null, versions: [], glossary: [], acceptances: [] });
        }
        if (method === 'PATCH' && url === '/api/tasks/42') {
          writes.push({ method, url, body: JSON.parse(String(init?.body)) });
          return opts.patchStatus === 409
            ? json(409, { error: '课程已归档，只读。' })
            : json(200, { task: { ...TASK, ...JSON.parse(String(init?.body)) } });
        }
        throw new Error(`测试未 stub 的请求：${method} ${url}`);
      })
    );
    return writes;
  }

  async function renderPage() {
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<GroupTasksPage params={PARAMS} />, { wrapper });
    });
    return result;
  }

  it('队长：任务行有「编辑」，保存后 PATCH 到这条任务，列表显示新标题', async () => {
    const writes = stubPage({ myRole: 'captain' });
    await renderPage();

    const edit = await screen.findByRole('button', { name: '编辑' }, { timeout: 5000 });
    await act(async () => {
      fireEvent.click(edit);
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('编辑任务 T-01');
    const title = dialog.querySelector('#edit-task-title') as HTMLInputElement;
    expect(title.value).toBe('文献调研');

    fireEvent.change(title, { target: { value: '文献调研与综述' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    await waitFor(() => expect(writes).toEqual([
      { method: 'PATCH', url: '/api/tasks/42', body: { title: '文献调研与综述' } }
    ]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('保存失败：错误出现在对话框里（而不是页面顶部遮罩后面），对话框不关', async () => {
    stubPage({ myRole: 'captain', patchStatus: 409 });
    await renderPage();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: '编辑' }, { timeout: 5000 }));
    });
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(dialog.querySelector('#edit-task-title') as HTMLInputElement, {
      target: { value: '改不动的那一版' }
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SAVE }));
    });

    await waitFor(() => expect(dialog.textContent).toContain('课程已归档，只读。'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('队员：没有编辑按钮；删除按钮有可访问名', async () => {
    stubPage({ myRole: 'member' });
    await renderPage();

    expect(await screen.findByText('文献调研', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除任务「文献调研」' })).toBeNull();
  });

  it('队长：删除按钮带上了任务名，读屏能知道删的是哪一条', async () => {
    stubPage({ myRole: 'captain' });
    await renderPage();

    expect(await screen.findByRole('button', { name: '删除任务「文献调研」' }, { timeout: 5000 })).toBeTruthy();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('深链 ?task=：进来就高亮那一行（「我的部分」的卡片带着这个参数跳过来）', async () => {
    stubPage({ myRole: 'captain' });
    window.history.replaceState({}, '', '/dashboard/courses/7/tasks?task=42');
    await renderPage();

    const row = await waitFor(() => {
      const el = document.getElementById('task-row-42');
      if (!el) throw new Error('那一行还没渲染出来');
      return el;
    });
    expect(row.className).toContain('bg-brand/5');
  });

  it('教师带 ?group= 进来：直接落在那个组的任务上，不用再选一次组', async () => {
    stubPage({ myRole: 'teacher' });
    window.history.replaceState({}, '', '/dashboard/courses/7/tasks?group=501');
    await renderPage();

    expect(await screen.findByText('文献调研', {}, { timeout: 5000 })).toBeTruthy();
  });

  it('教师不带 ?group= 进来：仍然要先选组，不默默取第一个组', async () => {
    stubPage({ myRole: 'teacher' });
    await renderPage();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(screen.queryByText('文献调研')).toBeNull();
  });
});
