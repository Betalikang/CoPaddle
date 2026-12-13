import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import RosterPage from '@/app/(dashboard)/dashboard/courses/[id]/roster/page';
import { pickOption } from './helpers/select';

/**
 * 名单页的成员操作（优化方案 H1）：标退课 / 恢复、批量设队长与分班、技能卡填写列、
 * 单个添加、带预检的 CSV 导入。
 *
 * 接口事实：
 *   PATCH /api/enrollments/[id] { role?, classId?, status? }：不能改自己；助教不能改教师/助教。
 *   GET  /api/courses/[id]/enrollments?status=all：连同已退课的成员一起返回（本次补的筛选）。
 *   标退课在服务端会连带：退出小组、让出队长、撤回指派并通知队长（未连库执行，见文档）。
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

type Row = {
  id: number;
  role: string;
  status: string;
  classId: number | null;
  className: string | null;
  user: { id: number; name: string | null; email: string; studentNo: string | null; lastLoginAt: string | null };
};

function row(id: number, name: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    role: 'member',
    status: 'active',
    classId: null,
    className: null,
    user: { id: 100 + id, name, email: `u${id}@example.edu`, studentNo: `2026000${id}`, lastLoginAt: '2026-11-01T00:00:00.000Z' },
    ...extra
  };
}

const ROWS = [
  row(31, '张心露'),
  row(32, '李烁'),
  {
    id: 33,
    role: 'teacher',
    status: 'active',
    classId: null,
    className: null,
    user: { id: 99, name: '我自己', email: 'me@example.edu', studentNo: null, lastLoginAt: '2026-11-01T00:00:00.000Z' }
  } as Row
];

const DROPPED = row(34, '王五', { status: 'dropped' });

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function stubServer(opts: { patchFailFor?: number[]; importReport?: object } = {}) {
  const requests: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      const body = method === 'GET' ? null : JSON.parse(String(init?.body ?? 'null'));
      requests.push({ method, url, body });
      if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
      if (url === '/api/user') return json(200, { id: 99 });
      if (method === 'GET' && (url === '/api/courses/7/enrollments' || url === '/api/courses/7/enrollments?status=all')) {
        return json(200, { enrollments: url.includes('status=all') ? [...ROWS, DROPPED] : ROWS });
      }
      if (url === '/api/courses/7/skill-cards') {
        return json(200, {
          total: 2,
          filled: 1,
          students: [
            { userId: 131, name: '张心露', studentNo: '202600031', submitted: true, submittedAt: '2026-11-02T00:00:00.000Z' },
            { userId: 132, name: '李烁', studentNo: '202600032', submitted: false, submittedAt: null }
          ]
        });
      }
      if (url === '/api/courses/7/classes') {
        return json(200, {
          classes: [{ id: 3, name: '数媒本24-1', major: null, grade: null, advisor: null, memberCount: 0, groupCount: 0 }]
        });
      }
      if (url === '/api/courses/7/groups') return json(200, { groups: [] });
      if (method === 'POST' && url === '/api/courses/7/enrollments/import') {
        return json(200, {
          report: opts.importReport ?? { total: 2, added: 1, updated: 1, restored: 0, skipped: 0, errors: [] }
        });
      }
      if (method === 'POST' && url === '/api/courses/7/enrollments') {
        return json(201, { userId: 500, membership: { id: 40 }, created: true });
      }
      if (method === 'PATCH' && url.startsWith('/api/enrollments/')) {
        const id = Number(url.split('/').pop());
        if ((opts.patchFailFor ?? []).includes(id)) {
          return json(403, { error: '班级不属于该课程' });
        }
        return json(200, { membership: { id, ...(body as object) } });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return requests;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<RosterPage params={PARAMS} />, { wrapper });
  });
  await screen.findByText('张心露', {}, { timeout: 5000 });
  return result;
}

const patches = (requests: { method: string; url: string; body: unknown }[]) =>
  requests.filter((r) => r.method === 'PATCH').map((r) => ({ url: r.url, body: r.body }));
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('技能卡填写列', () => {
  it('谁填了谁没填一眼可见', async () => {
    stubServer();
    await renderPage();

    expect(within(rowOf('张心露')).getByText('已填')).toBeTruthy();
    expect(within(rowOf('李烁')).getByText('未填')).toBeTruthy();
  });
});

describe('标退课与恢复', () => {
  it('标退课前先确认并说明连带后果；确认后 PATCH status=dropped', async () => {
    const requests = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(within(rowOf('张心露')).getByRole('button', { name: '将 张心露 标为退课' }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('将 张心露 标为退课？');
    expect(dialog.textContent).toContain('退出所在的小组');
    expect(dialog.textContent).toContain('不会自动回到小组');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '标为退课' }));
    });

    await waitFor(() =>
      expect(patches(requests)).toEqual([{ url: '/api/enrollments/31', body: { status: 'dropped' } }])
    );
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('取消确认：不发请求', async () => {
    const requests = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(within(rowOf('张心露')).getByRole('button', { name: '将 张心露 标为退课' }));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '取消' }));
    });

    expect(patches(requests)).toHaveLength(0);
  });

  it('「显示已退课成员」：带上 status=all 重新取数，已退课的行可以恢复在册', async () => {
    const requests = stubServer();
    await renderPage();
    expect(screen.queryByText('王五')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: '显示已退课成员' }));
    });

    expect(await screen.findByText('已退课', {}, { timeout: 5000 })).toBeTruthy();
    expect(requests.some((r) => r.method === 'GET' && r.url === '/api/courses/7/enrollments?status=all')).toBe(true);
    const droppedRow = rowOf('王五');
    expect(within(droppedRow).queryByRole('checkbox')).toBeNull();
    expect(within(droppedRow).queryByRole('button', { name: /设为队长/ })).toBeNull();

    await act(async () => {
      fireEvent.click(within(droppedRow).getByRole('button', { name: '恢复在册' }));
    });

    await waitFor(() =>
      expect(patches(requests)).toEqual([{ url: '/api/enrollments/34', body: { status: 'active' } }])
    );
  });
});

describe('批量操作', () => {
  async function select(name: string) {
    await act(async () => {
      fireEvent.click(within(rowOf(name)).getByRole('checkbox'));
    });
  }

  it('勾选后出现批量栏；批量设为队长对每个人各发一个 PATCH', async () => {
    const requests = stubServer();
    await renderPage();
    await select('张心露');
    await select('李烁');

    const bar = screen.getByRole('region', { name: '批量操作' });
    expect(bar.textContent).toContain('已选 2 人');

    await act(async () => {
      fireEvent.click(within(bar).getByRole('button', { name: '设为队长' }));
    });

    await waitFor(() =>
      expect(patches(requests)).toEqual([
        { url: '/api/enrollments/31', body: { role: 'captain' } },
        { url: '/api/enrollments/32', body: { role: 'captain' } }
      ])
    );
    expect(await screen.findByText('已设为队长 2 人')).toBeTruthy();
    // 操作完清空勾选
    await waitFor(() => expect(screen.queryByRole('region', { name: '批量操作' })).toBeNull());
  });

  it('批量分班：选班级后点「分班」', async () => {
    const requests = stubServer();
    await renderPage();
    await select('张心露');

    const bar = screen.getByRole('region', { name: '批量操作' });
    await pickOption(within(bar).getByRole('combobox', { name: '批量分到哪个班' }) as HTMLElement, '数媒本24-1');
    await act(async () => {
      fireEvent.click(within(bar).getByRole('button', { name: '分班' }));
    });

    await waitFor(() =>
      expect(patches(requests)).toEqual([{ url: '/api/enrollments/31', body: { classId: 3 } }])
    );
    expect(await screen.findByText('已分到「数媒本24-1」 1 人')).toBeTruthy();
  });

  it('有人没成功：如实说几个人成功、几个人没有、为什么', async () => {
    stubServer({ patchFailFor: [32] });
    await renderPage();
    await select('张心露');
    await select('李烁');

    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('region', { name: '批量操作' })).getByRole('button', { name: '设为队长' })
      );
    });

    const callout = await screen.findByText('操作没有全部成功', {}, { timeout: 5000 });
    expect(callout.closest('div')?.parentElement?.textContent ?? document.body.textContent).toContain(
      '1 人成功，1 人没有成功'
    );
    expect(document.body.textContent).toContain('李烁：班级不属于该课程');
  });

  it('教师自己那一行不能被勾选', async () => {
    stubServer();
    await renderPage();

    expect(within(rowOf('我自己')).queryByRole('checkbox')).toBeNull();
  });
});

describe('添加成员', () => {
  it('按接口契约提交，并提醒去设置口令', async () => {
    const requests = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    });
    const dialog = await screen.findByRole('dialog');
    const add = () => within(dialog).getByRole('button', { name: '加入名单' }) as HTMLButtonElement;
    // 邮箱和学号都没填：不能提交
    expect(add().disabled).toBe(true);

    fireEvent.change(dialog.querySelector('#add-member-name') as HTMLElement, { target: { value: '赵六' } });
    fireEvent.change(dialog.querySelector('#add-member-email') as HTMLElement, {
      target: { value: 'not-an-email' }
    });
    expect(within(dialog).getByText('邮箱格式不对')).toBeTruthy();
    expect(add().disabled).toBe(true);

    fireEvent.change(dialog.querySelector('#add-member-email') as HTMLElement, {
      target: { value: 'zhaoliu@example.com' }
    });
    await act(async () => {
      fireEvent.click(add());
    });

    await waitFor(() =>
      expect(requests.filter((r) => r.method === 'POST')).toEqual([
        { method: 'POST', url: '/api/courses/7/enrollments', body: { name: '赵六', email: 'zhaoliu@example.com' } }
      ])
    );
    const after = await screen.findByRole('dialog');
    expect(after.textContent).toContain('账号已创建并加入名单，但还没有口令');
    expect(after.textContent).toContain('设置口令');
  });
});

describe('导入 CSV', () => {
  it('导入前先预检：新增 / 更新 / 无效都摆出来，再说「已在名单里的会被更新」', async () => {
    const requests = stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 CSV' }));
    });
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByRole('textbox', { name: 'CSV 内容' }), {
      target: { value: 'name,email,student_no,class_name\n赵六,zhaoliu@example.com,20260009,数媒本24-2\n李烁,lishuo@example.edu,202600032,数媒本24-2\n坏行,nope' }
    });

    // 数字在子元素里，按整块文字匹配
    const preview = (await within(dialog).findByText(/不会被跳过/)).closest('div') as HTMLElement;
    await waitFor(() => expect(preview.textContent).toMatch(/共 3 行：新增 1，更新 1/));
    expect(preview.textContent).toContain('1 行无效（会被跳过）');
    expect(preview.textContent).toContain('班级以本次为准');
    expect(preview.textContent).toContain('第 4 行：email 无效「nope」');

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '开始导入' }));
    });

    await waitFor(() =>
      expect(requests.filter((r) => r.method === 'POST')).toEqual([
        {
          method: 'POST',
          url: '/api/courses/7/enrollments/import',
          body: {
            csv: 'name,email,student_no,class_name\n赵六,zhaoliu@example.com,20260009,数媒本24-2\n李烁,lishuo@example.edu,202600032,数媒本24-2\n坏行,nope'
          }
        }
      ])
    );
    // 显示的是服务端实际写入的结果，并提醒新加入的账号还没有口令
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('导入完成'));
    expect(screen.getByRole('dialog').textContent).toContain('新增 1');
    expect(screen.getByRole('dialog').textContent).toContain('设置口令');
  });

  it('缺 email 列：直接说明无法导入，按钮不可点', async () => {
    stubServer();
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 CSV' }));
    });
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'CSV 内容' }), {
      target: { value: 'name,student_no\n张三,20260001' }
    });

    expect(await within(dialog).findByText('缺少 email 列表头')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: '开始导入' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
