import { NextResponse } from 'next/server';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { assertCourseRole } from '@/lib/auth/course-access';
import { db } from '@/lib/db/drizzle';
import {
  classes,
  courseMemberships,
  groupMembers,
  groups,
  taskAssignments,
  tasks,
  users
} from '@/lib/db/schema';
import type { CourseRole } from '@/lib/db/schema';
import { groupCoursePath, notify } from '@/lib/services/notifications';
import { courseRoleSchema } from '@/lib/validation/courses';
import { parseId } from '@/lib/api/params';

type Params = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  role: courseRoleSchema.optional(),
  classId: z.number().int().nullable().optional(),
  status: z.enum(['active', 'dropped']).optional()
});

/**
 * 改名单成员的班级/角色/状态（教师/助教）。
 * 队长指派（规格书 P-05 理想链路）：教师在此把学生设为队长，该学生用自己的
 * 账号登录即获得队长权限。课程角色 / groups.captain_id / group_members.duty
 * 三处保持一致；每组仅一名队长，顶替时旧队长自动降回队员。
 */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const membershipId = parseId(id);
  if (membershipId === null) {
    return NextResponse.json({ error: 'membership id 无效' }, { status: 400 });
  }

  // 先取 membership 才知道属于哪门课
  const [existing] = await db
    .select()
    .from(courseMemberships)
    .where(eq(courseMemberships.id, membershipId))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: '成员不存在' }, { status: 404 });
  }

  const auth = await assertCourseRole(existing.courseId, ['teacher', 'assistant'], { write: true });
  if (!auth.ok) return auth.response;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: '参数错误', issues: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const next = parsed.data;

  // zod 会剥掉未知键：空 patch 走到 db.update().set({}) 会抛
  // 「No values to set」变成 500，这里显式拒绝。
  if (Object.keys(next).length === 0) {
    return NextResponse.json({ error: '没有需要修改的字段' }, { status: 400 });
  }

  const callerRole = auth.membership.role as CourseRole;
  const isSelf = existing.userId === auth.membership.userId;

  // 任何人都不能改自己的角色/状态：否则助教可自我提权成教师，教师也能自降
  if (isSelf && (next.role !== undefined || next.status !== undefined)) {
    return NextResponse.json(
      { error: '不能修改自己的角色或状态' },
      { status: 403 }
    );
  }

  // 助教只能管学生（队长/成员）：不能授予教师/助教，也不能碰教师/助教的记录
  if (callerRole === 'assistant') {
    if (next.role === 'teacher' || next.role === 'assistant') {
      return NextResponse.json(
        { error: '助教不能授予教师或助教角色' },
        { status: 403 }
      );
    }
    if (existing.role === 'teacher' || existing.role === 'assistant') {
      return NextResponse.json(
        { error: '助教不能修改教师或助教的成员记录' },
        { status: 403 }
      );
    }
  }

  // 班级必须属于本课程：否则能把学生挂到别的课程的班级上
  if (next.classId !== undefined && next.classId !== null) {
    const [klass] = await db
      .select({ id: classes.id })
      .from(classes)
      .where(
        and(eq(classes.id, next.classId), eq(classes.courseId, existing.courseId))
      )
      .limit(1);
    if (!klass) {
      return NextResponse.json({ error: '班级不属于该课程' }, { status: 400 });
    }
  }

  const roleChanged = next.role !== undefined && next.role !== existing.role;

  // 标退课的连带处理：退课的学生不能再占着小组的位置。
  // 已成立的小组没有任何「移除成员」的接口——这里不处理的话，教师标完退课之后
  // 没有任何办法把 TA 从组里弄出去，只能解散重组。
  const dropping = next.status === 'dropped' && existing.status !== 'dropped';
  if (dropping) {
    await leaveGroupsOnDrop(existing);
  }

  if (roleChanged) {
    if (next.role === 'captain') {
      await promoteToCaptain(existing);
    } else if (existing.role === 'captain') {
      await demoteCaptain(existing);
    }
  }

  const [updated] = await db
    .update(courseMemberships)
    .set(next)
    .where(eq(courseMemberships.id, membershipId))
    .returning();

  return NextResponse.json({ membership: updated });
}

/** 该成员在本课程的活跃小组成员记录。 */
async function activeGroupRows(userId: number, courseId: number) {
  return db
    .select({ groupId: groupMembers.groupId, captainId: groups.captainId })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(
      and(
        eq(groups.courseId, courseId),
        eq(groupMembers.userId, userId),
        isNull(groupMembers.leftAt)
      )
    );
}

