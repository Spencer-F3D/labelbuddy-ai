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
      }
      /**
       * ★ 2026-10-07：GET 要傳**查詢參數**（`?since=...`）。
       *
       * ⚠️ 這一行必須與 `worker.ts` 的 `fetch` 做**完全一樣的事**。
       *    兩邊不一致的話，同一支 handler 在本機與線上行為不同 ——
       *    那是最難查的一種 bug（本機全綠、上線才壞）。
       */
      const body =
        req.method === 'GET'
          ? { ...(req.query as Record<string, unknown>), ...(req.body ?? {}) }
          : platformReq.body;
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

// 整合 Vite 中介軟體 (開發與生產模式)
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[LabelBuddy AI] Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
