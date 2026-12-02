/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 每日硬上限：整個服務一天最多打幾次外部 AI
 * ============================================================================
 *
 * 【為什麼需要這個檔案】
 *   `server/core.ts` 有 `DAILY_QUOTA = { gemini: 1500, openrouter: 50, nvidia: 100000 }`，
 *   但那個數字**只是輪替權重，不是擋阻**：
 *     · 它的用途是 `usedToday / DAILY_QUOTA` 的排序分母（使用率低的優先）
 *     · 它從來不參與「要不要回 429」的判斷
 *     · `usedToday` 是 module 層狀態，isolate 一重建就歸零
 *
 *   → 結論：**在 2026-12-02 之前，沒有任何一層在硬性守每日額度**。
 *     實際能限制成本的只有各供應商免費層自己的上限（打完就開始回錯誤）。
 *     對一個公開、CORS `*`、任何人都能打的端點，那是把「免費額度被掃光」
 *     的風險完全交給上游。
 *
 * 【這一層與 rateLimit 的差別（兩者互補，不是重複）】
 *   · `rateLimit.ts`：**per-IP、短視窗**（60 秒 10 次）。防的是「一個人猛按」。
 *   · 本檔案：**全域、以日為單位**。防的是「一萬個人各按一下」——
 *     每個 IP 都沒超過自己的限額，但加起來把整天的額度燒光。
 *     後者換 IP 就繞過了，所以必須有全域計數。
 *
 * 【為什麼「檔案／KV」是可替換的後端，而不是寫死一種】
 *   同一個模組要跑在兩個地方，而那兩邊能用的持久化完全不同：
 *     · Cloudflare Worker：只能用 KV（沒有 fs）。KV 綁定是 optional 的，
 *       沒綁就降級成記憶體（見下方 `createMemoryBackend` 的說明）。
 *     · 本機 Node（`server.ts`）：用一個 JSON 檔就夠，不必額外服務。
 *   → 把「怎麼存」抽成 `QuotaBackend`，只留「怎麼判斷」在這裡。
 *     判斷邏輯才是需要被測試釘住的部分，儲存方式只是環境細節。
 */

/**
 * 一天的定義：**UTC**。
 *
 * 【為什麼用 UTC 而不是本地時間】
 *   兩個入口（Node 與 Worker）的本地時區不一定相同 ——
 *   `new Date().toDateString()` 在 Cloudflare 上是 UTC，在開發機上是 Asia/Taipei。
 *   若各用各的本地日界線，同一個「今天」在兩邊會是不同區間，
 *   額度就變成「看你在哪台機器上算」。
 *
 *   再者，這是一個**粗粒度的成本護欄**，不是計費系統：
 *   它只需要一個明確、兩邊一致、不會因為時區或日光節約而漂移的界線。
 *   UTC 的日界線正好符合，而且跨日時 `toISOString().slice(0,10)` 就是答案。
 */
