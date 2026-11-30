/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 記憶體版速率限制（2026-11-28）
 * ============================================================================
 * 【為什麼需要】
 *   `/api/*` 是公開端點（CORS `*`，無帳號）。快取擋得掉重複請求，
 *   但擋不掉「每次都換一張圖」的掃描或惡意灌量 —— 每一次都會打到
 *   OpenRouter／Gemini 的免費額度。加一層 per-IP 限流是第一道硬閘。
 *
 * 【為什麼是記憶體版】
 *   本機 Express 與 Worker isolate 都能用模組層的 Map（Node 的 module 層
 *   在單一 process 內共享；Worker 的 module 層在 isolate 內共享）。
 *   Worker 重啟／換 isolate 時限流狀態會重置 —— 可接受：限流是防濫用
 *   的粗閘，不是計費精確機制。真正怕爆額度靠 `core.ts` 的 DAILY_QUOTA。
 *
 * 【不依賴任何平台 API】
 *   只用 Map + Date.now()，Node 與 Workers 都能跑 —— 放在 `core.ts` 之外
 *   是因為它是獨立關切點，單獨一檔好測好審。
 *
 * 【策略】滑動視窗（window 記時間戳陣列）而非固定桶：
 *   固定桶在窗口邊界允許 2 倍突發；滑動視窗實作一樣簡單但沒有這個洞。
 */

/** 預設：每個 IP 每分鐘 10 次 AI 類請求（見 isAiRoute）。 */
const DEFAULT_MAX_REQUESTS = 10;
/** 預設視窗長度（毫秒）。 */
const DEFAULT_WINDOW_MS = 60_000;
/** 每個 IP 最多記多少筆時間戳 —— 正常人一分鐘到不了，超過的直接擋。 */
const MAX_ENTRIES_PER_IP = 64;
/** 清理週期：超過這個數量的 IP 就掃一次過期時間戳。 */
const MAX_TRACKED_IPS = 2048;

/**
 * 上限可用環境變數 `RATE_LIMIT_MAX` 覆寫。
 * 【為什麼要】`scripts/check-offline-parity.ts` 會對測試伺服器連打 32 次
 *   `/api/analyze-label`（它 spawn 自己的 server 子程序），預設上限會把
 *   那支檢查打掛。該腳本 spawn 時帶 `RATE_LIMIT_MAX: '0'`（0 = 不限流）。
 *   生產環境不設這個變數 → 走預設 10。
 *
 * ⚠️⚠️ `0`（關閉限流）**只在測試環境有效**（2026-11-30 修）。
 *   【為什麼】這是生產安全閥，不是調參旋鈕。舊版只要環境變數寫成 0
 *   （部署時打錯、複製了測試用的 `.env`、CI 變數外洩…）就會**靜默關閉**
 *   整個 AI 端點的限流，而且完全沒有任何日誌或失敗訊號 ——
 *   等於一個公開的免費 AI 代理，額度幾分鐘就被掃光。
 *   現在：非測試環境給 0 → 忽略並在 console 留一行警告，仍走預設 10。
 */
function isTestEnv(): boolean {
  if (typeof process === 'undefined') return false; // Workers 環境沒有 process
  return process.env?.NODE_ENV === 'test';
}

function envMax(): number | null {
  if (typeof process === 'undefined') return null; // Workers 環境沒有 process
  const raw = process.env?.RATE_LIMIT_MAX;
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) {
    if (isTestEnv()) return 0;
    console.warn(
      '[LabelBuddy AI] 忽略 RATE_LIMIT_MAX=0（只有在 NODE_ENV=test 才允許關閉限流），改用預設值。'
    );
    return null;
  }
  return n;
}

const windows = new Map<string, number[]>();

export interface RateLimitOptions {
  /** 視窗內允許的最大請求數。 */
  max?: number;
  /** 視窗長度（毫秒）。 */
  windowMs?: number;
}

export interface RateLimitResult {
  /** true = 允許通過（時間戳已記錄）；false = 應回 429 */
  allowed: boolean;
  /** 本視窗剩餘額度（擋下時為 0）。 */
  remaining: number;
  /** 多久之後重試（秒，向上取整）—— 放在 `Retry-After` 標頭。 */
  retryAfterSec: number;
}

/**
 * 判斷一個請求是否允許通過。**呼叫時機在 handler 之前**，
 * 擋下時不要執行 handler（避免燒 AI 額度）。
 */