/** 设为队长：接管其所在组的 captainId 与 duty=lead；原组长降回队员。 */
async function promoteToCaptain(m: typeof courseMemberships.$inferSelect) {
  const rows = await activeGroupRows(m.userId, m.courseId);
  for (const row of rows) {
    if (row.captainId && row.captainId !== m.userId) {
      await db
        .update(courseMemberships)
        .set({ role: 'member' })
        .where(
          and(
            eq(courseMemberships.courseId, m.courseId),
            eq(courseMemberships.userId, row.captainId),
            eq(courseMemberships.role, 'captain')
          )
        );
      await db
        .update(groupMembers)
        .set({ duty: 'contributor' })
        .where(
          and(
            eq(groupMembers.groupId, row.groupId),
            eq(groupMembers.userId, row.captainId)
          )
        );
    }
    await db.update(groups).set({ captainId: m.userId }).where(eq(groups.id, row.groupId));
    await db
      .update(groupMembers)
      .set({ duty: 'lead' })
      .where(and(eq(groupMembers.groupId, row.groupId), eq(groupMembers.userId, m.userId)));
  }
}

/** 取消队长：释放组内 duty 与 groups.captain_id。 */
async function demoteCaptain(m: typeof courseMemberships.$inferSelect) {
  const rows = await activeGroupRows(m.userId, m.courseId);
  for (const row of rows) {
    await db
      .update(groupMembers)
      .set({ duty: 'contributor' })
      .where(and(eq(groupMembers.groupId, row.groupId), eq(groupMembers.userId, m.userId)));
  }
  await db
    .update(groups)
    .set({ captainId: null })
    .where(and(eq(groups.courseId, m.courseId), eq(groups.captainId, m.userId)));
}

/**
 * 退课的学生退出本课程的全部小组（优化方案 H1：名单成员不能标退课）。
 *
 * 1. 组员记录标记离开（保留历史，不删行）；
 * 2. 如果是队长，该组失去队长（与「取消队长」同一口径）；
 * 3. 撤回指派给该学生的任务——退课的人做不了，这些任务需要有人接手；
 * 4. 通知各队队长去重新指派。
 * 恢复（dropped → active）不会自动回到小组：那需要重新分组，界面上会说明。
 */
async function leaveGroupsOnDrop(m: typeof courseMemberships.$inferSelect) {
  const rows = await activeGroupRows(m.userId, m.courseId);
  if (rows.length === 0) return;
  const groupIds = rows.map((r) => r.groupId);

  await db
    .update(groupMembers)
    .set({ leftAt: new Date() })
    .where(
      and(
        inArray(groupMembers.groupId, groupIds),
        eq(groupMembers.userId, m.userId),
        isNull(groupMembers.leftAt)
      )
    );

  await db
    .update(groups)
    .set({ captainId: null })
    .where(and(eq(groups.courseId, m.courseId), eq(groups.captainId, m.userId)));

  const assigned = await db
    .select({ taskId: taskAssignments.taskId })
    .from(taskAssignments)
    .innerJoin(tasks, eq(tasks.id, taskAssignments.taskId))
    .where(
      and(
        inArray(tasks.groupId, groupIds),
        eq(taskAssignments.userId, m.userId),
        isNull(tasks.deletedAt)
      )
    );
  // 同一个学生在一个任务上可能有多条指派记录（主责 / 协作），按任务去重
  const taskIds = [...new Set(assigned.map((a) => a.taskId))];
  if (taskIds.length > 0) {
    await db
      .delete(taskAssignments)
      .where(
        and(inArray(taskAssignments.taskId, taskIds), eq(taskAssignments.userId, m.userId))
      );
  }

  // 通知队长：通知失败不应让退课看起来失败
  try {
    const [student] = await db
      .select({ name: users.name, studentNo: users.studentNo })
      .from(users)
      .where(eq(users.id, m.userId))
      .limit(1);
    const who = student?.name ?? student?.studentNo ?? '一名成员';
    const withCaptains = await db
      .select({ id: groups.id, captainId: groups.captainId })
      .from(groups)
      .where(inArray(groups.id, groupIds));
    for (const g of withCaptains) {
      if (!g.captainId || g.captainId === m.userId) continue;
      await notify([g.captainId], {
        type: 'member_left',
        title: '组成员退课，有任务需要重新指派',
        body:
          taskIds.length > 0
            ? `${who} 已退课并退出小组，原来指派给 TA 的 ${taskIds.length} 个任务现在没有负责人。`
            : `${who} 已退课并退出小组。`,
        link: await groupCoursePath(g.id, '/tasks'),
        groupId: g.id,
        priority: 'normal'
      });
    }
  } catch (err) {
    console.error('退课通知失败', m.userId, err);
  }
}
