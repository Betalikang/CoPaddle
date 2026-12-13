import { and, eq, isNull } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { db } from '../db/drizzle';
import { artifacts, groupMembers, groups, taskAssignments, tasks } from '../db/schema';
import type { CourseRole } from '../db/schema';

/**
 * 任务/契约路由的鉴权 helper：任务 → 小组 → 课程 三级定位课程 id，
 * 再由 assertCourseRole 按课程角色校验。队员仅能改自己主责的任务状态（规格书 S5）。
 */

export async function getTaskCourseId(taskId: number): Promise<number | null> {
  const [row] = await db
    .select({ courseId: groups.courseId, groupId: tasks.groupId })
    .from(tasks)
    .innerJoin(groups, eq(groups.id, tasks.groupId))
    .where(eq(tasks.id, taskId))
    .limit(1);
  return row?.courseId ?? null;
}

/** 任务所属小组 id。 */
export async function getTaskGroupId(taskId: number): Promise<number | null> {
  const [row] = await db
    .select({ groupId: tasks.groupId })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .limit(1);
  return row?.groupId ?? null;
}

/** 交付物所属小组 id。 */
export async function getArtifactGroupId(artifactId: number): Promise<number | null> {
  const [row] = await db
    .select({ groupId: artifacts.groupId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1);
  return row?.groupId ?? null;
}

/** 是否是该任务的 lead 主责人。 */
export async function isTaskLead(taskId: number, userId: number): Promise<boolean> {
  return hasAssignment(taskId, userId, 'lead');
}

/** 是否是该任务的审阅人（RACI=reviewer）：可以把「审阅中」的任务确认为「已完成」。 */
export async function isTaskReviewer(taskId: number, userId: number): Promise<boolean> {
  return hasAssignment(taskId, userId, 'reviewer');
}

async function hasAssignment(
  taskId: number,
  userId: number,
  raci: 'lead' | 'reviewer'
): Promise<boolean> {
  const [row] = await db
    .select({ id: taskAssignments.id })
    .from(taskAssignments)
    .where(
      and(
        eq(taskAssignments.taskId, taskId),
        eq(taskAssignments.userId, userId),
        eq(taskAssignments.raci, raci)
      )
    )
    .limit(1);
  return Boolean(row);
}

/** 是否是该小组在册成员。 */
export async function isGroupMember(groupId: number, userId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: groupMembers.id })
    .from(groupMembers)
    .where(
      and(
        eq(groupMembers.groupId, groupId),
        eq(groupMembers.userId, userId),
        isNull(groupMembers.leftAt)
      )
    )
    .limit(1);
  return Boolean(row);
}

/**
 * 组级资源鉴权（规格书 S5）：课程角色 ∩ 小组归属。
 * 教师/助教可跨组查看；队长/队员必须是在册组员，否则 403（防组间 IDOR）。
 */
export async function assertGroupAccess(
  groupId: number,
  user: { id: number },
  courseRole: string
): Promise<boolean> {
  if (courseRole === 'teacher' || courseRole === 'assistant') return true;
  return isGroupMember(groupId, user.id);
}

/**
 * assertGroupAccess 的路由便捷封装：通过返回 null，否则返回 403 响应。
 * 用法：`const denied = await guardGroup(groupId, auth); if (denied) return denied;`
 */
export async function guardGroup(
  groupId: number,
  auth: { user: { id: number }; membership: { role: string } }
): Promise<NextResponse | null> {
  if (await assertGroupAccess(groupId, auth.user, auth.membership.role)) return null;
  return NextResponse.json({ error: '不属于该小组' }, { status: 403 });
}

export type { CourseRole };
