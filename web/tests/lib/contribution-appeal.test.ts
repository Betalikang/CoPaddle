import { describe, it, expect } from 'vitest';
import {
  APPEAL_DECISIONS,
  APPEAL_DECISION_LABEL,
  APPEAL_HANDLED_TITLE,
  APPEAL_STATUS_LABEL,
  APPEAL_PENDING_STATUSES,
  isAppealPending
} from '@/lib/contribution-appeal';
import { PRIORITY_LABEL } from '@/app/(dashboard)/dashboard/courses/[id]/tasks/task-dialogs';

/**
 * 申诉状态用词的完整性（优化方案 H1：申诉闭环）。
 *
 * 这份映射同时供账本徽标、教师处理列表与学生通知使用。服务端能写入的每一种状态
 * 都必须有对应的用词，否则界面上就会直接摆出 partially_accepted 这样的内部标识。
 * 状态集合以接口的 handleSchema 与表注释为准（attributionAppeals.status）。
 */

const SERVER_STATUSES = ['submitted', 'reviewing', 'accepted', 'rejected', 'partially_accepted'];

describe('申诉状态用词', () => {
  it('服务端的每一种状态都有中文用词，且不等于内部标识本身', () => {
    for (const status of SERVER_STATUSES) {
      const label = APPEAL_STATUS_LABEL[status];
      expect(label, `缺少状态 ${status} 的用词`).toBeDefined();
      expect(label).not.toMatch(/[a-z_]{4,}/);
    }
  });

  it('处理后的每种结论都有给学生的通知标题', () => {
    // handleSchema 允许的四个值
    for (const status of ['reviewing', ...APPEAL_DECISIONS]) {
      expect(APPEAL_HANDLED_TITLE[status], `缺少 ${status} 的通知标题`).toBeDefined();
    }
  });

  it('处理对话框里的结论都有用词', () => {
    expect(Object.keys(APPEAL_DECISION_LABEL).sort()).toEqual([...APPEAL_DECISIONS].sort());
  });

  it('待处理 = 已提交或处理中；出了结果就不算', () => {
    for (const status of APPEAL_PENDING_STATUSES) expect(isAppealPending(status)).toBe(true);
    for (const status of APPEAL_DECISIONS) expect(isAppealPending(status)).toBe(false);
    expect(isAppealPending(null)).toBe(false);
    expect(isAppealPending(undefined)).toBe(false);
  });
});

describe('任务优先级用词', () => {
  it('覆盖接口允许的四个优先级', () => {
    // lib/validation/tasks.ts updateTaskSchema 的 priority 枚举
    expect(Object.keys(PRIORITY_LABEL).sort()).toEqual(['critical', 'high', 'low', 'normal']);
  });
});
