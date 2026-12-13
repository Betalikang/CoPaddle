'use client';

import { useEffect } from 'react';
import { ErrorFallback } from '@/components/error-fallback';

/**
 * 根级错误边界：登录页、产品首页等出现渲染错误时的兜底。
 * 工作台另有 `app/(dashboard)/dashboard/error.tsx`，那一处会保留页头。
 */
export default function RootError({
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
    <div className="mx-auto max-w-xl p-6">
      <ErrorFallback onRetry={reset} />
    </div>
  );
}
