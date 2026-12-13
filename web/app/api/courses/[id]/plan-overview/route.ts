import { NextResponse } from 'next/server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { assertCourseRole } from '@/lib/auth/course-access';
import { db } from '@/lib/db/drizzle';
import { contracts, groups, taskPlans, tasks } from '@/lib/db/schema';
import { parseId } from '@/lib/api/params';

type Params = { params: Promise<{ id: string }> };

/**
 * 教师端「全班计划状态总览」（优化方案 H3）：每组一行——有没有任务计划、
 * 任务推进到哪、契约发没发。此前要看这些只能一组一组点进任务页。
 *
 * 只读，不做任何计算/求解。任务状态分组统计直接交给 SQL。
 */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  const courseId = parseId(id);
  if (courseId === null) {
    return NextResponse.json({ error: '课程 id 无效' }, { status: 400 });
  }

  const auth = await assertCourseRole(courseId, ['teacher', 'assistant']);
  if (!auth.ok) return auth.response;

  const groupRows = await db
    .select({ id: groups.id, name: groups.name })
    .from(groups)
    .where(and(eq(groups.courseId, courseId), eq(groups.status, 'active')))
    .orderBy(groups.id);
  if (groupRows.length === 0) return NextResponse.json({ groups: [] });

  const groupIds = groupRows.map((g) => g.id);

  // 每组的任务状态统计（未删除的任务）
  const statusRows = await db
    .select({
      groupId: tasks.groupId,
      status: tasks.status,
      count: sql<number>`count(*)`.as('count')
    })
    .from(tasks)
    .where(and(inArray(tasks.groupId, groupIds), isNull(tasks.deletedAt)))
    .groupBy(tasks.groupId, tasks.status);

  // 每组有没有任务计划（存在即可，不取全文）
  const planRows = await db
    .select({ groupId: taskPlans.groupId, validated: taskPlans.validated })
    .from(taskPlans)
    .where(inArray(taskPlans.groupId, groupIds));
  const planByGroup = new Map<number, boolean>();
  for (const p of planRows) planByGroup.set(p.groupId, p.validated);

  // 每组最新一份契约发布没有（publishedAt 非空）
  const contractRows = await db
    .select({ groupId: contracts.groupId, publishedAt: contracts.publishedAt })
    .from(contracts)
    .where(inArray(contracts.groupId, groupIds));
  const contractByGroup = new Map<number, boolean>();
  for (const c of contractRows) {
    if (c.publishedAt) contractByGroup.set(c.groupId, true);
  }

  return NextResponse.json({
    groups: groupRows.map((g) => {
      const byStatus = new Map<string, number>();
      let total = 0;
      for (const s of statusRows.filter((r) => r.groupId === g.id)) {
        byStatus.set(s.status, Number(s.count));
        total += Number(s.count);
      }
      const open = (byStatus.get('todo') ?? 0) + (byStatus.get('doing') ?? 0) + (byStatus.get('blocked') ?? 0) + (byStatus.get('reviewing') ?? 0);
      const done = byStatus.get('done') ?? 0;
      return {
        id: g.id,
        name: g.name,
        hasPlan: planByGroup.has(g.id),
        planValidated: planByGroup.get(g.id) ?? false,
        contractPublished: contractByGroup.get(g.id) ?? false,
        taskTotal: total,
        taskOpen: open,
        taskDone: done
      };
    })
  });
}
