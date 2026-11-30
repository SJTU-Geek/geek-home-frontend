import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import Reveal from '../components/Reveal';
import Combobox from '../components/Combobox';
import { fetchNavigation, type NavData, type NavSite } from '../api/navigation';
import './Navigation.css';

/* ---------- 常量 ---------- */

/** 与首页「联系我们」区块里的「意见反馈」是同一份问卷：推荐新网站、反馈失效链接都走这里 */
const FEEDBACK_URL = 'https://ssc.sjtu.edu.cn/f/4282a590';

/** 布局、截图预览开关、置顶列表都存在本地浏览器里，不依赖登录 */
const STORAGE_KEY = 'geek-navigation';

/** 与 global.css 的 --nav-h 一致：吸顶的工具栏和截图预览都要避开导航栏 */
const NAV_HEIGHT = 72;

const PREVIEW_WIDTH = 384;
const PREVIEW_DELAY = 180;

/** 停止输入这么久之后再发搜索请求 */
const SEARCH_DEBOUNCE_MS = 200;

const LAYOUTS = [
  { id: 'card', label: '卡片' },
  { id: 'compact', label: '紧凑' },
  { id: 'list', label: '列表' },
] as const;
type Layout = (typeof LAYOUTS)[number]['id'];

interface Prefs {
  layout: Layout;
  /** 鼠标悬停卡片时显示首页截图 */
  preview: boolean;
  /** 置顶网站的 slug，按置顶先后排列 */
  favorites: string[];
}

const DEFAULT_PREFS: Prefs = { layout: 'card', preview: true, favorites: [] };

function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const saved = JSON.parse(raw) as Partial<Prefs>;
    return {
      layout: LAYOUTS.some((l) => l.id === saved.layout)
        ? (saved.layout as Layout)
        : DEFAULT_PREFS.layout,
      preview: typeof saved.preview === 'boolean' ? saved.preview : DEFAULT_PREFS.preview,
      favorites: Array.isArray(saved.favorites)
        ? saved.favorites.filter((s): s is string => typeof s === 'string')
        : [],
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 隐私模式下写不进去就算了，本次访问内仍然生效
  }
}

