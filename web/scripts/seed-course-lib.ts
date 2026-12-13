/**
 * 四门课演示数据（数字图像处理 / 数据库技术 / 数字音视频处理 / 操作系统）。
 *
 * 设计（造数据计划，2026-12-05）：
 *  - 一个教师（王教授）开四门课，贴近真实教学场景；
 *  - 数字图像处理、数据库技术：各 120 人（3 班 × 40），每班 8 组 → 24 组/课；
 *  - 数字音视频处理、操作系统：各 45 人（3 班 × 15），每班 3 组 → 9 组/课；
 *  - 不依赖 LLM（任务为各课主题模板 DAG）；贡献/健康度走真实 algo（失败则写占位）；
 *  - 幂等：清理 @copaddle.local 用户与这四门课（按课程 code）后重建；
 *  - H0–H4 新页面都有数据可看：
 *      · 学生首页「现在要做的」：todo/blocked/逾期任务保留（wave 波形天然产生）
 *      · 教师首页「全班计划状态总览」：每课留 1-2 个「没任务计划/没契约」的组
 *      · 通知已读态：一部分 readAt 置时间（H1 的「标为已读」有东西可点）
 *      · 贡献终审偏离：一条偏离系统建议 >20pp 且带评语（H3 评语必填的数据形态）
 *      · 未激活学生：每课留几人 lastLoginAt=null 且 status=invited（名单页提醒有东西）
 *      · 申诉闭环：一条已处理（accepted）+ 一条待处理（H1 的教师处理栏非空）
 *
 * 运行前置：db(5433) 与 algo(8000) 运行。
 * 运行：cd web && pnpm tsx scripts/seed-courses.ts [courseCode...]
 *   不带参数 = 全部四门；带参数（如 DIGI201 DB301）= 只造指定课（教师/账号共享）。
 *
 * 登录：teacher@copaddle.local / captain@copaddle.local / member@copaddle.local
 *       口令取 DEMO_PASSWORD（未设置时回退本地演示口令，见 demo-credentials.ts）。
 */
import { and, eq, inArray, like, or } from 'drizzle-orm';
import { db } from '../lib/db/drizzle';
import {
  activityLogs,
  aiCallLogs,
  artifactSegments,
  artifacts,
  auditLogs,
  classes,
  conflictAttributions,
  conflictResolutions,
  conflicts,
  contributionSnapshots,
  courseMemberships,
  courseSettings,
  courses,
  groupHealthSnapshots,
  groupMembers,
  groups,
  groupingPlans,
  groupingRuns,
  memberProfiles,
  notifications,
  peerReviews,
  replanEvents,
  replanOptions,
  socialEdges,
  constraints,
  taskAssignments,
  taskDeps,
  taskPlans,
  taskStatusEvents,
  tasks,
  users
} from '../lib/db/schema';
import { hashPassword } from '../lib/auth/session';
import { createCourse } from '../lib/services/courses';
import { addEnrollment } from '../lib/services/enrollments';
import { upsertSkillCard } from '../lib/services/skill-cards';
import { createArtifact, saveVersion } from '../lib/services/artifacts';
import {
  computeGroupContributions,
  reviewSnapshot,
  submitAppeal,
  handleAppeal
} from '../lib/services/contributions';
import { computeGroupHealth } from '../lib/services/health';
import { detectConflicts } from '../lib/services/conflicts';
import {
  createRound,
  openRound,
  closeRound,
  publishRound,
  submitReview,
  detectAnomalies
} from '../lib/services/peer-reviews';
import { resolveDemoPassword } from './demo-credentials';

const DEMO_PASSWORD = resolveDemoPassword();
const DOMAIN = '@copaddle.local';
const DIMS = ['编程', '写作', '设计', '表达', '数据分析', '调研', '领导力'] as const;

type Wave = 'smooth' | 'congested' | 'crisis' | 'starting';

type TaskTpl = {
  code: string;
  title: string;
  deps: string[];
  estHours: number;
  skills: string[];
  milestone: string;
  deliverable: string;
};

