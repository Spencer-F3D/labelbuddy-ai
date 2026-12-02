/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * LabelBuddy AI — Express 入口（本機開發／自架用）
 * ============================================================================
 * 【這個檔案只做三件事】
 *   1. 把 HTTP 請求轉成平台無關的格式，交給 `server/handlers.ts`
 *   2. 把處理結果送回 HTTP 回應
 *   3. 開發時掛載 Vite 中介軟體、正式時服務 dist/ 靜態檔
 *
 *   商業邏輯全部在 `server/core.ts` 與 `server/handlers.ts`，
 *   這樣同一份邏輯才能也跑在 Cloudflare Workers（見 `worker.ts`）。
 *   ⚠️ 改邏輯請改那兩個檔案，不要改這裡。
 *
 * 【兩種啟動方式】
 *   開發：`npm run dev`   → Vite 中介軟體（熱更新）
 *   正式：`npm run build && npm start` → 服務 dist/ 靜態檔
 *
 * 【OCR 在哪裡】
 *   照片的 OCR 已經搬到**瀏覽器**（`src/ocr/ocrBrowser.ts`），照片不上傳。
 *   這裡仍然提供伺服器端 OCR 作為降級路徑（舊客戶端、命令列實測），
 *   以 `deps.recognizeImage` 注入給 handler。
 *   Worker 版本不會提供它 —— 那裡的執行環境沒有 tesseract.js。
 */

import express from 'express';
import path from 'path';
// AC-5：本機每日額度計數要落地成檔案。用靜態 import 而不是 `require()` ——
// package.json 是 "type": "module"，`require` 在這裡執行期根本不存在。
import fs from 'fs';
import { createServer as createViteServer } from 'vite';

import { recognizeNutritionFromImage } from './server/ocrLabel';
import {
  handleAiStatus,
  handleAnalyzeIndicators,
  handleAnalyzeLabel,
  handleAskHealthQuestion,
  handleHealth,
  handlePrivacy,
  handleQuizBank,
  handleQuizQuestion,
} from './server/handlers';
import { handleFitnessReport } from './server/fitnessReport';
import { makeMemoryQuizBankStore } from './server/quizBank';
import type { ApiResult, CoreDeps, PlatformRequest } from './server/core';
/**
 * 速率限制（2026-11-28）：公開端點的第一道硬閘。
 * 只限會燒外部 AI 額度的 POST 路徑（見 `isAiRoute`）。
 */
import {
  checkRateLimit,
  clientIpFrom,
  isAiRoute,
  rateLimitResult,
} from './server/rateLimit';
/**
 * 每日全域硬上限（AC-5，2026-12-02）。
 *
 * 【與上面的 per-IP 限流差在哪】限流擋的是「一個人猛按」；
 *   這一層擋的是「一萬個人各按一下」—— 後者換 IP 就繞過限流，
 *   但每一次都在燒同一份免費額度。
 */
import {
  consumeDailyQuota,
  createFileBackend,
  dailyCapFromEnv,
  dailyQuotaResult,
} from './server/dailyQuota';

const app = express();
// 允許以環境變數覆寫埠號（雲端平台會要求監聽 $PORT）
const PORT = Number(process.env.PORT) || 3000;

// 20mb：新流程只送文字（幾 KB），但舊客戶端仍可能送 base64 圖片
app.use(express.json({ limit: '20mb' }));

