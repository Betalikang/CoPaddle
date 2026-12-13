import { describe, it, expect } from 'vitest';
import {
  canRequestRecompute,
  decideRecompute,
  reviewConfirmMessage,
  TEACHER_ONLY_MESSAGE
} from '@/lib/contribution-recompute';

/**
 * 贡献「重新计算」的准入规则（优化方案 H0-3，H2 补全）。
 *
 * 重算会生成新一批快照，而账本只展示最新一批：旧快照上教师的终审调整与锁定随之消失。
 * 这份规则同时被服务端（lib/services/contributions.ts）与页面（贡献账本的按钮）使用。
 *
 * H0 只对「已锁定」要求确认，未锁定的调整被重算直接冲掉。H2 起只要这一批上有终审
 * （不论是否锁定）就要教师显式确认。
 */

describe('decideRecompute', () => {
  it('没有任何教师终审：队长和教师侧都能直接重算', () => {
    for (const actorRole of ['captain', 'teacher', 'assistant'] as const) {
      expect(decideRecompute({ reviewed: 0, locked: 0 }, { actorRole })).toEqual({
        ok: true,
        clearedReviews: 0,
        clearedLocks: 0
      });
    }
  });

  it('队长：本组已有教师终审就不能重算，带了 force 也不行', () => {
    for (const force of [undefined, false, true]) {
      const decision = decideRecompute({ reviewed: 2, locked: 1 }, { actorRole: 'captain', force });
      expect(decision).toEqual({
        ok: false,
        code: 'TEACHER_ONLY',
        message: TEACHER_ONLY_MESSAGE,
        locked: 1,
        reviewed: 2
      });
    }
  });

  it('教师/助教：只有未锁定的终审时也必须确认（此前这种情况直接冲掉）', () => {
    for (const actorRole of ['teacher', 'assistant'] as const) {
      const decision = decideRecompute({ reviewed: 3, locked: 0 }, { actorRole });
      expect(decision).toEqual({
        ok: false,
        code: 'REVIEW_CONFIRM_REQUIRED',
        message: reviewConfirmMessage({ reviewed: 3, locked: 0 }),
        locked: 0,
        reviewed: 3
      });
    }
  });

  it('教师/助教：有已锁定的终审时必须显式确认，文案里是真实的条数', () => {
    const decision = decideRecompute({ reviewed: 3, locked: 2 }, { actorRole: 'teacher' });
    expect(decision).toEqual({
      ok: false,
      code: 'REVIEW_CONFIRM_REQUIRED',
      message: reviewConfirmMessage({ reviewed: 3, locked: 2 }),
      locked: 2,
      reviewed: 3
    });
    expect(decision.ok ? '' : decision.message).toBe(
      '本组这一批贡献上有 3 条教师终审调整（其中 2 条已锁定）。重新计算会生成新的快照，这些调整与锁定将不再显示在账本上，需要重新终审。'
    );
  });

  it('没有锁定时文案里不提锁定', () => {
    expect(reviewConfirmMessage({ reviewed: 1, locked: 0 })).not.toContain('锁定）');
    expect(reviewConfirmMessage({ reviewed: 1, locked: 0 })).toContain('1 条教师终审调整');
  });

  it('教师确认后放行，并报告这次会清掉多少条终审、其中多少条锁定（审计用）', () => {
    expect(decideRecompute({ reviewed: 3, locked: 2 }, { actorRole: 'teacher', force: true })).toEqual({
      ok: true,
      clearedReviews: 3,
      clearedLocks: 2
    });
    expect(decideRecompute({ reviewed: 2, locked: 0 }, { actorRole: 'assistant', force: true })).toEqual({
      ok: true,
      clearedReviews: 2,
      clearedLocks: 0
    });
  });
});

describe('canRequestRecompute（页面是否显示按钮）', () => {
  it('与服务端的拒绝保持一致：队长不会看到一个必然被拒的按钮', () => {
    expect(canRequestRecompute('captain', 0)).toBe(true);
    expect(canRequestRecompute('captain', 1)).toBe(false);
    expect(canRequestRecompute('teacher', 5)).toBe(true);
    expect(canRequestRecompute('assistant', 5)).toBe(true);
  });
});
