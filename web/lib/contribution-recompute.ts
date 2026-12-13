/**
 * 贡献「重新计算」的准入规则（纯函数，不碰库）。
 *
 * 重新计算会插入全新一批快照，而账本只展示最新一批：旧快照上教师的终审调整与锁定
 * 会从账本上消失，新快照处于未锁定状态。「锁定后不可再调整」要成立，「能不能重算」
 * 就必须由服务端按事实判定，而不是交给一句前端提示。
 *
 * 单独成模块而不放进 services/contributions.ts：那条链路一 import 就连库，规则没法离线测；
 * 而且页面与服务端共用这一份判断，页面就不会显示一个服务端一定会拒的按钮。
 */

/** 能触发重算的角色。队员在接口层就被拦下，走不到这条规则。 */
export type RecomputeActorRole = 'teacher' | 'assistant' | 'captain';

export type RecomputeGuardErrorCode = 'TEACHER_ONLY' | 'REVIEW_CONFIRM_REQUIRED';

/**
 * 重新计算被规则拒绝（不是服务故障）：接口据此回 403 / 409，页面据此决定是否先弹确认。
 * reviewed / locked 是这一批快照上的教师终审条数与其中已锁定的条数，确认框要用真数字。
 */
export class RecomputeGuardError extends Error {
  constructor(
    readonly code: RecomputeGuardErrorCode,
    message: string,
    readonly locked = 0,
    readonly reviewed = 0
  ) {
    super(message);
    this.name = 'RecomputeGuardError';
  }
}

/** 当前账本这一批快照上的教师终审概况。 */
export type LedgerReviewState = { reviewed: number; locked: number };

export type RecomputeDecision =
  | {
      ok: true;
      /** 这次重算会让多少条终审（其中多少条已锁定）从账本上消失（写审计用） */
      clearedReviews: number;
      clearedLocks: number;
    }
  | { ok: false; code: RecomputeGuardErrorCode; message: string; locked: number; reviewed: number };

export const TEACHER_ONLY_MESSAGE = '本组已有教师终审结果，重新计算需由教师或助教操作';

export function reviewConfirmMessage(state: LedgerReviewState) {
  const lockedPart = state.locked > 0 ? `（其中 ${state.locked} 条已锁定）` : '';
  return `本组这一批贡献上有 ${state.reviewed} 条教师终审调整${lockedPart}。重新计算会生成新的快照，这些调整与锁定将不再显示在账本上，需要重新终审。`;
}

/**
 * @param request.force 调用方已明确确认「这一批上的教师终审会从账本上消失」
 */
export function decideRecompute(
  state: LedgerReviewState,
  request: { actorRole: RecomputeActorRole; force?: boolean }
): RecomputeDecision {
  // 队长：这一批上只要有教师终审就不能重算，确认与否都一样——force 是给教师侧的
  if (state.reviewed > 0 && request.actorRole === 'captain') {
    return {
      ok: false,
      code: 'TEACHER_ONLY',
      message: TEACHER_ONLY_MESSAGE,
      locked: state.locked,
      reviewed: state.reviewed
    };
  }
  // 教师侧：只要这一批上有终审（不论是否锁定）就先确认。
  // 此前只对「已锁定」要求确认，未锁定的调整被重算直接冲掉、一句提示都没有——
  // 教师花半小时逐条调过的区间，点一下「重新计算」就没了（优化方案 H2）。
  if (state.reviewed > 0 && !request.force) {
    return {
      ok: false,
      code: 'REVIEW_CONFIRM_REQUIRED',
      message: reviewConfirmMessage(state),
      locked: state.locked,
      reviewed: state.reviewed
    };
  }
  return { ok: true, clearedReviews: state.reviewed, clearedLocks: state.locked };
}

/**
 * 页面用：这个角色该不该看到「重新计算」。
 * 教师侧永远能看到——有终审时那一步由确认框处理；队长只在没有任何教师终审时能看到，
 * 否则就是一个服务端一定会拒的按钮。
 */
export function canRequestRecompute(role: RecomputeActorRole, reviewed: number) {
  return decideRecompute({ reviewed, locked: 0 }, { actorRole: role, force: true }).ok;
}