/**
 * ★ 2026-11-30（審查報告 B10）：CORS 與預檢。
 *
 * 【為什麼本機也要有】
 *   正式環境跑在 Cloudflare Worker（`worker.ts`），那裡本來就有這三段。
 *   但本機 `npm run dev` 走的是 Express —— APK 從 `capacitor://localhost`
 *   打 `http://<區網IP>:3000` 時，沒有這些標頭就會被瀏覽器擋掉。
 *   於是出現「線上好好的、本機測不出來」的落差，只能靠部署後才發現。
 *
 * 【為什麼 `*` 是安全的】
 *   與 `worker.ts` 的理由相同：這個 API 不使用 cookie、不接受憑證，
 *   所有輸入都來自請求本身。真正的防線是速率限制與輸入上限。
 */
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
app.use((req, res, next) => {
  res.set(CORS_HEADERS);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

/**
 * 注入平台相依能力。
 *
 * 這裡提供伺服器端 OCR —— 只有 Node 環境有 tesseract.js 與 fs。
 * Cloudflare Worker 的 `deps` 不會有這一項，handler 會改回「請用前端辨識」。
 */
const deps: CoreDeps = {
  recognizeImage: recognizeNutritionFromImage,
  /**
   * 線上題庫（2026-10-07 第二階段）。
   *
   * ⚠️ 本機沒有 Cloudflare KV，所以用**記憶體版** —— 重啟即清。
   *    這對本機開發與檢查腳本完全夠用（同一個 process 內行為一致），
   *    也讓 `handleQuizBank` 那條路徑**在本機就能被測到**，
   *    不必等到部署上線才發現它壞了。
   *
   * ⚠️ 刻意**不**讓本機也去連真的 KV：
   *    那會讓 `npm run dev` 需要網路，也會讓本機測試污染線上題庫。
   */
  quizBank: makeMemoryQuizBankStore(),
};

/**
 * 每日 AI 硬上限的後端（AC-5，2026-12-02）。
 *
 * 【為什麼本機用檔案而不是記憶體】
 *   記憶體版在 `npm run dev` 每次存檔重啟就歸零 —— 那等於沒有上限，
 *   而且會讓人誤以為「測過了」。用檔案至少跨重啟還在，行為接近線上。
 *
 * 【為什麼放在專案根目錄而不是 os.tmpdir()】
 *   放 tmpdir 會在下一次開機被清掉（Windows 尤其），等於每天歸零；
 *   放專案根目錄至少重開機還在。該檔已在 `.gitignore`（`.quota.json`）。
 *
 * ⚠️ 寫入失敗（例如唯讀部署）不會讓服務壞掉，但會在 log 留下警告 ——
 *    見 `createFileBackend` 的註解：護欄失效應該被看見，不是被吞掉。
 */
const DAILY_HARD_CAP = dailyCapFromEnv(process.env);
const quotaBackend = createFileBackend(path.join(process.cwd(), '.quota.json'), {
  readFile(file) {
    try {
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    } catch {
      return null;
    }
  },
  writeFile(file, content) {
    fs.writeFileSync(file, content, 'utf8');
  },
});

/** 把 Express 的 headers 物件轉成標準 Headers（handler 的統一介面） */
function toHeaders(raw: unknown): Headers {
  const out = new Headers();
  for (const [key, value] of Object.entries((raw as Record<string, unknown>) || {})) {
    if (typeof value === 'string') out.set(key, value);
    else if (Array.isArray(value)) out.set(key, value.join(', '));
  }
  return out;
}

/**
 * 把平台無關的 handler 接到 Express 路由。
 *
 * handler 回傳 `{ status, json }`，這裡負責真的送出去。
 * 萬一 handler 自己爆掉（理論上不會，它們都有 try/catch），
 * 也在這裡統一回 500，不讓例外冒到 Express 的預設處理器。
 */
function route(handler: (body: any, headers: Headers, deps: CoreDeps) => Promise<ApiResult>) {
  return async (req: express.Request, res: express.Response) => {
    try {
      const platformReq: PlatformRequest = { body: req.body, headers: req.headers };

      /**
       * ★ 2026-11-28：AI 類端點的 per-IP 速率限制。
       *   本機拿 `req.socket.remoteAddress`（ Workers 端拿 `CF-Connecting-IP`，
       *   見 `worker.ts` 同一段）。快取命中也會被限流計到 —— 可接受：
       *   限流的對象是「不斷換內容灌量」的行為，正常人一分鐘到不了 10 次。
       */
      if (isAiRoute(req.path)) {
        const ip = clientIpFrom(platformReq.headers, req.socket.remoteAddress ?? '');
        const limit = checkRateLimit(ip);
        if (!limit.allowed) {
          const blocked = rateLimitResult(limit.retryAfterSec);
          res.status(blocked.status).set('Retry-After', String(limit.retryAfterSec)).json(blocked.json);
          return;
        }

        /**
         * ★ 2026-12-02（AC-5）：每日全域硬上限。
         *
         * 【為什麼放在 per-IP 限流「之後」】
         *   順序影響的是**誰先被擋**：per-IP 只擋猛按的人（便宜、不看後端），
         *   擺前面可以讓那些請求連後端讀寫都不必做。
         *   全域計數要讀檔／讀 KV，比較貴，只在通過前者後才檢查。
         *
         * 【這裡不 try/catch 的理由】
         *   `consumeDailyQuota` 內部已經吞掉後端錯誤（讀不到回 0、寫不進只警告）。
         *   這裡若再包一層 catch 反而會讓「後端壞掉」變成靜默放行。
         */
        const quota = await consumeDailyQuota(quotaBackend, DAILY_HARD_CAP);
        if (!quota.allowed) {
          const blocked = dailyQuotaResult(quota);
          console.warn(
            `[LabelBuddy AI] 每日 AI 額度已用完（${quota.used}/${quota.limit}，後端 ${quota.backend}）—— 擋下 ${req.path}`,
          );
          res.status(blocked.status).json(blocked.json);
          return;
        }
      }
      /**
       * ★ 2026-10-07：GET 要傳**查詢參數**（`?since=...`）。
       *
       * ⚠️ 這一行必須與 `worker.ts` 的 `fetch` 做**完全一樣的事**。
       *    兩邊不一致的話，同一支 handler 在本機與線上行為不同 ——
       *    那是最難查的一種 bug（本機全綠、上線才壞）。
       *
       * ★ 2026-11-30（審查報告 B10）：原本這裡還把 `req.body` 併進來，
       *   但 Worker 端 GET **只讀查詢參數**（`Object.fromEntries(url.searchParams)`）。
       *   同一支 `GET /api/quiz-bank?since=1` 在本機與線上因此可能拿到不同的
       *   `since` —— 正是上面那句警告說的那種 bug。現在兩邊都只讀查詢參數。
       */
      const body =
        req.method === 'GET' ? (req.query as Record<string, unknown>) : platformReq.body;
      const result = await handler(body, toHeaders(platformReq.headers), deps);
      res.status(result.status).json(result.json);
    } catch (error) {
      console.error('[LabelBuddy AI] 未預期的處理器例外:', error);
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: '系統忙碌中，請稍後再試一次。',
      });
    }
  };
}

