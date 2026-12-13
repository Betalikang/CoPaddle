import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import CourseSettingsPage from '@/app/(dashboard)/dashboard/courses/[id]/settings/page';

/**
 * 分组策略页「保存后表单显示的必须是保存后的值」的回归测试。
 *
 * 原来保存成功后只调 router.refresh() 并把表单状态清空：router.refresh() 不会让 SWR
 * 重新取数，表单于是回到缓存里保存前的旧值，状态条却写着「已保存」。
 * 实测：组数 8 改 12 并保存，PATCH 发出的确实是 12，输入框却回到 8。
 * 此时再改任何一项保存，发出的就是「旧值 + 这次改动」，上一次的其它改动被写回旧值。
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

const SAVED = {
  groupCount: 8,
  minGroupSize: 3,
  maxGroupSize: 6,
  wSkillCover: '1.20',
  wWeakTie: '0.80',
  wBalance: '1.00',
  wHistoryAvoid: '1.00',
  wArtifact: '0.50',
  wProcess: '0.30',
  wPeer: '0.20',
  fairShareThreshold: '0.14',
  delayTriggerDays: 2,
  idleTriggerDays: 3
};

type Settings = typeof SAVED;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** 模拟服务端：保存后的值记下来，之后的 GET 返回新值。 */
function stubServer(initial: Settings) {
  let stored = initial;
  const patches: Settings[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7' && method === 'GET') return json(200, { myRole: 'teacher' });
      if (url === '/api/courses/7/settings' && method === 'GET') {
        return json(200, { settings: stored, myRole: 'teacher' });
      }
      if (url === '/api/courses/7/settings' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? 'null')) as Settings;
        patches.push(body);
        stored = body;
        // 真实接口返回的就是落库后的整行
        return json(200, { settings: stored });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    })
  );
  return { patches };
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<CourseSettingsPage params={PARAMS} />, { wrapper });
  });
  await screen.findByDisplayValue('8', {}, { timeout: 5000 });
  return result;
}

function numberInputs(): HTMLInputElement[] {
  // 第一分区的三个数字框依次是：建议组数、每组最少、每组最多
  return screen.getAllByRole('spinbutton') as HTMLInputElement[];
}

function groupCountInput(): HTMLInputElement {
  return numberInputs()[0];
}

async function changeGroupCount(value: string) {
  await changeNumberInput(0, value);
}

async function changeNumberInput(index: number, value: string) {
  await act(async () => {
    fireEvent.change(numberInputs()[index], { target: { value } });
  });
}

async function clickSave() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存分组策略' }));
  });
  await waitFor(() => expect(screen.getByText('已保存')).toBeTruthy(), { timeout: 5000 });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('分组策略：保存后的表单取值', () => {
  it('保存成功后输入框停留在新值，而不是回弹到保存前的值', async () => {
    const { patches } = stubServer(SAVED);
    await renderPage();

    await changeGroupCount('12');
    await clickSave();

    expect(patches[0].groupCount).toBe(12);
    expect(groupCountInput().value).toBe('12');
  });

  it('连续两次保存：第二次不会把第一次已保存的其它改动写回旧值', async () => {
    const { patches } = stubServer(SAVED);
    await renderPage();

    // 第一次同时改组数和每组最少人数
    await changeGroupCount('12');
    await changeNumberInput(1, '4');
    await clickSave();
    expect(patches[0]).toMatchObject({ groupCount: 12, minGroupSize: 4 });

    // 第二次只改组数。修复前表单在第一次保存后已回弹到旧值（8 / 3），
    // 所以这次会把 minGroupSize: 3 一起发出去，覆盖掉刚保存的 4。
    await changeGroupCount('16');
    await clickSave();

    expect(patches).toHaveLength(2);
    expect(patches[1]).toMatchObject({ groupCount: 16, minGroupSize: 4 });
    expect(groupCountInput().value).toBe('16');
    expect(numberInputs()[1].value).toBe('4');
  });

  it('保存后继续修改：状态条回到「有未保存的更改」，不再挂着「已保存」', async () => {
    stubServer(SAVED);
    await renderPage();

    await changeGroupCount('12');
    await clickSave();
    expect(screen.getByText('已保存')).toBeTruthy();

    await changeGroupCount('14');
    expect(screen.queryByText('已保存')).toBeNull();
    expect(screen.getByText('有未保存的更改')).toBeTruthy();
  });

  it('保存失败：保留表单里的改动并显示原因，不显示「已保存」', async () => {
    vi.mocked(fetch).mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as Request).url);
      const method = init?.method ?? 'GET';
      if (url === '/api/courses/7' && method === 'GET') return json(200, { myRole: 'teacher' });
      if (url === '/api/courses/7/settings' && method === 'GET') {
        return json(200, { settings: SAVED, myRole: 'teacher' });
      }
      if (url === '/api/courses/7/settings' && method === 'PATCH') {
        return json(409, { error: '课程已归档，只读。' });
      }
      throw new Error(`测试未 stub 的请求：${method} ${url}`);
    });
    await renderPage();

    await changeGroupCount('12');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存分组策略' }));
    });

    await waitFor(() => expect(screen.getByText('课程已归档，只读。')).toBeTruthy());
    expect(screen.queryByText('已保存')).toBeNull();
    expect(groupCountInput().value).toBe('12');
  });
});
