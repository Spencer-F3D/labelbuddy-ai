/**
 * ============================================================================
 * Worker 路由行為：未知的 `/api/*` 必須回 JSON 404（AC-5 / BF-11）
 * ============================================================================
 *
 * 【這一支在防什麼】
 *   `wrangler.toml` 設了 `not_found_handling = "single-page-application"`，
 *   所以只要請求掉到靜態資源那一層，找不到的路徑就會拿到**一份 HTML 首頁**
 *   （狀態碼 200）。`GET /api/typo` 原本就是這樣：前端 `response.json()`
 *   當場拋錯 → 使用者看到「系統忙碌中」，除錯的人看到一堆 HTML。
 *
 *   本機 `server.ts` 早在 2026-11-30 就補了 JSON 404，但 Worker 沒有 ——
 *   於是同一支客戶端在本機拿 404 JSON、在線上拿 200 HTML。
 *   這種「本機對、線上錯」只有部署後才看得到，用單元測試釘住它最划算。
 *
 * 【為什麼可以直接呼叫 worker 的 fetch】
 *   Worker 的進入點是 `export default { fetch(request, env) }` ——
 *   就是一個純函式。在 Node 裡給它一個 `Request` 與假的 `env` 就能跑，
 *   不需要 wrangler、不需要 miniflare。
 *
 *   `env.ASSETS` 刻意**不提供**：這樣才驗得到「API 404 是在碰靜態資源之前
 *   就決定好的」。如果哪天有人把這段搬到 ASSETS 之後，這些測試會失敗 ——
 *   那正是它該失敗的時候（SPA fallback 會先把 404 吃掉）。
 */
import { describe, expect, it } from 'vitest';
import worker from '../../worker';

const env = {} as never;

function fetchPath(pathname: string, method = 'GET'): Promise<Response> {
  return worker.fetch(new Request(`https://example.com${pathname}`, { method }), env);
}

describe('未知的 /api/* 回 JSON 404（BF-11）', () => {
  it('GET 一個不存在的 API 路徑 → 404 + JSON，不是 HTML 首頁', async () => {
    const res = await fetchPath('/api/typo');

    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');

    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('NOT_FOUND');
    expect(body.message).toContain('/api/typo');
  });

  it('連 /api 本身也回 JSON 404', async () => {
    const res = await fetchPath('/api');
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('NOT_FOUND');
  });

  it('POST 到不存在的 API 路徑也一樣是 JSON 404（不是把 POST 當檔案請求）', async () => {
    const res = await fetchPath('/api/does-not-exist', 'POST');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('404 帶 CORS 標頭 —— 否則 APK 收到的是「網路錯誤」而不是「路徑錯了」', async () => {
    const res = await fetchPath('/api/typo');
    // APK 是 Capacitor 打包的跨來源客戶端；沒有這個標頭，瀏覽器會把
    // 404 變成一個看不出原因的 TypeError，比 404 本身更難查。
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('既有的 API 路徑沒有被這段攔截（方法對 → 照常進 handler）', async () => {
    const res = await fetchPath('/api/health');
    // 這裡只驗「不是 404 NOT_FOUND」——health 的內容由 handleHealth 決定，
    // 那已經有別的地方在測。若哪天 404 那段寫得太寬（例如用 includes），
    // 這條會失敗。
    expect(res.status).not.toBe(404);
  });

  it('方法錯仍然回 405，不會被 404 那段吃掉', async () => {
    const res = await fetchPath('/api/analyze-label', 'GET');
    expect(res.status).toBe(405);
    expect(((await res.json()) as { error: string }).error).toBe('METHOD_NOT_ALLOWED');
  });
});

describe('非 API 路徑不受影響', () => {
  it('沒有 ASSETS 綁定時，頁面路徑回 404 純文字（不是 JSON）', async () => {
    // 這條同時釘住「API 404 那段不會誤攔頁面路徑」：`/about` 不是 /api/*，
    // 所以會走到最後的 `new Response('Not found')`。
    const res = await fetchPath('/about');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
  });
});