app.post('/api/analyze-label', route(handleAnalyzeLabel));
app.post('/api/analyze-indicators', route(handleAnalyzeIndicators));
app.post('/api/ask-health-question', route(handleAskHealthQuestion));
app.post('/api/fitness-report', route(handleFitnessReport));
// 出題（2026-10-07）：「學一個小知識」的測驗題
app.post('/api/quiz-question', route(handleQuizQuestion));
// 線上題庫同步（2026-10-07 第二階段）：`?since=<ms>` 只回更新的題
app.get('/api/quiz-bank', route(handleQuizBank));
app.get('/api/privacy', route(handlePrivacy));
app.get('/api/ai-status', route(handleAiStatus));
app.get('/api/health', route(handleHealth));

/**
 * ★ 2026-11-30（審查報告 B10）：`/api/*` 打到不存在的路徑 → JSON 404、
 *   路徑對但方法錯 → JSON 405。
 *
 * 【為什麼需要】
 *   原本沒有這個 handler，於是 `GET /api/typo` 會落到下面的 `app.get('*')`，
 *   回一份 **HTML 首頁**。前端 `response.json()` 當場拋錯，
 *   使用者看到的是「系統忙碌中」；除錯時看到一堆 HTML 也很難判斷是打錯路徑。
 *
 * 【為什麼方法錯也要分開】
 *   Worker 端的 `ROUTES` 表本來就會回 405 + JSON（見 `worker.ts`）。
 *   本機若回 404，同一支客戶端在本機與線上會拿到不同的錯誤語意 ——
 *   又是一個「本機對、線上錯」的來源。這張表刻意與 `worker.ts` 的
 *   `ROUTES` 保持一致。
 */
