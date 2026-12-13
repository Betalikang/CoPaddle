'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';

/**
 * 离开保护（优化方案第五节的横切基础件）：内容有未保存的修改时，先问一句再放行。
 *
 * 管三件事：
 *   1. 页面内部的切换（换一个交付物、换一个小组）：调用方在动作前包一层 `confirmLeave(fn)`；
 *   2. 站内链接：在捕获阶段拦下点击，确认后再跳——不拦的话 Link 直接导航，修改无声丢失；
 *   3. 关闭 / 刷新标签页：挂 beforeunload，由浏览器弹它自带的提示（文案页面改不了）。
 *
 * 管不到的：浏览器后退按钮。要覆盖它得改写 history，代价与风险都不小，暂不做（见方案文档）。
 *
 * 用法：
 *   const guard = useUnsavedGuard(dirty, { what: '这个交付物' });
 *   onClick={() => guard.confirmLeave(() => openAnother())}
 *   {guard.dialog}
 */
export function useUnsavedGuard(
  dirty: boolean,
  opts: { what?: string } = {}
): { confirmLeave: (proceed: () => void) => void; dialog: React.ReactNode } {
  const [pending, setPending] = useState<(() => void) | null>(null);
  // 事件监听器只注册一次，读最新状态靠 ref
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  const confirmLeave = useCallback((proceed: () => void) => {
    if (!dirtyRef.current) {
      proceed();
      return;
    }
    setPending(() => proceed);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Chromium 需要 returnValue 被赋值才会弹提示
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!dirtyRef.current || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#') || anchor.target === '_blank') return;
      const url = new URL(href, window.location.href);
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      // React 的点击处理挂在根容器上：在文档的捕获阶段截断，Link 就不会先一步导航
      e.stopPropagation();
      setPending(() => () => window.location.assign(url.href));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      tone="danger"
      title="放弃未保存的修改？"
      description={`${opts.what ?? '当前内容'}有还没保存的修改，离开后会丢失。`}
      confirmLabel="放弃修改"
      onConfirm={() => {
        const go = pending;
        setPending(null);
        go?.();
      }}
    />
  );

  return { confirmLeave, dialog };
}
