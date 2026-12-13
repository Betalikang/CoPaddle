import { NextResponse } from 'next/server';
import { assertCourseRole } from '@/lib/auth/course-access';
import {
  getTaskCourseId,
  getTaskGroupId,
  guardGroup,
  isTaskLead,
  isTaskReviewer
} from '@/lib/auth/task-access';
import { changeTaskStatus } from '@/lib/services/tasks';
import { changeStatusSchema } from '@/lib/validation/tasks';
import type { StatusActor } from '@/lib/task-status';
import { parseId } from '@/lib/api/params';

type Params = { params: Promise<{ id: string }> };

/**
 * 状态流转（组内）。权限：队长/教师/助教可改任意任务；
 * 队员仅能改自己主责（lead）的任务（规格书 S5），
 * 外加一条：审阅人可以把「审阅中」的任务确认为「已完成」——
 * 完成要由审阅人、队长或教师确认，主责不能自己点完成（优化方案 H2，已定决策）。
 * 哪一步能走由 changeTaskStatus 强制校验，不依赖界面少画按钮。
 * 每次迁移自动写 task_status_events（B-10 的第一手信号）。
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const taskId = parseId(id);
  if (taskId === null) {
    return NextResponse.json({ error: '任务 id 无效' }, { status: 400 });
  }

  const courseId = await getTaskCourseId(taskId);
  if (courseId === null) {
    return NextResponse.json({ error: '任务不存在' }, { status: 404 });
  }
  const groupId = await getTaskGroupId(taskId);
  if (groupId === null) {
    return NextResponse.json({ error: '任务不存在' }, { status: 404 });
  }

  const parsed = changeStatusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: '参数错误', issues: parsed.error.flatten() }, { status: 400 });
  }

  // 身份决定「哪几步能走」，具体哪一步由 changeTaskStatus 按规则 + 状态机校验
  // （规则见 lib/task-status.ts，与界面共用）
  let actor: StatusActor & { actorId: number };
  const memberAuth = await assertCourseRole(courseId, ['member'], { write: true });
  if (memberAuth.ok) {
    const denied = await guardGroup(groupId, memberAuth);
    if (denied) return denied;
    // 既是主责又是审阅人的，按主责算：不能自己确认完成
    const isLead = await isTaskLead(taskId, memberAuth.user.id);
    const isReviewer = !isLead && (await isTaskReviewer(taskId, memberAuth.user.id));
    if (!isLead && !isReviewer) {
      return NextResponse.json({ error: '只能变更自己主责的任务' }, { status: 403 });
    }
    actor = { actorId: memberAuth.user.id, canManage: false, isLead, isReviewer };
  } else {
    const auth = await assertCourseRole(courseId, ['teacher', 'assistant', 'captain'], { write: true });
    if (!auth.ok) return auth.response;
    const denied = await guardGroup(groupId, auth);
    if (denied) return denied;
    actor = { actorId: auth.user.id, canManage: true, isLead: false, isReviewer: false };
  }

  const result = await changeTaskStatus(taskId, actor.actorId, parsed.data, actor);
  if (!result.ok) {
    // 身份不够是 403；状态机不允许是 400。两者都是「200 之外的业务拒绝」，原因放在 reason 里
    const forbidden = 'forbidden' in result && result.forbidden;
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: forbidden ? 403 : 400 }
    );
  }
  return NextResponse.json({ ok: true, task: result.task });
}