const API_METHODS: Record<string, string> = {
  '/api/analyze-label': 'POST',
  '/api/analyze-indicators': 'POST',
  '/api/ask-health-question': 'POST',
  '/api/fitness-report': 'POST',
  '/api/quiz-question': 'POST',
  '/api/quiz-bank': 'GET',
  '/api/privacy': 'GET',
  '/api/ai-status': 'GET',
  '/api/health': 'GET',
};
app.use('/api', (req, res) => {
  // `req.path` 在 app.use('/api') 內是「去掉 /api 之後」的路徑，這裡用 originalUrl 還原
  const exactPath = req.originalUrl.split('?')[0];
  const expected = API_METHODS[exactPath];
  if (expected) {
    res.status(405).json({
      error: 'METHOD_NOT_ALLOWED',
      message: `此端點只接受 ${expected}。`,
    });
    return;
  }
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `找不到 API 路徑 ${req.method} ${exactPath}。`,
  });
});

// 整合 Vite 中介軟體 (開發與生產模式)
async function startServer() {
  /**
   * ★ 2026-12-02（AC-5 / BS-6）：`TRUST_PROXY` 的開機警告。
   *
   * 【為什麼要有這個警告】
   *   `clientIpFrom` 只有在 `TRUST_PROXY=1` 時才採信 `x-forwarded-for`。
   *   但那個標頭**客戶端可以自己填** —— 一旦你在「直接對外」的部署上
   *   打開它，任何人只要每次換一個假 IP 就能繞過 per-IP 限流。
   *
   *   這是最容易被誤觸的設定（很多部署文件會說「在 proxy 後面就設一下」），
   *   而誤觸的後果不會有任何錯誤訊息 —— 只有帳單會告訴你。
   *   所以這裡在開機時明確印出來，讓設錯的人至少有一次機會看到。
   */
  const trustProxy = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY ?? '');
  if (trustProxy) {
    console.warn(
      '[LabelBuddy AI] ⚠️ TRUST_PROXY 已啟用：per-IP 限流改讀 x-forwarded-for 的第一項。\n' +
        '    這只有在「本服務確實跑在你自己控制的反向代理後面」時才安全。\n' +
        '    若這個 port 是直接對外（含區網、ngrok、Cloudflare Tunnel 直連），\n' +
        '    任何人都能每次帶不同的假 IP 繞過限流 —— 請確認後再保留這個設定。',
    );
  }

  /**
   * 每日上限的開機提示（AC-5）。
   * `DAILY_HARD_CAP <= 0` 代表上限關閉 —— 這在正式環境不該出現，
   * 但 `dailyCapFromEnv` 已經擋掉「生產設 0」的情況，這裡只回報實際值。
   */
  console.log(
    `[LabelBuddy AI] 每日 AI 硬上限：${DAILY_HARD_CAP <= 0 ? '已關閉（AI_DAILY_HARD_CAP=0）' : `${DAILY_HARD_CAP} 次`}` +
      `｜後端：${quotaBackend.name}（.quota.json）`,
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    /**
     * ★ 2026-11-30（審查報告 B10）：SPA fallback 只對「看起來像頁面」的路徑做。
     *
     * 【原本的問題】
     *   `app.get('*')` 對任何路徑都回 index.html —— 包含 `/assets/index-abc.js`
     *   這種**真的不存在**的靜態檔。於是前端拿到一份 HTML 當 JavaScript 執行，
     *   錯誤訊息莫名其妙（「Unexpected token '<'」），而且瀏覽器會快取那份 HTML。
     *   `worker.ts` 早就這樣判斷了（`/\\.[a-z0-9]+$/i`），這裡補上同一條規則。
     */
    app.get('*', (req, res) => {
      if (/\.[a-z0-9]+$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[LabelBuddy AI] Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
