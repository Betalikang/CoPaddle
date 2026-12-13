/**
 * 四门课演示数据主脚本（入口）。
 * 结构与参数见 seed-course-lib.ts 头注释。运行：
 *   cd web && pnpm tsx scripts/seed-courses.ts [courseCode...]
 */
import {
  COURSES,
  makeStudents,
  snakeGroups,
  waveFor,
  para,
  hashNum,
  cleanup,
  DOMAIN,
  DEMO_PASSWORD,
  db,
  users,
  courses,
  courseSettings,
  classes,
  groups,
  groupMembers,
  groupingRuns,
  groupingPlans,
  memberProfiles,
  socialEdges,
  taskPlans,
  tasks,
  taskDeps,
  taskAssignments,
  taskStatusEvents,
  conflictAttributions,
  conflictResolutions,
  conflicts,
  contributionSnapshots,
  groupHealthSnapshots,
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
  eq,
  inArray
} from './seed-course-lib';
import type { CourseSpec, Student, Wave } from './seed-course-lib';

const DIMS = ['编程', '写作', '设计', '表达', '数据分析', '调研', '领导力'] as const;

/** 各课任务的关键路径（按 estHours 最长链推导，与 algo 口径一致）。 */
function criticalCodes(tpl: { code: string; deps: string[]; estHours: number }[]): Set<string> {
  const byCode = new Map(tpl.map((t) => [t.code, t]));
  const memo = new Map<string, { hours: number; path: string[] }>();
  const walk = (code: string): { hours: number; path: string[] } => {
    const hit = memo.get(code);
    if (hit) return hit;
    const t = byCode.get(code)!;
    let best: { hours: number; path: string[] } = { hours: 0, path: [] };
    for (const d of t.deps) {
      const sub = walk(d);
      if (sub.hours > best.hours) best = sub;
    }
    const res = { hours: best.hours + t.estHours, path: [...best.path, code] };
    memo.set(code, res);
    return res;
  };
  let top: { hours: number; path: string[] } = { hours: 0, path: [] };
  for (const t of tpl) {
    const r = walk(t.code);
    if (r.hours > top.hours) top = r;
  }
  return new Set(top.path);
}

type GroupMeta = {
  groupId: number;
  classKey: string;
  wave: Wave;
  members: { userId: number; student: Student }[];
  captainId: number;
  index: number;
};

/**
 * 造一门课。返回（ courseId, 全部小组元数据, 学生 userId 列表 ），供收尾统计。
 * 教师复用外部传入的 teacherId（四门课同一教师）。
 */
