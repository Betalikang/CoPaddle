import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ArtifactsPage from '@/app/(dashboard)/dashboard/courses/[id]/artifacts/page';

/**
 * 交付物编辑器（优化方案 H2：反馈说真话 + 离开保护）。
 *
 * 接口事实（lib/services/artifacts.ts 与对应路由）：
 *   GET  /api/courses/[id]/groups、/api/user、/api/courses/[id]        定位「我的组」与角色
 *   GET  /api/groups/[id]/artifacts                                    组内交付物
 *   GET  /api/artifacts/[id]                                           详情（segments / authorStats）
 *   POST /api/artifacts/[id]/versions { segments }                      保存新版本（至少一个段落）；提交后并不阻止继续保存
 *   POST /api/artifacts/[id]/submit                                    仅教师 / 助教 / 队长；只把状态改成 submitted
 *   POST /api/groups/[id]/compile                                      仅教师 / 助教 / 队长
 *   POST /api/groups/[id]/artifacts { title }                           新建
 *
 * 页面此前的问题：
 *   - 小组 / 当前用户读取失败时显示成「你还没有被分到小组」；
 *   - 详情读取失败后仍可加段并保存（会把已有段落覆盖成一段）；
 *   - 没有未保存保护：换一个交付物、点个链接，写的内容直接没了；
 *   - 「提交终稿」单击即生效，提交的可能是上一版内容；文案写「归属冻结」而实现并没有冻结；
 *   - 普通成员也看得到「提交终稿」「汇编终稿」，点了必被拒。
 */

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : String(href)} {...rest}>
      {children}
    </a>
  )
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
      <Suspense fallback={<div>加载中</div>}>{children}</Suspense>
    </SWRConfig>
  );
}

const PARAMS = Promise.resolve({ id: '7' });

const GROUP = {
  id: 501,
  name: '实践小组',
  members: [
    { userId: 101, name: '张三', studentNo: '2024001' },
    { userId: 102, name: '李四', studentNo: '2024002' }
  ]
};

const ARTIFACTS = [
  { id: 900, title: '调研报告', status: 'draft', isFinalDeliverable: true },
  { id: 901, title: '数据分析脚本', status: 'draft' }
];

const DETAILS: Record<number, { segments: { seq: number; kind: string; content: string }[]; authorStats: object }> = {
  900: {
    segments: [
      { seq: 0, kind: 'heading', content: '一、调研背景' },
      { seq: 1, kind: 'paragraph', content: '通过对商圈客流的观察……' }
    ],
    authorStats: { totalWords: 20, byAuthor: { 101: 12, 102: 8 } }
  },
  901: {
    segments: [{ seq: 0, kind: 'paragraph', content: 'import pandas as pd' }],
    authorStats: { totalWords: 4, byAuthor: { 101: 4 } }
  }
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Call = { method: string; url: string; body: unknown };

function stubServer(
  opts: {
    myRole?: string;
    meId?: number;
    failGroups?: boolean;
    failMe?: boolean;
    failList?: boolean;
    failDetail?: boolean | (() => boolean);
    versions?: () => Response;
    submit?: () => Response;
    compile?: () => Response;
    create?: () => Response;
  } = {}
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7') return json(200, { myRole: opts.myRole ?? 'member' });
      if (url === '/api/courses/7/groups') {
        return opts.failGroups ? json(503, { error: '小组服务暂不可用' }) : json(200, { groups: [GROUP] });
      }
      if (url === '/api/user') {
        return opts.failMe ? json(500, { error: '会话服务异常' }) : json(200, { id: opts.meId ?? 101 });
      }
      if (url === '/api/groups/501/artifacts' && method === 'GET') {
        return opts.failList ? json(403, { error: '不属于该小组' }) : json(200, { artifacts: ARTIFACTS });
      }
      if (method === 'GET' && /^\/api\/artifacts\/\d+$/.test(url)) {
        const id = Number(url.split('/').pop());
        const failed = typeof opts.failDetail === 'function' ? opts.failDetail() : opts.failDetail;
        if (failed) return json(500, { error: '读取段落失败' });
        return json(200, DETAILS[id]);
      }
      if (method === 'POST') {
        calls.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
        if (/\/versions$/.test(url)) return opts.versions ? opts.versions() : json(201, { versionNo: 2, diffSummary: '新增 1 段' });
        if (/\/submit$/.test(url)) return opts.submit ? opts.submit() : json(200, { artifact: { id: 900, status: 'submitted' } });
        if (/\/compile$/.test(url)) return opts.compile ? opts.compile() : json(201, { artifact: { id: 999, title: '小组终稿' } });
        if (url === '/api/groups/501/artifacts') {
          return opts.create ? opts.create() : json(201, { artifact: { id: 902, title: '答辩稿' } });
        }
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return calls;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ArtifactsPage params={PARAMS} />, { wrapper });
  });
  return result;
}

