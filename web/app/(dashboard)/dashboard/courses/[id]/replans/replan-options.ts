/**
 * 重规划页的方案规则（纯函数，页面与测试共用；没有 JSX、不碰库）。
 *
 * 这些判断都对着服务端 lib/services/replan.ts 的真实行为写：
 *   - 采纳「重新分配」= 把任务的主责换成 payload 里的人（不会拆分任务）；
 *   - 采纳「缩减范围」= 按 payload 取消任务，砍不动的会原样报回来；
 *   - 采纳「组间补位」目前**什么也不做**（payload 是空的占位），只会把事件标成已采纳。
 * 界面此前写的是「采纳后自动改派」「需教师授权并通知双方队长」，与实际不符。
 */

export type ReplanOption = {
  id: number;
  label: string;
  action: string;
  payload: Record<string, unknown>[];
  costSummary: string;
  estImpactDays: string;
};

/**
 * 这个方案采纳后会不会真的改变什么。
 * payload 为空的方案，采纳只是把事件标成「已采纳」——那是一条假的决策记录。
 */
export function optionIsEmpty(option: ReplanOption) {
  return !Array.isArray(option.payload) || option.payload.length === 0;
}

/** 没有内容的方案为什么没有内容（同时解释了为什么不提供「采纳」）。 */
export function emptyOptionReason(option: ReplanOption): string {
  switch (option.action) {
    case 'redistribute':
      return '没有指定是哪个任务延误，算不出该把哪块工作转给谁。这个方案现在没有内容，采纳也不会改变任何东西，所以不提供采纳。';
    case 'borrow_member':
      return '「组间补位」目前只是方案说明：系统不会自动借调成员，也不会通知两个组的队长。需要补人请到名单与分组里手动安排。';
    default:
      return '这一组没有可缩减的低权重任务。这个方案现在没有内容，采纳也不会改变任何东西，所以不提供采纳。';
  }
}

/** 采纳之后这件事还能不能在这里改回来——三条方案都是关掉事件、不能撤销。 */
const IRREVERSIBLE = '采纳后这一事件关闭，另外两个方案作废；这里不能撤销。';

/**
 * 采纳的后果：对象 + 数量 + 能不能撤销。只说系统真正会做的事。
 * 「重新分配」的方案文案把任务写成「前半 / 后半」分给两个人，但系统不会拆分任务：
 * 同一个任务出现几个人选时，主责只会是最后一个。这里照实说。
 */
export function adoptConsequence(option: ReplanOption): string {
  if (option.action === 'scope_cut') {
    const codes = option.payload
      .map((i) => String(i.task_code ?? i.task_id ?? ''))
      .filter(Boolean);
    return `会取消 ${codes.length} 个任务：${codes.join('、')}。被取消的任务不再出现在看板和「我的部分」里；已完成或已取消的任务砍不动，会如实告诉你哪几项没有取消。${IRREVERSIBLE}`;
  }
  if (option.action === 'redistribute') {
    const byTask = new Map<string, { code: string; names: string[] }>();
    for (const i of option.payload) {
      const key = String(i.task_id ?? '');
      const entry = byTask.get(key) ?? { code: String(i.task_code ?? key), names: [] };
      entry.names.push(String(i.to_member_name ?? i.to_member ?? ''));
      byTask.set(key, entry);
    }
    const lines = [...byTask.values()].map((t) =>
      t.names.length > 1
        ? `${t.code} 的主责改为 ${t.names[t.names.length - 1]}（方案里写了分给 ${t.names.join('、')} 各一块，但系统不会拆分任务，整个任务会归到最后一位）`
        : `${t.code} 的主责改为 ${t.names[0]}`
    );
    return `${lines.join('；')}。原主责的指派会被替换，要改回来请到任务页重新指派。${IRREVERSIBLE}`;
  }
  return IRREVERSIBLE;
}

/**
 * 采纳成功后的回执。「缩减范围」可能有一部分任务砍不动（服务端原样返回 blocked），
 * 不能笼统地说一句「已采纳」。
 */
export function adoptResultNote(option: ReplanOption, blocked: string[] | undefined): string {
  if (blocked && blocked.length > 0) {
    return `已采纳「${option.label}」，但有 ${blocked.length} 项没能取消：${blocked.join('；')}`;
  }
  if (option.action === 'redistribute') return `已采纳「${option.label}」，主责已按方案改派。`;
  if (option.action === 'scope_cut') {
    return `已采纳「${option.label}」，${option.payload.length} 个任务已取消。`;
  }
  return `已采纳「${option.label}」。`;
}
