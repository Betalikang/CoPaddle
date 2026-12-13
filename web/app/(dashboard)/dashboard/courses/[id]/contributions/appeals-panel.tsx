'use client';

import useSWR from 'swr';
import { useState } from 'react';
import { Loader2, MessageSquareWarning } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Pager, usePagination } from '@/components/ui/pager';
import { Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { apiSend, describeApiError, swrFetcher } from '@/lib/api/client';
import {
  APPEAL_DECISIONS,
  APPEAL_DECISION_LABEL,
  APPEAL_STATUS_LABEL,
  isAppealPending
} from '@/lib/contribution-appeal';

/**
 * 贡献申诉：教师的处理列表（优化方案 H1：申诉无人处理）。
 *
 * 学生一直能提交申诉，但界面上从来没有处理入口，处理之后学生也收不到任何消息。
 * 这一栏放在贡献账本上方，按课程列出全部申诉；处理对话框里能直接看到
 * 被申诉的区间与教师此前的终审。
 */

export type Appeal = {
  id: number;
  snapshotId: number;
  appellantId: number;
  reason: string;
  evidenceText: string | null;
  status: string;
  resultNote: string | null;
  createdAt: string;
  handledAt: string | null;
  appellant: { id: number; name: string | null; email: string | null };
  group: { id: number; name: string };
  course: { id: number; name: string };
  snapshot: { low: number; high: number };
  review: {
    adjustedLow: string | null;
    adjustedHigh: string | null;
    finalNote: string | null;
    isLocked: boolean;
  } | null;
};

function pct(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(1) : String(value);
}

export function AppealsPanel({
  courseId,
  onHandled
}: {
  courseId: string;
  /** 处理完成：页面据此切到该组并刷新账本（采纳后教师多半要顺手调整区间） */
  onHandled: (appeal: Appeal) => void | Promise<void>;
}) {
  // 全量取回来再在本地分「待处理 / 已处理」：申诉量很小，省一次往返，也让计数始终一致
  const { data, error, isLoading, mutate } = useSWR<{ appeals: Appeal[] }>(
    `/api/appeals?courseId=${courseId}&status=all`,
    swrFetcher
  );
  const [showHandled, setShowHandled] = useState(false);
  const [handling, setHandling] = useState<Appeal | null>(null);

  const appeals = data?.appeals ?? [];
  const pending = appeals.filter((a) => isAppealPending(a.status));
  const handledCount = appeals.length - pending.length;
  const shown = showHandled ? appeals : pending;
  const pager = usePagination(shown, 10);

  return (
    <Panel
      title="贡献申诉"
      hint={
        pending.length > 0
          ? `${pending.length} 条待处理`
          : error
            ? undefined
            : '没有待处理的申诉'
      }
      actions={
        handledCount > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => setShowHandled((v) => !v)}>
            {showHandled ? '只看待处理' : `查看已处理（${handledCount}）`}
          </Button>
        ) : undefined
      }
      bodyClassName="p-0"
    >
      {isLoading && <Skeleton className="m-4 h-16" />}
      {error && (
        <div className="p-4">
          <QueryError error={error} onRetry={() => void mutate()} title="申诉列表加载失败" compact />
        </div>
      )}
      {!isLoading && !error && shown.length === 0 && (
        <EmptyState
          compact
          icon={MessageSquareWarning}
          title={showHandled ? '还没有处理过的申诉。' : '没有待处理的申诉。'}
          hint={showHandled ? undefined : '学生对自己的贡献区间有异议时会提交到这里，你也会收到通知。'}
        />
      )}
      {shown.length > 0 && (
        <ul className="divide-y">
          {pager.pageItems.map((a) => {
            const isPending = isAppealPending(a.status);
            const reviewed =
              a.review && (a.review.adjustedLow !== null || a.review.adjustedHigh !== null);
            return (
              <li key={a.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">
                    {a.appellant.name ?? `#${a.appellant.id}`}
                  </span>
                  <Badge variant="outline">{a.group.name}</Badge>
                  <Badge variant={isPending ? 'default' : 'secondary'}>
                    {APPEAL_STATUS_LABEL[a.status] ?? '申诉'}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    提交于 {new Date(a.createdAt).toLocaleString('zh-CN')}
                  </span>
                  {isPending && (
                    <Button size="sm" className="ml-auto" onClick={() => setHandling(a)}>
                      处理
                    </Button>
                  )}
                </div>

                <p className="text-sm">
                  <span className="text-muted-foreground">被申诉的系统区间 </span>
                  <span className="tabular-nums font-medium">
                    {pct(a.snapshot.low)}% – {pct(a.snapshot.high)}%
                  </span>
                  {reviewed && a.review && (
                    <span className="text-muted-foreground">
                      {' '}
                      · 此前的终审 {pct(a.review.adjustedLow ?? a.snapshot.low)}% –{' '}
                      {pct(a.review.adjustedHigh ?? a.snapshot.high)}%
                    </span>
                  )}
                </p>

                <p className="text-sm">
                  <span className="text-muted-foreground">申诉理由：</span>
                  {a.reason}
                </p>

                {a.evidenceText && (
                  <details>
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                      补充证据
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{a.evidenceText}</p>
                  </details>
                )}

                {!isPending && a.resultNote && (
                  <p className="text-sm">
                    <span className="text-muted-foreground">处理意见：</span>
                    {a.resultNote}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > 0 && <Pager {...pager.pagerProps} unit="条" className="px-4 pb-3" />}

      {handling && (
        <AppealHandleDialog
          appeal={handling}
          onClose={() => setHandling(null)}
          onDone={async () => {
            setHandling(null);
            await mutate().catch(() => null);
            await onHandled(handling);
          }}
        />
      )}
    </Panel>
  );
}

/**
 * 处理对话框。结论必须显式选一个（没有默认值），处理意见必填——
 * 它会显示在学生的账本上并发送通知，不是教师的私人备注。
 */
function AppealHandleDialog({
  appeal,
  onClose,
  onDone
}: {
  appeal: Appeal;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [decision, setDecision] = useState<(typeof APPEAL_DECISIONS)[number] | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const reviewed =
    appeal.review && (appeal.review.adjustedLow !== null || appeal.review.adjustedHigh !== null);

  async function submit() {
    if (saving || decision === null || !note.trim()) return;
    setSaving(true);
    setError('');
    try {
      await apiSend(`/api/appeals/${appeal.id}/handle`, {
        method: 'POST',
        body: { status: decision, resultNote: note.trim() }
      });
      await onDone();
    } catch (err) {
      // 原因留在对话框里，已选的结论与已写的意见都保留
      setError(describeApiError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            处理 {appeal.appellant.name ?? `#${appeal.appellant.id}`} 的申诉
          </DialogTitle>
          <DialogDescription>
            处理意见会显示在这位学生的贡献账本上，并发送通知。
            {decision !== 'rejected' && `采纳后请在「${appeal.group.name}」的账本里用「终审调整」修改区间。`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <div className="rounded-lg border bg-muted/40 p-3">
            <p>
              <span className="text-muted-foreground">被申诉的系统区间：</span>
              <span className="tabular-nums font-medium">
                {pct(appeal.snapshot.low)}% – {pct(appeal.snapshot.high)}%
              </span>
              {reviewed && appeal.review && (
                <span className="text-muted-foreground">
                  {' '}
                  · 此前的终审 {pct(appeal.review.adjustedLow ?? appeal.snapshot.low)}% –{' '}
                  {pct(appeal.review.adjustedHigh ?? appeal.snapshot.high)}%
                </span>
              )}
            </p>
            <p className="mt-1">
              <span className="text-muted-foreground">申诉理由：</span>
              {appeal.reason}
            </p>
            {appeal.evidenceText && (
              <p className="mt-1">
                <span className="text-muted-foreground">补充证据：</span>
                {appeal.evidenceText}
              </p>
            )}
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">结论</legend>
            {APPEAL_DECISIONS.map((d) => (
              <label key={d} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`appeal-${appeal.id}-decision`}
                  value={d}
                  checked={decision === d}
                  onChange={() => setDecision(d)}
                  className="size-4 accent-primary"
                />
                {APPEAL_DECISION_LABEL[d]}
              </label>
            ))}
          </fieldset>

          <div className="space-y-1">
            <Label htmlFor={`appeal-${appeal.id}-note`}>处理意见</Label>
            <Textarea
              id={`appeal-${appeal.id}-note`}
              rows={3}
              maxLength={2000}
              placeholder="说明依据了哪些证据、为什么这样处理"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              处理失败：{error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={saving || decision === null || !note.trim()}
            onClick={() => void submit()}
          >
            {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
            {saving ? '提交中…' : '提交处理结果'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
