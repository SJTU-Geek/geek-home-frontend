#!/usr/bin/env node
/**
 * 主题对比度审计：在真实页面里检查"文字压在什么底色上"是否可读。
 *
 * 用法（另开一个终端先 `pnpm dev`）：
 *   pnpm audit:contrast
 *   node scripts/audit-contrast.mjs --base http://127.0.0.1:5173 --themes light --no-mobile --json report.json
 *
 * 首次运行需要装浏览器：pnpm exec playwright install chromium
 *
 * 做什么：
 *   - 静态状态：遍历所有带自身文字的元素，沿祖先链合成出实际背景色（含半透明层），
 *     与文字色算 WCAG 对比度
 *   - 悬停态：逐个悬停每个可交互元素再算一遍
 *   - 激活 / 展开态：筛选 chip、布局切换、展开的产品卡片、在线调试浮窗、移动端菜单
 *   - 深浅两个主题 × 桌面 / 移动端
 *
 * 两级结果：
 *   !!  饱和色底 + 对比度不足 4.5（比如红底配了深色字）—— 一定是 bug，退出码 1
 *       低对比度（正文 < 4.5，大字号 < 3）—— 供人工复核，不影响退出码
 *
 * 已知且有意保留的低对比度：卡片上的水印数字、深色主题里的红色点缀文字、
 * 产品卡"访问项目"用的是后端下发的产品配色。
 *
 * 依赖后端在跑（/api、/media）才有真实数据；没起也能跑，只是覆盖到的页面状态更少。
 * 贡献中心需要登录，这里把 /auth/me 拦成一份登录态示例数据；
 * 文章页在仓库里没有文章数据时注入一段示例正文。
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

/* ---------- 参数 ---------- */

const USAGE = `用法: node scripts/audit-contrast.mjs [--base URL] [--themes light,dark] [--no-mobile] [--json FILE]

  --base URL     dev server 地址，默认 http://127.0.0.1:5173
  --themes LIST  审计哪些主题，默认 light,dark
  --no-mobile    跳过移动端
  --json FILE    把原始结果写到文件`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { base: 'http://127.0.0.1:5173', themes: 'light,dark', mobile: true, json: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`${a} 后面缺少参数`);
      return argv[++i];
    };
    if (a === '--base') opts.base = next().replace(/\/$/, '');
    else if (a === '--themes') opts.themes = next();
    else if (a === '--no-mobile') opts.mobile = false;
    else if (a === '--json') opts.json = next();
    else if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else fail(`未知参数: ${a}`);
  }
  const themes = opts.themes.split(',').map((t) => t.trim()).filter(Boolean);
  if (!themes.length || themes.some((t) => t !== 'light' && t !== 'dark')) {
    fail(`--themes 只接受 light、dark，收到: ${opts.themes}`);
  }
  return { ...opts, themes };
}

/* ---------- 常量 ---------- */

/** 与 src/theme.ts 的 STORAGE_KEY 一致：审计靠它指定主题 */
const THEME_KEY = 'geek-theme';

const INTERACTIVE = "a, button, [role='button'], [role='tab'], [role='option'], summary";

/** 冻结过渡和动画：悬停态立即生效，不用等 0.2–0.3s 的 transition */
const FREEZE_CSS =
  '*, *::before, *::after { transition: none !important; animation: none !important; }';

/** 贡献中心是登录后才有的页面：未登录会整页跳去 jAccount */
const ME_MOCK = {
  authenticated: true,
  user: {
    sjtu_account: 'zhangsan',
    real_name: '张三',
    display_name: '张三',
    identity: 'student',
    student_number: '2024080001',
    college: '电子信息与电气工程学院',
    uuid: 'u-1',
    github_username: 'zhangsan',
    github_profile_url: 'https://github.com/zhangsan',
    github_bound_at: '2026-03-01T10:00:00Z',
  },
  wiki: {
    total_score: 128,
    contributions: [
      { date: '2026-03-02', entry: '新增词条：思源湖', score: 20 },
      { date: '2026-03-05', entry: '修订：东上院', score: 8 },
      { date: null, entry: '早期贡献', score: 100 },
    ],
  },
};

