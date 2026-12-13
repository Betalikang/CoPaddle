import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * 「审阅中 → 已完成」由谁来确认（优化方案 H2，已定决策）。
 *
 * 这里锁的是**服务端**的强制：此前只有界面不画那个按钮，直接调接口就能把自己的任务点完成。
 * 三层各管一段：
 *   lib/task-status.ts        规则本身（纯函数，界面也用它决定画哪些按钮）
 *   changeTaskStatus          读取任务当前状态 + 身份 → 不行就拒绝
 *   api/tasks/[id]/status     认出「这个人是什么身份」交给上一层
 *
 * 全程不连数据库：drizzle 的 db 换成一个只会返回指定行的链式桩；
 * 鉴权 helper 打桩，服务函数与路由都是真的。
 */

const dbState = vi.hoisted(() => ({
  /** select() 读到的那一行任务 */
  task: null as Record<string, unknown> | null,
  /** update().set() 收到的补丁 */
  patch: null as Record<string, unknown> | null
}));

vi.mock('@/lib/db/drizzle', () => {
  const make = (result: unknown) => {
    const chain = {
      then: (resolve: (value: unknown) => void) => resolve(result),
      from: () => chain,
      where: () => chain,
      limit: () => chain,
      orderBy: () => chain,
      returning: () => chain
    };
    return chain;
  };
  return {
    db: {
      select: () => make(dbState.task ? [dbState.task] : []),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          dbState.patch = patch;
          return make([{ ...(dbState.task ?? {}), ...patch }]);
        }
      }),
      insert: () => ({ values: () => Promise.resolve(undefined) })
    }
  };
});

const auth = vi.hoisted(() => ({
  assertCourseRole: vi.fn(),
  getTaskCourseId: vi.fn(async () => 7),
  getTaskGroupId: vi.fn(async () => 501),
  guardGroup: vi.fn(async (): Promise<NextResponse | null> => null),
  isTaskLead: vi.fn(async () => false),
  isTaskReviewer: vi.fn(async () => false)
}));

vi.mock('@/lib/auth/course-access', () => ({ assertCourseRole: auth.assertCourseRole }));
vi.mock('@/lib/auth/task-access', () => ({
  getTaskCourseId: auth.getTaskCourseId,
  getTaskGroupId: auth.getTaskGroupId,
  guardGroup: auth.guardGroup,
  isTaskLead: auth.isTaskLead,
  isTaskReviewer: auth.isTaskReviewer
}));

import { POST } from '@/app/api/tasks/[id]/status/route';
import {
  REVIEW_COMPLETION_MESSAGE,
  statusChangeProblem
} from '@/lib/task-status';
import { changeTaskStatus } from '@/lib/services/tasks';

const USER = { id: 7 };

/**
 * 这个人在这门课里是什么角色：member / captain / teacher / assistant；
 * 'outsider' = 不在课程里，'anon' = 没登录。
 */
function signInAs(role: string, opts: { lead?: boolean; reviewer?: boolean; inGroup?: boolean } = {}) {
  const ok = (r: string) => ({ ok: true as const, user: USER, membership: { role: r } });
  const no = (error: string) => ({ ok: false as const, response: NextResponse.json({ error }, { status: 403 }) });
  auth.assertCourseRole.mockImplementation(async (_courseId: number, roles: string[]) => {
    if (role === 'anon') {
      return { ok: false as const, response: NextResponse.json({ error: '未登录' }, { status: 401 }) };
    }
    if (role === 'outsider') return no('不属于该课程');
    return roles.includes(role) ? ok(role) : no('角色权限不足');
  });
  auth.isTaskLead.mockResolvedValue(opts.lead ?? false);
  auth.isTaskReviewer.mockResolvedValue(opts.reviewer ?? false);
  auth.guardGroup.mockResolvedValue(
    opts.inGroup === false ? NextResponse.json({ error: '不属于该小组' }, { status: 403 }) : null
  );
}

function call(toStatus: string) {
  const request = new Request('http://localhost/api/tasks/42/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toStatus })
  });
  return POST(request, { params: Promise.resolve({ id: '42' }) });
}

