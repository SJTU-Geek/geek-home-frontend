/**
 * 主题状态：深色 / 浅色。
 *
 * 优先级：localStorage 里的手动选择 > 系统偏好。
 * 应用方式是给 <html> 挂 data-theme，CSS 按它切换 token（见 global.css）。
 *
 * 首帧之前 index.html 里有一段内联脚本做同样的判断，避免先画出一帧错误的
 * 主题再跳变 —— 改这里的规则（存储键、取值、颜色）时要同步改那边。
 */

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'geek-theme';
const THEME_ATTR = 'data-theme';

/** 与 global.css 两个主题的 --color-bg 保持一致，用于给浏览器 UI 着色 */
const THEME_COLOR: Record<Theme, string> = {
  dark: '#1d211c',
  light: '#f6f7f5',
};

/** 切换时颜色过渡的时长，与 global.css 里 .theme-switching 的 transition 对应 */
const SWITCH_MS = 320;

const listeners = new Set<(theme: Theme) => void>();
const media = window.matchMedia('(prefers-color-scheme: light)');
let initialized = false;
let switchTimer = 0;

function readStored(): Theme | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    // 隐私模式下读不到：当作没选过，跟随系统
    return null;
  }
}

function systemTheme(): Theme {
  return media.matches ? 'light' : 'dark';
}

/** 当前应该用的主题：手动选择优先，否则跟随系统 */
function resolveTheme(): Theme {
  return readStored() ?? systemTheme();
}

function applyTheme(theme: Theme, animate: boolean): void {
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const changed = root.getAttribute(THEME_ATTR) !== theme;

  root.setAttribute(THEME_ATTR, theme);
  meta?.setAttribute('content', THEME_COLOR[theme]);

  // 过渡用的 class 只挂一小会儿，常驻会拖慢所有悬停 / 动画的响应
  if (animate && changed) {
    root.classList.add('theme-switching');
    window.clearTimeout(switchTimer);
    switchTimer = window.setTimeout(
      () => root.classList.remove('theme-switching'),
      SWITCH_MS,
    );
  }
}

function sync(animate: boolean): void {
  const theme = resolveTheme();
  applyTheme(theme, animate);
  listeners.forEach((fn) => fn(theme));
}

/** 页面入口调用一次：应用主题，并开始监听系统偏好和其他标签页的变化 */
export function initTheme(): void {
  if (initialized) return;
  initialized = true;
  sync(false);
  // 用户没有手动选过时，系统切换深浅色这里跟着变
  media.addEventListener('change', () => sync(true));
  window.addEventListener('storage', (e) => {
    // key 为 null 是 localStorage.clear()
    if (e.key === STORAGE_KEY || e.key === null) sync(true);
  });
}

/** 当前生效的主题 */
export function getTheme(): Theme {
  return document.documentElement.getAttribute(THEME_ATTR) === 'light'
    ? 'light'
    : 'dark';
}

export function setTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // 写不进去就算了，本次访问内仍然生效
  }
  sync(true);
}

export function toggleTheme(): void {
  setTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

export function subscribeTheme(listener: (theme: Theme) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
