import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import ReplansPage from '@/app/(dashboard)/dashboard/courses/[id]/replans/page';
import {
  adoptConsequence,
  adoptResultNote,
  emptyOptionReason,
  optionIsEmpty,
  type ReplanOption
} from '@/app/(dashboard)/dashboard/courses/[id]/replans/replan-options';

/**
 * 重规划中心的三个动作（优化方案 H2：反馈说真话）。
 *
 * 此前这一页是裸 fetch + alert()：
 *   - 网络一断就是未捕获的异常，页面上什么都不显示；
 *   - 采纳接口返回非 JSON 时在 res.json() 处直接抛；
 *   - 采纳是单击即生效，没有任何确认，也不说会改派给谁、取消哪些任务；
 *   - 页面写「采纳后自动改派」「需教师授权并通知双方队长」，而「组间补位」在服务端是空占位，
 *     采纳它什么也不会发生；页面触发时又不带具体任务，「重新分配」永远是空的。
 *
 * 接口事实（lib/services/replan.ts）：
 *   POST /api/groups/[id]/replans                     → 201 { triggered:true, eventId } | 200 { triggered:false, reason }
 *   POST /api/replans/[eventId]/options/[oid]/adopt   → { ok, action, blocked? }；redistribute 队长可采纳，其余仅教师
 *   POST /api/replans/[eventId]/reject { reason }     → { ok:true }（理由进审计）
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

const GROUPS = [{ id: 501, name: '24-1-01', status: 'active', members: [{ userId: 11 }] }];

const REDISTRIBUTE: ReplanOption = {
  id: 1,
  label: '方案A · 重新分配',
  action: 'redistribute',
  payload: [
    { task_id: 10, task_code: 'T-01', chunk: '前半', hours: 2, to_member: 2, to_member_name: '李四' },
    { task_id: 10, task_code: 'T-01', chunk: '后半', hours: 2, to_member: 3, to_member_name: '王五' }
  ],
  costSummary: '工作量变化：李四 +2h、王五 +2h。',
  estImpactDays: '0.5'
};
const SCOPE_CUT: ReplanOption = {
  id: 2,
  label: '方案B · 缩减范围',
  action: 'scope_cut',
  payload: [{ task_id: 11, task_code: 'T-02', title: '附录整理' }],
  costSummary: '可砍 1 项，节省约 2 工时。',
  estImpactDays: '1'
};
const BORROW: ReplanOption = {
  id: 3,
  label: '方案C · 组间补位',
  action: 'borrow_member',
  payload: [],
  costSummary: '需要教师授权：从其他小组借调成员。',
  estImpactDays: '2'
};
/** 页面手动触发（不带具体任务）时服务端实际给出的方案A：空的 */
const EMPTY_REDISTRIBUTE: ReplanOption = { ...REDISTRIBUTE, id: 21, payload: [], costSummary: '组内没有可转移的空档成员。' };

const EVENTS = [
  {
    id: 102,
    groupId: 501,
    groupName: '24-1-01',
    triggerType: 'critical_delay',
    triggerPayload: { delay_days: 3 },
    status: 'pending',
    createdAt: '2026-12-03T08:00:00.000Z',
    options: [EMPTY_REDISTRIBUTE, { ...SCOPE_CUT, id: 22 }, { ...BORROW, id: 23 }]
  },
  {
    id: 101,
    groupId: 501,
    groupName: '24-1-01',
    triggerType: 'member_idle',
    triggerPayload: { delay_days: 1, reject_reason: '工作量没有变化，不需要调整' },
    status: 'rejected',
    createdAt: '2026-12-02T08:00:00.000Z',
    options: []
  },
  {
    id: 100,
    groupId: 501,
    groupName: '24-1-01',
    triggerType: 'manual',
    triggerPayload: { delay_days: 2 },
    status: 'pending',
    createdAt: '2026-12-01T08:00:00.000Z',
    options: [REDISTRIBUTE, SCOPE_CUT, BORROW]
  }
];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Call = { method: string; url: string; body: unknown };