/** 打开一个交付物并等它的段落显示出来（编辑器就绪）。 */
async function openArtifact(title: string, firstContent: string) {
  await screen.findByText(title, {}, { timeout: 5000 });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(title) }));
  });
  await screen.findByDisplayValue(firstContent, {}, { timeout: 5000 });
}

const editorButtons = () => screen.getAllByRole('button').filter((b) => /保存版本|提交终稿|添加段/.test(b.textContent ?? ''));

/** 把第一段的正文改掉（产生未保存的修改）。 */
async function editFirstParagraph(text: string) {
  const textarea = screen.getAllByRole('textbox', { name: /段内容/ })[0];
  await act(async () => {
    fireEvent.change(textarea, { target: { value: text } });
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('交付物页：请求失败要说「失败了」', () => {
  it('小组列表读取失败：不是「你还没有被分到小组」', async () => {
    stubServer({ failGroups: true });
    await renderPage();

    expect(await screen.findByText('小组列表加载失败', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/你还没有被分到小组/)).toBeNull();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('当前用户读取失败：说明无法确定所在的小组，可以重试', async () => {
    stubServer({ failMe: true });
    await renderPage();

    expect(await screen.findByText('无法确定你所在的小组', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/你还没有被分到小组/)).toBeNull();
  });

  it('交付物列表读取失败（403）：显示服务端原因与重试', async () => {
    stubServer({ failList: true });
    await renderPage();

    expect(await screen.findByText('交付物加载失败', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('不属于该小组');
  });

  it('段落读取失败：不能加段、不能保存、不能提交（否则会把已有段落覆盖掉）；重试成功后恢复', async () => {
    let fail = true;
    const calls = stubServer({ myRole: 'captain', failDetail: () => fail });
    await renderPage();
    await screen.findByText('调研报告', {}, { timeout: 5000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /调研报告/ }));
    });

    expect(await screen.findByText('段落加载失败', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '添加段' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保存版本' })).toBeNull();
    expect(screen.queryByRole('button', { name: '提交终稿' })).toBeNull();

    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
    });

    expect(await screen.findByDisplayValue('一、调研背景', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加段' })).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe('交付物页：未保存的修改', () => {
  it('改了内容就标明「有未保存的修改」；换一个交付物前先确认', async () => {
    stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    expect(screen.queryByText(/有未保存的修改/)).toBeNull();

    await editFirstParagraph('改过的标题');

    expect(screen.getByText(/有未保存的修改/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /数据分析脚本/ }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('放弃未保存的修改');

    // 留下：修改还在，仍是「调研报告」
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    });
    expect(screen.getByDisplayValue('改过的标题')).toBeTruthy();
    expect(screen.getByText(/有未保存的修改/)).toBeTruthy();
  });

  it('确认放弃：切换过去，编辑器里是另一个交付物的内容', async () => {
    stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    await editFirstParagraph('改过的标题');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /数据分析脚本/ }));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '放弃修改' }));
    });

    expect(await screen.findByDisplayValue('import pandas as pd', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText(/有未保存的修改/)).toBeNull();
  });

  it('没有修改时切换不弹确认', async () => {
    stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /数据分析脚本/ }));
    });

    expect(await screen.findByDisplayValue('import pandas as pd', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('有未保存修改时点站内链接：先确认，不直接跳走', async () => {
    // happy-dom 的 location.assign 可以直接替换（不需要整个换掉 location，
    // 换掉反而会让 location.origin 变成 undefined，站内链接就被当成跨站链接放行了）
    const assign = vi.fn();
    const realAssign = window.location.assign;
    window.location.assign = assign as unknown as typeof window.location.assign;
    stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    await editFirstParagraph('改过的标题');

    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: '课程' }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('放弃未保存的修改');
    expect(assign).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改' }));
    });
    // 站内链接：被解析成绝对地址后再跳转
    expect(assign).toHaveBeenCalledTimes(1);
    expect(String(assign.mock.calls[0][0])).toContain('/dashboard/courses/7');
    window.location.assign = realAssign;
  });

  it('关闭 / 刷新页面前，浏览器会拦一下（beforeunload）', async () => {
    stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);

    await editFirstParagraph('改过的标题');

    const guarded = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(guarded);
    expect(guarded.defaultPrevented).toBe(true);
  });
});