/* ---------- 搜索结果高亮（搜索本身在服务端完成） ---------- */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把命中的关键词标出来；没有关键词时原样返回 */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0 || !text) return <>{text}</>;
  const parts = text.split(new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi'));
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/** 文本被 CSS 截断（line-clamp / 省略号）时才挂 title，鼠标悬停能看到全文 */
function useTruncated<T extends HTMLElement>(text: string, layout: Layout): [RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setTruncated(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [text, layout]);

  return [ref, truncated];
}

/** 截图预览的落点：优先放在卡片右侧，放不下放左侧，两边都放不下就贴着卡片右下方 */
function placePreview(rect: DOMRect): { top: number; left: number; width: number } {
  const margin = 16;
  const width = Math.min(PREVIEW_WIDTH, window.innerWidth - margin * 2);
  const height = width * 0.625 + 70; // 截图 1280×800，加上下两条栏
  const rightEdge = window.innerWidth - margin;

  let left = rect.right + margin;
  if (left + width > rightEdge) left = rect.left - width - margin;
  let top = rect.top;
  if (left < margin) {
    left = Math.max(margin, rightEdge - width);
    top = rect.top - height - 8;
    if (top < NAV_HEIGHT + margin) top = rect.bottom + 8;
  }
  top = Math.max(NAV_HEIGHT + margin, Math.min(top, window.innerHeight - height - margin));
  return { top, left, width };
}

/* ---------- 图标 ---------- */

function ArrowIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
      <path
        d="M2 8L8 2M8 2H3.5M8 2V6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

function LayoutIcon({ id }: { id: Layout }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      {id === 'card' && (
        <>
          <rect x="1.75" y="2.75" width="12.5" height="10.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M1.75 6.75H14.25" stroke="currentColor" strokeWidth="1.5" />
        </>
      )}
      {id === 'compact' && (
        <>
          <rect x="2.75" y="2.75" width="4" height="4" stroke="currentColor" strokeWidth="1.5" />
          <rect x="9.25" y="2.75" width="4" height="4" stroke="currentColor" strokeWidth="1.5" />
          <rect x="2.75" y="9.25" width="4" height="4" stroke="currentColor" strokeWidth="1.5" />
          <rect x="9.25" y="9.25" width="4" height="4" stroke="currentColor" strokeWidth="1.5" />
        </>
      )}
      {id === 'list' && (
        <>
          <path d="M5.75 3.75H14M5.75 8H14M5.75 12.25H14" stroke="currentColor" strokeWidth="1.5" />
          <rect x="2" y="2" width="3.5" height="3.5" fill="currentColor" />
          <rect x="2" y="6.25" width="3.5" height="3.5" fill="currentColor" />
          <rect x="2" y="10.5" width="3.5" height="3.5" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

function StarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8 1.75l1.85 3.9 4.3.55-3.17 2.98.83 4.27L8 11.33l-3.81 2.12.83-4.27L1.85 6.2l4.3-.55L8 1.75z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </svg>
  );
}

/* ---------- 网站图标 ---------- */

/** 取自站内各处用过的强调色 token，按 slug 哈希取一个，让首字母占位块有区分度又不跳出配色。
    浅色主题下这些 token 会自动换成压深的版本 */
const TINTS = [
  'var(--color-red)', 'var(--color-teal)', 'var(--color-amber)', 'var(--color-blue)',
  'var(--color-rose)', 'var(--color-violet)', 'var(--color-coral)',
];

function monogram(site: NavSite): string {
  const labels = site.host.split(':')[0].split('.');
  // www 这类前缀没有辨识度，取第一个有意义的子域名
  const label = labels.find((l) => l && !/^www\d?$/.test(l)) ?? labels[0] ?? '';
  return (label || site.name).slice(0, 2).toUpperCase();
}

function tint(slug: string): string {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.codePointAt(0)!) % 997;
  return TINTS[hash % TINTS.length];
}

function SiteIcon({ site, size }: { site: NavSite; size: number }) {
  const [failed, setFailed] = useState(false);
  const show = Boolean(site.icon_url) && !failed;
  return (
    <span
      className={`site-icon${show ? ' site-icon--img' : ''}`}
      style={{ '--tint': tint(site.slug), '--size': `${size}px` } as CSSProperties}
      aria-hidden
    >
      {show ? (
        <img
          src={site.icon_url!}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="site-icon__mono">{monogram(site)}</span>
      )}
    </span>
  );
}

/* ---------- 网站卡片 ---------- */

interface SiteCardProps {
  site: NavSite;
  layout: Layout;
  favorite: boolean;
  /** 在导航列表里（而不是只在搜索结果里出现）的网站才能置顶 */
  pinnable: boolean;
  terms: string[];
  /** 搜索结果里标出所属分类 */
  showCategory: boolean;
  onToggleFavorite: (site: NavSite) => void;
  onPreview: (site: NavSite, el: HTMLElement) => void;
  onPreviewEnd: () => void;
}

function SiteCard({
  site,
  layout,
  favorite,
  pinnable,
  terms,
  showCategory,
  onToggleFavorite,
  onPreview,
  onPreviewEnd,
}: SiteCardProps) {
  const displayUrl = site.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const [descRef, truncated] = useTruncated<HTMLParagraphElement>(site.description, layout);

  const icon = <SiteIcon site={site} size={layout === 'card' ? 40 : 32} />;
  const name = (
    <h3 className="site-card__name">
      {/* 链接铺满整张卡片（见 CSS 的 ::after），这样点哪里都能打开网站 */}
      <a className="site-card__link" href={site.url} target="_blank" rel="noopener noreferrer">
        <Highlight text={site.name} terms={terms} />
      </a>
    </h3>
  );
  const description = (
    <p
      ref={descRef}
      className="site-card__desc"
      title={truncated ? site.description : undefined}
    >
      <Highlight text={site.description} terms={terms} />
    </p>
  );
  // 不在导航列表里的网站不给置顶，否则会借用户的置顶栏出现在列表里
  const star = !pinnable ? null : (
    <button
      type="button"
      className={`site-card__fav${favorite ? ' is-active' : ''}`}
      aria-pressed={favorite}
      aria-label={favorite ? `取消置顶 ${site.name}` : `置顶 ${site.name}`}
      title={favorite ? '取消置顶' : '置顶'}
      onClick={() => onToggleFavorite(site)}
    >
      <StarIcon />
    </button>
  );

  if (layout === 'list') {
    return (
      <article
        className={`site-card site-card--list corner${favorite ? ' is-favorite' : ''}`}
        onMouseEnter={(e) => onPreview(site, e.currentTarget)}
        onMouseLeave={onPreviewEnd}
      >
        <div className="site-card__head">
          {icon}
          {name}
          {description}
          {showCategory && <span className="site-card__cat">{site.category_name}</span>}
          <span className="site-card__url">{displayUrl}</span>
          {star}
        </div>
      </article>
    );
  }

  return (
    <article
      className={`site-card site-card--${layout} corner${favorite ? ' is-favorite' : ''}`}
      onMouseEnter={(e) => onPreview(site, e.currentTarget)}
      onMouseLeave={onPreviewEnd}
    >
      <div className="site-card__head">
        {icon}
        {name}
        {star}
      </div>
      {layout === 'card' && description}
      {/* 紧凑布局只放图标和名称，分类标签放不下 */}
      {layout === 'card' && showCategory && (
        <span className="site-card__cat">{site.category_name}</span>
      )}
      {layout === 'card' && (
        <div className="site-card__foot">
          <span className="site-card__url">{displayUrl}</span>
          <span className="site-card__go">
            访问 <ArrowIcon />
          </span>
        </div>
      )}
    </article>
  );
}

/* ---------- 分组 ---------- */

interface NavGroupProps {
  index: string;
  title: ReactNode;
  count: number;
  countLabel: string;
  description?: ReactNode;
}

function NavGroup({ index, title, count, countLabel, description, children }: NavGroupProps & { children: ReactNode }) {
  return (
    <section className="nav-group">
      <header className="nav-group__head">
        <h2 className="nav-group__title">
          <span className={`nav-group__index${index === '★' ? ' nav-group__index--star' : ''}`}>
            {index}
          </span>
          {title}
        </h2>
        <span className="nav-group__line" aria-hidden />
        <span className="nav-group__count">
          {String(count).padStart(2, '0')} {countLabel}
        </span>
      </header>
      {description && <p className="nav-group__desc">{description}</p>}
      {children}
    </section>
  );
}

/* ---------- 截图预览 ---------- */

function SitePreview({ site, top, left, width }: { site: NavSite; top: number; left: number; width: number }) {
  return (
    <div className="site-preview" style={{ top, left, width }} aria-hidden>
      <div className="site-preview__bar">
        <span /><span /><span />
        <em>{site.host}</em>
      </div>
      <img className="site-preview__img" src={site.snapshot_url!} alt="" decoding="async" />
      <div className="site-preview__meta">
        <span>SNAPSHOT</span>
        <span>{site.snapshot_at ? formatDate(site.snapshot_at) : ''}</span>
      </div>
    </div>
  );
}

/* ---------- 页面 ---------- */

interface PreviewState {
  site: NavSite;
  top: number;
  left: number;
  width: number;
}

export default function Navigation() {
  const [data, setData] = useState<NavData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [stuck, setStuck] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  /** 搜索结果（服务端搜索）；null 表示还没拿到过结果 */
  const [results, setResults] = useState<NavSite[] | null>(null);
  /** 当前 results 对应的搜索词，用来判断它是不是已经过时 */
  const [resultsFor, setResultsFor] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchAttempt, setSearchAttempt] = useState(0);

  const searchRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<number | null>(null);
  const canHover = useMemo(
    () => window.matchMedia('(hover: hover) and (pointer: fine)').matches,
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setError(null);
    (async () => {
      const res = await fetchNavigation();
      if (cancelled) return;
      if (res.kind === 'ok') {
        setData(res.data);
      } else if (res.kind === 'error') {
        setError(res.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const trimmedQuery = query.trim();
  const terms = useMemo(
    () => trimmedQuery.toLowerCase().split(/\s+/).filter(Boolean),
    [trimmedQuery],
  );
  const searching = terms.length > 0;

  // 搜索在服务端完成：「仅搜索可见」的网站不在列表数据里，只在搜索结果里和其它网站一起返回。
  // 停止输入片刻后再发请求；搜索词一变就取消还没回来的旧请求，免得旧结果覆盖新结果
  useEffect(() => {
    if (!trimmedQuery) return;
    setSearchError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const res = await fetchNavigation(trimmedQuery, controller.signal);
      if (res.kind === 'ok') {
        setResults(res.data.categories.flatMap((c) => c.sites));
        setResultsFor(trimmedQuery);
      } else if (res.kind === 'error') {
        setSearchError(res.message);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery, searchAttempt]);

  // 其它标签页里改了置顶 / 布局，这里跟着变
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setPrefs(loadPrefs());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 按 / 直接聚焦搜索框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 工具栏吸顶后加毛玻璃背景：用哨兵元素判断是否滚过了 hero
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const io = new IntersectionObserver(
      ([entry]) => setStuck(!entry.isIntersecting),
      { threshold: 0 },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, []);

  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const hidePreview = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    setPreview(null);
  }, []);

  useEffect(() => hidePreview, [hidePreview]); // 卸载时清掉未触发的定时器

  // 预览是按卡片位置算的绝对坐标，页面一滚就会错位
  useEffect(() => {
    if (!preview) return;
    window.addEventListener('scroll', hidePreview, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', hidePreview, true);
  }, [preview, hidePreview]);

  const showPreview = useCallback(
    (site: NavSite, el: HTMLElement) => {
      if (!prefs.preview || !site.snapshot_url) return;
      if (previewTimer.current !== null) window.clearTimeout(previewTimer.current);
      previewTimer.current = window.setTimeout(() => {
        previewTimer.current = null;
        setPreview({ site, ...placePreview(el.getBoundingClientRect()) });
      }, PREVIEW_DELAY);
    },
    [prefs.preview],
  );

  /* ---------- 派生数据 ---------- */

  const sites = useMemo(() => data?.categories.flatMap((c) => c.sites) ?? [], [data]);
  // 只含导航列表里的网站：搜索结果里那些「仅搜索可见」的网站不在其中，所以不能被置顶
  const bySlug = useMemo(() => new Map(sites.map((s) => [s.slug, s])), [sites]);
  // 没有可展示网站的分类不出现在筛选里
  const categories = useMemo(
    () => (data?.categories ?? []).filter((c) => c.sites.length > 0),
    [data],
  );
  const hasSnapshots = useMemo(
    () => sites.some((s) => s.snapshot_url) || (results ?? []).some((s) => s.snapshot_url),
    [sites, results],
  );
  // 搜索词变了但新结果还没回来：先把旧结果压暗，免得看起来像是新搜索词的结果
  const resultsStale = resultsFor !== trimmedQuery;

  const visibleCategories =
    category === 'all' ? categories : categories.filter((c) => c.slug === category);
  // 置顶的网站始终排在最上面，不受分类筛选影响；网站被后台删掉后，残留的置顶自动失效
  const favorites = prefs.favorites.flatMap((slug) => bySlug.get(slug) ?? []);

  const isFavorite = (slug: string) => prefs.favorites.includes(slug);
  const toggleFavorite = (site: NavSite) =>
    updatePrefs({
      favorites: isFavorite(site.slug)
        ? prefs.favorites.filter((s) => s !== site.slug)
        : [...prefs.favorites, site.slug],
    });

  /* ---------- 渲染 ---------- */

  const cardProps = {
    layout: prefs.layout,
    terms,
    showCategory: searching,
    onToggleFavorite: toggleFavorite,
    onPreview: showPreview,
    onPreviewEnd: hidePreview,
  };

  // 浏览时卡片进入视口再渐入；搜索时要的是即时反馈，不做动画
  const renderCards = (list: NavSite[]) =>
    searching
      ? list.map((site) => (
          <SiteCard
            key={site.slug}
            site={site}
            favorite={isFavorite(site.slug)}
            pinnable={bySlug.has(site.slug)}
            {...cardProps}
          />
        ))
      : list.map((site, i) => (
          <Reveal key={site.slug} delay={Math.min(i * 30, 240)}>
            <SiteCard site={site} favorite={isFavorite(site.slug)} pinnable {...cardProps} />
          </Reveal>
        ));

  // 分类用下拉框筛选：分类多起来（十几个）也不用占一整行
  const pad = (n: number) => String(n).padStart(2, '0');
  const categoryOptions = [
    { value: 'all', label: '全部分类', badge: pad(data?.count ?? 0) },
    ...categories.map((c) => ({ value: c.slug, label: c.name, badge: pad(c.sites.length) })),
  ];

  return (
    <div className="navigation">
      {/* ============ HERO ============ */}
      <section className="navigation__hero">
        <div className="navigation__hero-grid" aria-hidden />
        <div className="container navigation__hero-inner">
          <p className="section-eyebrow">// 网址导航 · Navigation</p>
          <h1 className="navigation__title">
            <span className="glitch" data-text="网址导航">
              网址导航
            </span>
          </h1>
          <p className="navigation__desc">
            {data ? (
              <>
                收录 <span className="accent">{data.count}</span> 个校园常用网站
                {favorites.length > 0 ? `，已置顶 ${favorites.length} 个` : ''}。
                点击卡片上的 ☆ 把常用网站置顶。
              </>
            ) : (
              '校园常用网站一站直达。点击卡片上的 ☆ 把常用网站置顶。'
            )}
          </p>
        </div>
      </section>

      {/* ============ 工具栏（吸顶） ============ */}
      <div ref={sentinelRef} className="navigation__sentinel" aria-hidden />
      <div className={`navigation__bar${stuck ? ' is-stuck' : ''}`}>
        <div className="container navigation__bar-main">
          <div className="navigation__bar-primary">
            <div className="navigation__search">
              <span className="navigation__search-icon">
                <SearchIcon />
              </span>
              <input
                ref={searchRef}
                type="text"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                spellCheck={false}
                placeholder="搜索网站、别名或域名…"
                aria-label="搜索网站"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    if (query) setQuery('');
                    else e.currentTarget.blur();
                  }
                }}
              />
              {query ? (
                <button
                  type="button"
                  className="navigation__search-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  ×
                </button>
              ) : (
                <kbd className="navigation__search-kbd" aria-hidden>
                  /
                </kbd>
              )}
            </div>
            {/* 搜索时分类筛选不起作用（结果不分分类），所以选了分类就退出搜索 */}
            <Combobox
              label="分类筛选"
              prefix="分类"
              options={categoryOptions}
              value={category}
              disabled={!data}
              onChange={(slug) => {
                setCategory(slug);
                setQuery('');
              }}
            />
          </div>

          <div className="navigation__bar-secondary">
            <div className="navigation__tools">
              <div className="navigation__seg" role="group" aria-label="布局">
                {LAYOUTS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className={`navigation__seg-btn${prefs.layout === l.id ? ' is-active' : ''}`}
                    aria-pressed={prefs.layout === l.id}
                    onClick={() => updatePrefs({ layout: l.id })}
                  >
                    <LayoutIcon id={l.id} />
                    <span>{l.label}</span>
                  </button>
                ))}
              </div>
              {hasSnapshots && canHover && (
                <button
                  type="button"
                  className={`navigation__tool${prefs.preview ? ' is-active' : ''}`}
                  aria-pressed={prefs.preview}
                  title="鼠标悬停卡片时显示网站首页截图"
                  onClick={() => updatePrefs({ preview: !prefs.preview })}
                >
                  <EyeIcon />
                  <span>截图预览</span>
                </button>
              )}
            </div>

            <a
              className="navigation__feedback"
              href={FEEDBACK_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              推荐网站 <ArrowIcon />
            </a>
          </div>
        </div>
      </div>

      {/* ============ 内容 ============ */}
      <section className="section navigation__body">
        <div className="container">
          {data === null && !error && (
            <div className="nav-grid nav-grid--card" aria-busy aria-label="加载中">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="site-card site-card--skeleton corner">
                  <span className="navigation__sk navigation__sk--icon" />
                  <span className="navigation__sk navigation__sk--text" />
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="navigation__state">
              <p style={{ color: 'var(--color-red)' }}>// failed to load sites: {error}</p>
              <button type="button" className="btn btn--ghost" onClick={() => setAttempt((n) => n + 1)}>
                重试
              </button>
            </div>
          )}

          {data !== null && !error && searching && (
            <NavGroup
              index="//"
              title="搜索结果"
              count={results?.length ?? 0}
              countLabel="MATCHED"
              description={
                <>
                  与 <span className="accent">「{trimmedQuery}」</span> 匹配的网站
                </>
              }
            >
              {searchError ? (
                <div className="navigation__state">
                  <p style={{ color: 'var(--color-red)' }}>// search failed: {searchError}</p>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => setSearchAttempt((n) => n + 1)}
                  >
                    重试
                  </button>
                </div>
              ) : results === null ? (
                <div className="navigation__state" aria-busy>
                  <p>// searching…</p>
                </div>
              ) : results.length > 0 ? (
                <div
                  className={`nav-grid nav-grid--${prefs.layout}${resultsStale ? ' is-stale' : ''}`}
                  aria-busy={resultsStale}
                >
                  {renderCards(results)}
                </div>
              ) : (
                <div className="navigation__empty corner">
                  <p className="navigation__empty-code">
                    // no sites matched &quot;{trimmedQuery}&quot;
                  </p>
                  <p className="navigation__empty-text">
                    没找到想要的网站？告诉我们链接，核对后会尽快补上。
                  </p>
                  <div className="navigation__empty-actions">
                    <a className="btn btn--ghost" href={FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
                      提交网站链接 ↗
                    </a>
                    <button type="button" className="btn btn--ghost" onClick={() => setQuery('')}>
                      清除搜索
                    </button>
                  </div>
                </div>
              )}
            </NavGroup>
          )}

          {data !== null && !error && !searching && (
            <>
              {favorites.length > 0 && (
                <NavGroup index="★" title="已置顶" count={favorites.length} countLabel="PINNED">
                  <div className={`nav-grid nav-grid--${prefs.layout}`}>{renderCards(favorites)}</div>
                </NavGroup>
              )}
              {visibleCategories.map((c, i) => (
                <NavGroup
                  key={c.slug}
                  index={String(i + 1).padStart(2, '0')}
                  title={c.name}
                  count={c.sites.length}
                  countLabel="SITES"
                  description={c.description}
                >
                  <div className={`nav-grid nav-grid--${prefs.layout}`}>{renderCards(c.sites)}</div>
                </NavGroup>
              ))}
            </>
          )}
        </div>
      </section>

      {/* ============ 反馈 ============ */}
      {data !== null && (
        <section className="navigation__footer">
          <div className="container">
            <a className="nav-cta corner" href={FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
              <span className="nav-cta__label">// CONTRIBUTE</span>
              <span className="nav-cta__text">缺少好用的网站，或者链接失效了？欢迎告诉我们</span>
              <span className="nav-cta__arrow">提交反馈 ↗</span>
            </a>
          </div>
        </section>
      )}

      {preview && <SitePreview site={preview.site} top={preview.top} left={preview.left} width={preview.width} />}
    </div>
  );
}
