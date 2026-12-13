import { describe, it, expect } from 'vitest';
import {
  decodeCsvFile,
  parseRosterCsv,
  planRosterImport,
  splitCsvLine,
  type RosterExisting
} from '@/lib/roster-csv';

/**
 * 名单 CSV 的解析、预检与解码（优化方案 H1：CSV 只按 UTF-8 读、没有导入前预检、
 * 提示写着「跳过不覆盖」而实际会更新）。
 *
 * 解析规则与服务端 importEnrollmentsCsv 一致；预检的行号与服务端报告里的 row 同口径。
 */

const EXISTING: RosterExisting[] = [
  { email: 'lishuo@example.edu', studentNo: '24321101404', name: '李烁', className: '数媒本24-1' }
];

describe('splitCsvLine / parseRosterCsv', () => {
  it('支持双引号包裹的逗号与转义的引号', () => {
    expect(splitCsvLine('"张,三",zhangsan@example.com,20260001,"说""你好""')).toEqual([
      '张,三',
      'zhangsan@example.com',
      '20260001',
      '说"你好"'
    ]);
  });

  it('表头大小写不敏感；带 BOM 也能读', () => {
    const plan = parseRosterCsv(
      '\uFEFFName,EMAIL,student_no,class_name\n张三,zhangsan@example.com,20260001,数媒本24-1\n'
    );
    expect(plan.fatal).toBeNull();
    expect(plan.valid).toEqual([
      { line: 2, name: '张三', email: 'zhangsan@example.com', studentNo: '20260001', className: '数媒本24-1' }
    ]);
  });

  it('email 缺列 → 整份文件无法导入；空行被忽略', () => {
    expect(parseRosterCsv('name,student_no\n张三,20260001').fatal).toBe('缺少 email 列表头');
    expect(parseRosterCsv('').fatal).toBe('空文件');
    expect(parseRosterCsv('name,email\n\n张三,zhangsan@example.com\n').valid).toHaveLength(1);
  });

  it('email 为空或格式不对的行会被挑出来，并带上与服务端一致的行号', () => {
    const plan = parseRosterCsv(
      ['name,email', '张三,zhangsan@example.com', '李四,not-an-email', '王五,', '赵六,zhaoliu@example.com'].join('\n')
    );
    expect(plan.valid.map((r) => r.email)).toEqual(['zhangsan@example.com', 'zhaoliu@example.com']);
    expect(plan.invalid).toEqual([
      { line: 3, email: 'not-an-email' },
      { line: 4, email: '' }
    ]);
  });
});

describe('planRosterImport：新增还是更新', () => {
  it('按学号优先、其次邮箱判断是否已在名单里；班级有变化才标记', () => {
    const plan = planRosterImport(
      parseRosterCsv(
        [
          'name,email,student_no,class_name',
          // 学号命中：换了邮箱、换了班级 → 更新，且会改班级
          '李烁,new@example.com,24321101404,数媒本24-2',
          // 邮箱命中、班级相同 → 更新，但不改班级
          '李烁,lishuo@example.edu,,数媒本24-1',
          // 邮箱命中、本次没给班级 → 不改班级
          '李烁,LISHUO@example.edu,,',
          // 都没命中 → 新增
          '张心露,zhangxinlu@example.com,24321101430,数媒本24-1'
        ].join('\n')
      ),
      EXISTING
    );

    expect(plan.toAdd.map((r) => r.email)).toEqual(['zhangxinlu@example.com']);
    expect(plan.toUpdate).toHaveLength(3);
    expect(plan.toUpdate.map((u) => u.willChangeClass)).toEqual([true, false, false]);
    expect(plan.toUpdate[0].existingName).toBe('李烁');
  });
});

describe('decodeCsvFile：UTF-8 与 GBK', () => {
  it('合法的 UTF-8 按 UTF-8 读，并去掉 BOM', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('name,email\n')]);
    const decoded = await decodeCsvFile(new Blob([bytes]));
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.text).toBe('name,email\n');
  });

  it('GBK 文件（Excel 在中文系统上导出的常见格式）不会被读成乱码', async () => {
    // 「张三」的 GBK 编码是 D5 C5 C8 FD（不是合法的 UTF-8 序列），后面接 ASCII 的 ",zhang"
    const gbkBytes = new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x7a, 0x68, 0x61, 0x6e, 0x67]);
    const decoded = await decodeCsvFile(new Blob([gbkBytes]));
    expect(decoded.encoding).toBe('gbk');
    expect(decoded.text).toBe('张三,zhang');
  });
});