export function checkRateLimit(
  ip: string,
  options: RateLimitOptions = {}
): RateLimitResult {
  const max = options.max ?? envMax() ?? DEFAULT_MAX_REQUESTS;
  // 0 = 關閉限流（測試腳本用）
  if (max === 0) {
    return { allowed: true, remaining: Infinity, retryAfterSec: 0 };
  }
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const now = Date.now();

  if (windows.size > MAX_TRACKED_IPS) prune(now, windowMs);

  const timestamps = windows.get(ip) ?? [];
  // 只留視窗內的時間戳
  const alive = timestamps.filter((t) => now - t < windowMs);

  if (alive.length >= max) {
    // 擋下：算最舊一筆多久後滑出視窗
    const oldest = alive[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    windows.set(ip, alive);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  alive.push(now);
  // 防單一 IP 把陣列撐爆（正常情況到不了 max 之後還 push，這是保險絲）
  if (alive.length > MAX_ENTRIES_PER_IP) alive.splice(0, alive.length - MAX_ENTRIES_PER_IP);
  windows.set(ip, alive);
  return { allowed: true, remaining: max - alive.length, retryAfterSec: 0 };
}

/**
 * 從時間戳陣列裡掃掉過期 IP（記憶體回收）。
 * 刻意不精準 —— 這只是防止長期運行時 Map 無限增長。
 */
function prune(now: number, windowMs: number): void {
  for (const [ip, timestamps] of windows) {
    const alive = timestamps.filter((t) => now - t < windowMs);
    if (alive.length === 0) windows.delete(ip);
    else windows.set(ip, alive);
  }
}

/** 測試／重置用：清空全部狀態。 */
export function resetRateLimits(): void {
  windows.clear();
}

/**
 * 哪些路徑要限流 —— 只限「會打外部 AI 額度」的 POST 端點。
 * GET（privacy/ai-status/health/quiz-bank）是靜態或共用內容，不限。
 */
const AI_ROUTES = new Set([
  '/api/analyze-label',
  '/api/analyze-indicators',
  '/api/ask-health-question',
  '/api/fitness-report',
  '/api/quiz-question',
]);

export function isAiRoute(pathname: string): boolean {
  return AI_ROUTES.has(pathname);
}

/**
 * 從請求抽出客戶端 IP 的識別字串。
 *
 * ⚠️⚠️ 標頭是**客戶可控**的（2026-11-30 修）。
 *
 * 【舊行為為什麼會被繞過】
 *   舊版先讀 `cf-connecting-ip`、再讀 `x-forwarded-for` 第一項。
 *   這兩個標頭在「請求不是經過 Cloudflare 進來的」時候都**由客戶端自己填**：
 *     curl /api/analyze-label -H 'CF-Connecting-IP: 1.2.3.4'
 *   每次換一個值 → 每次都拿到全新的桶 → 限流形同不存在。
 *   （Worker 部署在 Cloudflare 上時 `CF-Connecting-IP` 會被邊緣覆寫，
 *     所以線上安全；但本機 `npm run dev` 與任何非 CF 反向代理部署沒有這層保護。）
 *
 * 【現在的規則】
 *   - Express：只用 `socket.remoteAddress`（TCP 連線真實來源，客戶改不了）。
 *     若確定跑在反向代理後面（要讀真實客戶 IP），請顯式設定
 *     `TRUST_PROXY=1`，此時才採信 `x-forwarded-for` 第一項。
 *   - Worker：`request.cf?.clientIp` 或邊緣覆寫過的 `CF-Connecting-IP`
 *     （由 `worker.ts` 直接傳入，不從 headers 猜）。
 *   都拿不到 → 回 `fallback`（'unknown'）＝ 所有人共用一個桶，寧可限得緊。
 */
export function clientIpFrom(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  /**
   * 只有在明確宣告「我跑在反向代理後面」時才相信轉發標頭。
   * 本機 dev、直接對外、CI 都不設 → 一律用 TCP 來源。
   */
  const trustProxy =
    typeof process !== 'undefined' && /^(1|true|yes)$/i.test(process.env?.TRUST_PROXY ?? '');
  if (trustProxy) {
    const forwarded = headers['x-forwarded-for'];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (typeof first === 'string' && first) return first.split(',')[0]!.trim();
  }
  return fallback || 'unknown';
}

/**
 * Worker 專用：從 Cloudflare 提供的可信來源取客戶 IP。
 * `request.cf.clientIp` 由邊緣填入；`CF-Connecting-IP` 在 CF 上會被覆寫成真實來源。
 * 兩者都沒有就回 'unknown'（共用桶）。
 */
export function cloudflareClientIp(cf: unknown, headerValue: string | null): string {
  const fromCf = (cf as { clientIp?: unknown } | null | undefined)?.clientIp;
  if (typeof fromCf === 'string' && fromCf) return fromCf;
  if (typeof headerValue === 'string' && headerValue) return headerValue;
  return 'unknown';
}

/** 429 回應的共用 JSON 結構（handlers 的 ApiResult 形狀）。 */
export function rateLimitResult(retryAfterSec: number): { status: number; json: any } {
  return {
    status: 429,
    json: {
      error: 'RATE_LIMITED',
      message: `問得太快了。請 ${retryAfterSec} 秒後再試一次。`,
    },
  };
}
