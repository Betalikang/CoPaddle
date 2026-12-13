import { describe, it, expect } from 'vitest';
import {
  PASSWORD_MIN,
  canToggleCaptain,
  isStudentRole,
  passwordProblem,
  passwordTargetError
} from '@/lib/roster-policy';

/**
 * 名单页的操作准入（优化方案 H1：学生激活断点）。
 *
 * 服务端（设置口令）与页面（哪些行显示哪些按钮）共用这一份判断。
 */

describe('passwordTargetError：谁能给谁设置口令', () => {
  it('学生（队员/队长）：可以', () => {
    expect(passwordTargetError('member', false)).toBeNull();
    expect(passwordTargetError('captain', false)).toBeNull();
  });

  it('不能给自己设置（自己的密码走「账号安全」页）', () => {
    const denied = passwordTargetError('member', true);
    expect(denied?.status).toBe(400);
    expect(denied?.error).toContain('账号安全');
  });

  it('教师与助教的口令不经过这里', () => {
    for (const role of ['teacher', 'assistant']) {
      const denied = passwordTargetError(role, false);
      expect(denied?.status).toBe(403);
      expect(denied?.error).toContain('只能为学生');
    }
  });
});

describe('canToggleCaptain：设为 / 取消队长', () => {
  it('只对学生、且不能是本人', () => {
    expect(canToggleCaptain('member', false)).toBe(true);
    expect(canToggleCaptain('captain', false)).toBe(true);
    expect(canToggleCaptain('teacher', false)).toBe(false);
    expect(canToggleCaptain('assistant', false)).toBe(false);
    expect(canToggleCaptain('member', true)).toBe(false);
  });

  it('isStudentRole 只认队员与队长', () => {
    expect(isStudentRole('member')).toBe(true);
    expect(isStudentRole('captain')).toBe(true);
    for (const role of ['teacher', 'assistant', '', null, undefined]) {
      expect(isStudentRole(role)).toBe(false);
    }
  });
});

describe('passwordProblem：与注册、改密一致的长度限制', () => {
  it('太短、太长、含空格都不行', () => {
    expect(passwordProblem('a'.repeat(PASSWORD_MIN - 1))).toContain('至少');
    expect(passwordProblem('a'.repeat(PASSWORD_MIN))).toBeNull();
    expect(passwordProblem('a'.repeat(101))).toContain('最多');
    expect(passwordProblem('abc def')).toContain('空格');
  });
});
