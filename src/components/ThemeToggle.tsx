import { useSyncExternalStore } from 'react';
import { getTheme, subscribeTheme, toggleTheme } from '../theme';
import './ThemeToggle.css';

/**
 * 深色 / 浅色主题切换。两个图标都渲染在 DOM 里，由 CSS 按当前主题
 * 决定显示哪一个 —— 切换时是一个旋转淡入而不是瞬间替换。
 */
export default function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const isDark = theme === 'dark';
  const label = isDark ? '切换到浅色主题' : '切换到深色主题';

  return (
    <button
      type="button"
      className={`theme-toggle${isDark ? ' is-dark' : ''}`}
      onClick={toggleTheme}
      aria-label={label}
      title={label}
    >
      <svg
        className="theme-toggle__icon theme-toggle__icon--sun"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        aria-hidden
      >
        <circle cx="8" cy="8" r="2.75" />
        <path d="M8 1.25v1.5M8 13.25v1.5M1.25 8h1.5M13.25 8h1.5M3.23 3.23l1.06 1.06M11.71 11.71l1.06 1.06M12.77 3.23l-1.06 1.06M4.29 11.71l-1.06 1.06" />
      </svg>
      <svg
        className="theme-toggle__icon theme-toggle__icon--moon"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M13.5 8.9A5.5 5.5 0 1 1 7.1 2.5a4.3 4.3 0 0 0 6.4 6.4Z" />
      </svg>
    </button>
  );
}