function stubServer(opts: {
  myRole: string;
  meId?: number;
  generate?: () => Response;
  adopt?: () => Response;
  reject?: () => Response;
}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7') return json(200, { myRole: opts.myRole });
      if (url === '/api/courses/7/groups') return json(200, { groups: GROUPS });
      if (url === '/api/courses/7/replans' && method === 'GET') return json(200, { events: EVENTS });
      if (url === '/api/user') return json(200, { id: opts.meId ?? 99 });
      if (method === 'POST') {
        calls.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')) });
        if (url === '/api/groups/501/replans') {
          return opts.generate ? opts.generate() : json(201, { triggered: true, eventId: 103 });
        }
        if (/^\/api\/replans\/\d+\/options\/\d+\/adopt$/.test(url)) {
          return opts.adopt ? opts.adopt() : json(200, { ok: true, action: 'scope_cut' });
        }
        if (/^\/api\/replans\/\d+\/reject$/.test(url)) {
          return opts.reject ? opts.reject() : json(200, { ok: true });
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
    result = render(<ReplansPage params={PARAMS} />, { wrapper });
  });
  await screen.findByText('决策事件', {}, { timeout: 5000 });
  return result;
}

const articleOf = (heading: string | RegExp) => screen.getByText(heading).closest('article') as HTMLElement;
/** 事件按「待决策优先、时间倒序」排列：页面上的第一条是 ev102，带完整三方案的是 ev100。 */
const article100 = () => articleOf(/^手动触发/);
/** 某条事件里的一张方案卡片：从卡片上的方案名往上找。 */
function cardIn(article: HTMLElement, label: string) {
  return within(article).getByText(label).parentElement?.parentElement as HTMLElement;
}
const adoptButton = (card: HTMLElement) =>
  within(card).getByRole('button', { name: '采纳' }) as HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  // happy-dom 没有 alert：补一个「一调用就炸」的，原生弹窗只要出现用例就会失败
  vi.stubGlobal('alert', () => {
    throw new Error('用了原生 alert');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('方案规则（对着服务端的真实行为）', () => {
  it('「重新分配」：系统不拆分任务，几个人选时主责是最后一个——后果里照实说', () => {
    const text = adoptConsequence(REDISTRIBUTE);
    expect(text).toContain('T-01 的主责改为 王五');
    expect(text).toContain('系统不会拆分任务');
    expect(text).toContain('不能撤销');
  });

  it('「缩减范围」：写明取消几个、是哪几个，以及砍不动会怎么说', () => {
    const text = adoptConsequence(SCOPE_CUT);
    expect(text).toContain('会取消 1 个任务：T-02');
    expect(text).toContain('砍不动');
    expect(text).toContain('不能撤销');
  });

  it('空方案：没有内容，并解释为什么', () => {
    expect(optionIsEmpty(EMPTY_REDISTRIBUTE)).toBe(true);
    expect(optionIsEmpty(BORROW)).toBe(true);
    expect(optionIsEmpty(SCOPE_CUT)).toBe(false);
    expect(emptyOptionReason(EMPTY_REDISTRIBUTE)).toContain('没有指定是哪个任务延误');
    expect(emptyOptionReason(BORROW)).toContain('不会自动借调成员');
  });

  it('采纳回执：有任务没能取消时不能只说「已采纳」', () => {
    expect(adoptResultNote(SCOPE_CUT, ['任务 T-03 已完成，不能取消'])).toBe(
      '已采纳「方案B · 缩减范围」，但有 1 项没能取消：任务 T-03 已完成，不能取消'
    );
    expect(adoptResultNote(SCOPE_CUT, [])).toBe('已采纳「方案B · 缩减范围」，1 个任务已取消。');
    expect(adoptResultNote(SCOPE_CUT, undefined)).toContain('1 个任务已取消');
    expect(adoptResultNote(REDISTRIBUTE, undefined)).toContain('主责已按方案改派');
  });
});

describe('触发重规划', () => {
  it('成功：按接口契约提交，并在按钮下方说明已生成', async () => {
    const calls = stubServer({ myRole: 'teacher' });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '触发重规划' }));
    });

    await waitFor(() =>
      expect(calls).toEqual([
        { method: 'POST', url: '/api/groups/501/replans', body: { triggerType: 'manual', delayDays: 2 } }
      ])
    );
    expect((await screen.findByRole('status')).textContent).toContain('已生成这一组的决策包');
  });

  it('服务端说没达到阈值：把原因说出来，不弹原生框', async () => {
    stubServer({
      myRole: 'teacher',
      generate: () => json(200, { triggered: false, reason: '未达到触发阈值' })
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '触发重规划' }));
    });

    expect((await screen.findByRole('alert')).textContent).toBe('没有生成决策包：未达到触发阈值');
  });

  it('被拒（归档课程）：原因显示出来，页面还在', async () => {
    stubServer({ myRole: 'teacher', generate: () => json(409, { error: '课程已归档，只读。' }) });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '触发重规划' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('课程已归档，只读。');
    expect(screen.getByText('决策事件')).toBeTruthy();
  });

  it('网络断开：说「没有生成」，不是一声不响', async () => {
    stubServer({
      myRole: 'teacher',
      generate: () => Promise.reject(new TypeError('Failed to fetch')) as unknown as Response
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '触发重规划' }));
    });

    expect((await screen.findByRole('alert')).textContent).toContain('没有生成决策包');
    // 按钮恢复可用，可以重试
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '触发重规划' }) as HTMLButtonElement).disabled).toBe(false)
    );
  });
});

