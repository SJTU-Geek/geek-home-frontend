/**
 * 网址导航相关后端 API 封装。
 * 数据来源：GET /api/sjtu-sites/（Django navigation app 维护），页面和开放 API 共用这一个接口。
 *
 * 搜索在服务端完成：「仅搜索可见」的网站不在列表数据里，只在带 search 的结果里和其它网站一起返回。
 */

export interface NavSite {
  /** 编号（后端 slug），也是收藏偏好的 key */
  slug: string;
  name: string;
  url: string;
  /** 网址里的主机名（含端口） */
  host: string;
  description: string;
  /** 所属分类 */
  category: string;
  category_name: string;
  /** 网站图标，没有抓到时为 null（前端显示首字母占位） */
  icon_url: string | null;
  /** 首页截图（snapshot_sites 命令生成），没有则为 null */
  snapshot_url: string | null;
  snapshot_at: string | null;
  order: number;
}

export interface NavCategory {
  slug: string;
  name: string;
  description: string;
  sites: NavSite[];
}

export interface NavData {
  /** 返回的网站总数 */
  count: number;
  /** 不带 search 时是全部分类；带 search 时只有命中网站的分类 */
  categories: NavCategory[];
}

/** 开放 API 统一响应结构（见后端 openapi/api_response.py） */
interface Envelope<T> {
  success: boolean;
  code: number;
  data: T;
  error_code: string | null;
  message: string;
}

export type FetchNavigationResult =
  | { kind: 'ok'; data: NavData }
  | { kind: 'error'; message: string }
  /** 请求发出后被主动取消（搜索词又变了） */
  | { kind: 'aborted' };

/** 不传 search 取导航列表；传了取搜索结果 */
export async function fetchNavigation(search?: string, signal?: AbortSignal): Promise<FetchNavigationResult> {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  const query = params.toString();
  try {
    const resp = await fetch(`/api/sjtu-sites/${query ? `?${query}` : ''}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!resp.ok) {
      return { kind: 'error', message: `HTTP ${resp.status}` };
    }
    const envelope = (await resp.json()) as Envelope<NavData>;
    if (!envelope.success || !envelope.data) {
      return { kind: 'error', message: envelope.message || `code ${envelope.code}` };
    }
    const data = envelope.data;
    return { kind: 'ok', data: { count: data.count ?? 0, categories: data.categories || [] } };
  } catch (err) {
    if ((err as Error).name === 'AbortError') return { kind: 'aborted' };
    return { kind: 'error', message: (err as Error).message };
  }
}
