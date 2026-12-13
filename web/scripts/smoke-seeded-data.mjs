/**
 * 三角色浏览器冒烟（造数据验收，2026-12-05）。
 *
 * 用 dev-token 签 cookie 直接以教师 / 队长 / 队员身份访问本地 dev 服务，
 * 断言四个新做的 H0–H4 页面在新数据下真的有东西：
 *   教师：课程工作台（四门课）、课程首页（全班计划状态总览点名未建计划的组）、
 *         重规划中心（触发对象显示）、贡献账本（申诉处理栏）
 *   队长：任务页（流转按钮）、我的部分
 *   队员：课程工作台「现在要做的」
 *
 * 运行：node scripts/smoke-seeded-data.mjs（web 目录下，服务需已启动）
 * 浏览器：复用 scripts/lib/playwright.mjs 的解析（PERF_PLAYWRIGHT_PATH 或本地 node_modules）
 */
import { resolveBaseUrl, normalizeSessionCookie, loadChromium, resolveChromePath } from './lib/playwright.mjs';
import { execSync } from 'node:child_process';

const BASE = resolveBaseUrl();
const teacherId = 457;
const captainId = 497;
const memberId = 483;

function cookie(userId) {
  const raw = execSync(`npx tsx scripts/dev-token.ts ${userId} --cookie`, {
    cwd: process.cwd(),
    encoding: 'utf8'
  }).trim();
  return normalizeSessionCookie(raw);
}

const chromium = await loadChromium();
const browser = await chromium.launch({
  executablePath: resolveChromePath(),
  headless: true
});

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

async function withUser(userId, role, fn) {
  const ctx = await browser.newContext();
  await ctx.addCookies([
    { name: 'session', value: cookie(userId), url: BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(25000);
  try {
    await fn(page, ctx);
  } finally {
    await ctx.close();
  }
}

/** 读正文前先等水合（SWR 客户端取数渲染），否则拿到的是骨架/空文本。 */
async function bodyOf(page, url, waitText) {
  await page.goto(url);
  await page.waitForLoadState('domcontentloaded');
  if (waitText) {
    // 等具体内容出现（dev 模式首编译 + SWR 取数可达数秒）
    await page
      .waitForFunction(
        (t) => document.body && document.body.innerText.includes(t),
        waitText,
        { timeout: 30000 }
      )
      .catch(() => null);
  } else {
    await page
      .waitForFunction(() => document.body && document.body.innerText.length > 40, null, { timeout: 20000 })
      .catch(() => null);
  }
  await page.waitForTimeout(1000);
  return (await page.textContent('body')) || '';
}

// ---------- 教师 ----------
await withUser(teacherId, 'teacher', async (page) => {
  // 1. 课程工作台：四门课都在
  const names = ['数字图像处理', '数据库技术', '数字音视频处理', '操作系统'];
  const body = await bodyOf(page, `${BASE}/dashboard`);
  for (const n of names) check(`教师·工作台看到「${n}」`, body.includes(n));
  check('教师·课程均为进行中（非草稿）', !body.includes('草稿') || !/我的课程[\s\S]{0,200}草稿/.test(body));

  // 2. 课程首页（数字图像处理）：全班计划状态总览 + 未建计划的组被点名
  const digiUrl = await page
    .locator('a[href^="/dashboard/courses/"]', { hasText: '数字图像处理' })
    .first()
    .getAttribute('href');
  check('教师·课程行链接语义（href 可直接取）', Boolean(digiUrl?.startsWith('/dashboard/courses/')), digiUrl ?? '');
  const home = await bodyOf(page, `${BASE}${digiUrl}`, '全班计划状态');
  check('教师·课程首页有「全班计划状态」', home.includes('全班计划状态'));
  check(
    '教师·总览点名未建计划的组',
    /还没有任务计划/.test(home),
    (home.match(/\d+ 个组还没有任务计划/) || [''])[0]
  );

  // 3. 重规划中心：事件带触发任务
  const replans = await bodyOf(page, `${BASE}${digiUrl}/replans`, '触发任务：');
  check('教师·重规划中心有事件', /待决策|已采纳|已拒绝/.test(replans));
  check('教师·重规划显示触发任务', replans.includes('触发任务：'));

  // 4. 贡献账本：申诉处理栏 + 均分线
  const contrib = await bodyOf(page, `${BASE}${digiUrl}/contributions`, '均分线');
  check('教师·贡献账本加载', contrib.includes('贡献账本'));
  check('教师·申诉处理栏非空', /条待处理|待处理/.test(contrib));
  check('教师·均分线显示', /均分线/.test(contrib));
});

// ---------- 队长 ----------
await withUser(captainId, 'captain', async (page) => {
  // 队长的课程（captain 在 DIGI201 第 1 组）——排除「新建课程」入口
  const dash = await bodyOf(page, `${BASE}/dashboard`);
  void dash;
  const links = await page
    .locator('a[href^="/dashboard/courses/"]:not([href$="/new"])')
    .all();
  const courseHref = links.length > 0 ? await links[0].getAttribute('href') : null;
  check('队长·工作台有课程', Boolean(courseHref && courseHref !== '/dashboard/courses/new'), courseHref ?? '');

  // 任务页：清单 + 流转入口（等契约面板渲染——它最靠后，到了说明整页都到了）
  const tasks = await bodyOf(page, `${BASE}${courseHref}/tasks`, '协作契约');
  check('队长·任务页加载', /任务与依赖|任务清单|任务看板/.test(tasks));
  check('队长·有流转控件（下拉或按钮）', /流转|开始进行|确认完成|提交审阅/.test(tasks));
  check('队长·契约面板', /协作契约|签署/.test(tasks));

  // 我的部分
  const mine = await bodyOf(page, `${BASE}/dashboard/my-tasks`);
  check('队长·我的部分加载', mine.includes('我的部分'));
});

// ---------- 队员 ----------
await withUser(memberId, 'member', async (page) => {
  const body = await bodyOf(page, `${BASE}/dashboard`);
  // member 在 DIGI201；首页「现在要做的」按课显示待办
  check(
    '队员·首页「现在要做的」有内容或说明',
    /现在要做的|都没有待办任务/.test(body),
    (body.match(/T\d+「[^」]+」[^，。\n]*/) || [''])[0]
  );

  // 队员贡献账本（只看自己的区间）：直接访问。注意侧边栏有「我的部分」等课程内入口
  // （href 形如 /dashboard/courses/37/tasks），不能拿第一行了——要纯课程根路径。
  await page.waitForTimeout(500);
  const courseLinks = await page
    .locator('a[href^="/dashboard/courses/"]')
    .all();
  let memberCourse = null;
  for (const l of courseLinks) {
    const h = await l.getAttribute('href');
    if (/^\/dashboard\/courses\/\d+$/.test(h)) {
      memberCourse = h;
      break;
    }
  }
  if (memberCourse) {
    const contrib = await bodyOf(page, `${BASE}${memberCourse}/contributions`, '均分线');
    check('队员·贡献账本（自己的区间）', contrib.includes('贡献账本') || contrib.includes('区间'));
  } else {
    check('队员·贡献账本（自己的区间）', false, '未找到课程根链接');
  }
});

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n==== ${results.length - failed.length}/${results.length} PASS ====`);
if (failed.length) {
  console.log('FAILED:', failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