describe('采纳方案', () => {
  it('先确认：写明取消哪个任务、不能撤销；取消确认不发请求', async () => {
    const calls = stubServer({ myRole: 'teacher' });
    await renderPage();

    await act(async () => {
      fireEvent.click(adoptButton(cardIn(article100(), '方案B · 缩减范围')));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('会取消 1 个任务：T-02');
    expect(dialog.textContent).toContain('不能撤销');
    expect(calls).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    });

    expect(calls).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('确认后按接口契约提交；有任务没能取消时如实说', async () => {
    const calls = stubServer({
      myRole: 'teacher',
      adopt: () =>
        json(200, { ok: true, action: 'scope_cut', blocked: ['任务 T-03 已完成，不能取消'] })
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(adoptButton(cardIn(article100(), '方案B · 缩减范围')));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '采纳' }));
    });

    expect(calls).toEqual([{ method: 'POST', url: '/api/replans/100/options/2/adopt', body: null }]);
    expect((await screen.findByRole('status')).textContent).toBe(
      '已采纳「方案B · 缩减范围」，但有 1 项没能取消：任务 T-03 已完成，不能取消'
    );
  });

  it('采纳被拒：确认框不关，原因留在框里', async () => {
    stubServer({ myRole: 'teacher', adopt: () => json(403, { error: '无权采纳该方案' }) });
    await renderPage();

    await act(async () => {
      fireEvent.click(adoptButton(cardIn(article100(), '方案B · 缩减范围')));
    });
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '采纳' }));
    });

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('没有采纳：无权采纳该方案');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('采纳接口返回非 JSON（502）：同样是框内的一句原因', async () => {
    stubServer({
      myRole: 'teacher',
      adopt: () => new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/html' } })
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(adoptButton(cardIn(article100(), '方案B · 缩减范围')));
    });
    await act(async () => {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '采纳' }));
    });

    // 修复前：res.json() 在这里抛 SyntaxError，用户看到的是页面卡死
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain('没有采纳');
  });

  it('没有内容的方案不能采纳，卡片上写明原因', async () => {
    stubServer({ myRole: 'teacher' });
    await renderPage();

    const emptyA = cardIn(articleOf(/^关键路径延误/), '方案A · 重新分配');
    expect(adoptButton(emptyA).disabled).toBe(true);
    expect(emptyA.textContent).toContain('没有指定是哪个任务延误');

    const borrow = cardIn(articleOf(/^关键路径延误/), '方案C · 组间补位');
    expect(adoptButton(borrow).disabled).toBe(true);
    expect(borrow.textContent).toContain('不会自动借调成员');
    expect(borrow.textContent).toContain('不会通知两个组的队长');
  });

  it('队长：「重新分配」可以采纳，「缩减范围」只有教师能采纳', async () => {
    stubServer({ myRole: 'captain', meId: 11 });
    await renderPage();

    const full = articleOf(/^手动触发/);
    expect(adoptButton(cardIn(full, '方案A · 重新分配')).disabled).toBe(false);
    expect(within(full).getAllByText('需教师采纳').length).toBeGreaterThan(0);
    expect(adoptButton(cardIn(full, '方案B · 缩减范围')).disabled).toBe(true);
  });
});

