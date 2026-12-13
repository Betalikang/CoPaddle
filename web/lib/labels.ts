/**
 * 全站枚举的中文文案字典（优化方案 H4）。
 *
 * 此前各页各写一份 `STATUS_LABEL`，同一状态在不同页面名字不同（tasks 页写「进行中」，
 * 贡献页证据里印 doing）。这里集中一份，页面与测试共用；分组的纯规则模块
 * （contribution-appeal / contribution-recompute / roster-policy 等）继续留在原地——
 * 那些是规则，不是文案。
 *
 * 纯数据模块：没有 JSX、没有 React 依赖，服务端组件和客户端组件都能安全导入。
 */

/** 任务状态机（todo → doing → reviewing → done；blocked / cancelled 旁路）。 */
export const TASK_STATUS_LABEL: Record<string, string> = {
  todo: '待启动',
  doing: '进行中',
  blocked: '阻塞',
  reviewing: '审阅中',
  done: '已完成',
  cancelled: '已取消'
};

/** 课程状态。 */
export const COURSE_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  archived: '已归档'
};

/** 互评轮次状态。 */
export const REVIEW_ROUND_STATUS_LABEL: Record<string, string> = {
  scheduled: '未开始',
  open: '开放中',
  closed: '已关闭',
  published: '已发布'
};

/** 小组状态。 */
export const GROUP_STATUS_LABEL: Record<string, string> = {
  forming: '组建中',
  active: '进行中',
  dissolved: '已解散',
  merged: '已合并'
};

/** 课程角色。 */
export const COURSE_ROLE_LABEL: Record<string, string> = {
  teacher: '教师',
  assistant: '助教',
  captain: '队长',
  member: '队员'
};
