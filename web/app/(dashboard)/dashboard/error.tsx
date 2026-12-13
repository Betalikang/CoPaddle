'use client';

import { useEffect } from 'react';
import { ErrorFallback } from '@/components/error-fallback';

/**
 * 工作台错误边界。
 *
 * 这一层包住侧栏与页面内容、不含页头，所以页面渲染崩溃时页头（通知、账号菜单）还在，
 * 用户看到的是「重试 / 返回课程工作台」，而不是 Next 默认的整屏报错。
 * 没有它的时候，一次渲染异常会把整个标签页变成 Application error 白屏。
 */
export default function DashboardError({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="p-4 lg:p-8">
      <ErrorFallback onRetry={reset} />
    </main>
  );
}