describe('拒绝方案', () => {
  async function openRejectBox() {
    const article = articleOf(/^手动触发/);
    await act(async () => {
      fireEvent.click(within(article).getByRole('button', { name: '拒绝全部方案' }));
    });
    return article;
  }

  it('必须填理由；提交后收起并说明', async () => {
    const calls = stubServer({ myRole: 'teacher' });
    await renderPage();
    const article = await openRejectBox();

    const confirm = () => within(article).getByRole('button', { name: '确认拒绝' }) as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    fireEvent.change(within(article).getByRole('textbox', { name: '拒绝理由' }), {
      target: { value: '工作量没有变化' }
    });
    await act(async () => {
      fireEvent.click(confirm());
    });

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', url: '/api/replans/100/reject', body: { reason: '工作量没有变化' } }])
    );
    expect((await screen.findByRole('status')).textContent).toContain('已拒绝这一事件的全部方案');
    expect(within(article).queryByRole('textbox', { name: '拒绝理由' })).toBeNull();
  });

  it('拒绝失败：原因贴在理由框旁，已写的理由不丢', async () => {
    stubServer({ myRole: 'teacher', reject: () => json(400, { error: '该重规划已处理，无法驳回' }) });
    await renderPage();
    const article = await openRejectBox();

    fireEvent.change(within(article).getByRole('textbox', { name: '拒绝理由' }), {
      target: { value: '已经写好的理由' }
    });
    await act(async () => {
      fireEvent.click(within(article).getByRole('button', { name: '确认拒绝' }));
    });

    const error = await within(article).findByRole('alert');
    expect(error.textContent).toBe('没有拒绝：该重规划已处理，无法驳回');
    expect((within(article).getByRole('textbox', { name: '拒绝理由' }) as HTMLTextAreaElement).value).toBe(
      '已经写好的理由'
    );
  });

  it('已拒绝的事件显示出当时写的理由', async () => {
    stubServer({ myRole: 'teacher' });
    await renderPage();

    expect(within(articleOf(/^成员失联/)).getByText('拒绝理由：工作量没有变化，不需要调整')).toBeTruthy();
  });
});

describe('重规划：触发对象与深链（H3）', () => {
  it('事件显示是哪个任务触发的（预警页里那条链路要看「因为什么」）', async () => {
    const withTask = {
      ...EVENTS[0],
      id: 104,
      createdAt: '2026-12-04T08:00:00.000Z',
      triggerTask: { code: 'T-03', title: '数据清洗脚本' }
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        const method = init?.method ?? 'GET';
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/groups') return json(200, { groups: GROUPS });
        if (url === '/api/courses/7/replans' && method === 'GET') {
          return json(200, { events: [withTask, ...EVENTS] });
        }
        if (url === '/api/user') return json(200, { id: 99 });
        throw new Error(`测试未 stub 的请求：${method} ${url}`);
      })
    );
    await renderPage();

    const article = screen.getAllByText(/^关键路径延误/)[0].closest('article') as HTMLElement;
    expect(within(article).getByText(/触发任务：/).textContent).toContain('T-03');
    expect(within(article).getByText(/触发任务：/).textContent).toContain('数据清洗脚本');
    // 手动触发的事件没有对象，不显示
    expect(within(article100()).queryByText(/触发任务：/)).toBeNull();
  });

  it('深链 ?groupId=：教师触发目标直接选中那个组，参数随即清掉', async () => {
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : String((input as Request).url);
        const method = init?.method ?? 'GET';
        if (url === '/api/courses/7') return json(200, { myRole: 'teacher' });
        if (url === '/api/courses/7/groups') {
          return json(200, {
            groups: [GROUPS[0], { id: 502, name: '24-1-02', status: 'active', members: [{ userId: 12 }] }]
          });
        }
        if (url === '/api/courses/7/replans' && method === 'GET') return json(200, { events: [] });
        if (url === '/api/user') return json(200, { id: 99 });
        if (method === 'POST') {
          posts.push(url);
          return json(201, { triggered: true, eventId: 1 });
        }
        throw new Error(`测试未 stub 的请求：${method} ${url}`);
      })
    );
    // 预警页「去处理」带过来的地址
    window.history.replaceState({}, '', '/dashboard/courses/7/replans?groupId=502');
    await act(async () => {
      render(<ReplansPage params={PARAMS} />, { wrapper });
    });
    await screen.findByText('还没有重规划事件', {}, { timeout: 5000 });

    const trigger = screen.getByRole('button', { name: '触发重规划' }) as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(false), { timeout: 5000 });
    await act(async () => {
      fireEvent.click(trigger);
    });

    // 请求打到了深链指定的组，而不是默认的第一个组
    await waitFor(() => expect(posts).toEqual(['/api/groups/502/replans']));
    // 参数被清掉：再点站内链接不会带着旧 query
    expect(window.location.search).toBe('');
    window.history.replaceState({}, '', '/');
  });
});