async function seedCourse(spec: CourseSpec, teacherId: number, passwordHash: string): Promise<{
  courseId: number;
  groupMeta: GroupMeta[];
  students: { userId: number; student: Student }[];
  unplannedGroupIds: number[];
}> {
  const now = Date.now();
  const course = await createCourse(
    {
      name: spec.name,
      code: spec.code,
      term: spec.term,
      description: spec.description
    },
    teacherId
  );
  const groupsTotal = spec.groupsPerClass * spec.classesPerCourse;
  await db
    .update(courseSettings)
    .set({
      groupCount: groupsTotal,
      minGroupSize: Math.floor(spec.studentsPerClass / spec.groupsPerClass) - 1,
      maxGroupSize: Math.ceil(spec.studentsPerClass / spec.groupsPerClass) + 1,
      allowCrossClass: false,
      requireContract: true,
      requirePeerReview: true
    })
    .where(eq(courseSettings.courseId, course.id));
  // createCourse 默认 draft；上课中的课应为 active（草稿课在界面上处处提示「先发布」）
  await db.update(courses).set({ status: 'active' }).where(eq(courses.id, course.id));
  console.log(`课程：${course.name}（${course.code}）· ${spec.studentsPerClass * spec.classesPerCourse} 人 · ${groupsTotal} 组`);

  // ---- 班级 ----
  const classIdByKey = new Map<string, number>();
  for (let ci = 0; ci < spec.classesPerCourse; ci++) {
    const key = `24-${ci + 1}`;
    const [row] = await db
      .insert(classes)
      .values({
        courseId: course.id,
        name: `${spec.classPrefix}-${ci + 1}`,
        major: spec.classPrefix,
        grade: '2024',
        memberCount: 0
      })
      .returning();
    classIdByKey.set(key, row.id);
  }

  // ---- 名单 + 技能卡 + 画像 ----
  const students = makeStudents(spec, spec.code);
  const userIdByNo = new Map<string, number>();
  const inactiveSet = new Set(
    students.slice(students.length - spec.inactiveStudents).map((s) => s.studentNo)
  );
  for (const s of students) {
    const r = await addEnrollment(course.id, {
      email: `s${s.studentNo}${DOMAIN}`,
      name: s.name,
      studentNo: s.studentNo,
      role: 'member',
      classId: classIdByKey.get(s.classKey)!
    });
    if (inactiveSet.has(s.studentNo)) {
      // 未激活：保持 invited、不设口令（名单页「未激活」提示与「设置口令」演示用）
      continue;
    }
    await db
      .update(users)
      .set({ passwordHash, status: 'active' })
      .where(eq(users.id, r.userId));
    await upsertSkillCard(course.id, r.userId, { skills: s.skills });
    userIdByNo.set(s.studentNo, r.userId);
  }
  for (const [key, cid] of classIdByKey) {
    const n = students.filter((s) => s.classKey === key).length;
    await db.update(classes).set({ memberCount: n }).where(eq(classes.id, cid));
  }
  // 画像（技能卡合成）
  for (const s of students) {
    const uid = userIdByNo.get(s.studentNo);
    if (!uid) continue;
    await db
      .insert(memberProfiles)
      .values({
        courseId: course.id,
        userId: uid,
        capCoding: s.skills['编程'],
        capWriting: s.skills['写作'],
        capDesign: s.skills['设计'],
        capSpeech: s.skills['表达'],
        capData: s.skills['数据分析'],
        capResearch: s.skills['调研'],
        capLeadership: s.skills['领导力'],
        onTimeRate: (0.55 + (hashNum(s.studentNo, 11) % 40) / 100).toFixed(3),
        avgDelayDays: String(hashNum(s.studentNo, 12) % 3),
        reworkRate: ((hashNum(s.studentNo, 13) % 25) / 100).toFixed(3),
        helpCount: hashNum(s.studentNo, 14) % 6,
        leadCount: hashNum(s.studentNo, 15) % 3,
        memberCount: 3 + (hashNum(s.studentNo, 16) % 4),
        isFirstTimer: false,
        source: 'skill_card',
        confidence: '0.8'
      })
      .onConflictDoNothing();
  }
  console.log(`名单 ${students.length} 人（未激活 ${inactiveSet.size}）`);

  // ---- 社交边（同班弱连接）----
  for (let ci = 0; ci < spec.classesPerCourse; ci++) {
    const key = `24-${ci + 1}`;
    const list = students.filter((s) => s.classKey === key && userIdByNo.has(s.studentNo));
    for (let i = 0; i < list.length; i++) {
      const a = userIdByNo.get(list[i].studentNo)!;
      for (let j = i + 1; j < Math.min(i + 3, list.length); j++) {
        const b = userIdByNo.get(list[j].studentNo)!;
        await db
          .insert(socialEdges)
          .values({
            courseId: course.id,
            userA: Math.min(a, b),
            userB: Math.max(a, b),
            edgeType: 'same_class',
            weight: '0.35',
            lastAt: new Date()
          })
          .onConflictDoNothing();
      }
    }
  }

  // ---- 分组：每班蛇形，班内不混班 ----
  const [run] = await db
    .insert(groupingRuns)
    .values({
      courseId: course.id,
      triggeredBy: teacherId,
      mode: 'manual',
      params: { studentCount: students.length, strategy: 'snake_seed' },
      status: 'ok',
      solverStatus: 'manual',
      durationMs: 120,
      solutionsFound: 3
    })
    .returning();

  const bucketsByClass: { key: string; buckets: Student[][] }[] = [];
  for (let ci = 0; ci < spec.classesPerCourse; ci++) {
    const key = `24-${ci + 1}`;
    const list = students.filter((s) => s.classKey === key && userIdByNo.has(s.studentNo));
    bucketsByClass.push({ key, buckets: snakeGroups(list, spec.groupsPerClass) });
  }

  // 三方案快照：A=蛇形；B=相邻组尾部互换；C=组间轮转（工作台对比表/切换可用）
  const snapA: number[][] = bucketsByClass.flatMap((b) =>
    b.buckets.map((bucket) => bucket.map((s) => userIdByNo.get(s.studentNo)!))
  );
  const snapB = snapA.map((g) => [...g]);
  for (let i = 0; i + 1 < snapB.length; i += 2) {
    if (snapB[i].length && snapB[i + 1].length) {
      const a = snapB[i].pop()!;
      const b = snapB[i + 1].pop()!;
      snapB[i].push(b);
      snapB[i + 1].push(a);
    }
  }
  const snapC = snapA.map((g) => [...g]);
  for (let i = 0; i < snapC.length; i++) {
    if (snapC[i].length > 1) {
      const m = snapC[i].shift()!;
      snapC[(i + 1) % snapC.length].push(m);
    }
  }
  const planSeeds = [
    { label: '方案A · 能力互补优先（推荐）', strategy: 'skill_first', total: '86.4', s: '88.2', w: '79.1', b: '90.3', h: '84.0', snap: snapA },
    { label: '方案B · 弱连接优先', strategy: 'weaktie_first', total: '84.1', s: '82.0', w: '88.5', b: '84.2', h: '81.6', snap: snapB },
    { label: '方案C · 公平优先', strategy: 'fairness_first', total: '85.2', s: '83.5', w: '78.0', b: '92.1', h: '83.4', snap: snapC }
  ];
  const planIds: number[] = [];
  for (const p of planSeeds) {
    const [pl] = await db
      .insert(groupingPlans)
      .values({
        runId: run.id,
        label: p.label,
        strategy: p.strategy,
        totalScore: p.total,
        scoreSkillCover: p.s,
        scoreWeakTie: p.w,
        scoreBalance: p.b,
        scoreHistoryAvoid: p.h,
        explanation: '按综合排名蛇形混编（种子数据）。',
        groups: p.snap,
        originalGroups: p.snap,
        weights: {},
        isSelected: p.strategy === 'skill_first',
        selectedAt: p.strategy === 'skill_first' ? new Date() : null,
        selectedBy: p.strategy === 'skill_first' ? teacherId : null
      })
      .returning();
    planIds.push(pl.id);
  }
  const selectedPlanId = planIds[0];

  // ---- 落库小组 ----
  const groupMeta: GroupMeta[] = [];
  const rowByUserId = new Map(students.map((s) => [userIdByNo.get(s.studentNo)!, s]));
  let gIndex = 0;
  for (const { key, buckets } of bucketsByClass) {
    for (const bucket of buckets) {
      const wave = waveFor(gIndex, groupsTotal);
      const [group] = await db
        .insert(groups)
        .values({
          courseId: course.id,
          classId: classIdByKey.get(key)!,
          planId: selectedPlanId,
          name: `${key}-${String((gIndex % spec.groupsPerClass) + 1).padStart(2, '0')}`,
          status: 'active',
          formedAt: new Date(now - 28 * 86400000),
          milestoneProgress: wave === 'smooth' ? '0.75' : wave === 'congested' ? '0.52' : wave === 'starting' ? '0.10' : '0.38'
        })
        .returning();
      const members = bucket
        .map((s) => ({ userId: userIdByNo.get(s.studentNo)!, student: s }))
        .filter((m) => Boolean(m.userId));
      const captain = members.reduce((a, b) => (a.student.rank <= b.student.rank ? a : b));
      await db.update(groups).set({ captainId: captain.userId }).where(eq(groups.id, group.id));
      await db.insert(groupMembers).values(
        members.map((m) => ({
          groupId: group.id,
          userId: m.userId,
          duty: m.userId === captain.userId ? 'lead' : 'contributor',
          joinedAt: new Date(now - 28 * 86400000)
        }))
      );
      await db
        .update(courseMembershipsTable(course.id))
        .set({ role: 'captain' })
        .where(eq(courseMembershipsTable(course.id).userId, captain.userId));
      groupMeta.push({ groupId: group.id, classKey: key, wave, members, captainId: captain.userId, index: gIndex });
      gIndex++;
    }
  }
  console.log(`落库小组 ${groupMeta.length} 个`);

  // 教师总览点名用：最后 N 个组不建任务计划
  const unplannedGroupIds = groupMeta.slice(groupMeta.length - spec.unplannedGroups).map((g) => g.groupId);
  // 「任务计划有但没发契约」的组
  const noContractIdx = new Set(
    groupMeta.slice(Math.max(0, groupMeta.length - spec.unplannedGroups - spec.noContractGroups), groupMeta.length - spec.unplannedGroups || undefined).map((g) => g.index)
  );

  // ---- 每组：任务 DAG + 契约 + 状态事件 + 交付物 ----
  const CRIT = criticalCodes(spec.taskTemplate);
  for (const g of groupMeta) {
    if (unplannedGroupIds.includes(g.groupId)) continue; // 留白组：没有任务计划

    const [plan] = await db
      .insert(taskPlans)
      .values({
        groupId: g.groupId,
        assignmentTitle: spec.assignmentTitle,
        assignmentText: spec.assignment,
        llmModel: `template-${spec.code.toLowerCase()}-v1`,
        promptTokens: 0,
        completionTokens: 0,
        validated: true,
        validateProblems: []
      })
      .returning();

    const idByCode = new Map<string, number>();
    const memberIds = g.members.map((m) => m.userId);
    const statusPlan: Record<string, string> = {};
    spec.taskTemplate.forEach((t, i) => {
      const n = spec.taskTemplate.length;
      if (g.wave === 'smooth') {
        statusPlan[t.code] = i < n - 3 ? 'done' : i < n - 2 ? 'doing' : i < n - 1 ? 'reviewing' : 'todo';
      } else if (g.wave === 'congested') {
        statusPlan[t.code] = i < n - 5 ? 'done' : t.code === spec.taskTemplate[n - 3].code ? 'blocked' : i < n - 2 ? 'doing' : 'todo';
      } else if (g.wave === 'crisis') {
        statusPlan[t.code] = i < n - 6 ? 'done' : t.code === spec.taskTemplate[n - 4].code ? 'blocked' : i < n - 3 ? 'doing' : 'todo';
      } else {
        // starting：刚开局，大量 todo 少量 doing
        statusPlan[t.code] = i < 2 ? 'doing' : 'todo';
      }
    });

    for (const [i, t] of spec.taskTemplate.entries()) {
      const status = statusPlan[t.code] ?? 'todo';
      const due = new Date(now - (14 - i * 1.5) * 86400000);
      const [task] = await db
        .insert(tasks)
        .values({
          planId: plan.id,
          groupId: g.groupId,
          code: t.code,
          title: t.title,
          description: `${t.title}（${spec.name}大作业）`,
          milestone: t.milestone,
          orderIndex: i,
          estHours: String(t.estHours),
          status,
          deliverableType: t.deliverable.includes('PPT') ? 'slide' : t.deliverable.includes('代码') || t.deliverable.includes('脚本') ? 'code' : 'document',
          priority: t.code === spec.taskTemplate[spec.taskTemplate.length - 3]?.code ? 'high' : 'normal',
          dueAt: due,
          startedAt: status === 'todo' ? null : new Date(now - (21 - i) * 86400000),
          completedAt: status === 'done' ? new Date(now - (10 - i) * 86400000) : null,
          blockedReason: status === 'blocked' ? '等待上游数据/口径对齐' : null,
          onCriticalPath: CRIT.has(t.code),
          createdBy: g.captainId
        })
        .returning();
      idByCode.set(t.code, task.id);

      const lead = memberIds[i % memberIds.length];
      const helper = memberIds[(i + 1) % memberIds.length];
      await db.insert(taskAssignments).values([
        { taskId: task.id, userId: lead, raci: 'lead', assignedBy: g.captainId, assignedAt: new Date(now - 25 * 86400000) },
        { taskId: task.id, userId: helper, raci: i % 3 === 0 ? 'reviewer' : 'contributor', assignedBy: g.captainId, assignedAt: new Date(now - 25 * 86400000) }
      ]);

      const events: { from: string | null; to: string; note?: string }[] = [];
      if (status !== 'todo') {
        events.push({ from: 'todo', to: 'doing', note: '开始执行' });
        if (status === 'done') {
          events.push({ from: 'doing', to: 'reviewing', note: '提交审阅' });
          events.push({ from: 'reviewing', to: 'done', note: '审阅通过' });
        } else if (status === 'reviewing') {
          events.push({ from: 'doing', to: 'reviewing', note: '提交审阅' });
        } else if (status === 'blocked') {
          events.push({ from: 'doing', to: 'blocked', note: '等待上游任务/口径统一' });
        }
      }
      for (const [ei, ev] of events.entries()) {
        await db.insert(taskStatusEvents).values({
          taskId: task.id,
          fromStatus: ev.from,
          toStatus: ev.to,
          actorId: memberIds[(i + ei) % memberIds.length],
          note: ev.note ?? null,
          createdAt: new Date(now - (24 - i * 1.2 - ei * 0.3) * 86400000)
        });
      }
    }

    for (const t of spec.taskTemplate) {
      const tid = idByCode.get(t.code)!;
      for (const d of t.deps) {
        await db.insert(taskDeps).values({ taskId: tid, dependsOnId: idByCode.get(d)! });
      }
    }

    // 契约（部分组跳过）
    if (!noContractIdx.has(g.index)) {
      const { contracts, contractGlossary, contractAcceptances } = await import('../lib/db/schema');
      const [contract] = await db
        .insert(contracts)
        .values({
          groupId: g.groupId,
          version: 1,
          generatedBy: 'g1',
          formatSpec: `报告 + 代码仓库 README；度量单位须按术语表标注（${spec.glossary.map((g2) => `${g2.term}=${g2.unit}`).join('，')}）`,
          publishedAt: new Date(now - 26 * 86400000),
          publishedBy: g.captainId
        })
        .returning();
      for (const gl of spec.glossary) {
        await db.insert(contractGlossary).values({
          contractId: contract.id,
          term: gl.term,
          definition: gl.definition,
          unit: gl.unit
        });
      }
      for (const m of g.members.slice(0, Math.max(2, g.members.length - 1))) {
        await db
          .insert(contractAcceptances)
          .values({
            contractId: contract.id,
            userId: m.userId,
            acceptedAt: new Date(now - 25 * 86400000),
            device: 'web'
          })
          .onConflictDoNothing();
      }
    }

    // 交付物：3 名成员分段撰写（starting 组也写一版，内容更短）
    if (g.wave !== 'starting') {
      const artifact = await createArtifact(g.groupId, g.captainId, {
        title: spec.reportTitle,
        isFinalDeliverable: true
      });
      const m0 = g.members[0].userId;
      const m1 = g.members[1 % g.members.length].userId;
      const m2 = g.members[2 % g.members.length].userId;
      const firstCode = spec.taskTemplate[0].code;
      const midCode = spec.taskTemplate[Math.floor(spec.taskTemplate.length / 2)].code;
      await saveVersion(artifact.id, m0, [
        { seq: 0, kind: 'heading', content: '一、数据与方法', sourceTaskId: idByCode.get(firstCode)! },
        { seq: 1, kind: 'paragraph', content: para('数据与方法', 300, spec.name), sourceTaskId: idByCode.get(spec.taskTemplate[1].code)! }
      ]);
      await saveVersion(artifact.id, m1, [
        { seq: 0, kind: 'heading', content: '一、数据与方法', sourceTaskId: idByCode.get(firstCode)! },
        { seq: 1, kind: 'paragraph', content: para('数据与方法', 300, spec.name), sourceTaskId: idByCode.get(spec.taskTemplate[1].code)! },
        { seq: 2, kind: 'heading', content: '二、实验结果', sourceTaskId: idByCode.get(midCode)! },
        { seq: 3, kind: 'paragraph', content: para('实验结果与对比', 340, spec.name), sourceTaskId: idByCode.get(midCode)! }
      ]);
      await saveVersion(artifact.id, m2, [
        { seq: 0, kind: 'heading', content: '一、数据与方法', sourceTaskId: idByCode.get(firstCode)! },
        { seq: 1, kind: 'paragraph', content: para('数据与方法', 300, spec.name), sourceTaskId: idByCode.get(spec.taskTemplate[1].code)! },
        { seq: 2, kind: 'heading', content: '二、实验结果', sourceTaskId: idByCode.get(midCode)! },
        { seq: 3, kind: 'paragraph', content: para('实验结果与对比', 340, spec.name), sourceTaskId: idByCode.get(midCode)! },
        { seq: 4, kind: 'paragraph', content: para('讨论与结论', 260, spec.name), sourceTaskId: idByCode.get(spec.taskTemplate[spec.taskTemplate.length - 2].code)! }
      ]);
    }

    // 内容冲突（契约口径）+ 归因：非 starting 组
    if (g.wave !== 'starting') {
      await detectConflicts(g.groupId, 'auto');
      const term = spec.glossary[0];
      const [contentConflict] = await db
        .insert(conflicts)
        .values({
          groupId: g.groupId,
          taskId: idByCode.get(spec.taskTemplate[Math.floor(spec.taskTemplate.length / 2)].code)!,
          type: 'content',
          severity: g.wave === 'smooth' ? 'low' : 'medium',
          status: 'open',
          detectedBy: 'rule',
          title: `报告中 ${term.term} 口径表述不一致`,
          summary: `段落间对 ${term.term}（${term.unit}）的统计范围表述不一致。契约要求按术语表标注。`
        })
        .returning();
      await db.insert(conflictAttributions).values({
        conflictId: contentConflict.id,
        kind: '口径不一致',
        severity: 'medium',
        reason: `双方原文对 ${term.term} 统计范围描述不同，与契约术语表冲突。`,
        suggestion: `统一为分区域报告 ${term.term}，并在表注写明统计范围。`,
        mergedText: `${term.term} 按统一口径复核后的数值。`,
        llmModel: 'rule:template'
      });
      if (g.index % 3 === 0) {
        await db
          .update(conflicts)
          .set({ status: 'resolved', resolvedAt: new Date(now - 2 * 86400000) })
          .where(eq(conflicts.id, contentConflict.id));
        await db.insert(conflictResolutions).values({
          conflictId: contentConflict.id,
          action: 'realign',
          note: `按契约统一 ${term.term} 口径并改写两段`,
          actorId: g.captainId,
          resolvedAt: new Date(now - 2 * 86400000)
        });
      }
    }

    // 重规划：拥堵/危机组（带 triggerTaskId，H3 触发对象显示）
    if (g.wave === 'congested' || g.wave === 'crisis') {
      const { triggerReplan } = await import('../lib/services/replan');
      const triggerCode = spec.taskTemplate[Math.floor(spec.taskTemplate.length / 2) + 1].code;
      try {
        const replan = await triggerReplan(g.groupId, g.wave === 'crisis' ? 'critical_delay' : 'member_idle', {
          triggerTaskId: idByCode.get(triggerCode)!,
          delayDays: g.wave === 'crisis' ? 4 : 2,
          actorId: teacherId
        });
        if (!('triggered' in replan) || !replan.triggered) {
          await triggerReplan(g.groupId, 'manual', {
            triggerTaskId: idByCode.get(triggerCode)!,
            delayDays: g.wave === 'crisis' ? 4 : 2,
            actorId: teacherId
          });
        }
      } catch (err) {
        console.warn(`  重规划失败 g${g.groupId}:`, err instanceof Error ? err.message : err);
      }
    }

    // 健康度（algo；失败占位）
    try {
      await computeGroupHealth(g.groupId);
    } catch {
      await db.insert(groupHealthSnapshots).values({
        groupId: g.groupId,
        snapshotAt: new Date(now - 86400000),
        blockedScore: g.wave === 'smooth' ? '92' : g.wave === 'congested' ? '55' : g.wave === 'starting' ? '88' : '32',
        idleScore: g.wave === 'smooth' ? '88' : g.wave === 'congested' ? '62' : g.wave === 'starting' ? '90' : '40',
        overloadScore: g.wave === 'smooth' ? '85' : g.wave === 'congested' ? '70' : g.wave === 'starting' ? '82' : '48',
        onTrackRatio: g.wave === 'smooth' ? '0.85' : g.wave === 'congested' ? '0.55' : g.wave === 'starting' ? '0.80' : '0.35',
        criticalDelayDays: g.wave === 'smooth' ? '0' : g.wave === 'congested' ? '2' : g.wave === 'starting' ? '0' : '5',
        openConflicts: g.wave === 'smooth' ? 1 : 2,
        unassignedTasks: 0,
        diagnosis: g.wave === 'smooth' ? ['整体顺利'] : g.wave === 'starting' ? ['开局阶段'] : ['关键路径存在延误']
      });
    }

    // 贡献账本（algo；失败跳过）
    try {
      await computeGroupContributions(g.groupId);
    } catch (err) {
      console.warn(`  贡献计算失败 g${g.groupId}:`, err instanceof Error ? err.message : err);
    }

    // 通知（一部分已读一部分未读）
    await db.insert(notifications).values({
      userId: g.captainId,
      type: 'task_assigned',
      title: '任务计划已生成',
      body: `${spec.assignmentTitle} · 请查看分工与关键路径`,
      link: `/dashboard/courses/${course.id}/tasks`,
      groupId: g.groupId,
      priority: 'normal',
      readAt: g.index % 2 === 0 ? new Date(now - 86400000) : null
    });
    if (g.wave === 'crisis') {
      for (const m of g.members) {
        await db.insert(notifications).values({
          userId: m.userId,
          type: 'alert',
          title: '小组健康度下降',
          body: '关键路径任务延误，请查看预警与重规划方案',
          link: `/dashboard/courses/${course.id}/alerts`,
          groupId: g.groupId,
          priority: 'urgent',
          readAt: m.userId === g.captainId ? new Date(now - 3600000) : null
        });
      }
    }
  }

  // ---- 互评一轮（已发布） ----
  const round = await createRound(course.id, teacherId, {
    name: '期中同伴互评',
    openAt: new Date(now - 7 * 86400000).toISOString(),
    closeAt: new Date(now - 1 * 86400000).toISOString(),
    isAnonymous: true
  });
  await openRound(round.id);
  for (const g of groupMeta) {
    if (unplannedGroupIds.includes(g.groupId)) continue;
    for (const reviewer of g.members) {
      for (const reviewee of g.members) {
        if (reviewee.userId === reviewer.userId) continue;
        const skipRate = g.wave === 'smooth' ? 8 : g.wave === 'congested' ? 12 : g.wave === 'starting' ? 30 : 18;
        if (hashNum(`${reviewer.userId}-${reviewee.userId}`, 21) % 100 < skipRate) continue;
        const base = g.wave === 'crisis' ? 3 : 4;
        const score = (salt: number) =>
          Math.max(1, Math.min(5, base + ((hashNum(`${reviewer.userId}${reviewee.userId}`, salt) % 3) - 1)));
        const scores: Record<string, number> = {
          贡献: score(22),
          沟通: score(23),
          负责: score(24),
          质量: score(25),
          技能: score(26)
        };
        if (hashNum(`${reviewer.userId}x`, 27) % 40 === 0) scores['贡献'] = 1;
        await submitReview(round.id, reviewer.userId, {
          revieweeId: reviewee.userId,
          scores,
          comment: '按契约口径完成了所负责部分，沟通顺畅。'
        });
      }
    }
  }
  await closeRound(round.id);
  await publishRound(round.id);
  try {
    await detectAnomalies(round.id);
  } catch {
    /* 种子容错 */
  }

  // ---- 终审样例：普通 8 条 + 一条偏离 >20pp（H3 评语必填的数据形态） ----
  const snaps = await db
    .select()
    .from(contributionSnapshots)
    .where(
      inArray(
        contributionSnapshots.groupId,
        groupMeta.filter((g) => !unplannedGroupIds.includes(g.groupId)).map((g) => g.groupId)
      )
    )
    .limit(40);
  for (const [i, s] of snaps.slice(0, 8).entries()) {
    await reviewSnapshot(s.id, teacherId, {
      adjustedLow: Number(s.lowPct) - 0.5,
      adjustedHigh: Number(s.highPct) + 0.5,
      finalNote: '证据链完整，按区间上限给定。'
    });
    void i;
  }
  // 偏离样例：把上限拉到系统建议 +25pp 以上，带评语（服务端不校验种子路径，但数据形态要真实）
  const devSnap = snaps[8] ?? snaps[0];
  if (devSnap) {
    await reviewSnapshot(devSnap.id, teacherId, {
      adjustedLow: Number(devSnap.lowPct),
      adjustedHigh: Math.min(100, Number(devSnap.highPct) + 25),
      finalNote: '多次缺勤且互评显著偏低，按考勤与同伴证据下调上限。'
    });
  }

  // ---- 申诉闭环：一条已处理 + 一条待处理（H1 教师处理栏非空） ----
  const appealSource = snaps[9] ?? snaps[1];
  const pendingSource = snaps[10] ?? snaps[2];
  if (appealSource) {
    const appeal = await submitAppeal(appealSource.id, appealSource.userId, {
      reason: '协作段落被计入不足，附修订记录佐证。',
      evidenceText: '第 3 次保存版本新增了两段主体内容。'
    });
    await handleAppeal(appeal.id, teacherId, {
      status: 'accepted',
      resultNote: '核实修订记录属实，区间已上调。'
    });
  }
  if (pendingSource && pendingSource.id !== appealSource?.id) {
    await submitAppeal(pendingSource.id, pendingSource.userId, {
      reason: '互评中有一条打分异常偏低，请求复核。'
    });
  }

  // ---- 审计 ----
  await db.insert(auditLogs).values([
    {
      actorId: teacherId,
      actorRole: 'teacher',
      action: 'grouping_select',
      targetType: 'grouping_plan',
      targetId: selectedPlanId,
      after: { note: '选定方案 A（种子）' }
    },
    {
      actorId: teacherId,
      actorRole: 'teacher',
      action: 'peer_round_publish',
      targetType: 'peer_review_round',
      targetId: round.id,
      after: { name: '期中同伴互评' }
    }
  ]);
  await db.insert(aiCallLogs).values(
    Array.from({ length: 8 }, (_, i) => ({
      endpoint: i % 2 === 0 ? 'decompose' : 'conflict',
      model: 'deepseek-chat',
      promptTokens: 800 + i * 30,
      completionTokens: 400 + i * 10,
      latencyMs: 2500 + i * 100,
      status: 'ok',
      courseId: course.id,
      callerId: teacherId
    }))
  );

  return {
    courseId: course.id,
    groupMeta,
    students: students
      .filter((s) => userIdByNo.has(s.studentNo))
      .map((s) => ({ userId: userIdByNo.get(s.studentNo)!, student: s })),
    unplannedGroupIds
  };
}

