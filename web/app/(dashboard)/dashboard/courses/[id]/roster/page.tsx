'use client';

import { TeacherGate } from '@/components/course-role-gate';
import useSWR from 'swr';
import { use, useEffect, useMemo, useState } from 'react';
import { KeyRound, School, Search, UserCog, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { ClassShell, GroupPanelInClass } from '@/components/class-shell';
import { Callout, PageShell, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import { ConfirmDialog } from '@/components/confirm-dialog';
// 主表与未分班列表共用同一套分页原语
import { Pager, usePagination } from '@/components/ui/pager';
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import { canToggleCaptain, isStudentRole } from '@/lib/roster-policy';
import { SetPasswordDialog } from './set-password-dialog';
import { AddMemberDialog } from './add-member-dialog';
import { ImportDialog } from './import-dialog';

type Enrollment = {
  id: number;
  role: string;
  status: string;
  classId: number | null;
  className: string | null;
  user: {
    id: number;
    name: string | null;
    email: string;
    studentNo: string | null;
    /** 从未登录过：导入名单建的占位账号，还没拿到口令 */
    lastLoginAt?: string | null;
  };
};

const ROLE_LABEL: Record<string, string> = {
  teacher: '教师',
  assistant: '助教',
  captain: '队长',
  member: '队员'
};

/**
 * 名单管理（规格书 P-05）：可编辑表格 + CSV 导入（逐行校验报告）+ 技能卡填写进度。
 * 单个添加、标退课 / 恢复、批量设队长与分班（优化方案 H1）。
 */
function RosterBody({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  const [showDropped, setShowDropped] = useState(false);
  const { data: enrollData, error, isLoading, mutate } = useSWR<{ enrollments: Enrollment[] }>(
    // 默认只列在册成员；打开「显示已退课成员」时连同已退课的一起取，才能把他们恢复回来
    `/api/courses/${id}/enrollments${showDropped ? '?status=all' : ''}`,
    swrFetcher
  );
  const { data: cardData } = useSWR<{
    filled: number;
    total: number;
    students?: { userId: number; submitted: boolean }[];
  }>(`/api/courses/${id}/skill-cards`, swrFetcher);
  const {
    data: classData,
    error: classError,
    mutate: mutateClasses
  } = useSWR<{
    classes: { id: number; name: string; memberCount: number; groupCount: number }[];
  }>(`/api/courses/${id}/classes`, swrFetcher);

  const enrollments = enrollData?.enrollments ?? [];
  const classes = classData?.classes ?? [];
  // 技能卡填写状态按人查（接口本来就按人返回，此前页面只用了汇总数）
  const skillSubmitted = new Map((cardData?.students ?? []).map((s) => [s.userId, s.submitted]));
  // 当前用户：教师/助教自己那一行不能显示「设为队长」「设置口令」（服务端都会拒）
  const { data: me } = useSWR<{ id: number } | null>('/api/user', swrFetcher);
  const myUserId = me?.id ?? null;
  // 还没拿到登录口令的学生：教师一眼能看出激活还差谁
  const notActivated = enrollments.filter(
    (e) => isStudentRole(e.role) && e.user.lastLoginAt === null && e.status !== 'dropped'
  ).length;

  // 班级筛选与课程页同一套；支持 ?classId= 直达（从班级卡片「名单管理」跳入）
  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [classFilter, setClassFilter] = useState('all');
  const [editing, setEditing] = useState<Enrollment | null>(null);
  const [passwordFor, setPasswordFor] = useState<Enrollment | null>(null);
  /** 勾选的成员（enrollment.id）：批量操作的作用范围 */
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [bulkClass, setBulkClass] = useState('none');
  const [bulkBusy, setBulkBusy] = useState(false);
  // 写操作的结果在页面内渲染，不用 window.alert（审计 #56）
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  /** 等待确认的「标退课」目标 */
  const [dropTargets, setDropTargets] = useState<Enrollment[] | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('classId');
    if (q) setClassFilter(q);
  }, []);

  /** 这一行能不能被勾选：只有学生、且不是操作者自己（服务端对这两类的修改都会拒） */
  function selectable(e: Enrollment) {
    return canToggleCaptain(e.role, e.user.id === myUserId) && e.status !== 'dropped';
  }

  function toggleSelected(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /**
   * 逐个修改成员。服务端没有批量接口，规则（不能改自己、助教不能改教师）在每个请求上各自生效；
   * 串行发、单个失败只计数不中断，最后如实汇报几个人没成功、为什么。
   */
  async function patchMembers(targets: Enrollment[], patch: Record<string, unknown>, doneText: string) {
    if (bulkBusy || targets.length === 0) return;
    setBulkBusy(true);
    setActionError('');
    setActionNotice('');
    const failed: string[] = [];
    for (const e of targets) {
      try {
        await apiSend(`/api/enrollments/${e.id}`, { method: 'PATCH', body: patch });
      } catch (err) {
        failed.push(`${e.user.name ?? e.user.email}：${describeApiError(err)}`);
      }
    }
    setBulkBusy(false);
    setSelected(new Set());
    await mutate();
    await mutateClasses();
    if (failed.length === 0) {
      setActionNotice(`已${doneText} ${targets.length} 人`);
    } else {
      const succeeded = targets.length - failed.length;
      setActionError(
        `${doneText}：${succeeded} 人成功，${failed.length} 人没有成功——${failed.slice(0, 3).join('；')}${
          failed.length > 3 ? '…' : ''
        }`
      );
    }
  }

  /** 队长指派（P-05 理想链路）：教师点一下，该学生本号登录即有队长权限。 */
  async function toggleCaptain(e: Enrollment, role: 'captain' | 'member') {
    await patchMembers([e], { role }, role === 'captain' ? '设为队长' : '取消队长');
  }

  async function applyBulkClass() {
    if (bulkClass === 'none') return;
    const name = classes.find((c) => String(c.id) === bulkClass)?.name ?? '';
    await patchMembers(
      enrollments.filter((e) => selected.has(e.id)),
      { classId: Number(bulkClass) },
      `分到「${name}」`
    );
    setBulkClass('none');
  }

  const filtered = useMemo(() => {
    return enrollments.filter((e) => {
      if (roleFilter !== 'all' && e.role !== roleFilter) return false;
      if (classFilter !== 'all' && String(e.classId ?? '') !== classFilter) return false;
      if (keyword) {
        const k = keyword.toLowerCase();
        return (
          (e.user.name ?? '').toLowerCase().includes(k) ||
          e.user.email.toLowerCase().includes(k) ||
          (e.user.studentNo ?? '').toLowerCase().includes(k)
        );
      }
      return true;
    });
  }, [enrollments, roleFilter, classFilter, keyword]);

  // 长名单分页（119 人规模一页放不下）
  const PAGE_SIZE = 20;
  const rosterPager = usePagination(filtered, PAGE_SIZE);
  const paged = rosterPager.pageItems;
  /** 勾选里真正能操作的成员（筛选或切页后勾选可能落在看不见的行上） */
  const selectedRows = enrollments.filter((e) => selected.has(e.id) && selectable(e));
  const pageSelectable = paged.filter((e) => selectable(e));

  // 筛选变化回到第一页
  useEffect(() => {
    rosterPager.setPage(1);
  }, [roleFilter, classFilter, keyword, rosterPager.setPage]);

  const crumbs = [
    { label: '课程工作台', href: '/dashboard' },
    { label: '课程', href: `/dashboard/courses/${id}` },
    { label: '名单与班级' }
  ];

  if (isLoading) {
    return (
      <PageShell
        title="名单与班级"
        breadcrumbs={crumbs}
        description="正在读取名单…"
        width="wide"
      >
        <div className="space-y-4">
          <Skeleton className="h-40" />
          <Skeleton className="h-72" />
        </div>
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell title="名单与班级" breadcrumbs={crumbs} width="wide">
        <QueryError error={error} onRetry={() => void mutate()} title="名单加载失败" />
      </PageShell>
    );
  }

  return (
    <PageShell
      title="名单与班级"
      breadcrumbs={crumbs}
      description={
        cardData && typeof cardData.filled === 'number' && typeof cardData.total === 'number'
          ? `技能卡已填 ${cardData.filled} / ${cardData.total}。学生用本人账号登录后即获得这里设置的角色权限。`
          : '导入名单、分班、指定队长；学生用本人账号登录后即获得这里设置的角色权限。'
      }
      width="wide"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
                          style={{ padding: '4px' }}
              checked={showDropped}
              onChange={(e) => {
                setShowDropped(e.target.checked);
                setSelected(new Set());
              }}
            />
            显示已退课成员
          </label>
          <ImportDialog
            courseId={id}
            existing={enrollments.map((e) => ({
              email: e.user.email,
              studentNo: e.user.studentNo,
              name: e.user.name,
              className: e.className
            }))}
            onDone={() => {
              mutate();
              mutateClasses();
            }}
          />
        </div>
      }
    >
      <div className="space-y-4">
        {/* 班级读失败时不能落到 ClassPanel 的「还没有班级」空态：那是把无权限/故障说成没数据 */}
        {classError ? (
          <QueryError
            error={classError}
            onRetry={() => void mutateClasses()}
            title="班级列表加载失败"
          />
        ) : (
          /* 班级设计：与名单管理同一套 classId，班级在此维护 */
          <ClassPanel
            courseId={id}
            classes={classes}
            onChanged={() => {
              mutateClasses();
              mutate();
            }}
          />
        )}

        {/* 激活还差谁：导入名单建的账号没有可用口令，不说的话教师会以为导入完学生就能登录 */}
        {notActivated > 0 && (
          <Callout tone="warn" title={`还有 ${notActivated} 名学生没有登录过`}>
            导入名单时创建的账号没有可用口令。在下方名单里点「设置口令」，把口令告诉对应的
            {notActivated === 1 ? '学生' : '学生们'}，{notActivated === 1 ? 'TA' : '他们'}才能登录。
          </Callout>
        )}

        <Panel
          title={`在册成员（${filtered.length} / ${enrollments.length}）`}
          hint="搜索、角色、班级三项即时筛选；每行可改角色或分班"
        >
          <div className="mb-4 flex flex-wrap items-end gap-3 border-b pb-4">
            <div className="min-w-48 flex-1">
              <Label className="mb-1 block" htmlFor="roster-search">搜索</Label>
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="roster-search"
                  className="pl-8"
                  placeholder="姓名 / 学号 / 邮箱"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                />
              </div>
            </div>
            <div>
              <Label className="mb-1 block" htmlFor="roster-role-filter">角色</Label>
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger id="roster-role-filter" className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部</SelectItem>
                  <SelectItem value="teacher">教师</SelectItem>
                  <SelectItem value="assistant">助教</SelectItem>
                  <SelectItem value="captain">队长</SelectItem>
                  <SelectItem value="member">队员</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="mb-1 block" htmlFor="roster-class-filter">班级</Label>
              <Select value={classFilter} onValueChange={setClassFilter}>
                <SelectTrigger id="roster-class-filter" className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部</SelectItem>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {actionError && (
            <div className="mb-3">
              <Callout tone="danger" title="操作没有全部成功">{actionError}</Callout>
            </div>
          )}
          {actionNotice && (
            <p role="status" className="mb-3 text-sm text-success">{actionNotice}</p>
          )}

          {/* 批量操作栏：勾选了人才出现 */}
          {selected.size > 0 && (
            <div
              role="region"
              aria-label="批量操作"
              className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2"
            >
              <span className="text-sm font-medium">已选 {selectedRows.length} 人</span>
              <Button
                size="sm"
                variant="outline"
                disabled={bulkBusy}
                onClick={() => void patchMembers(selectedRows, { role: 'captain' }, '设为队长')}
              >
                设为队长
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={bulkBusy}
                onClick={() => void patchMembers(selectedRows, { role: 'member' }, '取消队长')}
              >
                取消队长
              </Button>
              <Select value={bulkClass} onValueChange={setBulkClass} disabled={bulkBusy}>
                <SelectTrigger aria-label="批量分到哪个班" className="h-8 w-36 text-xs">
                  <SelectValue placeholder="分班…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">分班…</SelectItem>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" variant="outline" disabled={bulkBusy || bulkClass === 'none'} onClick={() => void applyBulkClass()}>
                分班
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                disabled={bulkBusy}
                onClick={() => setDropTargets(selectedRows)}
              >
                标为退课
              </Button>
              <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={() => setSelected(new Set())}>
                取消选择
              </Button>
              <span className="w-full text-xs text-muted-foreground">
                同一个小组只会保留一名队长：给同组的两个人都设队长时，后设的顶替先设的。
              </span>
            </div>
          )}

          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              没有匹配的成员。用右上角「添加成员」或「导入 CSV」加入。
            </p>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <input
                        type="checkbox"
                        aria-label="全选本页可操作的学生"
                        className="size-6 accent-primary"
                        ref={(el) => {
                          // 受控不了的原生勾选框：按「本页可勾选的都勾上了」同步显示
                          if (el) el.checked = pageSelectable.length > 0 && pageSelectable.every((e) => selected.has(e.id));
                        }}
                        onChange={(ev) =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            for (const e of pageSelectable) {
                              if (ev.target.checked) next.add(e.id);
                              else next.delete(e.id);
                            }
                            return next;
                          })
                        }
                      />
                    </TableHead>
                    <TableHead>学号</TableHead>
                    <TableHead>姓名</TableHead>
                    <TableHead>邮箱</TableHead>
                    <TableHead>班级</TableHead>
                    <TableHead>技能卡</TableHead>
                    <TableHead>角色</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paged.map((e) => {
                    // 设为队长、设置口令都只对学生开放，且不能对自己
                    const isSelf = e.user.id === myUserId;
                    const student = isStudentRole(e.role);
                    const dropped = e.status === 'dropped';
                    const neverSignedIn = student && e.user.lastLoginAt === null && !dropped;
                    return (
                    <TableRow key={e.id} className={dropped ? 'text-muted-foreground' : ''}>
                      <TableCell>
                        {selectable(e) && (
                          <input
                            type="checkbox"
                            aria-label={`选择 ${e.user.name ?? e.user.email}`}
                            className="size-6 accent-primary"
                            checked={selected.has(e.id)}
                            disabled={bulkBusy}
                            onChange={() => toggleSelected(e.id)}
                          />
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums">{e.user.studentNo ?? '—'}</TableCell>
                      <TableCell>
                        {e.user.name ?? '—'}
                        {neverSignedIn && (
                          <Badge variant="outline" className="ml-2 border-warning/50 text-warning">
                            未激活
                          </Badge>
                        )}
                        {dropped && <Badge variant="secondary" className="ml-2">已退课</Badge>}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{e.user.email}</TableCell>
                      <TableCell>{e.className ?? '—'}</TableCell>
                      <TableCell>
                        {student ? (
                          skillSubmitted.get(e.user.id) ? (
                            <span className="text-xs text-muted-foreground">已填</span>
                          ) : (
                            <Badge variant="outline" className="border-warning/50 text-warning">未填</Badge>
                          )
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={e.role === 'teacher' ? 'default' : 'outline'}>
                          {ROLE_LABEL[e.role] ?? e.role}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {dropped ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={bulkBusy}
                              onClick={() => void patchMembers([e], { status: 'active' }, '恢复在册')}
                            >
                              恢复在册
                            </Button>
                          ) : (
                            <>
                              {canToggleCaptain(e.role, isSelf) &&
                                (e.role === 'captain' ? (
                                  <Button variant="ghost" size="sm" disabled={bulkBusy} onClick={() => void toggleCaptain(e, 'member')}>
                                    取消队长
                                  </Button>
                                ) : (
                                  <Button variant="ghost" size="sm" disabled={bulkBusy} onClick={() => void toggleCaptain(e, 'captain')}>
                                    设为队长
                                  </Button>
                                ))}
                              {student && !isSelf && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`${neverSignedIn ? '设置' : '重置'}${e.user.name ?? '该学生'}的登录口令`}
                                  onClick={() => setPasswordFor(e)}
                                >
                                  <KeyRound className="mr-1 h-4 w-4" />
                                  {neverSignedIn ? '设置口令' : '重置口令'}
                                </Button>
                              )}
                              {student && !isSelf && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive"
                                  aria-label={`将 ${e.user.name ?? '该学生'} 标为退课`}
                                  disabled={bulkBusy}
                                  onClick={() => setDropTargets([e])}
                                >
                                  标为退课
                                </Button>
                              )}
                            </>
                          )}
                          <Button variant="ghost" size="sm" onClick={() => setEditing(e)}>
                            <UserCog className="mr-1 h-4 w-4" />
                            编辑
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <Pager {...rosterPager.pagerProps} unit="人" />
            </>
          )}
        </Panel>
      </div>

      {/* 标退课影响小组：先把连带后果说清 */}
      <ConfirmDialog
        open={dropTargets !== null}
        onOpenChange={(open) => {
          if (!open) setDropTargets(null);
        }}
        tone="danger"
        busy={bulkBusy}
        title={dropTargets && dropTargets.length === 1
          ? `将 ${dropTargets[0].user.name ?? '这名学生'} 标为退课？`
          : `将 ${dropTargets?.length ?? 0} 名学生标为退课？`}
        description={
          <>
            标为退课的学生将无法再访问这门课，并会退出所在的小组：如果 TA 是队长，该组会失去队长；
            指派给 TA 的任务会被撤回，需要由队长重新指派。
            之后打开「显示已退课成员」可以恢复在册，但恢复后不会自动回到小组，需要重新分组。
          </>
        }
        confirmLabel="标为退课"
        onConfirm={() => {
          const targets = dropTargets ?? [];
          setDropTargets(null);
          void patchMembers(targets, { status: 'dropped' }, '标为退课');
        }}
      />

      <AddMemberDialog
        courseId={id}
        classes={classes}
        onDone={() => {
          mutate();
          mutateClasses();
        }}
      />

      {editing && (
        <EditMemberDialog
          enrollment={editing}
          classes={classes}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            mutate();
            mutateClasses();
          }}
        />
      )}

      {passwordFor && (
        <SetPasswordDialog
          key={passwordFor.id}
          enrollment={passwordFor}
          onClose={() => setPasswordFor(null)}
          onDone={() => void mutate()}
        />
      )}
    </PageShell>
  );
}

