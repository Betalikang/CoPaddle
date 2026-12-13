/**
 * 名单页上的操作准入（纯函数，不碰库）。
 *
 * 服务端（设置口令）与页面（哪些行显示哪些按钮）共用同一份判断：
 * 页面不显示一个服务端一定会拒的按钮。
 */

/** 课程里的学生角色：只有这些人的口令能由教师设置、能被设为队长 */
export const STUDENT_ROLES = ['member', 'captain'] as const;

export function isStudentRole(role: string | null | undefined): boolean {
  return role === 'member' || role === 'captain';
}

/**
 * 教师能否给这条成员记录设置口令。
 * 返回 null 表示可以；否则是拒绝原因与状态码。
 */
export function passwordTargetError(
  /** 目标在这门课里的角色（course_memberships.role） */
  targetRole: string,
  /** 目标就是操作者自己 */
  isSelf: boolean
): { status: 400 | 403; error: string } | null {
  if (isSelf) {
    return { status: 400, error: '修改自己的密码请到「账号安全」页' };
  }
  if (!isStudentRole(targetRole)) {
    return {
      status: 403,
      error: '只能为学生设置口令；教师与助教的密码由本人在「账号安全」页修改'
    };
  }
  return null;
}

/**
 * 设为 / 取消队长：服务端只允许改学生的角色，且不能改自己。
 * 此前每一行（包括教师和助教自己）都显示「设为队长」，点了必被拒绝。
 */
export function canToggleCaptain(targetRole: string, isSelf: boolean): boolean {
  return isStudentRole(targetRole) && !isSelf;
}

/** 与注册、改密一致的口令长度限制。 */
export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 100;

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `口令至少 ${PASSWORD_MIN} 位`;
  if (password.length > PASSWORD_MAX) return `口令最多 ${PASSWORD_MAX} 位`;
  if (/\s/.test(password)) return '口令里不能有空格';
  return null;
}