/** courseMemberships 表引用（避免 lib 顶部命名冲突，局部引入）。 */
function courseMembershipsTable(_courseId: number) {
  // 直接返回表对象；条件由调用处的 where 表达
  return require('../lib/db/schema').courseMemberships as typeof import('../lib/db/schema').courseMemberships;
}

async function main() {
  const wanted = process.argv.slice(2).filter((a) => /^[A-Z0-9]{4,8}$/.test(a));
  const specs = wanted.length ? COURSES.filter((c) => wanted.includes(c.code)) : COURSES;
  if (specs.length === 0) {
    console.error(`未匹配到课程。可用：${COURSES.map((c) => c.code).join(' / ')}`);
    process.exit(1);
  }

  await cleanup(specs.map((s) => s.code));
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  // 教师四课共用；仅当教师不存在时创建（DIGI201 单课模式时也复用）
  const existing = await db.select().from(users).where(eq(users.email, `teacher${DOMAIN}`)).limit(1);
  let teacherId: number;
  if (existing.length > 0) {
    teacherId = existing[0].id;
    await db.update(users).set({ passwordHash, name: '王教授', studentNo: '20210001', status: 'active' }).where(eq(users.id, teacherId));
  } else {
    const [teacher] = await db
      .insert(users)
      .values({
        email: `teacher${DOMAIN}`,
        name: '王教授',
        passwordHash,
        role: 'member',
        studentNo: '20210001',
        status: 'active'
      })
      .returning();
    teacherId = teacher.id;
  }

  const results: Awaited<ReturnType<typeof seedCourse>>[] = [];
  for (const spec of specs) {
    console.log(`\n===== ${spec.name}（${spec.code}）=====`);
    results.push(await seedCourse(spec, teacherId, passwordHash));
  }

  // 演示别名：全部课程里第一个 captain/member 换成短邮箱（只在全量模式下）
  if (specs.length === COURSES.length) {
    const first = results[0];
    const demoCaptain = first.groupMeta.find((g) => !first.unplannedGroupIds.includes(g.groupId)) ?? first.groupMeta[0];
    if (demoCaptain) {
      await db.update(users).set({ email: `captain${DOMAIN}` }).where(eq(users.id, demoCaptain.captainId));
    }
    const memberGroup = first.groupMeta.find(
      (g) => !first.unplannedGroupIds.includes(g.groupId) && g.groupId !== demoCaptain?.groupId
    );
    if (memberGroup) {
      const m = memberGroup.members.find((x) => x.userId !== memberGroup.captainId);
      if (m) await db.update(users).set({ email: `member${DOMAIN}` }).where(eq(users.id, m.userId));
    }
  }

  console.log('\n===== 完成 =====');
  for (const [i, spec] of specs.entries()) {
    const r = results[i];
    console.log(
      `${spec.name}（${spec.code}）：${r.students.length} 名学生 · ${r.groupMeta.length} 组 · 未建计划 ${r.unplannedGroupIds.length} 组 · 未激活 ${spec.inactiveStudents} 人`
    );
  }
  console.log(`\n登录：teacher${DOMAIN} / captain${DOMAIN} / member${DOMAIN} · 密码 ${DEMO_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error('seed 失败：', err);
    process.exit(1);
  })
  .finally(() => process.exit(0));