/** 班级管理面板：班级 + 名单 + 本班小组管理（嵌在班级卡片内）。 */
function ClassPanel({
  courseId,
  classes,
  onChanged
}: {
  courseId: string;
  classes: { id: number; name: string; memberCount: number; groupCount: number }[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  /** 待删除的班级 / 待解散的小组：走页面内确认框（原先 window.confirm，样式与读屏都不受控） */
  const [removing, setRemoving] = useState<{ id: number; name: string } | null>(null);
  const [dissolving, setDissolving] = useState<{ id: number; name: string } | null>(null);

  const { data: groupsData, error: groupsError, mutate: mutateGroups } = useSWR<{
    groups: {
      id: number;
      name: string;
      status: string;
      classId: number | null;
      members: { userId: number; name: string | null; duty: string }[];
    }[];
  }>(`/api/courses/${courseId}/groups`, swrFetcher);

  const allGroups = groupsData?.groups ?? [];

  // 未分班小组（classId 为空）在面板底部单独成块渲染，是一个扁平列表、不在 classes.map 里循环，
  // 因此分页状态直接提到组件顶部（与其它 hook 同级，在唯一 return 之前），不必改动布局层级。
  const ungroupedGroups = useMemo(() => allGroups.filter((g) => g.classId == null), [allGroups]);
  const ungroupedPage = usePagination(ungroupedGroups, 20);
  // 区块抬头的组数仍是全量，不随分页变化
  const ungroupedActive = ungroupedGroups.filter((g) => g.status === 'active').length;
  const ungroupedDissolved = ungroupedGroups.filter((g) => g.status === 'dissolved').length;

  async function create() {
    const trimmed = name.trim();
    if (!trimmed) {
      setMsg('请填写班级名称');
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      await apiSend(`/api/courses/${courseId}/classes`, { body: { name: trimmed } });
      setName('');
      setOpen(false);
      setMsg('');
      onChanged();
    } catch (err) {
      setMsg(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function rename(c: { id: number; name: string }) {
    const next = window.prompt('班级名称', c.name);
    if (!next || next.trim() === c.name) return;
    setBusy(true);
    try {
      await apiSend(`/api/courses/${courseId}/classes/${c.id}`, {
        method: 'PATCH',
        body: { name: next.trim() }
      });
      setMsg('');
      onChanged();
    } catch (err) {
      setMsg(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  /** 确认框之后才执行：删除前先算清还有没有进行中的小组。 */
  async function remove() {
    const c = removing;
    if (!c) return;
    const active = allGroups.filter((g) => g.classId === c.id && g.status === 'active').length;
    if (active > 0) {
      setMsg(`「${c.name}」仍有 ${active} 个进行中小组，请先在下方解散`);
      setRemoving(null);
      return;
    }
    setBusy(true);
    try {
      await apiSend(`/api/courses/${courseId}/classes/${c.id}`, { method: 'DELETE' });
      setMsg('');
      setRemoving(null);
      onChanged();
      void mutateGroups();
    } catch (err) {
      setMsg(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function dissolveGroup() {
    const target = dissolving;
    if (!target) return;
    setBusy(true);
    try {
      await apiSend(`/api/groups/${target.id}/dissolve`, { method: 'POST' });
      setMsg('');
      setDissolving(null);
      void mutateGroups();
      onChanged();
    } catch (err) {
      setMsg(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  function toggleGroups(key: string) {
    setOpenGroups((m) => ({ ...m, [key]: !m[key] }));
  }

  return (
    <Panel
      title={`班级与小组（${classes.length} 班）`}
      hint="成员用「编辑」分班，本班小组在班级卡片内展开管理"
      bodyClassName="space-y-3 rounded-b-lg bg-muted/30"
      actions={
        <Dialog
          open={open}
          onOpenChange={(v) => {
            setOpen(v);
            if (!v) {
              setMsg('');
              setName('');
            }
          }}
        >
          <DialogTrigger asChild>
            <Button type="button" size="sm" variant="outline">
              新建班级
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>新建班级</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="new-class-name">班级名称</Label>
                <Input
                  id="new-class-name"
                  placeholder="如：数字媒体本24-1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void create();
                    }
                  }}
                />
              </div>
              {msg && <p className="text-sm text-destructive">{msg}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  取消
                </Button>
                <Button type="button" disabled={busy || !name.trim()} onClick={() => void create()}>
                  {busy ? '创建中…' : '创建'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      }
    >
      {msg && !open && <p className="text-sm text-destructive">{msg}</p>}

      {/* 小组读失败时不能再落到「本班还没有小组」——那会把无权限/故障说成没数据 */}
      {groupsError ? (
        <QueryError
          error={groupsError}
          onRetry={() => void mutateGroups()}
          title="小组列表加载失败"
        />
      ) : classes.length === 0 ? (
        <EmptyState
          icon={School}
          title="还没有班级"
          hint="点「新建班级」，或在 CSV 导入时带上 class_name 自动建班。"
        />
      ) : (
        <div className="space-y-3">
          {classes.map((c) => {
            const key = `c${c.id}`;
            const groups = allGroups.filter((g) => g.classId === c.id);
            const active = groups.filter((g) => g.status === 'active').length;
            const dissolved = groups.filter((g) => g.status === 'dissolved').length;
            return (
              <ClassShell
                key={c.id}
                classInfo={c}
                actions={
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      disabled={busy}
                      onClick={() => void rename(c)}
                    >
                      改名
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-destructive"
                      disabled={busy}
                      onClick={() => setRemoving({ id: c.id, name: c.name })}
                    >
                      删除
                    </Button>
                  </>
                }
              >
                <GroupPanelInClass
                  open={openGroups[key] ?? false}
                  onToggle={() => toggleGroups(key)}
                  activeCount={active}
                  dissolvedCount={dissolved}
                >
                  {groups.length === 0 ? (
                    <EmptyState compact icon={Users} title="本班还没有小组。到「分组工作台」生成并选定方案。" />
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {groups.map((g) => (
                        <div
                          key={g.id}
                          className="rounded-md border bg-background px-3 py-2 text-sm"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{g.name}</span>
                            <Badge variant={g.status === 'active' ? 'default' : 'secondary'}>
                              {g.status === 'active' ? '进行中' : g.status === 'dissolved' ? '已解散' : g.status}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {g.members.length} 人
                            </span>
                            {g.status === 'active' && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="ml-auto h-7 px-2 text-destructive"
                                disabled={busy}
                                onClick={() => setDissolving({ id: g.id, name: g.name })}
                              >
                                解散
                              </Button>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {g.members
                              .map((m) => `${m.name ?? `#${m.userId}`}${m.duty === 'lead' ? '（组长）' : ''}`)
                              .join('、') || '（无成员）'}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </GroupPanelInClass>
              </ClassShell>
            );
          })}
        </div>
      )}

      {ungroupedGroups.length > 0 && (
        <ClassShell
          classInfo={{ id: 0, name: '未分班小组', memberCount: 0, groupCount: ungroupedActive }}
          hint="跨班或尚未写入班级归属的小组"
        >
          <GroupPanelInClass
            open={openGroups.none ?? false}
            onToggle={() => toggleGroups('none')}
            activeCount={ungroupedActive}
            dissolvedCount={ungroupedDissolved}
          >
            <div className="grid gap-2 sm:grid-cols-2">
              {ungroupedPage.pageItems.map((g) => (
                <div key={g.id} className="rounded-md border bg-background px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{g.name}</span>
                    <Badge variant={g.status === 'active' ? 'default' : 'secondary'}>
                      {g.status === 'active' ? '进行中' : g.status === 'dissolved' ? '已解散' : g.status}
                    </Badge>
                    {g.status === 'active' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="ml-auto h-7 px-2 text-destructive"
                        disabled={busy}
                        onClick={() => setDissolving({ id: g.id, name: g.name })}
                      >
                        解散
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <Pager {...ungroupedPage.pagerProps} unit="个组" />
          </GroupPanelInClass>
        </ClassShell>
      )}

      {/* 删除班级：成员不会被移出名单，只是失去班级归属——说清后果再删 */}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        tone="danger"
        busy={busy}
        title={`删除班级「${removing?.name ?? ''}」？`}
        description="成员将回到未分班，不会被移出名单；本班的小组需要先解散。此操作不能撤销。"
        confirmLabel="删除班级"
        onConfirm={() => void remove()}
      />

      {/* 解散小组：说清连带后果 */}
      <ConfirmDialog
        open={dissolving !== null}
        onOpenChange={(open) => {
          if (!open) setDissolving(null);
        }}
        tone="danger"
        busy={busy}
        title={`解散「${dissolving?.name ?? ''}」？`}
        description="成员将回到分组池，可以重新参与分组；小组的任务与交付物归档、不再出现在相关页面。此操作不能撤销。"
        confirmLabel="解散"
        onConfirm={() => void dissolveGroup()}
      />
    </Panel>
  );
}

function EditMemberDialog({
  enrollment,
  classes,
  onClose,
  onDone
}: {
  enrollment: Enrollment;
  classes: { id: number; name: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [role, setRole] = useState(enrollment.role);
  const [classId, setClassId] = useState(enrollment.classId ? String(enrollment.classId) : 'none');
  const [saving, setSaving] = useState(false);
  // 审计 #48：保存失败的原因要落在弹窗里，否则弹窗看起来像卡住
  const [error, setError] = useState('');

  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await apiSend(`/api/enrollments/${enrollment.id}`, {
        method: 'PATCH',
        body: {
          role,
          classId: classId === 'none' ? null : Number(classId)
        }
      });
      onDone();
    } catch (err) {
      // 保持弹窗打开、保留已选角色/班级，只提示原因，便于直接重试
      setError(describeApiError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>编辑成员：{enrollment.user.name ?? enrollment.user.email}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="edit-member-role">角色</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger id="edit-member-role"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="member">队员</SelectItem>
                <SelectItem value="captain">队长</SelectItem>
                <SelectItem value="assistant">助教</SelectItem>
                <SelectItem value="teacher">教师</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="edit-member-class">班级</Label>
            <Select value={classId} onValueChange={setClassId}>
              <SelectTrigger id="edit-member-class"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">未分班</SelectItem>
                {classes.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>取消</Button>
            <Button disabled={saving} onClick={save}>{saving ? '保存中…' : '保存'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 页面级角色闸门：非教师/助教直链访问时给出明确说明。 */
export default function RosterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <TeacherGate courseId={id} title="名单与班级">
      <RosterBody params={params} />
    </TeacherGate>
  );
}
