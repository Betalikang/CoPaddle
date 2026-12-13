'use client';

import { useState } from 'react';
import { Copy, KeyRound, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { apiSend, describeApiError } from '@/lib/api/client';
import { passwordProblem } from '@/lib/roster-policy';

/**
 * 给名单里的学生设置登录口令（优化方案 H1：学生激活断点）。
 *
 * 导入名单创建的是随机密码的占位账号，而此前全站没有任何设置口令的入口：
 * 先导入后注册的学生永久无法登录。建课向导还写着「学生首次登录需通过密码重置设置密码」，
 * 而项目根本没有邮件通道，密码重置做不了。
 *
 * 接口：POST /api/enrollments/[id]/password { password }（6–100 位），只能对学生、不能对自己。
 */

/** 去掉 0/O、1/l/I 这些口头传达时容易听错的字符。 */
const PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

/** 生成好读、好抄的随机口令。 */
export function generatePassword(length = 8): string {
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join('');
}

export function SetPasswordDialog({
  enrollment,
  onClose,
  onDone
}: {
  enrollment: {
    id: number;
    user: {
      name: string | null;
      email: string;
      studentNo: string | null;
      /** 缺省（旧缓存）时按「已登录过」处理：措辞更保守，会提示后果 */
      lastLoginAt?: string | null;
    };
  };
  onClose: () => void;
  /** 设置成功后刷新名单（「未激活」标记要消失） */
  onDone: () => void;
}) {
  const neverSignedIn = enrollment.user.lastLoginAt === null;
  const who = enrollment.user.name ?? enrollment.user.studentNo ?? enrollment.user.email;
  // 默认给一个随机口令：逐个激活时点一下就行；教师也可以改成自己的约定（如学号后六位）
  const [password, setPassword] = useState(() => generatePassword());
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [error, setError] = useState('');
  const problem = passwordProblem(password);

  async function submit() {
    if (saving || problem !== null) return;
    setSaving(true);
    setError('');
    try {
      await apiSend(`/api/enrollments/${enrollment.id}/password`, {
        method: 'POST',
        body: { password }
      });
      setDone(true);
      onDone();
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    setCopied(false);
    setCopyFailed(false);
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {done
              ? '口令已设置'
              : neverSignedIn
                ? `为${who}设置登录口令`
                : `重置${who}的登录口令`}
          </DialogTitle>
          <DialogDescription>
            {neverSignedIn
              ? `${who}还没有登录过。设置后把口令告诉这位学生，用邮箱或学号即可登录。`
              : `${who}已经登录过。重置后原口令立即失效，这位学生会收到一条通知。`}
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="space-y-3">
            <div>
              <Label htmlFor="set-password-result">登录口令（只显示这一次）</Label>
              <code
                id="set-password-result"
                className="mt-1 block rounded border bg-muted px-3 py-2 text-center text-xl font-mono tracking-widest"
              >
                {password}
              </code>
            </div>
            <p className="text-sm text-muted-foreground">
              请当面或通过可靠渠道告诉{who}。登录后可以到「账号安全」页改成自己的口令。
            </p>
            {copied && <p role="status" className="text-sm text-success">已复制到剪贴板</p>}
            {copyFailed && (
              <p role="alert" className="text-sm text-destructive">
                复制失败，请手动抄下上面的口令。
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => void copy()}>
                <Copy className="mr-1 size-4" />
                复制口令
              </Button>
              <Button size="sm" onClick={onClose}>
                完成
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="set-password-input">登录口令</Label>
              <Input
                id="set-password-input"
                value={password}
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setPassword(generatePassword())}
                >
                  换一个随机口令
                </Button>
                {problem && <span className="text-xs text-destructive">{problem}</span>}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              随机口令已去掉 0/O、1/l/I 这些容易听错的字符。设置后口令只显示一次，请当场抄下或复制。
            </p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                设置失败：{error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
                取消
              </Button>
              <Button size="sm" disabled={saving || problem !== null} onClick={() => void submit()}>
                {saving ? (
                  <Loader2 className="mr-1 size-4 animate-spin" />
                ) : (
                  <KeyRound className="mr-1 size-4" />
                )}
                {saving ? '设置中…' : neverSignedIn ? '设置口令' : '重置口令'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