function taskIn(status: string) {
  dbState.task = { id: 42, groupId: 501, status, startedAt: status === 'todo' ? null : new Date(), completedAt: null, blockedReason: null };
  dbState.patch = null;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('statusChangeProblem：规则本身', () => {
  const manager = { canManage: true, isLead: false, isReviewer: false };
  const lead = { canManage: false, isLead: true, isReviewer: false };
  const reviewer = { canManage: false, isLead: false, isReviewer: true };
  const contributor = { canManage: false, isLead: false, isReviewer: false };

  it('教师 / 助教 / 队长：状态机允许的都可以', () => {
    for (const from of ['todo', 'doing', 'blocked', 'reviewing']) {
      for (const to of ['doing', 'blocked', 'reviewing', 'done', 'cancelled']) {
        expect(statusChangeProblem({ from, to, ...manager })).toBeNull();
      }
    }
  });

  it('主责：什么都能做，唯独不能自己确认完成', () => {
    expect(statusChangeProblem({ from: 'todo', to: 'doing', ...lead })).toBeNull();
    expect(statusChangeProblem({ from: 'doing', to: 'reviewing', ...lead })).toBeNull();
    expect(statusChangeProblem({ from: 'reviewing', to: 'doing', ...lead })).toBeNull();
    expect(statusChangeProblem({ from: 'reviewing', to: 'done', ...lead })).toBe(REVIEW_COMPLETION_MESSAGE);
    // 取消任务不是队员能做的事
    expect(statusChangeProblem({ from: 'todo', to: 'cancelled', ...lead })).toContain('队长或老师');
  });

  it('既是主责又是审阅人：仍然不能自己确认完成', () => {
    expect(
      statusChangeProblem({ from: 'reviewing', to: 'done', canManage: false, isLead: true, isReviewer: true })
    ).toBe(REVIEW_COMPLETION_MESSAGE);
  });

  it('审阅人：只能确认完成', () => {
    expect(statusChangeProblem({ from: 'reviewing', to: 'done', ...reviewer })).toBeNull();
    // 退回没有放开：由主责自己改回进行中
    expect(statusChangeProblem({ from: 'reviewing', to: 'doing', ...reviewer })).toBe('只能变更自己主责的任务');
    expect(statusChangeProblem({ from: 'doing', to: 'done', ...reviewer })).toBe('只能变更自己主责的任务');
  });

  it('其他队员：什么都做不了', () => {
    expect(statusChangeProblem({ from: 'todo', to: 'doing', ...contributor })).toBe('只能变更自己主责的任务');
    expect(statusChangeProblem({ from: 'reviewing', to: 'done', ...contributor })).toBe('只能变更自己主责的任务');
  });
});

describe('changeTaskStatus：读着任务当前状态强制执行规则', () => {
  const lead = { canManage: false, isLead: true, isReviewer: false };

  it('主责把「审阅中」推到「已完成」：拒绝，且不写库', async () => {
    taskIn('reviewing');
    const result = await changeTaskStatus(42, 7, { toStatus: 'done' }, lead);

    expect(result).toEqual({ ok: false, forbidden: true, reason: REVIEW_COMPLETION_MESSAGE });
    expect(dbState.patch).toBeNull();
  });

  it('状态机不允许的迁移：拒绝，但不是身份问题', async () => {
    taskIn('doing');
    const result = await changeTaskStatus(42, 7, { toStatus: 'done' }, { canManage: true, isLead: false, isReviewer: false });

    expect(result).toEqual({ ok: false, reason: '不允许从 doing 直接变为 done' });
    expect(dbState.patch).toBeNull();
  });

  it('审阅人确认完成：写 completedAt', async () => {
    taskIn('reviewing');
    const result = await changeTaskStatus(
      42, 7, { toStatus: 'done' }, { canManage: false, isLead: false, isReviewer: true }
    );

    expect(result.ok).toBe(true);
    expect(dbState.patch).toMatchObject({ status: 'done' });
    expect((dbState.patch as { completedAt: unknown }).completedAt).toBeInstanceOf(Date);
  });
});

describe('POST /api/tasks/[id]/status', () => {
  it('未登录：401', async () => {
    signInAs('anon');
    taskIn('reviewing');
    const res = await call('done');

    expect(res.status).toBe(401);
    expect(dbState.patch).toBeNull();
  });

  it('主责自己点完成：403，原因说清由谁来确认', async () => {
    signInAs('member', { lead: true });
    taskIn('reviewing');
    const res = await call('done');

    expect(res.status).toBe(403);
    expect(((await res.json()) as { reason: string }).reason).toBe(REVIEW_COMPLETION_MESSAGE);
    expect(dbState.patch).toBeNull();
  });

  it('主责退回进行中、提交审阅：照常', async () => {
    signInAs('member', { lead: true });
    taskIn('reviewing');
    expect((await call('doing')).status).toBe(200);
    expect(dbState.patch).toMatchObject({ status: 'doing' });
  });

  it('审阅人确认完成：200', async () => {
    signInAs('member', { reviewer: true });
    taskIn('reviewing');
    const res = await call('done');

    expect(res.status).toBe(200);
    expect(dbState.patch).toMatchObject({ status: 'done' });
  });

  it('审阅人想把任务退回：403（退回没有放开）', async () => {
    signInAs('member', { reviewer: true });
    taskIn('reviewing');
    const res = await call('doing');

    expect(res.status).toBe(403);
    expect(((await res.json()) as { reason: string }).reason).toBe('只能变更自己主责的任务');
    expect(dbState.patch).toBeNull();
  });

  it('只是协作角色：403，根本不走服务函数', async () => {
    signInAs('member');
    taskIn('todo');
    const res = await call('doing');

    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('只能变更自己主责的任务');
    expect(dbState.patch).toBeNull();
  });

  it('队长：审阅中的任务照旧可以流转到「已完成」', async () => {
    signInAs('captain');
    taskIn('reviewing');
    expect((await call('done')).status).toBe(200);
    expect(dbState.patch).toMatchObject({ status: 'done' });
  });

  it('队员取消任务：403；队长取消：200', async () => {
    signInAs('member', { lead: true });
    taskIn('todo');
    expect((await call('cancelled')).status).toBe(403);

    signInAs('captain');
    taskIn('todo');
    expect((await call('cancelled')).status).toBe(200);
  });

  it('审阅人只能做「审阅中 → 已完成」这一件事：别的迁移一律 403', async () => {
    signInAs('member', { reviewer: true });
    taskIn('doing');
    const res = await call('done');

    expect(res.status).toBe(403);
    expect(((await res.json()) as { reason: string }).reason).toBe('只能变更自己主责的任务');
    expect(dbState.patch).toBeNull();
  });

  it('状态机不允许的迁移（队长把「进行中」直接点完成）：400', async () => {
    signInAs('captain');
    taskIn('doing');
    const res = await call('done');

    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason: string }).reason).toBe('不允许从 doing 直接变为 done');
    expect(dbState.patch).toBeNull();
  });

  it('不在别的组里：403', async () => {
    signInAs('member', { lead: true, inGroup: false });
    taskIn('reviewing');
    const res = await call('doing');

    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('不属于该小组');
  });
});
