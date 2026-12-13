import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { assertCourseRole } from '@/lib/auth/course-access';
import { assertGroupAccess, guardGroup } from '@/lib/auth/task-access';
import { db } from '@/lib/db/drizzle';
import { groups } from '@/lib/db/schema';
import { AlgoServiceError } from '@/lib/algo/client';
import { computeGroupContributions, getGroupLedger } from '@/lib/services/contributions';
import { RecomputeGuardError } from '@/lib/contribution-recompute';
import { parseId } from '@/lib/api/params';

type Params = { params: Promise<{ id: string }> };

async function getGroupCourseId(groupId: number): Promise<number | null> {
  const [row] = await db
    .select({ courseId: groups.courseId })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return row?.courseId ?? null;
}

/** 全组账本（组内可读；他人区间默认不可见由前端按权限裁剪，规格书 S5）。 */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  const groupId = parseId(id);
  if (groupId === null) {
    return NextResponse.json({ error: '小组 id 无效' }, { status: 400 });
  }

  const courseId = await getGroupCourseId(groupId);
  if (courseId === null) {
    return NextResponse.json({ error: '小组不存在' }, { status: 404 });
  }
  const auth = await assertCourseRole(courseId, ['teacher', 'assistant', 'captain', 'member']);
  if (!auth.ok) return auth.response;
  // 组级归属：队长/队员必须是在册组员（规格书 S5，防组间 IDOR）
  if (!(await assertGroupAccess(groupId, auth.user, auth.membership.role))) {
    return NextResponse.json({ error: '不属于该小组' }, { status: 403 });
  }

  const ledger = await getGroupLedger(groupId);
  return NextResponse.json(ledger ?? { snapshotAt: null, memberCount: 0, entries: [] });
}

/**
 * 触发贡献计算（队长；提交终稿后也应自动触发，S6 期接定时任务）。
 *
 * 重算会让旧快照上的教师终审与锁定从账本消失，所以把登录角色交给服务层守卫：
 * 队长不能重算已有教师终审的组（403）；这一批上有教师终审（不论是否锁定）的组，
 * 要带 `force: true`（教师确认后）才能重算（409，带上 reviewed / locked 的真实条数）。
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const groupId = parseId(id);
  if (groupId === null) {
    return NextResponse.json({ error: '小组 id 无效' }, { status: 400 });
  }

  const courseId = await getGroupCourseId(groupId);
  if (courseId === null) {
    return NextResponse.json({ error: '小组不存在' }, { status: 404 });
  }
  const auth = await assertCourseRole(courseId, ['teacher', 'assistant', 'captain'], { write: true });
  if (!auth.ok) return auth.response;
  // 组级归属：队长只能给自己组算贡献（GET 有、POST 原来漏了 → 可向别组写快照）
  const denied = await guardGroup(groupId, auth);
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { force?: boolean } | null;

  try {
    const result = await computeGroupContributions(groupId, {
      actorRole: auth.membership.role as 'teacher' | 'assistant' | 'captain',
      actorId: auth.user.id,
      force: body?.force === true
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof RecomputeGuardError) {
      return NextResponse.json(
        { error: err.message, code: err.code, locked: err.locked, reviewed: err.reviewed },
        { status: err.code === 'TEACHER_ONLY' ? 403 : 409 }
      );
    }
    if (err instanceof AlgoServiceError) {
      return NextResponse.json({ error: `算法服务不可用：${err.message}` }, { status: 503 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '计算失败' },
      { status: 400 }
    );
  }
}
