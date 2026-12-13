import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import {
  SetPasswordDialog,
  generatePassword
} from '@/app/(dashboard)/dashboard/courses/[id]/roster/set-password-dialog';
import RosterPage from '@/app/(dashboard)/dashboard/courses/[id]/roster/page';

/**
 * 学生激活：教师给名单里的学生设置登录口令（优化方案 H1：学生激活断点）。
 *
 * 导入名单创建的是随机密码的占位账号，全站此前没有任何设置口令的入口，
 * 先导入后注册的学生永久无法登录。
 * 接口：POST /api/enrollments/[id]/password { password }（6–100 位），只能对学生、不能对自己。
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

const STUDENT = {
  id: 31,
  user: {
    id: 102,
    name: '张心露',
    email: 'zhangxinlu@example.edu',
    studentNo: '24321101430',
    lastLoginAt: null as string | null
  }
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** 记录写请求并按需应答 */
function stubWrites(respond: (url: string, body: { password?: string }) => Response) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : String((input as Request).url);
    const method = init?.method ?? 'GET';
    const body = JSON.parse(String(init?.body ?? 'null'));
    writes.push({ method, url, body });
    return respond(url, body);
  });
  return writes;
}

function renderDialog(student: typeof STUDENT = STUDENT) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <SetPasswordDialog enrollment={student} onClose={onClose} onDone={onDone} />,
    { wrapper }
  );
  return { onClose, onDone };
}

const passwordInput = () => document.getElementById('set-password-input') as HTMLInputElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('generatePassword', () => {
  it('8 位、不含易混字符、每次不同', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const p = generatePassword();
      expect(p).toHaveLength(8);
      expect(p).toMatch(/^[A-HJ-KM-NP-Za-hj-km-np-z2-9]+$/);
      expect(p).not.toMatch(/[0O1lI]/);
      seen.add(p);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('SetPasswordDialog', () => {
  it('从未登录的学生：预填随机口令，点一下就按接口契约提交，成功后口令只显示这一次', async () => {
    const writes = stubWrites((url) =>
      url === '/api/enrollments/31/password' ? json(200, { ok: true, neverSignedIn: true }) : json(500, {})
    );
    const { onDone } = renderDialog();

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('为张心露设置登录口令');
    expect(dialog.textContent).toContain('还没有登录过');
    const prefilled = passwordInput().value;
    expect(prefilled).toHaveLength(8);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置口令' }));
    });

    await waitFor(() => expect(writes).toEqual([
      { method: 'POST', url: '/api/enrollments/31/password', body: { password: prefilled } }
    ]));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    // 成功后把口令摆出来给教师抄，并说明只显示一次
    expect(screen.getByText('口令已设置')).toBeTruthy();
    expect(document.getElementById('set-password-result')?.textContent).toBe(prefilled);
    expect(screen.getByRole('dialog').textContent).toContain('只显示这一次');
    expect(screen.getByText(/登录后可以到「账号安全」页改成自己的口令/)).toBeTruthy();
  });

  it('已经登录过的学生：措辞是「重置」，并事先说明原口令会失效、学生会收到通知', async () => {
    stubWrites(() => json(200, { ok: true, neverSignedIn: false }));
    renderDialog({ ...STUDENT, user: { ...STUDENT.user, lastLoginAt: '2026-11-20T08:00:00.000Z' } });

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('重置张心露的登录口令');
    expect(dialog.textContent).toContain('原口令立即失效');
    expect(dialog.textContent).toContain('会收到一条通知');
    expect(screen.getByRole('button', { name: '重置口令' })).toBeTruthy();
  });

  it('可以换成自己约定的口令；太短时不能提交并说明原因', async () => {
    const writes = stubWrites(() => json(200, { ok: true, neverSignedIn: true }));
    renderDialog();

    fireEvent.change(passwordInput(), { target: { value: '123' } });
    expect(screen.getByText('口令至少 6 位')).toBeTruthy();
    expect((screen.getByRole('button', { name: '设置口令' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(passwordInput(), { target: { value: 'zx123456' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置口令' }));
    });
    await waitFor(() => expect(writes[0].body).toEqual({ password: 'zx123456' }));
  });

  it('「换一个随机口令」会换掉输入框里的值', async () => {
    renderDialog();
    const before = passwordInput().value;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '换一个随机口令' }));
    });
    const after = passwordInput().value;
    expect(after).toHaveLength(8);
    expect(after).not.toBe(before);
  });

  it('设置失败（403）：原因留在对话框里，口令不被清掉，可重试', async () => {
    let calls = 0;
    stubWrites(() => {
      calls += 1;
      return calls === 1 ? json(403, { error: '只能为学生设置口令' }) : json(200, { ok: true });
    });
    const { onDone } = renderDialog();
    const typed = 'mySecret9';
    fireEvent.change(passwordInput(), { target: { value: typed } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置口令' }));
    });
    expect((await screen.findByRole('alert')).textContent).toContain('设置失败：只能为学生设置口令');
    expect(onDone).not.toHaveBeenCalled();
    expect(passwordInput().value).toBe(typed);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置口令' }));
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('复制口令：写入剪贴板并给出回执；剪贴板不可用时提示手动抄写', async () => {
    stubWrites(() => json(200, { ok: true, neverSignedIn: true }));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderDialog();
    const typed = 'copyMe99';
    fireEvent.change(passwordInput(), { target: { value: typed } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置口令' }));
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: '复制口令' }));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(typed));
    expect(screen.getByText('已复制到剪贴板')).toBeTruthy();
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制口令' }));
    });
    expect((await screen.findByRole('alert')).textContent).toContain('复制失败');
  });
});

