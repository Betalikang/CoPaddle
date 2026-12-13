'use client';

import { useEffect, useRef, useState } from 'react';
import { BookOpen, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Callout, Panel } from '@/components/page-shell';
import { EmptyState } from '@/components/empty-state';
import { QueryError } from '@/components/query-state';
import { apiSend, describeApiError } from '@/lib/api/client';
import { fmtDate, type ContractData, type Member } from './task-shared';

/**
 * 协作契约面板（读失败提示 + 发布 + 签署）。
 *
 * 契约读失败不能静默：面板会整块消失，看起来像「本组没有契约」，
 * 所以 error 非空时先渲染一条紧凑的 QueryError，再按 latest 决定渲染面板。
 *
 * 签署的接口（PUT）一直都在，但此前界面上没有任何入口：成员只能看到
 * 「0 / N 人已签署」，而且这个数字永远不会变。
 */
export default function TaskContract({
  contract,
  error,
  members,
  groupId,
  myUserId = null,
  canPublish = false,
  onRetry,
  onPublished,
  onSigned
}: {
  /** SWR 首帧是 undefined，与页面的 `contract?.latest` 判断保持一致 */
  contract: ContractData | undefined;
  error: unknown;
  members: Member[];
  groupId: number;
  /** 当前登录用户；是本组在册成员时才有「签署」这件事 */
  myUserId?: number | null;
  /** 发布权限：队长/教师/助教。接口同样只放开这三类，队员不该看到一个点了没反应的按钮 */
  canPublish?: boolean;
  onRetry: () => void;
  onPublished: () => void;
  onSigned?: () => void;
}) {
  // 发布与签署的结果都落在面板里：按钮在面板内，用户的视线不用离开这块去找提示
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [publishedNotice, setPublishedNotice] = useState('');
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState('');
  /** 刚签署成功、契约还没重新取回来之前，先按「已签署」显示，确认框才不会多停一拍 */
  const [signedLocally, setSignedLocally] = useState(false);
  const inFlight = useRef(false);

  // 换了小组或换了契约版本，上一份的结果就不再说明任何事
  useEffect(() => {
    setPublishError('');
    setPublishedNotice('');
    setSignError('');
    setSignedLocally(false);
  }, [groupId, contract?.latest?.id]);

  async function publish() {
    // setPublishing 要等重渲染才生效，快速双击时第二次点击会先于禁用进来：用 ref 挡住
    if (inFlight.current) return;
    inFlight.current = true;
    setPublishing(true);
    setPublishError('');
    setPublishedNotice('');
    try {
      // 非 2xx 一律抛错。以前是裸 fetch 且不判结果：403/500 也照样刷新，
      // 按钮恢复原样、没有任何提示，发布失败是完全静默的。
      await apiSend(`/api/groups/${groupId}/contract`, { method: 'POST' });
      setPublishedNotice(`契约 v${contract?.latest?.version ?? ''} 已发布。`);
      onPublished();
    } catch (err) {
      setPublishError(describeApiError(err));
    } finally {
      inFlight.current = false;
      setPublishing(false);
    }
  }

  async function sign() {
    if (inFlight.current || !contract?.latest) return;
    inFlight.current = true;
    setSigning(true);
    setSignError('');
    try {
      // 只能签本组已发布的版本；草稿会被接口以 400 拒绝
      await apiSend(`/api/groups/${groupId}/contract`, {
        method: 'PUT',
        body: { contractId: contract.latest.id }
      });
      setSignedLocally(true);
      onSigned?.();
    } catch (err) {
      setSignError(describeApiError(err));
    } finally {
      inFlight.current = false;
      setSigning(false);
    }
  }

  // 还没有契约的小组 latest 为 null：这里必须整链可选，否则面板在守卫之前就崩了
  const published = !!contract?.latest?.publishedAt;
  const signedIds = new Set(contract?.acceptances?.map((a) => a.userId));
  if (signedLocally && myUserId !== null) signedIds.add(myUserId);
  // 签署是组员本人的确认：教师/助教看得到面板，但不是组员，没有可签的东西
  const iAmMember = myUserId !== null && members.some((m) => m.userId === myUserId);
  const iHaveSigned = iAmMember && myUserId !== null && signedIds.has(myUserId);
  const needsMySignature = published && iAmMember && !iHaveSigned;

  return (
    <>
      {Boolean(error) && (
        <QueryError
          error={error}
          onRetry={onRetry}
          title="协作契约加载失败"
          compact
        />
      )}
      {contract?.latest && (
        <Panel
          title={`协作契约 v${contract.latest.version}`}
          hint={`${signedIds.size} / ${members.length} 人已签署`}
          actions={
            <>
              {published ? (
                <Badge variant="default">已发布</Badge>
              ) : (
                <Badge variant="secondary">草稿</Badge>
              )}
              {canPublish && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={publishing}
                  onClick={() => void publish()}
                >
                  {publishing ? '发布中…' : published ? '重新发布' : '发布契约，通知成员确认'}
                </Button>
              )}
            </>
          }
        >
          {publishError && (
            <p role="alert" className="mb-3 text-sm text-destructive">
              发布失败：{publishError}
            </p>
          )}
          {publishedNotice && (
            <p role="status" className="mb-3 text-sm text-success">
              {publishedNotice}
            </p>
          )}

          {needsMySignature && (
            <div className="mb-3">
              <Callout title={`契约 v${contract.latest.version} 待你确认`}>
                <p>发布后全组按这一版的术语与接口约定协作。请阅读下面的术语表，确认后签署。</p>
                {signError && (
                  <p role="alert" className="mt-2 text-destructive">
                    签署失败：{signError}
                  </p>
                )}
                <Button size="sm" className="mt-3" disabled={signing} onClick={() => void sign()}>
                  {signing ? '签署中…' : '我已阅读，签署确认'}
                </Button>
              </Callout>
            </div>
          )}
          {signedLocally && (
            <p role="status" className="sr-only">
              已签署协作契约 v{contract.latest.version}
            </p>
          )}

          {contract.glossary.length === 0 ? (
            <EmptyState compact icon={BookOpen} title="这份契约还没有术语条目。" />
          ) : (
            <dl className="divide-y text-sm">
              {contract.glossary.map((g) => (
                <div key={g.id} className="flex flex-wrap gap-x-2 py-1.5 first:pt-0 last:pb-0">
                  <dt className="font-medium">{g.term}</dt>
                  <dd className="text-muted-foreground">{g.definition}</dd>
                  {g.unit && <dd className="text-muted-foreground">（单位：{g.unit}）</dd>}
                </div>
              ))}
            </dl>
          )}
          {published && (
            <div className="mt-3 flex items-center gap-x-2 border-t pt-3 text-xs text-muted-foreground">
              {iHaveSigned && <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />}
              {(() => {
                const pending = members.filter((m) => !signedIds.has(m.userId));
                const when = fmtDate(contract.latest.publishedAt);
                const names = pending.map((m) => m.name ?? `#${m.userId}`).join('、');
                if (iHaveSigned) {
                  return `你已签署 · 发布于 ${when} · ${
                    pending.length === 0 ? '全员已签署。' : `待签署：${names}`
                  }`;
                }
                if (needsMySignature) {
                  // 把「我」从待签名单里拎到最前面：这段话首先是说给当前用户听的
                  const others = pending.filter((m) => m.userId !== myUserId);
                  return `发布于 ${when} · 待你签署${
                    others.length === 0 ? '' : `，另有${others.map((m) => m.name ?? `#${m.userId}`).join('、')}未签`
                  }`;
                }
                return `发布于 ${when} · ${
                  pending.length === 0 ? '全员已签署。' : `待签署：${names}`
                }`;
              })()}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