describe('交付物页：保存与提交', () => {
  it('保存：按接口契约提交全部段落；成功后清除「未保存」标记', async () => {
    const calls = stubServer();
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    await editFirstParagraph('改过的标题');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存版本' }));
    });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe('/api/artifacts/900/versions');
    expect(calls[0].body).toEqual({
      segments: [
        { seq: 0, kind: 'heading', content: '改过的标题' },
        { seq: 1, kind: 'paragraph', content: '通过对商圈客流的观察……' }
      ]
    });
    expect((await screen.findByRole('status')).textContent).toContain('已保存 v2');
    await waitFor(() => expect(screen.queryByText(/有未保存的修改/)).toBeNull());
  });

  it('没有改动时「保存版本」不可点；保存失败时修改保留、标记还在、原因可见', async () => {
    const calls = stubServer({
      versions: () => json(400, { error: '至少一个段落', issues: {} })
    });
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    expect((screen.getByRole('button', { name: '保存版本' }) as HTMLButtonElement).disabled).toBe(true);

    await editFirstParagraph('改过的标题');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存版本' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('至少一个段落');
    expect(screen.getByDisplayValue('改过的标题')).toBeTruthy();
    expect(screen.getByText(/有未保存的修改/)).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('提交终稿：先确认；有未保存的修改时先保存再提交', async () => {
    const calls = stubServer({ myRole: 'captain' });
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    await editFirstParagraph('改过的标题');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交终稿' }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('提交前会先保存为一个新版本');
    // 文案如实：不再说「归属冻结」
    expect(dialog.textContent).not.toContain('冻结');
    expect(calls).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '提交终稿' }));
    });

    await waitFor(() =>
      expect(calls.map((c) => c.url)).toEqual([
        '/api/artifacts/900/versions',
        '/api/artifacts/900/submit'
      ])
    );
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('已标记为「已提交」');
    expect(status.textContent).toContain('仍可继续修改');
  });

  it('提交前的保存失败：不提交，原因可见', async () => {
    const calls = stubServer({ myRole: 'captain', versions: () => json(500, { error: '写入失败' }) });
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');
    await editFirstParagraph('改过的标题');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交终稿' }));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '提交终稿' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('写入失败');
    expect(calls.map((c) => c.url)).toEqual(['/api/artifacts/900/versions']);
    expect(screen.getByDisplayValue('改过的标题')).toBeTruthy();
  });

  it('提交被服务端拒绝：原因可见，不显示「已提交」', async () => {
    stubServer({ myRole: 'captain', submit: () => json(409, { error: '课程已归档，只读。' }) });
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交终稿' }));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '提交终稿' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('课程已归档，只读。');
    expect(screen.queryByText(/已标记为「已提交」/)).toBeNull();
  });
});

describe('交付物页：按角色显示动作', () => {
  it('普通成员：没有「提交终稿」「汇编终稿」，并说明由谁来提交', async () => {
    stubServer({ myRole: 'member' });
    await renderPage();

    expect(screen.queryByRole('button', { name: '提交终稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '汇编终稿' })).toBeNull();
    // 提示语在「还没打开交付物」的空态里
    expect(document.body.textContent).toContain('写完后请队长或老师「提交终稿」');

    // 打开之后仍然没有这两个动作
    await openArtifact('调研报告', '一、调研背景');
    expect(screen.queryByRole('button', { name: '提交终稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '汇编终稿' })).toBeNull();
  });

  it('队长：有「提交终稿」「汇编终稿」', async () => {
    stubServer({ myRole: 'captain' });
    await renderPage();
    await openArtifact('调研报告', '一、调研背景');

    expect(screen.getByRole('button', { name: '提交终稿' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '汇编终稿' })).toBeTruthy();
  });

  it('汇编失败：原因可见，不显示「已汇编」', async () => {
    stubServer({ myRole: 'captain', compile: () => json(400, { error: '没有可汇编的交付物' }) });
    await renderPage();
    await screen.findByText('调研报告', {}, { timeout: 5000 });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '汇编终稿' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('没有可汇编的交付物');
  });

  it('新建失败：原因留在对话框里，标题不丢', async () => {
    stubServer({ create: () => json(403, { error: '没有访问权限' }) });
    await renderPage();
    await screen.findByText('调研报告', {}, { timeout: 5000 });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '新建交付物' }));
    });
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '交付物标题' }), {
      target: { value: '答辩稿' }
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    });

    expect((await within(dialog).findByRole('alert')).textContent).toContain('没有访问权限');
    expect((within(dialog).getByRole('textbox', { name: '交付物标题' }) as HTMLInputElement).value).toBe('答辩稿');
  });
});
