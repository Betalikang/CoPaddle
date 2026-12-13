import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { getUser } from '@/lib/db/queries';
import { db } from '@/lib/db/drizzle';
import {
  attributionAppeals,
  attributionReviews,
  contributionSnapshots,
  courses,
  groups,
  users
} from '@/lib/db/schema';
import { APPEAL_PENDING_STATUSES } from '@/lib/contribution-appeal';

/**
 * 申诉列表（教师：我教的课程里的申诉）。
 *
 * 每条都带上处理时需要看的东西：谁申诉、哪个组、被申诉的区间、教师此前的终审。
 * 此前接口只返回申诉行本身（连课程和组都没有），界面上没法据此处理。
 *
 * 查询参数：
 *   ?courseId=  只看一门课
 *   ?status=    某个状态；`all` 看全部；不传 = 只看待处理
 *
 * 只有授课教师能看到，与处理接口的角色限制一致（助教不能处理，也不该看到一份点不动的列表）。
 * 学生看自己的申诉走账本：GET /api/groups/[id]/contributions 的每一行带 appeal。
 */
export async function GET(request: Request) {
  const user = await getUser();
  if (!user) {
    return NextResponse.json({ error: '未登录' }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const courseIdParam = params.get('courseId');
  const courseId = courseIdParam === null ? null : Number(courseIdParam);
  if (courseId !== null && !Number.isInteger(courseId)) {
    return NextResponse.json({ error: '课程 id 无效' }, { status: 400 });
  }
  const status = params.get('status') ?? '';

  const rows = await db
    .select({
      appeal: attributionAppeals,
      appellant: { id: users.id, name: users.name, email: users.email },
      snapshot: { lowPct: contributionSnapshots.lowPct, highPct: contributionSnapshots.highPct },
      review: attributionReviews,
      group: { id: groups.id, name: groups.name },
      course: { id: courses.id, name: courses.name }
    })
    .from(attributionAppeals)
    .innerJoin(users, eq(attributionAppeals.appellantId, users.id))
    .innerJoin(contributionSnapshots, eq(contributionSnapshots.id, attributionAppeals.snapshotId))
    .leftJoin(attributionReviews, eq(attributionReviews.snapshotId, attributionAppeals.snapshotId))
    .innerJoin(groups, eq(groups.id, contributionSnapshots.groupId))
    .innerJoin(courses, eq(courses.id, groups.courseId))
    .where(
      and(eq(courses.teacherId, user.id), courseId !== null ? eq(courses.id, courseId) : undefined)
    )
    .orderBy(desc(attributionAppeals.createdAt));

  const pending = new Set<string>(APPEAL_PENDING_STATUSES);
  const filtered = rows.filter((r) => {
    if (status === 'all') return true;
    if (status) return r.appeal.status === status;
    return pending.has(r.appeal.status);
  });

  return NextResponse.json({
    appeals: filtered.map((r) => ({
      ...r.appeal,
      appellant: r.appellant,
      group: r.group,
      course: r.course,
      snapshot: { low: Number(r.snapshot.lowPct), high: Number(r.snapshot.highPct) },
      review: r.review ?? null
    }))
  });
}