export function utcDayKey(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** 讀取／寫入「某一天用了幾次」。刻意只有兩個方法 —— 後端不該知道業務邏輯。 */
export interface QuotaBackend {
  /** 給 log 與 `/api/ai-status` 看的名字（'memory' / 'kv' / 'file'）。 */
  readonly name: string;
  read(day: string): Promise<number>;
  write(day: string, used: number): Promise<void>;
}

/**
 * 記憶體後端 —— **降級用的**，不是預設該用的。
 *
 * 【它會失去什麼】isolate 重建、或 Node 程序重啟，計數就歸零。
 *   也就是說它幾乎擋不住「慢慢打、等待回收」的攻擊者。
 *
 * 【為什麼還是要有】沒有它，沒綁 KV 的部署會**整個 AI 端點壞掉**
 *   （或被迫在程式裡散落 `if (backend)` 判斷）。寧可退化也不要壞掉，
 *   但降級必須**看得見** —— 所以 `describeQuotaBackend()` 會把實際用的後端
 *   回報給 `/api/ai-status`，文件也寫明哪一種部署是哪一種等級。
 */
export function createMemoryBackend(): QuotaBackend {
  let day = '';
  let used = 0;
  return {
    name: 'memory',
    async read(d: string) {
      return d === day ? used : 0;
    },
    async write(d: string, u: number) {
      day = d;
      used = u;
    },
  };
}

/**
 * KV 後端需要的最小介面（不 import workers-types，理由同 `quizBank.ts`）。
 *
 * `put` 的第三個參數是 KV 的選項（`expirationTtl`）。
 * 它宣告成 optional 且型別寬鬆，是因為**兩種呼叫端給的物件不同**：
 * Cloudflare 真正的 KV 有這個參數，而 `quizBank.ts` 的 `KvLike` 沒有 ——
 * 這裡不 import 任一邊的型別，讓兩邊都能直接傳進來。
 */
export interface KvLikeStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/**
 * Cloudflare KV 後端 —— Worker 上**唯一**的持久選項。
 *
 * 【⚠️ 兩個必須知道的性質】
 *
 * 1. **不是原子的**。KV 沒有 compare-and-swap，所以這裡是
 *    read → +1 → write。並發時可能少算（兩個請求都讀到 99、都寫 100）。
 *    對「粗粒度成本護欄」可以接受：少算一兩次不會讓額度爆掉，
 *    而真正防併發猛打的是 `rateLimit.ts` 的 per-IP 短視窗。
 *
 * 2. **讀取是最終一致的**（KV 跨 PoP 同步有延遲，預設快取 60 秒）。
 *    所以不同地區的 isolate 可能各自看到稍舊的數字。
 *    同樣地：這是護欄，不是帳本。
 *
 * 【為什麼不用 Durable Object】DO 可以做真正的原子計數，但它需要
 *   額外的 class、額外的 binding、以及付費方案（免費方案對 DO 有限制）。
 *   為了「少算一兩次也無所謂」的護欄付那個複雜度不划算 ——
 *   這是刻意的取捨，不是沒想過。
 */
export function createKvBackend(kv: KvLikeStore): QuotaBackend {
  const key = (d: string) => `quota:ai:${d}`;
  return {
    name: 'kv',
    async read(d: string) {
      const raw = await kv.get(key(d));
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    },
    async write(d: string, u: number) {
      // TTL 兩天：跨日後舊 key 自動消失，不必自己清。
      // 留兩天而不是一天，是為了讓「剛跨日」與「UTC 與本地日界線差一天」
      // 這兩種情況都不會讀到已過期的 key。
      await kv.put(key(d), String(u), { expirationTtl: 2 * 24 * 60 * 60 });
    },
  };
}

/** Node 端的檔案後端介面（讓測試可以注入假的路徑／假 fs）。 */
export interface FileIo {
  readFile(path: string): string | null;
  writeFile(path: string, content: string): void;
}

/**
 * 檔案後端 —— 本機 Node 用。
 *
 * 【為什麼本機也需要它】`npm run dev` 時重啟伺服器很頻繁
 *   （改一行就重啟）。若用記憶體後端，「重啟就歸零」會讓開發時
 *   完全看不到這層有在運作 —— 也就沒人會發現它壞了。
 *
 * 【壞掉時的行為】讀不到／格式壞掉 → 當成 0，並印一行警告。
 *   寫不進去 → 印警告但不拋。**護欄失效不該讓服務掛掉**，
 *   但它必須吵（否則就是另一個靜默的假綠燈）。
 */
export function createFileBackend(filePath: string, io: FileIo): QuotaBackend {
  return {
    name: 'file',
    async read(d: string) {
      const raw = io.readFile(filePath);
      if (raw === null) return 0;
      try {
        const parsed = JSON.parse(raw) as { day?: unknown; used?: unknown };
        if (parsed.day !== d) return 0;
        const n = Number(parsed.used);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      } catch {
        console.warn(`[LabelBuddy AI] 每日額度檔格式壞掉（${filePath}），當成 0 重新開始`);
        return 0;
      }
    },
    async write(d: string, u: number) {
      try {
        io.writeFile(filePath, JSON.stringify({ day: d, used: u }));
      } catch (error) {
        console.warn('[LabelBuddy AI] 無法寫入每日額度檔（護欄降級為僅記憶體）:', error);
      }
    },
  };
}

export interface QuotaDecision {
  allowed: boolean;
  /** 今天已用（含這一次，若 allowed）。 */
  used: number;
  limit: number;
  day: string;
  backend: string;
}

/**
 * 判斷「這次要不要放行」，放行時就把計數 +1。
 *
 * 【為什麼叫 consume 而不是 check】檢查與計數必須是同一次呼叫。
 *   分成兩個函式，就一定有人只呼叫 check 而忘記 consume ——
 *   然後得到一個永遠不會滿的計數器。
 *
 * 【limit <= 0 的語意】`0` 或負數 = **關閉上限**（測試與本機腳本用）。
 *   與 `rateLimit.ts` 的 `RATE_LIMIT_MAX=0` 保持一致的語意，
 *   但**非測試環境不允許**把 0 當成有效值 —— 見 `dailyCapFromEnv`。
 */
export async function consumeDailyQuota(
  backend: QuotaBackend,
  limit: number,
  day: string = utcDayKey()
): Promise<QuotaDecision> {
  if (limit <= 0) {
    return { allowed: true, used: 0, limit, day, backend: backend.name };
  }

  const used = await backend.read(day);
  if (used >= limit) {
    return { allowed: false, used, limit, day, backend: backend.name };
  }

  const next = used + 1;
  await backend.write(day, next);
  return { allowed: true, used: next, limit, day, backend: backend.name };
}

/** 預設每日硬上限。用 `AI_DAILY_HARD_CAP` 覆寫。 */
const DEFAULT_DAILY_HARD_CAP = 300;

function isTestEnv(): boolean {
  if (typeof process === 'undefined') return false;
  return process.env?.NODE_ENV === 'test';
}

/**
 * 從環境變數取每日上限。
 *
 * 【為什麼 `0` 需要特別保護】（與 `rateLimit.ts` 的 `envMax` 同一個教訓）
 *   「0 = 關閉」是一個方便的測試旋鈕，但它一旦在生產被設到
 *   （複製了 `.env.example`、部署變數打錯、CI 變數外洩），
 *   就會**靜默關閉整個成本護欄**，而且沒有任何訊號。
 *   所以：非測試環境給 0 → 忽略、印警告、走預設值。
 */
export function dailyCapFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.AI_DAILY_HARD_CAP;
  if (raw === undefined || raw === '') return DEFAULT_DAILY_HARD_CAP;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    console.warn(`[LabelBuddy AI] AI_DAILY_HARD_CAP="${raw}" 不是有效數字，改用預設 ${DEFAULT_DAILY_HARD_CAP}`);
    return DEFAULT_DAILY_HARD_CAP;
  }
  if (n === 0) {
    if (isTestEnv()) return 0;
    console.warn(
      '[LabelBuddy AI] 忽略 AI_DAILY_HARD_CAP=0（只有在 NODE_ENV=test 才允許關閉每日上限），改用預設值。'
    );
    return DEFAULT_DAILY_HARD_CAP;
  }
  return Math.floor(n);
}

/** 429 的共用回應（形狀與 `rateLimit.ts` 的 `rateLimitResult` 一致）。 */
export function dailyQuotaResult(decision: QuotaDecision): { status: number; json: any } {
  return {
    status: 429,
    json: {
      error: 'DAILY_QUOTA_EXCEEDED',
      /**
       * 這裡刻意**說實話**：使用者不需要知道我們的額度模型，
       * 但「明天再來」比「請稍後再試」有用 —— 後者會讓人一直重試，
       * 而重試只會讓已經滿的計數更滿。
       */
      message: '今天的免費 AI 額度已經用完了，明天再試一次。這段時間仍可使用離線分析功能。',
    },
  };
}
