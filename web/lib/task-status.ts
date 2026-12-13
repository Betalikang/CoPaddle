/**
 * 任务状态流转的权限规则（纯函数，服务端路由与界面共用）。
 *
 * 没有数据库依赖：路由（api/tasks/[id]/status）、课程任务页、「我的部分」都从这里取
 * 同一份判断，避免「界面给了按钮、服务端却拒绝」或反过来的两头不一致。
 */

/** 能改任意任务的人：教师、助教、队长。 */
export type StatusActor = {
  canManage: boolean;
  isLead: boolean;
  isReviewer: boolean;
};

export const REVIEW_COMPLETION_MESSAGE =
  '「审阅中」的任务要由审阅人、队长或老师确认后才算完成，主责不能自己点完成';

const ONLY_OWN_LEAD = '只能变更自己主责的任务';
const CANCEL_NEEDS_MANAGER = '取消任务要由队长或老师操作';

/**
 * 这个人能不能把一条任务从 from 流到 to。
 * 返回 null 表示可以；否则是一句可以直接给用户看的原因。
 *
 * 规则（优化方案 H2，已定决策「审阅环节」）：
 *   - 教师 / 助教 / 队长：状态机允许的都可以。
 *   - 主责：自己主责的任务都可以，唯独不能把「审阅中」直接推到「已完成」。
 *     此前主责可以自己点完成，于是「审阅」这一环形同虚设——提交审阅和确认完成是同一个人。
 *     既是主责又是审阅人的，同样不能自己确认完成（那就没有第二双眼睛了）。
 *   - 审阅人：只能做「审阅中 → 已完成」这一件事（确认完成）。
 *     审阅人把任务退回给主责（审阅中 → 进行中）没有放开：退回由主责自己操作，见文档「待你决定」。
 *   - 取消任务：只有教师 / 助教 / 队长能做（状态机表里的注释一直这么写，此前没有强制）。
 *
 * 状态机本身（哪些状态之间可以迁）不在这里：服务端是 TASK_TRANSITIONS，界面是 NEXT_STATUS。
 * 这份规则在服务端由 changeTaskStatus 强制执行，界面只是照着它少画几个按钮。
 */
export function statusChangeProblem(
  input: { from: string; to: string } & StatusActor
): string | null {
  if (input.canManage) return null;
  if (input.to === 'cancelled') return CANCEL_NEEDS_MANAGER;
  if (input.from === 'reviewing' && input.to === 'done') {
    if (input.isLead) return REVIEW_COMPLETION_MESSAGE;
    return input.isReviewer ? null : ONLY_OWN_LEAD;
  }
  return input.isLead ? null : ONLY_OWN_LEAD;
}
