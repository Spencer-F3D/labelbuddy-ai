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
 */
function envMax(): number | null {
  if (typeof process === 'undefined') return null; // Workers 環境沒有 process
  const raw = process.env?.RATE_LIMIT_MAX;
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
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
 * ⚠️ 兩個平台都拿得到「某種來源識別」：
 *   - Express：`req.socket.remoteAddress`（轉接層傳進來）
 *   - Workers：`CF-Connecting-IP` 標頭（Cloudflare 永遠會填）
 * 都拿不到就回 'unknown' —— 意思是「所有人共用一個桶」。
 * 這是刻意保守：拿不到來源時寧可限得緊，也不要放任無限呼叫。
 */
export function clientIpFrom(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  const cf = headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf;
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0]!.trim();
  return fallback || 'unknown';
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