/** 注入到 404 文章页里的示例正文，覆盖 ArticleRenderer.css 的各种排版 */
const ARTICLE_SAMPLE = `
<h2>二级标题 <code>inline</code></h2>
<p>段落：<strong>加粗</strong>、<em>斜体</em>、<a href="#">链接</a>、<code>inline code</code>。正文一段。</p>
<h3>三级标题</h3>
<ul><li>无序列表一</li><li>无序列表二</li></ul>
<ol><li>有序列表一</li><li>有序列表二</li></ol>
<blockquote><p>引用块文字</p></blockquote>
<pre><code>GET /api/weather/?campus=minhang&amp;days=3</code></pre>
<table><thead><tr><th>参数</th><th>类型</th></tr></thead><tbody><tr><td>campus</td><td>string</td></tr></tbody></table>
<hr /><div class="article-centered"><p>居中诗化段</p></div>
<div class="article-signature"><p>撰稿：技术部</p></div>`;

/**
 * 在页面里执行：对 root 子树里每个"自身带文字"的元素算对比度，返回低于阈值的。
 * root 为 null 时审整个页面。
 *
 * 背景色沿祖先链收集半透明层再逐层合成；解析不了的颜色格式单独返回，由调用方报错。
 * 这个函数会被序列化到页面里执行，不能引用外面任何变量。
 */
