import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import {
  loginNextUrl,
  logoutNextUrl,
  type ApiAuth,
  type ApiEndpoint,
  type ApiGroup,
} from '../../api/openApi';
import type { Me } from '../../api/wikiContrib';

export const AUTH_BADGE: Record<ApiAuth, { label: string; cls: string }> = {
  none: { label: '公开', cls: 'ok' },
  session: { label: '需登录', cls: 'warn' },
  api_key: { label: 'Api-Key', cls: 'mute' },
};

interface EndpointItemProps {
  endpoint: ApiEndpoint;
  active: boolean;
  onClick: () => void;
}

/** 接口条目：桌面侧边栏与窄屏选择弹窗共用 */
export function EndpointItem({ endpoint, active, onClick }: EndpointItemProps) {
  return (
    <button
      type="button"
      className={`api-side__item ${active ? 'is-active' : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={onClick}
    >
      <span className={`api-method api-method--${endpoint.method.toLowerCase()}`}>
        {endpoint.method}
      </span>
      <span className="api-side__item-name">{endpoint.name}</span>
      {endpoint.auth !== 'none' && (
        <span className="api-side__lock">{AUTH_BADGE[endpoint.auth].label}</span>
      )}
    </button>
  );
}

interface AuthStatusProps {
  authPhase: 'loading' | 'anon' | 'user';
  me: Me | null;
  /** 登录 / 退出后回跳时保持选中的接口 */
  slug: string;
}

/** 登录状态区：桌面侧边栏底部与窄屏选择弹窗页脚共用 */
export function AuthStatus({ authPhase, me, slug }: AuthStatusProps) {
  return (
    <div className="api-side__auth">
      {authPhase === 'loading' && <span className="api-side__auth-note">…</span>}
      {authPhase === 'anon' && (
        <>
          <span className="api-side__auth-note api-side__auth-note--anon">○ 未登录</span>
          <a className="api-side__auth-link" href={loginNextUrl(slug)}>jAccount 登录</a>
        </>
      )}
      {authPhase === 'user' && (
        <>
          <span className="api-side__auth-note api-side__auth-note--user">
            ● 已登录为：{me?.display_name || me?.sjtu_account || '未知用户'}
          </span>
          <a className="api-side__auth-link" href={logoutNextUrl(slug)}>退出登录</a>
        </>
      )}
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled])';

interface EndpointPickerModalProps {
  groups: ApiGroup[];
  activeSlug: string;
  onSelect: (slug: string) => void;
  onClose: () => void;
  /** 打开弹窗的触发按钮，关闭后焦点回到它上面 */
  triggerRef: RefObject<HTMLButtonElement>;
  footer?: ReactNode;
}

/** 窄屏下的接口选择弹窗（桌面端用侧边栏） */
export default function EndpointPickerModal({
  groups,
  activeSlug,
  onSelect,
  onClose,
  triggerRef,
  footer,
}: EndpointPickerModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';

    // 打开时把当前接口滚到可视区域中间，焦点移入弹窗
    const body = bodyRef.current;
    const current = body?.querySelector<HTMLElement>('[aria-current="true"]');
    if (body && current) {
      body.scrollTop +=
        current.getBoundingClientRect().top - body.getBoundingClientRect().top
        - body.clientHeight / 2 + current.clientHeight / 2;
    }
    dialogRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      // Tab 在弹窗内循环，不跑到背景页面
      if (e.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKeyDown);
      triggerRef.current?.focus();
    };
  }, [onClose, triggerRef]);

  return (
    <div
      className="api-picker"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="api-picker__dialog"
        role="dialog"
        aria-modal="true"
        aria-label="选择接口"
        tabIndex={-1}
        ref={dialogRef}
      >
        <header className="api-picker__head">
          <div>
            <span className="api-card__label">// endpoints</span>
            <h2 className="api-picker__title">选择接口</h2>
          </div>
          <button type="button" className="api-panel__close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="api-picker__body" ref={bodyRef}>
          {groups.map((g) => (
            <div key={g.slug} className="api-side__group">
              <h3 className="api-picker__group-title">{g.name}</h3>
              <ul className="api-side__list">
                {g.endpoints.map((ep) => (
                  <li key={ep.slug}>
                    <EndpointItem
                      endpoint={ep}
                      active={ep.slug === activeSlug}
                      onClick={() => onSelect(ep.slug)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {footer && <div className="api-picker__foot">{footer}</div>}
      </div>
    </div>
  );
}
