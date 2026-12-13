'use client';

import { useState } from 'react';
import { Loader2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { apiSend, describeApiError } from '@/lib/api/client';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * 单个加入名单（优化方案 H1：没有单个添加的入口，只能导入 CSV）。
 *
 * 接口：POST /api/courses/[id]/enrollments { name?, email?, studentNo?, classId? }，
 * email 或学号至少给一个；账号不存在时会代建一个随机密码的占位账号。
 */
export function AddMemberDialog({
  courseId,
  classes,
  onDone
}: {
  courseId: string;
  classes: { id: number; name: string }[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [studentNo, setStudentNo] = useState('');
  // Radix Select 不允许空字符串 value：用 'none' 表示「不分班」
  const [classId, setClassId] = useState('none');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** null = 还没提交；true = 服务端新建了账号 */
  const [created, setCreated] = useState<boolean | null>(null);

  const emailTrimmed = email.trim();
  const emailInvalid = emailTrimmed !== '' && !EMAIL_RE.test(emailTrimmed);
  const missingId = emailTrimmed === '' && studentNo.trim() === '';
  const blocked = emailInvalid || missingId;

  async function submit() {
    if (saving || blocked) return;
    setSaving(true);
    setError('');
    try {
      const body = await apiSend<{ created?: boolean }>(`/api/courses/${courseId}/enrollments`, {
        method: 'POST',
        body: {
          name: name.trim() || undefined,
          email: emailTrimmed || undefined,
          studentNo: studentNo.trim() || undefined,
          classId: classId !== 'none' ? Number(classId) : undefined
        }
      });
      setCreated(body.created === true);
      onDone();
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setSaving(false);
    }
  }

  function close() {
    setOpen(false);
    // 关掉就清空：下一次添加不该带着上一个人的信息
    setName('');
    setEmail('');
    setStudentNo('');
    setClassId('none');
    setError('');
    setCreated(null);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else if (!saving) close();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <UserPlus className="mr-1 h-4 w-4" />
          添加成员
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{created !== null ? '已加入名单' : '添加成员'}</DialogTitle>
          <DialogDescription>
            {created !== null
              ? null
              : '邮箱或学号至少填一个。账号不存在时会自动创建，初始口令随后在名单里设置。'}
          </DialogDescription>
        </DialogHeader>

        {created !== null ? (
          <div className="space-y-3 text-sm">
            <p role="status">
              {created
                ? '账号已创建并加入名单，但还没有口令，目前登录不了。'
                : '这个账号已经存在，已恢复为在册成员。'}
            </p>
            <p className="text-muted-foreground">
              {created
                ? '关闭后在名单里找到这位学生，点「设置口令」把登录口令交给 TA。'
                : '如果这位学生忘记口令，在名单里点「重置口令」。'}
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={close}>
                完成
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="add-member-name">姓名</Label>
              <Input
                id="add-member-name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="add-member-email">邮箱</Label>
              <Input
                id="add-member-email"
                type="email"
                value={email}
                autoComplete="off"
                onChange={(e) => setEmail(e.target.value)}
              />
              {emailInvalid && <p className="text-xs text-destructive">邮箱格式不对</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="add-member-student-no">学号</Label>
              <Input
                id="add-member-student-no"
                maxLength={32}
                value={studentNo}
                onChange={(e) => setStudentNo(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="add-member-class">班级</Label>
              <Select value={classId} onValueChange={setClassId}>
                <SelectTrigger id="add-member-class" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">暂不分班</SelectItem>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {missingId && (
              <p className="text-xs text-muted-foreground">邮箱或学号至少填一个。</p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                添加失败：{error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={close} disabled={saving}>
                取消
              </Button>
              <Button size="sm" disabled={saving || blocked} onClick={() => void submit()}>
                {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
                {saving ? '添加中…' : '加入名单'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
