/**
 * 名单 CSV 的客户端解析、预检与文件解码（纯函数，不碰库）。
 *
 * 规则与服务端 importEnrollmentsCsv 保持一致：表头 name,email,student_no,class_name
 * （大小写不敏感），email 列必须有且每行必填，其余列可省略。
 *
 * 为什么要做预检：此前文件一选就直接导入，导入完才发现有几行被跳过；
 * 提示里还写着「已存在的学生自动跳过，不覆盖」，而服务端实际会更新这些人的班级与状态。
 * 预检把「会被跳过 / 会被更新 / 会新增」在导入之前摆出来。
 */

export type RosterCsvRow = {
  /** 行号：与服务端报告里的 row 同口径（第 1 行是表头） */
  line: number;
  name: string;
  email: string;
  studentNo: string;
  className: string;
};

export type RosterPreflight = {
  valid: RosterCsvRow[];
  invalid: { line: number; email: string }[];
  /** 空文件、缺表头这类让整份文件无法导入的问题 */
  fatal: string | null;
};

/** 名单里已有的成员，用来判断某一行是「新增」还是「更新」。 */
export type RosterExisting = {
  email: string;
  studentNo: string | null;
  name: string | null;
  className: string | null;
};

export type RosterImportPlan = RosterPreflight & {
  toAdd: RosterCsvRow[];
  /** 已在名单里：服务端会更新其班级与状态，不是跳过 */
  toUpdate: (RosterCsvRow & { existingName: string | null; willChangeClass: boolean })[];
};

/** 与服务端同一个校验式 */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** 与服务端 splitCsvLine 相同的简易 CSV 行切分（支持双引号包裹的逗号字段）。 */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseRosterCsv(text: string): RosterPreflight {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return { valid: [], invalid: [], fatal: '空文件' };

  const header = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const iName = col('name');
  const iEmail = col('email');
  const iStudentNo = col('student_no');
  const iClassName = col('class_name');
  if (iEmail === -1) return { valid: [], invalid: [], fatal: '缺少 email 列表头' };

  const valid: RosterCsvRow[] = [];
  const invalid: { line: number; email: string }[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const email = (cols[iEmail] ?? '').trim();
    if (!email || !EMAIL_RE.test(email)) {
      invalid.push({ line: i + 1, email });
      continue;
    }
    valid.push({
      line: i + 1,
      email,
      name: iName >= 0 ? (cols[iName] ?? '').trim() : '',
      studentNo: iStudentNo >= 0 ? (cols[iStudentNo] ?? '').trim() : '',
      className: iClassName >= 0 ? (cols[iClassName] ?? '').trim() : ''
    });
  }
  return { valid, invalid, fatal: null };
}

/**
 * 把预检结果分成「新增 / 更新」。
 * 与服务端同一口径：学号优先（同一个人换了邮箱时学号命中的才是同一个学生），其次邮箱。
 */
export function planRosterImport(
  preflight: RosterPreflight,
  existing: RosterExisting[]
): RosterImportPlan {
  const byStudentNo = new Map(existing.filter((e) => e.studentNo).map((e) => [e.studentNo, e]));
  const byEmail = new Map(existing.map((e) => [e.email.toLowerCase(), e]));
  const toAdd: RosterCsvRow[] = [];
  const toUpdate: RosterImportPlan['toUpdate'] = [];
  for (const row of preflight.valid) {
    const hit =
      (row.studentNo ? byStudentNo.get(row.studentNo) : undefined) ??
      byEmail.get(row.email.toLowerCase());
    if (!hit) {
      toAdd.push(row);
      continue;
    }
    // 班级只在本次给了值、且与现状不同的情况下才会变
    toUpdate.push({
      ...row,
      existingName: hit.name,
      willChangeClass: row.className !== '' && row.className !== (hit.className ?? '')
    });
  }
  return { ...preflight, toAdd, toUpdate };
}

/**
 * 读 CSV 文件。Excel 在中文系统上导出的 CSV 通常是 GBK 编码，按 UTF-8 读会全是乱码，
 * 表头对不上，服务端只会回一句「缺少 email 列表头」。
 * 先按严格 UTF-8 解；解不出来（或出现替换字符）就按 GBK 解。
 */
export async function decodeCsvFile(
  file: Blob
): Promise<{ text: string; encoding: 'utf-8' | 'gbk' }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const body = bytes.subarray(start);
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(body);
    if (!utf8.includes('\uFFFD')) return { text: utf8, encoding: 'utf-8' };
  } catch {
    // 不是合法的 UTF-8：多半是 GBK
  }
  return { text: new TextDecoder('gbk').decode(body), encoding: 'gbk' };
}
