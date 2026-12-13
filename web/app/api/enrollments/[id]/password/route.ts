import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { assertCourseRole } from '@/lib/auth/course-access';
import { db } from '@/lib/db/drizzle';
import { courseMemberships } from '@/lib/db/schema';
import { setMemberPassword } from '@/lib/services/enrollments';
import { PASSWORD_MAX, PASSWORD_MIN } from '@/lib/roster-policy';
import { parseId } from '@/lib/api/params';

type Params = { params: Promise<{ id: string }> };

const schema = z.object({
  password: z.string().min(PASSWORD_MIN, `口令至少 ${PASSWORD_MIN} 位`).max(PASSWORD_MAX, `口令最多 ${PASSWORD_MAX} 位`)
});

/**
 * 给名单里的学生设置登录口令（优化方案 H1：学生激活断点）。
 *
 * 导入名单创建的是随机密码的占位账号，而此前全站没有任何设置口令的入口——
 * 先导入后注册的学生永久无法登录。教师/助教可调用；只能对学生、不能对自己。
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const membershipId = parseId(id);
  if (membershipId === null) {
    return NextResponse.json({ error: 'membership id 无效' }, { status: 400 });
  }

  const [membership] = await db
    .select({ courseId: courseMemberships.courseId })
    .from(courseMemberships)
    .where(eq(courseMemberships.id, membershipId))
    .limit(1);
  if (!membership) {
    return NextResponse.json({ error: '成员不存在' }, { status: 404 });
  }
  const auth = await assertCourseRole(membership.courseId, ['teacher', 'assistant'], { write: true });
  if (!auth.ok) return auth.response;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '参数错误' },
      { status: 400 }
    );
  }

  const result = await setMemberPassword(
    membershipId,
    { id: auth.user.id, role: auth.membership.role },
    parsed.data.password
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, neverSignedIn: result.neverSignedIn });
}