type CourseSpec = {
  code: string;
  name: string;
  term: string;
  description: string;
  classPrefix: string; // 班级名前缀（如 数媒本24）
  classesPerCourse: number; // 班数
  studentsPerClass: number; // 每班人数
  groupsPerClass: number; // 每班组数
  assignment: string;
  assignmentTitle: string;
  taskTemplate: TaskTpl[];
  glossary: { term: string; definition: string; unit: string }[];
  reportTitle: string;
  /** 每门课留几个组「没建任务计划」（教师首页总览点名用） */
  unplannedGroups: number;
  /** 每门课留几个组「任务计划有但没发契约」 */
  noContractGroups: number;
  /** 每门课留几个学生未激活（invited，从未登录） */
  inactiveStudents: number;
};

const COURSES: CourseSpec[] = [
  {
    code: 'DIGI201',
    name: '数字图像处理',
    term: '2026-2027-1',
    description: '图像增强、分割与风格迁移综合项目',
    classPrefix: '数媒本24',
    classesPerCourse: 3,
    studentsPerClass: 40,
    groupsPerClass: 8,
    assignmentTitle: '图像增强与风格迁移系统',
    assignment: `课程大作业：图像增强与风格迁移系统。
要求：
1. 选定城市场景或校园场景图像数据集，完成采集、清洗与标注说明；
2. 实现至少 3 种经典图像增强方法（直方图均衡、CLAHE、锐化/去雾任选），并给出定量对比；
3. 完成语义分割或显著性检测实验一组，输出 mask 与指标；
4. 实现或调用一种风格迁移方法，产出不少于 4 组效果图；
5. 提交图文报告（≥5 图，统一度量单位与口径）与可复现代码。
注意：峰值信噪比（PSNR）单位 dB；结构相似性（SSIM）无量纲，须在报告中统一定义。`,
    taskTemplate: [
      { code: 'T1', title: '需求分析与数据集方案', deps: [], estHours: 6, skills: ['调研'], milestone: '开题', deliverable: '数据集说明' },
      { code: 'T2', title: '图像采集与标注', deps: ['T1'], estHours: 10, skills: ['调研', '设计'], milestone: '开题', deliverable: '标注数据' },
      { code: 'T3', title: '预处理与增强流水线', deps: ['T2'], estHours: 12, skills: ['编程', '数据分析'], milestone: '中期', deliverable: '增强代码' },
      { code: 'T4', title: '经典增强对比实验', deps: ['T3'], estHours: 14, skills: ['编程', '数据分析'], milestone: '中期', deliverable: '实验记录' },
      { code: 'T5', title: '分割/显著性实验', deps: ['T3'], estHours: 14, skills: ['编程'], milestone: '中期', deliverable: 'mask 与指标' },
      { code: 'T6', title: '风格迁移原型', deps: ['T4', 'T5'], estHours: 16, skills: ['编程', '设计'], milestone: '后期', deliverable: '迁移效果图' },
      { code: 'T7', title: '实验图表与可视化', deps: ['T4', 'T5'], estHours: 8, skills: ['设计', '表达'], milestone: '后期', deliverable: '图表集' },
      { code: 'T8', title: '撰写报告并统一口径', deps: ['T6', 'T7'], estHours: 12, skills: ['写作'], milestone: '终期', deliverable: '报告初稿' },
      { code: 'T9', title: '答辩 PPT 与复现说明', deps: ['T8'], estHours: 6, skills: ['表达'], milestone: '终期', deliverable: 'PPT + README' }
    ],
    glossary: [
      { term: 'PSNR', definition: '峰值信噪比，衡量重建/增强图像质量', unit: 'dB' },
      { term: 'SSIM', definition: '结构相似性，衡量结构保持程度', unit: '无量纲' },
      { term: 'mIoU', definition: '语义分割平均交并比', unit: '%' },
      { term: '分辨率', definition: '实验统一使用短边 512 等比缩放后的分辨率', unit: 'px' }
    ],
    reportTitle: '图像增强与风格迁移报告',
    unplannedGroups: 2,
    noContractGroups: 1,
    inactiveStudents: 4
  },
  {
    code: 'DB301',
    name: '数据库技术',
    term: '2026-2027-1',
    description: '数据库设计与高并发应用综合项目',
    classPrefix: '软工本24',
    classesPerCourse: 3,
    studentsPerClass: 40,
    groupsPerClass: 8,
    assignmentTitle: '校园二手交易平台（数据库设计与实现）',
    assignment: `课程大作业：校园二手交易平台。
要求：
1. 完成 ER 建模与关系模式设计（≥10 个实体，含完整性约束说明），范式化至 3NF 并论证；
2. 使用 PostgreSQL 实现 schema、索引与视图；给出分区/分表方案；
3. 编写含事务、触发器与存储过程的应用逻辑各至少 2 处；
4. 用 sysbench 或自写脚本完成并发压测（≥200 并发），给出 QPS/P95 延迟与瓶颈分析；
5. 提交设计文档、可复现 SQL 脚本与压测报告。
注意：压测统一在 4C8G 环境执行；QPS 与延迟须注明并发数与数据量。`,
    taskTemplate: [
      { code: 'T1', title: '需求调研与业务流程梳理', deps: [], estHours: 6, skills: ['调研'], milestone: '开题', deliverable: '需求文档' },
      { code: 'T2', title: 'ER 建模与关系模式设计', deps: ['T1'], estHours: 10, skills: ['设计', '写作'], milestone: '开题', deliverable: 'ER 图与模式' },
      { code: 'T3', title: '建库建表与约束实现', deps: ['T2'], estHours: 12, skills: ['编程'], milestone: '中期', deliverable: 'schema 脚本' },
      { code: 'T4', title: '索引与视图优化', deps: ['T3'], estHours: 12, skills: ['编程', '数据分析'], milestone: '中期', deliverable: '优化说明' },
      { code: 'T5', title: '事务/触发器/存储过程', deps: ['T3'], estHours: 14, skills: ['编程'], milestone: '中期', deliverable: '应用逻辑 SQL' },
      { code: 'T6', title: '分区与分表方案', deps: ['T4'], estHours: 10, skills: ['编程'], milestone: '后期', deliverable: '分区脚本' },
      { code: 'T7', title: '并发压测与瓶颈分析', deps: ['T5', 'T6'], estHours: 14, skills: ['编程', '数据分析'], milestone: '后期', deliverable: '压测报告' },
      { code: 'T8', title: '设计文档撰写', deps: ['T7'], estHours: 12, skills: ['写作'], milestone: '终期', deliverable: '设计文档' },
      { code: 'T9', title: '答辩演示与复现说明', deps: ['T8'], estHours: 6, skills: ['表达'], milestone: '终期', deliverable: 'PPT + README' }
    ],
    glossary: [
      { term: 'QPS', definition: '每秒查询数，压测统一口径为读写 8:2', unit: '次/秒' },
      { term: 'P95 延迟', definition: '第 95 百分位请求延迟', unit: 'ms' },
      { term: '3NF', definition: '第三范式：消除传递依赖', unit: '—' },
      { term: '并发数', definition: '压测并发连接数，统一为 200', unit: '连接' }
    ],
    reportTitle: '校园二手交易平台设计报告',
    unplannedGroups: 1,
    noContractGroups: 2,
    inactiveStudents: 3
  },
  {
    code: 'AV201',
    name: '数字音视频处理',
    term: '2026-2027-1',
    description: '音频分析与短视频剪辑综合项目',
    classPrefix: '数媒本24',
    classesPerCourse: 3,
    studentsPerClass: 15,
    groupsPerClass: 3,
    assignmentTitle: '校园播客：音频修复与短视频成片',
    assignment: `课程大作业：校园播客节目制作。
要求：
1. 采集 ≥30 分钟校园访谈原始音频（允许手机录制），完成降噪、均衡与响度归一（-16 LUFS）；
2. 完成一组音频分析实验（频谱/基频/静音检测任选其一），说明参数与口径；
3. 剪辑一条 3-5 分钟短视频成片（含字幕、片头片尾与配乐），码率与分辨率须注明；
4. 提交工程文件与成片。
注意：响度统一目标 -16 LUFS（±1）；采样率 48kHz；成片分辨率 1080p。`,
    taskTemplate: [
      { code: 'T1', title: '选题与拍摄计划', deps: [], estHours: 4, skills: ['调研', '表达'], milestone: '开题', deliverable: '拍摄脚本' },
      { code: 'T2', title: '音频采集与修复', deps: ['T1'], estHours: 10, skills: ['编程', '设计'], milestone: '中期', deliverable: '干净音轨' },
      { code: 'T3', title: '音频分析实验', deps: ['T2'], estHours: 8, skills: ['数据分析'], milestone: '中期', deliverable: '分析图表' },
      { code: 'T4', title: '视频粗剪', deps: ['T1'], estHours: 12, skills: ['设计'], milestone: '后期', deliverable: '粗剪时间线' },
      { code: 'T5', title: '字幕与配乐', deps: ['T4'], estHours: 8, skills: ['设计', '写作'], milestone: '后期', deliverable: '字幕文件' },
      { code: 'T6', title: '成片输出与质检', deps: ['T3', 'T5'], estHours: 6, skills: ['表达'], milestone: '终期', deliverable: '成片' },
      { code: 'T7', title: '制作说明与答辩', deps: ['T6'], estHours: 4, skills: ['表达'], milestone: '终期', deliverable: '说明文档' }
    ],
    glossary: [
      { term: 'LUFS', definition: '响度单位（整体感知响度），成片统一 -16', unit: 'LUFS' },
      { term: '采样率', definition: '音频统一 48kHz', unit: 'kHz' },
      { term: '码率', definition: '成片视频码率统一 8Mbps（H.264）', unit: 'Mbps' }
    ],
    reportTitle: '校园播客制作报告',
    unplannedGroups: 1,
    noContractGroups: 0,
    inactiveStudents: 2
  },
  {
    code: 'OS301',
    name: '操作系统',
    term: '2026-2027-1',
    description: '内核机制与系统编程综合项目',
    classPrefix: '计科本24',
    classesPerCourse: 3,
    studentsPerClass: 15,
    groupsPerClass: 3,
    assignmentTitle: '用户态线程库与调度器实验',
    assignment: `课程大作业：实现一个用户态协作/抢占线程库。
要求：
1. 实现 ucontext 切换的线程创建/销毁/让出，附上下文切换开销测量（≥3 组对照）；
2. 实现优先级抢占调度与简单时间片轮转，给出公平性指标（平均周转时间/等待时间）；
3. 实现线程级互斥锁（含自旋与让出两种实现）并做正确性验证（含竞态测试）；
4. 提交实验报告（含调度曲线图）与可复现代码（Linux 环境）。
注意：开销统一用 ns 计；吞吐用 ops/s；实验机统一 4C8G。`,
    taskTemplate: [
      { code: 'T1', title: '文献与接口设计', deps: [], estHours: 6, skills: ['调研', '写作'], milestone: '开题', deliverable: '接口文档' },
      { code: 'T2', title: '上下文切换实现', deps: ['T1'], estHours: 14, skills: ['编程'], milestone: '中期', deliverable: '切换代码' },
      { code: 'T3', title: '调度器实现', deps: ['T2'], estHours: 14, skills: ['编程'], milestone: '中期', deliverable: '调度代码' },
      { code: 'T4', title: '互斥锁与竞态测试', deps: ['T2'], estHours: 12, skills: ['编程', '数据分析'], milestone: '后期', deliverable: '锁与测试' },
      { code: 'T5', title: '性能测量与曲线', deps: ['T3', 'T4'], estHours: 10, skills: ['数据分析'], milestone: '后期', deliverable: '测量数据' },
      { code: 'T6', title: '实验报告撰写', deps: ['T5'], estHours: 10, skills: ['写作'], milestone: '终期', deliverable: '实验报告' },
      { code: 'T7', title: '答辩与复现说明', deps: ['T6'], estHours: 4, skills: ['表达'], milestone: '终期', deliverable: 'PPT + README' }
    ],
    glossary: [
      { term: '切换开销', definition: '单次上下文切换耗时（含可信区间）', unit: 'ns' },
      { term: '周转时间', definition: '从提交到完成的总时长', unit: 'ms' },
      { term: 'ops/s', definition: '锁操作吞吐（统一 4 线程对 1 临界区）', unit: '次/秒' }
    ],
    reportTitle: '用户态线程库实验报告',
    unplannedGroups: 0,
    noContractGroups: 1,
    inactiveStudents: 2
  }
];

