'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';

/**
 * 渲染出错时的兜底界面。
 *
 * error.tsx 只能是客户端组件；做成组件是为了让根级与工作台两处错误边界共用同一份。
 * 不展示错误原文：那是给控制台看的，给用户看的是「发生了什么、接下来能做什么」。
 */
export function ErrorFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6"
    >
      <div className="text-sm font-medium">这个页面出了点问题</div>
      <p className="max-w-md text-sm text-muted-foreground">
        已经保存的内容不受影响；这个页面上还没保存的输入可能需要重新填写。
        可以重试一次，不行就先回到课程工作台。
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onRetry}>
          重试
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/dashboard">返回课程工作台</Link>
        </Button>
      </div>
    </div>
  );
}