describe('名单页：哪些行有口令入口', () => {
  const ROWS = [
    { id: 31, role: 'member', status: 'active', classId: null, className: null, user: { ...STUDENT.user } },
    {
      id: 32,
      role: 'captain',
      status: 'active',
      classId: null,
      className: null,
      user: { id: 103, name: '李烁', email: 'lishuo@example.edu', studentNo: '24321101404', lastLoginAt: '2026-11-20T08:00:00.000Z' }
    },
    {
      id: 33,
      role: 'teacher',
      status: 'active',
      classId: null,
      className: null,
      user: { id: 99, name: '我自己', email: 'me@example.edu', studentNo: null, lastLoginAt: '2026-11-01T08:00:00.000Z' }
    },
    {
      id: 34,
      role: 'assistant',
      status: 'active',
      classId: null,
      className: null,
      user: { id: 98, name: '助教老师', email: 'ta@example.edu', studentNo: null, lastLoginAt: null }
    }
  ];

  function stubPage() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/enrollments') return json(200, { enrollments: ROWS });
        if (url === '/api/courses/7/skill-cards') return json(200, { filled: 0, total: 0 });
        if (url === '/api/courses/7/classes') return json(200, { classes: [] });
        if (url === '/api/user') return json(200, { id: 99 });
        throw new Error(`测试未 stub 的请求：${url}`);
      })
    );
  }

  async function renderPage() {
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<RosterPage params={PARAMS} />, { wrapper });
    });
    return result;
  }

  it('未激活的学生有标记，页面上方汇总还差谁；点「设置口令」打开对话框', async () => {
    stubPage();
    await renderPage();

    expect(await screen.findByText('还有 1 名学生没有登录过', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getAllByText('未激活')).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '设置张心露的登录口令' }));
    });
    expect((await screen.findByRole('dialog')).textContent).toContain('为张心露设置登录口令');
  });

  it('登录过的学生显示「重置口令」；教师与助教那一行没有口令入口，也没有「设为队长」', async () => {
    stubPage();
    await renderPage();

    expect(await screen.findByRole('button', { name: '重置李烁的登录口令' }, { timeout: 5000 })).toBeTruthy();
    const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
    // 服务端只允许改学生的角色，且不能改自己：教师与助教那两行此前也显示「设为队长」，点了必被拒
    expect(within(rowOf('张心露')).getByRole('button', { name: '设为队长' })).toBeTruthy();
    expect(within(rowOf('我自己')).queryByRole('button', { name: '设为队长' })).toBeNull();
    expect(within(rowOf('助教老师')).queryByRole('button', { name: '设为队长' })).toBeNull();
    // 口令入口同样只给学生、且不能是自己
    expect(within(rowOf('我自己')).queryByRole('button', { name: /登录口令/ })).toBeNull();
    expect(within(rowOf('助教老师')).queryByRole('button', { name: /登录口令/ })).toBeNull();
    expect(within(rowOf('李烁')).getByRole('button', { name: '取消队长' })).toBeTruthy();
    // 助教虽然没登录过，也不算「未激活」的学生
    expect(within(rowOf('助教老师')).queryByText('未激活')).toBeNull();
  });
});