function hashNum(s: string, salt: number): number {
  let h = salt * 17;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function clamp(x: number) {
  return Math.max(1, Math.min(5, Math.round(x)));
}

/** 由学号哈希生成稳定的技能画像（不依赖排名表，四门课通用）。 */
function skillsFor(studentNo: string): Record<string, number> {
  const r = (salt: number) => (hashNum(studentNo, salt) % 100) / 100;
  return {
    编程: clamp(2.2 + r(1) * 2.8),
    写作: clamp(2.0 + r(2) * 2.6),
    设计: clamp(1.8 + r(3) * 3.0),
    表达: clamp(2.0 + r(4) * 2.8),
    数据分析: clamp(1.8 + r(5) * 3.0),
    调研: clamp(2.2 + r(6) * 2.6),
    领导力: clamp(2.0 + r(7) * 2.4)
  };
}

/** 稳定的「综合名次」：哈希伪排序种子，用于蛇形分组与组长选拔。 */
function pseudoRank(studentNo: string): number {
  return hashNum(studentNo, 99);
}

type Student = {
  studentNo: string;
  name: string;
  classKey: string; // 如 '24-1'
  skills: Record<string, number>;
  rank: number;
};

/** 中文姓名生成：姓 × 名字组合，按序号稳定取样。 */
const SURNAMES = '王李张刘陈杨赵黄周吴徐孙马朱胡郭何高林郑谢罗梁宋唐许韩冯邓曹彭曾肖田董潘袁蔡蒋余于杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
const GIVEN = ['明远', '思涵', '雨桐', '子豪', '欣怡', '浩宇', '嘉怡', '子墨', '佳琪', '浩然', '诗雨', '宇轩', '一诺', '子涵', '雨泽', '铭轩', '思源', '若曦', '天佑', '锦程', '清扬', '嘉禾', '望舒', '云舒', '静姝', '其琛', '星野', '听兰', '疏影', '南乔', '知行', '观澜', '见山', '乐水', '慕言', '临风', '予安', '望初', '既明', '维夏', '知秋', '亦安', '书言', '予桐', '临溪', '望川', '清如', '景行', '一鸣', '若谷'];

function makeStudents(spec: CourseSpec, courseCode: string): Student[] {
  const out: Student[] = [];
  const total = spec.classesPerCourse * spec.studentsPerClass;
  for (let i = 0; i < total; i++) {
    const classIdx = Math.floor(i / spec.studentsPerClass);
    const classKey = `24-${classIdx + 1}`;
    const noInClass = (i % spec.studentsPerClass) + 1;
    // 学号前缀按课程区分，避免四门课共用学生（每门课都是独立名单）
    const prefix = { DIGI201: '2621', DB301: '2622', AV201: '2623', OS301: '2624' }[courseCode] ?? '2620';
    const studentNo = `${prefix}${String(classIdx + 1).padStart(2, '0')}${String(noInClass).padStart(3, '0')}`;
    const name = `${SURNAMES[hashNum(studentNo, 50) % SURNAMES.length]}${GIVEN[hashNum(studentNo, 51) % GIVEN.length]}`;
    out.push({
      studentNo,
      name,
      classKey,
      skills: skillsFor(studentNo),
      rank: pseudoRank(studentNo)
    });
  }
  // 覆盖一份（1..total）稳定名次
  const ranks = out.map((s) => s.rank);
  ranks.sort((a, b) => a - b);
  out.forEach((s) => {
    s.rank = ranks.indexOf(s.rank);
  });
  return out;
}

/** 蛇形分组：按名次高低混编。 */
function snakeGroups(students: Student[], groupCount: number): Student[][] {
  const sorted = [...students].sort((a, b) => a.rank - b.rank);
  const buckets: Student[][] = Array.from({ length: groupCount }, () => []);
  sorted.forEach((s, i) => {
    const round = Math.floor(i / groupCount);
    const pos = round % 2 === 0 ? i % groupCount : groupCount - 1 - (i % groupCount);
    buckets[pos].push(s);
  });
  return buckets.filter((b) => b.length > 0);
}

/** 小组推进波形：班内前 10% smooth、中 40% congested、后 crisis、个别 starting（刚开局）。 */
function waveFor(groupIndex: number, totalGroups: number): Wave {
  if (groupIndex === totalGroups - 1) return 'starting';
  const frac = groupIndex / Math.max(1, totalGroups - 2);
  if (frac < 0.4) return 'smooth';
  if (frac < 0.75) return 'congested';
  return 'crisis';
}

const para = (topic: string, n: number, courseName: string) => {
  const base =
    `在${topic}部分，我们统一了实验口径与度量单位，并在平台内完成撰写以便溯源。` +
    `本段内容围绕${courseName}大作业的核心要求展开：方案设计、实现要点、` +
    `对比实验与结论各占一节，关键指标均按协作契约标注单位。`;
  return base.repeat(Math.ceil(n / base.length)).slice(0, n);
};

async function cleanup(codes: string[]) {
  console.log(`== 清理旧数据（${codes.join(' / ')} 与 @copaddle.local） ==`);
  const oldUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, `%${DOMAIN}`));
  const oldIds = oldUsers.map((u) => u.id);

  const rows = await db
    .select({ id: courses.id })
    .from(courses)
    .where(or(...codes.map((c) => eq(courses.code, c)), eq(courses.name, '数据分析基础'), eq(courses.name, '数字图像')));
  for (const c of rows) {
    await db.delete(courses).where(eq(courses.id, c.id));
  }
  if (oldIds.length) {
    await db.delete(activityLogs).where(inArray(activityLogs.userId, oldIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, oldIds));
    await db.delete(aiCallLogs).where(inArray(aiCallLogs.callerId, oldIds));
    await db.delete(notifications).where(inArray(notifications.userId, oldIds));
    await db.delete(users).where(inArray(users.id, oldIds));
  }
  console.log(`清理用户 ${oldIds.length}，课程 ${rows.length}`);
}

export { COURSES, makeStudents, snakeGroups, waveFor, para, hashNum, cleanup, DOMAIN, DEMO_PASSWORD };
export type { CourseSpec, Student, TaskTpl, Wave };
export {
  db,
  users,
  courses,
  courseSettings,
  classes,
  courseMemberships,
  groups,
  groupMembers,
  groupingRuns,
  groupingPlans,
  memberProfiles,
  socialEdges,
  constraints,
  taskPlans,
  tasks,
  taskDeps,
  taskAssignments,
  taskStatusEvents,
  artifacts,
  artifactSegments,
  conflicts,
  conflictAttributions,
  conflictResolutions,
  contributionSnapshots,
  groupHealthSnapshots,
  peerReviews,
  replanEvents,
  replanOptions,
  notifications,
  auditLogs,
  aiCallLogs,
  createCourse,
  addEnrollment,
  upsertSkillCard,
  createArtifact,
  saveVersion,
  computeGroupContributions,
  reviewSnapshot,
  submitAppeal,
  handleAppeal,
  computeGroupHealth,
  detectConflicts,
  createRound,
  openRound,
  closeRound,
  publishRound,
  submitReview,
  detectAnomalies,
  hashPassword,
  and,
  eq,
  inArray,
  like,
  or
};
