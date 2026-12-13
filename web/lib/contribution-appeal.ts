/**
 * 贡献申诉的状态用词（纯函数，不碰库）。
 *
 * 账本徽标（学生看自己的申诉走到哪一步）、教师的处理列表、处理后的学生通知
 * 共用这一份：服务端能处理的每一种状态都必须在这里有对应的用词，
 * 否则界面上就会直接摆出 partially_accepted 这样的内部标识。
 */

/** 申诉状态 → 界面用词 */
export const APPEAL_STATUS_LABEL: Record<string, string> = {
  submitted: '申诉待处理',
  reviewing: '申诉处理中',
  accepted: '申诉已采纳',
  partially_accepted: '申诉部分采纳',
  rejected: '申诉未采纳'
};

/** 还没出结果的状态：学生不能再对同一条账本重复提交 */
export const APPEAL_PENDING_STATUSES = ['submitted', 'reviewing'] as const;

/** 教师可以下的结论（接口 handleSchema 的枚举） */
export const APPEAL_DECISIONS = ['accepted', 'partially_accepted', 'rejected'] as const;

export function isAppealPending(status: string | null | undefined): boolean {
  return status === 'submitted' || status === 'reviewing';
}

/** 申诉处理后的学生通知标题。 */
export const APPEAL_HANDLED_TITLE: Record<string, string> = {
  reviewing: '教师已开始处理你的贡献申诉',
  accepted: '你的贡献申诉已采纳',
  partially_accepted: '你的贡献申诉已部分采纳',
  rejected: '你的贡献申诉未获采纳'
};

/** 教师处理申诉时的结论用词与说明（用于处理对话框的选项）。 */
export const APPEAL_DECISION_LABEL: Record<string, string> = {
  accepted: '采纳',
  partially_accepted: '部分采纳',
  rejected: '不予采纳'
};