function auditInPage(root) {
  const rootEl = root || document.body;
  if (!rootEl) return { flags: [], unparsed: [] };
  const unparsed = new Set();

  // 支持 rgb(r g b / a)、rgb(r, g, b)、rgba(r, g, b, a)，以及 Chromium 把 color-mix()
  // 计算值序列化成的 color(srgb r g b / a)
  const parse = (s) => {
    s = (s || '').trim();
    let m = /^rgba?\(\s*([^)]+?)\s*\)$/.exec(s);
    if (m) {
      const [rgb, slash] = m[1].split('/');
      const p = rgb.trim().split(/[,\s]+/).filter(Boolean).map(Number);
      if (p.length < 3 || p.slice(0, 3).some(Number.isNaN)) return null;
      return { r: p[0], g: p[1], b: p[2], a: slash !== undefined ? Number(slash) : p[3] !== undefined ? p[3] : 1 };
    }
    m = /^color\(srgb\s+([^)]+)\)$/.exec(s);
    if (m) {
      const [rgb, slash] = m[1].split('/');
      const [r, g, b] = rgb.trim().split(/\s+/).map(Number);
      return { r: r * 255, g: g * 255, b: b * 255, a: slash !== undefined ? Number(slash) : 1 };
    }
    return null;
  };
  const lin = (c) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (t, b) => ({
    r: t.r * t.a + b.r * (1 - t.a),
    g: t.g * t.a + b.g * (1 - t.a),
    b: t.b * t.a + b.b * (1 - t.a),
    a: 1,
  });
  const ratio = (x, y) => {
    const a = lum(x);
    const b = lum(y);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const fmt = (c) => `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };

  // 实际背景：从元素往上找到第一层不透明底色，再把上面的半透明层逐层合成上去
  const bgOf = (el) => {
    const layers = [];
    let gradient = false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') gradient = true;
      const raw = cs.backgroundColor;
      const c = parse(raw);
      if (!c) unparsed.add(raw);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 0.999) break;
      }
    }
    let cur = layers.length ? layers[layers.length - 1] : WHITE;
    if (cur.a < 1) cur = over(cur, WHITE);
    for (let i = layers.length - 2; i >= 0; i--) cur = over(layers[i], cur);
    return { color: cur, gradient };
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o;
  };
  const ownText = (el) => {
    let t = '';
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent;
    return t.replace(/\s+/g, ' ').trim();
  };
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 3; e = e.parentElement) {
      const cls =
        typeof e.className === 'string' && e.className.trim()
          ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.')
          : '';
      parts.unshift(e.tagName.toLowerCase() + cls);
      if (e === rootEl) break;
    }
    return parts.join(' > ');
  };

  const flags = [];
  for (const el of [rootEl, ...rootEl.querySelectorAll('*')]) {
    if (el.closest('svg, script, style, [aria-hidden="true"]')) continue;
    const text = ownText(el);
    if (!text) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    // 还没 reveal 出来的、禁用的、压暗的元素不代表最终观感
    if (opacityOf(el) < 0.9) continue;
    const parsedFg = parse(cs.color);
    if (!parsedFg) unparsed.add(cs.color);
    const bg = bgOf(el);
    let fg = parsedFg || { r: 0, g: 0, b: 0, a: 1 };
    if (fg.a < 1) fg = over(fg, bg.color);
    const cr = ratio(fg, bg.color);
    const size = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    if (cr >= need) continue;
    // 饱和色底（品牌红、状态色这类实心底）上的字要么白要么深色，但必须读得清；
    // 读不清就是"底色和字色配错了"，不是普通的低对比度
    const bgc = bg.color;
    const saturated = Math.max(bgc.r, bgc.g, bgc.b) - Math.min(bgc.r, bgc.g, bgc.b) > 80;
    flags.push({
      text: text.slice(0, 30),
      ratio: Math.round(cr * 100) / 100,
      need,
      size,
      fg: fmt(fg),
      bg: fmt(bgc),
      path: path(el),
      gradient: bg.gradient,
      wrong: saturated && cr < 4.5,
    });
  }
  return { flags, unparsed: [...unparsed] };
}

/* ---------- Node 侧 ---------- */

const opts = parseArgs(process.argv.slice(2));
const unparsedColors = new Set();
/** 所有原始结果：{ theme, viewport, page, state, ...flag } */
const all = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** root 为 null 时审整个页面 */
async function audit(page, root, meta) {
  const { flags, unparsed } = await page.evaluate(auditInPage, root);
  for (const u of unparsed) unparsedColors.add(u);
  for (const f of flags) all.push({ ...meta, ...f });
}

/** 审某个元素的子树。元素在等待期间被卸载时 elementHandle() 返回 null，那就不审，别悄悄退成审整个页面 */
async function auditAt(page, locator, meta) {
  const handle = await locator.elementHandle();
  if (handle !== null) await audit(page, handle, meta);
}

/** 等接口回来；滚一遍触发 Reveal，再回到顶部 */
async function settle(page) {
  await page.addStyleTag({ content: FREEZE_CSS });
  try {
    await page.waitForLoadState('networkidle', { timeout: 8000 });
  } catch {
    // 有长连接 / 慢接口时不阻塞
  }
  await page.evaluate(async () => {
    const h = document.documentElement.scrollHeight;
    for (let y = 0; y < h; y += 500) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
  });
  // Reveal 进入视口后还会按 delay（最长 360ms）再加 class
  await sleep(800);
}

/** 把元素滚到视口中间再悬停，避开顶部吸顶的导航栏；悬停不了（被盖住等）就跳过 */
async function hover(locator) {
  try {
    if (!(await locator.isVisible())) return false;
    await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await locator.hover({ timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

async function auditHovered(page, locator, meta) {
  if (!(await hover(locator))) return;
  await sleep(60);
  await auditAt(page, locator, meta);
}

/** 逐个悬停页面里所有可交互元素，审计悬停态下它子树里的文字 */
async function hoverAudit(page, meta) {
  const items = page.locator(INTERACTIVE);
  const n = await items.count();
  for (let i = 0; i < n; i++) {
    await auditHovered(page, items.nth(i), { ...meta, state: 'hover' });
  }
}

/** 依次点击一组切换按钮（筛选 chip、布局…），每点一个审计一遍它自己 */
async function clickEachThenAudit(page, selector, meta) {
  const items = page.locator(selector);
  const n = await items.count();
  for (let i = 0; i < n; i++) {
    const b = items.nth(i);
    try {
      if (!(await b.isVisible())) continue;
      await b.click({ timeout: 1500 });
    } catch {
      continue;
    }
    await sleep(200);
    await auditAt(page, b, { ...meta, state: 'clicked' });
  }
}

/* ---------- 各页面 ---------- */

const PAGES = {
  async home(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    await hoverAudit(page, meta);
  },

  async products(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    await clickEachThenAudit(page, '.filter-chip', meta);
    await hoverAudit(page, meta);
    // 展开态：详情、特色列表、CTA，以及里面各个按钮的悬停
    const cards = page.locator('.product-card');
    const n = await cards.count();
    for (let i = 0; i < n; i++) {
      const card = cards.nth(i);
      try {
        await card.locator('.product-card__toggle').first().click({ timeout: 1500 });
      } catch {
        continue;
      }
      await sleep(250);
      await auditAt(page, card, { ...meta, state: 'card open' });
      const inner = card.locator('a, button');
      const m = await inner.count();
      for (let j = 0; j < m; j++) {
        await auditHovered(page, inner.nth(j), { ...meta, state: 'card open + hover' });
      }
    }
  },

  async news(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    await clickEachThenAudit(page, '.filter-chip', meta);
    await hoverAudit(page, meta);
  },

  async article(page, meta) {
    // 仓库里没有文章数据时借助 404 页注入示例正文
    await page.evaluate((html) => {
      const root = document.querySelector('.news-article--missing');
      if (!root) return;
      root.innerHTML =
        `<div class="container news-article__container" style="padding-top:150px"><div class="article-body">${html}</div>` +
        '<div class="news-article__footer"><div class="news-article__nav">' +
        '<a class="news-article__nav-card" href="#"><span class="news-article__nav-label">← 上一篇 / older</span><span class="news-article__nav-title">上一篇标题</span></a>' +
        '<a class="news-article__nav-card news-article__nav-card--next" href="#"><span class="news-article__nav-label">下一篇 / newer →</span><span class="news-article__nav-title">下一篇标题</span></a>' +
        '</div></div></div>';
    }, ARTICLE_SAMPLE);
    await sleep(100);
    await audit(page, null, { ...meta, state: 'default' });
    await hoverAudit(page, meta);
  },

  async about(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    await hoverAudit(page, meta);
  },

  async navigation(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });

    await page.locator('.combobox__trigger').click({ timeout: 1500 });
    await sleep(150);
    await auditAt(page, page.locator('.combobox'), { ...meta, state: 'combobox open' });
    const options = page.locator('.combobox__option');
    const optionCount = await options.count();
    for (let i = 0; i < optionCount; i++) {
      await auditHovered(page, options.nth(i), { ...meta, state: 'combobox open + hover' });
    }
    await page.keyboard.press('Escape');
    await sleep(100);

    await clickEachThenAudit(page, '.navigation__seg-btn', meta);
    await hoverAudit(page, meta);

    // 搜索命中的高亮
    await page.fill('.navigation__search input', '交大');
    await sleep(900);
    const grid = page.locator('.nav-grid').first();
    if (await grid.count()) await auditAt(page, grid, { ...meta, state: 'search' });
    await page.fill('.navigation__search input', '');
    await sleep(500);

    // 悬停卡片弹出的截图预览浮层
    const card = page.locator('.site-card').nth(2);
    const box = await card.boundingBox();
    if (box) {
      await page.mouse.move(box.x + 40, box.y + 40);
      await sleep(500);
      const preview = page.locator('.site-preview');
      if (await preview.count()) await auditAt(page, preview, { ...meta, state: 'preview' });
    }
  },

  async 'open-api'(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    // 每个端点的参数表、徽章、响应模型都不一样，逐个点开
    const endpoints = page.locator('.api-side__item');
    const n = Math.min(await endpoints.count(), 8);
    for (let i = 0; i < n; i++) {
      try {
        await endpoints.nth(i).click({ timeout: 1500 });
      } catch {
        continue;
      }
      await sleep(250);
      await audit(page, null, { ...meta, state: 'endpoint' });
    }
    await hoverAudit(page, meta);

    try {
      await page.getByRole('button', { name: '在线调试' }).first().click({ timeout: 1500 });
    } catch {
      return;
    }
    await sleep(300);
    const panel = page.locator('.api-panel');
    await auditAt(page, panel, { ...meta, state: 'try panel' });
    const controls = panel.locator('a, button, select, input');
    const m = await controls.count();
    for (let j = 0; j < m; j++) {
      await auditHovered(page, controls.nth(j), { ...meta, state: 'try panel + hover' });
    }
  },

  async wiki(page, meta) {
    await audit(page, null, { ...meta, state: 'default' });
    await hoverAudit(page, meta);
  },
};

/** [名称, 路径, 审计函数, 是否需要拦截 /auth/me] */
const DESKTOP_PAGES = [
  ['home', '/', 'home', false],
  ['products', '/products', 'products', false],
  ['news', '/news', 'news', false],
  ['article', '/news/__audit__', 'article', false],
  ['about', '/about', 'about', false],
  ['navigation', '/navigation', 'navigation', false],
  ['open-api', '/open-api', 'open-api', false],
  ['wiki', '/products/wiki/contrib', 'wiki', true],
];

/* ---------- 移动端 ---------- */

async function mobileHome(page, meta) {
  await audit(page, null, { ...meta, state: 'default' });
  await page.locator('.nav__toggle').click({ timeout: 1500 });
  await sleep(150);
  const menu = page.locator('.nav__menu');
  await auditAt(page, menu, { ...meta, state: 'menu open' });
  const links = menu.locator('a');
  const n = await links.count();
  for (let i = 0; i < n; i++) {
    await auditHovered(page, links.nth(i), { ...meta, state: 'menu open + hover' });
  }
}

async function mobileNavigation(page, meta) {
  await audit(page, null, { ...meta, state: 'default' });
  await hoverAudit(page, meta);
}

const MOBILE_PAGES = [
  ['home', '/', mobileHome],
  ['navigation', '/navigation', mobileNavigation],
];

/* ---------- 报告 ---------- */

function report(meta, findings) {
  // 同一元素在不同操作下重复命中：按 (文字, 前景, 背景, 路径) 去重
  const seen = new Set();
  const groups = new Map();
  for (const f of findings) {
    const key = [f.text, f.fg, f.bg, f.path].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const gkey = [f.path, f.fg, f.bg, f.state].join('|');
    const g = groups.get(gkey);
    if (g) {
      g.n += 1;
      if (g.texts.length < 2 && !g.texts.includes(f.text)) g.texts.push(f.text);
    } else {
      groups.set(gkey, { ...f, n: 1, texts: [f.text] });
    }
  }
  const items = [...groups.values()].sort(
    (a, b) => Number(b.wrong) - Number(a.wrong) || a.ratio - b.ratio,
  );
  const wrong = items.filter((f) => f.wrong).length;
  console.log(
    `\n===== ${meta.theme} / ${meta.viewport} / ${meta.page}: ${wrong} 处配错字色，${items.length - wrong} 组低对比度 =====`,
  );
  for (const f of items) {
    console.log(
      `  ${f.wrong ? '!!' : '  '} ${f.ratio.toFixed(2).padStart(5)} (need ${f.wrong ? 4.5 : f.need})` +
        ` fg=${f.fg.padEnd(18)} bg=${f.bg.padEnd(18)} ${String(Math.round(f.size)).padStart(4)}px` +
        ` ${f.gradient ? 'G' : ' '} x${String(f.n).padEnd(3)} [${f.path}] ${JSON.stringify(f.texts)} @${f.state}`,
    );
  }
  return { wrong, low: items.length - wrong };
}

/* ---------- 主流程 ---------- */

async function openPage(browser, path, theme, mobile, mockMe) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  });
  // 在页面脚本之前写入主题选择：走的是"用户手动选过"这条路径
  await context.addInitScript(({ key, value }) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // 隐私模式下写不进去
    }
  }, { key: THEME_KEY, value: theme });
  const page = await context.newPage();
  if (mockMe) {
    await page.route('**/auth/me', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ME_MOCK) }),
    );
  }
  await page.goto(opts.base + path, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await settle(page);
  return { context, page };
}

const browser = await chromium.launch({ headless: true });
const summaries = [];
try {
  for (const theme of opts.themes) {
    for (const mobile of opts.mobile ? [false, true] : [false]) {
      const viewport = mobile ? 'mobile' : 'desktop';
      for (const [name, path, run, mockMe] of mobile ? MOBILE_PAGES : DESKTOP_PAGES) {
        const meta = { theme, viewport, page: name };
        const before = all.length;
        const { context, page } = await openPage(browser, path, theme, mobile, mockMe);
        try {
          if (typeof run === 'string') await PAGES[run](page, meta);
          else await run(page, meta);
        } finally {
          await context.close();
        }
        summaries.push(report(meta, all.slice(before)));
      }
    }
  }
} catch (err) {
  const message = String(err && err.message ? err.message : err);
  if (/ECONNREFUSED|net::ERR_CONNECTION/.test(message)) {
    console.error(`\n连不上 ${opts.base}。先在另一个终端跑 pnpm dev，或用 --base 指定地址。`);
    process.exit(2);
  }
  throw err;
} finally {
  await browser.close();
}

if (opts.json) {
  writeFileSync(opts.json, JSON.stringify({ base: opts.base, findings: all }, null, 2));
  console.log(`\n原始结果已写入 ${opts.json}`);
}

const wrong = summaries.reduce((s, r) => s + r.wrong, 0);
const low = summaries.reduce((s, r) => s + r.low, 0);
let failed = false;
if (unparsedColors.size) {
  // 解析不了就悄悄当成"没有背景"会算出错误结论，所以必须当失败处理
  failed = true;
  console.error('\n有不认识的颜色的格式，审计结果不可信，需要更新脚本里的 parse()：');
  for (const c of unparsedColors) console.error(`  ${c}`);
}
if (wrong) {
  failed = true;
  console.error(`\n✗ ${wrong} 处"饱和色底配了读不清的字色"，见上面标 !! 的行`);
} else {
  console.log('\n✓ 没有发现饱和色底配错字色');
}
console.log(`  另有 ${low} 组低对比度供人工复核（水印、深色主题的红色点缀等属于已知保留项）`);
process.exit(failed ? 1 : 0);
