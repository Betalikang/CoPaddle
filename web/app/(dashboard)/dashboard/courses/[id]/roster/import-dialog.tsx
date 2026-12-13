'use client';

import { useMemo, useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog';
import { apiSend, describeApiError } from '@/lib/api/client';
import {
  decodeCsvFile,
  parseRosterCsv,
  planRosterImport,
  type RosterExisting
} from '@/lib/roster-csv';

const CSV_TEMPLATE = 'name,email,student_no,class_name';

type ImportReport = {
  total: number;
  added: number;
  skipped: number;
  /** 已存在成员记录被刷新的行数（旧响应可能没有） */
  updated?: number;
  /** 命中已注销账号并恢复的行数 */
  restored?: number;
  errors: { row: number; message: string }[];
};

/**
 * 批量导入名单（优化方案 H1：CSV 只按 UTF-8 读、没有导入前预检、提示与实际行为相反）。
 *
 * - 文件按需用 GBK 解码：Excel 在中文系统上导出的 CSV 多半是 GBK，按 UTF-8 读表头会变成乱码；
 * - 导入前先预检，把「新增 / 更新 / 会被跳过的行」摆出来；
 * - 如实说明已在名单里的学生会被更新（班级以本次为准、状态恢复在册），不是跳过。
 */
export function ImportDialog({
  courseId,
  existing,
  onDone
}: {
  courseId: string;
  /** 当前名单：用来预判某一行是新增还是更新 */
  existing: RosterExisting[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState('');
  const [encoding, setEncoding] = useState<'utf-8' | 'gbk' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState('');

  // 预检随输入实时算：还没点导入就能看到结果
  const plan = useMemo(
    () => (csv.trim() ? planRosterImport(parseRosterCsv(csv), existing) : null),
    [csv, existing]
  );
  const classChanges = plan?.toUpdate.filter((u) => u.willChangeClass) ?? [];

  async function onFile(file: File) {
    setError('');
    try {
      const decoded = await decodeCsvFile(file);
      setCsv(decoded.text);
      setEncoding(decoded.encoding);
      setReport(null);
    } catch {
      setError('文件读取失败：请把 CSV 的内容粘贴到下面的文本框里再试。');
    }
  }

  async function submit() {
    if (submitting || !plan || plan.fatal || plan.valid.length === 0) return;
    setSubmitting(true);
    setError('');
    try {
      const body = await apiSend<{ report: ImportReport }>(
        `/api/courses/${courseId}/enrollments/import`,
        { method: 'POST', body: { csv } }
      );
      setReport(body.report);
      onDone();
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setSubmitting(false);
    }
  }

  function close() {
    setOpen(false);
    // 关掉就清空：下次打开不该还停在上一次的报告上
    setCsv('');
    setEncoding(null);
    setReport(null);
    setError('');
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else if (!submitting) close();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload className="mr-1 h-4 w-4" />
          导入 CSV
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{report ? '导入完成' : '批量导入名单'}</DialogTitle>
          <DialogDescription>
            {report
              ? '下面是服务端实际写入的结果。'
              : '先检查、再导入：预检会把新增、更新与会被跳过的行列出来。'}
          </DialogDescription>
        </DialogHeader>

        {report ? (
          <div className="space-y-3 text-sm">
            <div className="rounded-md border bg-muted/30 p-3">
              <p>
                共 {report.total} 行：新增 <strong>{report.added}</strong>，更新{' '}
                <strong>{report.updated ?? 0}</strong>，跳过 <strong>{report.skipped}</strong>
                {(report.restored ?? 0) > 0 && (
                  <>
                    ，恢复已注销账号 <strong>{report.restored}</strong>
                  </>
                )}
              </p>
              {report.errors.length > 0 && (
                <ul className="mt-2 max-h-32 overflow-auto text-destructive">
                  {report.errors.map((e, i) => (
                    <li key={i}>
                      第 {e.row} 行：{e.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              新加入的学生账号还没有口令，登录不了：请在名单里点「设置口令」，把口令交给他们。
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={close}>
                完成
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              表头：<code className="rounded bg-muted px-1">{CSV_TEMPLATE}</code>（class_name 可省略）
            </p>
            <Input
              type="file"
              aria-label="选择 CSV 文件"
              accept=".csv,text/csv,text/plain"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onFile(file);
              }}
            />
            {encoding === 'gbk' && (
              <p className="text-xs text-muted-foreground">
                文件是 GBK 编码（Excel 在中文系统上导出的常见格式），已自动按 GBK 读取。
              </p>
            )}
            <Textarea
              aria-label="CSV 内容"
              rows={6}
              value={csv}
              onChange={(e) => setCsv(e.target.value)}
              placeholder={`${CSV_TEMPLATE}\n张三,zhangsan@example.com,20260001,数媒本24-1`}
            />

            {plan && (
              <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
                {plan.fatal ? (
                  <p className="text-destructive">{plan.fatal}</p>
                ) : (
                  <>
                    <p>
                      共 {plan.valid.length + plan.invalid.length} 行：新增{' '}
                      <strong>{plan.toAdd.length}</strong>，更新 <strong>{plan.toUpdate.length}</strong>
                      {plan.invalid.length > 0 && (
                        <span className="text-destructive">
                          ，{plan.invalid.length} 行无效（会被跳过）
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      已在名单里的学生不会被跳过：他们的班级以本次为准、状态恢复为在册。
                    </p>
                    {classChanges.length > 0 && (
                      <ul className="space-y-0.5 text-xs">
                        {classChanges.slice(0, 5).map((u) => (
                          <li key={u.line}>
                            <Badge variant="outline" className="mr-1">改班级</Badge>
                            {u.existingName ?? u.email}
                            {` → ${u.className}`}
                          </li>
                        ))}
                        {classChanges.length > 5 && (
                          <li className="text-muted-foreground">…另有 {classChanges.length - 5} 人改班级</li>
                        )}
                      </ul>
                    )}
                    {plan.invalid.length > 0 && (
                      <ul className="space-y-0.5 text-xs text-destructive">
                        {plan.invalid.slice(0, 5).map((r) => (
                          <li key={r.line}>
                            第 {r.line} 行：{r.email ? `email 无效「${r.email}」` : 'email 为空'}
                          </li>
                        ))}
                        {plan.invalid.length > 5 && <li>…另有 {plan.invalid.length - 5} 行无效</li>}
                      </ul>
                    )}
                  </>
                )}
              </div>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close} disabled={submitting}>
                关闭
              </Button>
              <Button
                disabled={submitting || !plan || plan.fatal !== null || plan.valid.length === 0}
                onClick={() => void submit()}
              >
                {submitting && <Loader2 className="mr-1 size-4 animate-spin" />}
                {submitting ? '导入中…' : '开始导入'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
