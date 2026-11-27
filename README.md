# LabelBuddy AI（營養放大鏡）

拍下一張超市食品標籤，馬上知道「能不能買」。專為長者與需要飲食把關的人設計：紅黃綠一眼看懂、白話說明、全程語音朗讀，另有飲食紀錄、食育學堂與健康問答。

> 本 README 於 2026-11-27 全面重寫，以**原始碼實測**為準（行號、檔案數、腳本清單都逐一核對過），取代先前與程式脫節的舊版。

---

## 目錄

1. [這是什麼](#1-這是什麼)
2. [技術棧](#2-技術棧)
3. [系統架構與資料流](#3-系統架構與資料流)
4. [三種分析模式與隱私架構](#4-三種分析模式與隱私架構)
5. [環境變數](#5-環境變數)
6. [本地啟動](#6-本地啟動)
7. [npm 指令總表](#7-npm-指令總表)
8. [API 端點（9 條，全部有人呼叫）](#8-api-端點)
9. [專案結構](#9-專案結構)
10. [AI 供應商輪替與模型鏈](#10-ai-供應商輪替與模型鏈)
11. [部署與三管道一致性](#11-部署與三管道一致性)
12. [APK 打包](#12-apk-打包)
13. [桌面（電腦瀏覽器）版面](#13-桌面版面)
14. [改動前必讀的不變式](#14-改動前必讀的不變式)
15. [驗證體系](#15-驗證體系)
16. [已知限制與未完成事項](#16-已知限制與未完成事項)
17. [授權](#17-授權)

---

## 1. 這是什麼

一個**前端極重、後端極薄、無資料庫**的健康把關工具：

- **手機優先**：UI 以 360×640 長者機為第一目標（`data-density` 三級字級、72px 觸控目標、語音朗讀）。
- **桌機也有完整版面**：≥520px 自動切換為「左側常駐側邊欄 + 頂部橫幅 + 置中內容 + 底部操作列」的桌面 grid（見 [§13](#13-桌面版面)），不再是模擬手機框。
- **可完全離線**：選「只在本機」模式時 App **零網路請求**，飛航模式可用；APK 把整個 `dist/` 打進安裝包，介面不依賴網站。
- **隱私承諾可驗證**：照片是否離開裝置由使用者選的模式決定，回應帶 `data_handling: 'cloud' | 'local_only'` 欄位由後端如實回報；`allowBackup=false` 防止 Android 雲端備份把病史紀錄帶走。

七個分頁：主頁（home）、拍照看標籤（scan）、飲食紀錄（history）、食育學堂（classroom）、健康問答（qa）、健康設定（conditions）、健身專區（fitness，僅健身身分顯示）。

八種學習者身分（`src/data/learnerProfiles.ts`，預設 `senior`）：兒童 child、青少年 teen、學生 student、青年 young、健身人士 fitness、孕婦 pregnant、中年 middle、長者 senior。

25 項健康設定（`src/data/conditions.ts`）：8 大分類節點（全部/心血管/代謝/器官/消化/過敏/其他）+ 18 項病症與過敏原（高血壓、糖尿病、高血脂、痛風、腎臟病、心血管疾病、胃食道逆流、骨質疏鬆、脂肪肝、心衰竭、缺鐵性貧血、便祕、失眠、偏頭痛、花生過敏、海鮮過敏、乳糖不耐、麩質敏感）。

---

## 2. 技術棧

| 層 | 技術 | 版本（package.json 實測） |
| --- | --- | --- |
| 前端 | React | 19.0.1 |
| 建置 | Vite | 8.3.0 |
| 語言 | TypeScript | 7.0.2（`npm run lint` = `tsc --noEmit`，全綠是發布前提） |
| 樣式 | Tailwind CSS 4（`@tailwindcss/vite`，**沒有** tailwind.config，主題全靠 `src/theme.ts` + 任意值 class） | 4.x |
| 圖示 | lucide-react | 0.546 |
| OCR | tesseract.js（**在瀏覽器**跑，`src/ocr/ocrBrowser.ts` 456 行） | 7 |
| 行動殼 | Capacitor | 8.5.2（+ `@capacitor-community/text-to-speech` 8.0.2） |
| 本機伺服器 | Express | 4.21.2（`server.ts` 153 行薄轉接層） |
| 雲端部署 | Cloudflare Workers + wrangler | 4.142 |
| Node | 本機實測 v26.13.1（README 舊版寫 Node 22+，22 以上皆可跑） | — |
| APK 工具鏈 | JDK 21 + Android SDK（`compileSdkVersion 36`，見 `android/variables.gradle`） | — |

> `motion` 12.23.24 在 dependencies 裡但**原始碼零引用**，是未使用依賴，可考慮日後移除。

---

## 3. 系統架構與資料流

```
瀏覽器 / APK WebView（React 19 + Vite）
  │  localStorage：飲食紀錄、身分、慢性病、AI 模式、同意狀態、字級、TTS 設定
  │
  ├─ cloud_image 模式：圖片 Base64 ──POST /api/analyze-label──┐
  ├─ cloud_text 模式：瀏覽器 OCR 文字（照片不出裝置）─────────┤
  │                                                          ▼
  │                                    server.ts（本機 Express）或 worker.ts（Cloudflare）
  │                                        │  兩者是同一套 server/core.ts 的薄轉接層
  │                                        ▼
  │                              回應快取（SHA-256(圖)+慢性病+身分+mode，TTL 24h，200 筆 FIFO）
  │                                        ▼
  │                              orderedProviders()：依「今日已用/每日上限」升冪排序
  │                                        ▼
  │              OpenRouter（主力視覺，3 模型降級鏈）⇄ Gemini（gemini-3.6-flash）⇄ NVIDIA NIM（純文字）
  │                                        ▼
  │                     parseJsonLoose() → 後端確定性重算百分比 normalizeNutrientFacts()
  │                                        ▼
  │                              attachReminders() 慢性病提醒 → 回 JSON
  │
  └─ local_only 模式：前端直接 import server/localAnalysis.ts（264 行純函式）
       零網路請求。伺服器與 AI 完全不參與。
```

要點：

- **`server.ts` 與 `worker.ts` 都只是轉接層**，所有業務邏輯在 `server/core.ts`（1627 行）與 `server/handlers.ts`（1151 行，9 個 handler）。`core.ts` 只准用 `fetch`／`node:crypto`／`process.env`，**絕不可 import fs/path/os 或 tesseract.js**（Workers 不支援）。
- `worker.ts` 的 `deps` 在 `fetch` 內**每請求建一份**（依 `env`），避免 isolate 跨請求污染；GET 會把 `url.searchParams` 併進 `body`，`server.ts:104-107` 必須保持一致。
- 快取是**記憶體版**（本機 Express 與 Worker isolate 都一樣）：重啟即清。唯一持久化的是選配的 Cloudflare KV `QUIZ_BANK`（線上題庫同步用）。
- 前端所有 API 呼叫必須走 `src/utils/apiBase.ts` 的 `apiUrl(path)`：APK 的 WebView origin 是 `https://localhost`，需解析成 `https://app.labelbuddy-ai.workers.dev` 絕對網址。

---

## 4. 三種分析模式與隱私架構

定義在 `src/data/analysisModes.ts`，`AnalysisMode = 'cloud_image' | 'cloud_text' | 'local_only'`：

| 模式 | 送什麼 | 什麼離開手機 | 斷網可用 |
| --- | --- | --- | --- |
| `cloud_image` | 圖片 Base64（後端代理給 AI） | 照片 | ✗ |
| `cloud_text` | 瀏覽器 OCR 出的文字（`src/ocr/ocrBrowser.ts`：兩輪 `chi_tra+eng` → `chi_tra`，灰階對比拉伸前處理） | OCR 文字 | ✗（OCR 本身可離線跑） |
| `local_only` | 什麼都不送。前端直接呼叫 `server/localAnalysis.ts` 純函式 | **零** | ✓ |

隱私規則（改動前必讀，`scripts/check-privacy.ts` 會驗）：

- 前端同意狀態存 `labelbuddy_cloud_consent_v1`，**預設 false**；切換模式時要語音告知。
- 回應的 `data_handling` 由**後端依實際路徑**回報，不由前端宣稱。
- 快取鍵必須含 `mode:` 維度與身分，避免「腎臟病患拿到健身族的答案」。
- `android/app/src/main/AndroidManifest.xml` 的 `android:allowBackup="false"`：localStorage 裡有飲食紀錄/慢性病/身分，開備份會把這些同步上 Google 雲端，「紀錄只存在這台裝置」就不成立。
- 離線「寧可說不知道也不要說錯」（`server/ocrLabel.ts`）：本機 OCR 至少讀到 3 個核心欄位且必須有鈉或糖，否則 `ocr_failed: true` + 「請重拍」+ nutrient_facts 空陣列；**不可把 ocr_failed 的結果拿去畫風險結論**。

---

## 5. 環境變數

複製 `.env.example` 為 `.env`。**檔名必須是 `.env`**：`server.ts` 用 `dotenv.config()`，只讀 `.env`，命名成 `.env.local` 金鑰會靜默失效。

| 變數 | 必要 | 說明 |
| --- | --- | --- |
| `GEMINI_API_KEY` | 二選一 | Google AI Studio；免費 5 次/分、1500 次/日。**澳門/香港/大陸區域封鎖**：呼叫會回 `400 FAILED_PRECONDITION: User location is not supported`，程式自動偵測並冷卻 6 小時（`REGION_BLOCK_COOLDOWN_MS`），不影響另一家 |
| `GEMINI_MODEL` | 選用 | 預設 `gemini-3.6-flash`（`server/core.ts:140`） |
| `GEMINI_BASE_URL` | 選用 | 預設 `https://generativelanguage.googleapis.com/v1beta` |
| `OPENROUTER_API_KEY` | 二選一 | 主力視覺供應商；免費層約 50 次/日（未儲值）。儲值後依額度放大（OpenRouter 規則：買 10 點 → 1000/日） |
| `OPENROUTER_MODEL` | 選用 | 留空用內建 3 模型降級鏈（見 §10）；填入單一模型名即改用該模型（換付費模型時**程式不用改**） |
| `OPENROUTER_BASE_URL` | 選用 | 預設 `https://openrouter.ai/api/v1` |
| `NVIDIA_API_KEY` | 選用 | NVIDIA NIM（`openai/gpt-oss-20b`，純文字，健身週報/本機備援時的第三供應商） |
| `NVIDIA_BASE_URL` | 選用 | 預設 `https://integrate.api.nvidia.com/v1` |
| `NVIDIA_ATTEMPT_TIMEOUT_MS` | 選用 | 單一 NIM 模型逾時，預設 12000（冷啟動慢的模型要快速讓位） |
| `APP_URL` | 選用 | 對外網址，作為 OpenRouter 的 HTTP-Referer 標頭；線上部署時為 `https://app.labelbuddy-ai.workers.dev` |
| `PORT` | 選用 | 本機伺服器埠，預設 3000 |
| `AI_REQUEST_TIMEOUT_MS` | 選用 | 單次 AI 請求逾時，預設 45000 |
| `AI_CACHE_TTL_MS` | 選用 | 快取存活，預設 86400000（24h）。同圖 + 同慢性病不重複呼叫，是省額度最有效的手段 |
| `TESSERACT_LANG` | 選用 | `server/ocrLabel.ts:52` 預設 `chi_tra+eng`。**實測 `chi_tra+eng` 會噴亂碼**，正式環境建議設 `chi_tra`（這只影響伺服器端舊路徑；前端瀏覽器 OCR 已固定兩輪策略） |
| `TESSDATA_PATH` | 選用 | OCR 語言資料目錄，部署到非標準工作目錄時用 |
| `SHOW_OCR_TEXT` | 選用 | `1` 時 `npm run ocr:smoke` 印出 OCR 原始文字 |
| `DISABLE_HMR` | 開發 | `true`（字串）關閉 Vite HMR 與檔案 watch（`vite.config.ts:81-82` 比對字串 `'true'`，`=1` 無效） |
| `VITE_ALLOWED_HOSTS` | 開發 | dev server 允許的 host 後綴，預設 `.trycloudflare.com`。**刻意不用 `true`**，避免 DNS rebinding |

Worker 端的 secret 用 `wrangler secret put`（`npm run worker:secrets` 一鍵設 OpenRouter key），本機開發 Worker 用 `.dev.vars`。

只設一家金鑰也能運作：兩家依「今日使用率」輪替，任一家連續失敗自動冷卻跳過。**完全沒設金鑰時**，雲端模式會提示設定金鑰；本機（純函式）模式不受影響。

---

## 6. 本地啟動

```bash
npm install                 # 一次性
cp .env.example .env        # 填入 GEMINI_API_KEY 或 OPENROUTER_API_KEY（至少一家）
npm run dev                 # = tsx server.ts，含 predev 複製 OCR 資產
# → http://localhost:3000
```

最精簡路徑就這三行。容易報錯的地方，按機率排序：

1. **`npm run dev` 偶爾 `EBUSY: resource busy or locked, watch '…\src\…\.tmpdir\…'`**：Vite FSWatcher 撞上編輯器寫檔的暫存目錄（Windows 競態）。目錄是瞬態的，直接重啟即可；要長期安穩用 `DISABLE_HMR=true npm run dev`（但改檔後要手動重載）。
2. **`.env` 沒被載入**：十之八九是檔名打錯（`.env.local` 不會被讀）。dev 啟動 log 會印 `injected env (N) from .env`，N=0 就是沒讀到。
3. **Gemini 區域封鎖**：澳門/香港/大陸網路呼叫 Gemini 必回 400，不是金鑰問題；看 log 確認輪替已跳到 OpenRouter 即可。
4. **連點 OCR 首次很慢**：瀏覽器 OCR 要下載 ~6.4MB 資產（`public/tesseract-core/`，已 gitignore，由 `predev`/`prebuild` 的 `copy-ocr-assets.mjs` 複製）；之後有快取。
5. **埠被佔**：`EADDRINUSE: 0.0.0.0:3000` = 舊 dev server 沒退乾淨，等幾秒或殺掉舊程序。

生產建置與啟動：

```bash
npm run build   # vite build + esbuild server.ts → dist/server.cjs
npm run start   # node dist/server.cjs（提供 dist 靜態檔 + /api/*）
```

---

## 7. npm 指令總表

39 個 script（package.json 實測），按用途分組：

**開發／建置**
| 指令 | 內容 |
| --- | --- |
| `dev` | `tsx server.ts`（前置 `predev` 複製 OCR 資產） |
| `build` | `vite build` + esbuild 打包 `server.ts → dist/server.cjs` |
| `start` | `node dist/server.cjs` |
| `preview` | `vite preview` |
| `lint` | `tsc --noEmit`（型別檢查） |
| `launch` / `phone` | 局網直開 / Cloudflare tunnel 手機試用 |

**Worker（Cloudflare）**
| 指令 | 內容 |
| --- | --- |
| `worker:dev` | `vite build && wrangler dev` |
| `worker:deploy` | `vite build && wrangler deploy` |
| `worker:secrets` | `wrangler secret put OPENROUTER_API_KEY` |

**驗證（見 §15）**
`verify:conditions`、`check:i18n`、`check:cache`、`check:diet`、`check:mode`、`check:lookup`、`check:quiz`、`check:learn`、`check:privacy`、`check:bank`、`check:parity`、`check:joins`、`check:consistency`、`verify:all`（= lint + 前述 12 項）

**瀏覽器型驗證（要 dev server 在跑，不進 verify:all）**
| 指令 | 內容 |
| --- | --- |
| `check:layout` | 360×640 長者最壞字級的版面稽核（穿出/裁切/孤行/擠壓） |
| `measure:onboarding` | 引導頁 8 頁高度與向下提示行為斷言 |
| `check:ui` | UI CJK 檢查 |
| `check:conditions-ui` | 自訂病症 UI 流程（CDP 驅動） |
| `check:tts` / `probe:tts` | TTS 診斷 / 語音探測 |

**OCR / 發布**
| 指令 | 內容 |
| --- | --- |
| `ocr:assets` / `ocr:smoke` | OCR 資產複製 / OCR 冒煙測試（esbuild 打包後跑，**不能直接用 tsx**，ESM loader 與 tesseract worker 衝突會 SIGTERM） |
| `apk` | `node scripts/build-apk.mjs`（見 §12） |
| `ship` | `node scripts/ship-all.mjs`（見 §11） |
| `preview:labels` | 示範標籤預覽 |

---

## 8. API 端點

**9 條，全部有前端元件在呼叫**（舊版 README 寫部分「無人呼叫」是錯的）。定義在 `server/handlers.ts`，路由表在 `worker.ts:67-82`：

| 端點 | 方法 | 呼叫者 | 說明 |
| --- | --- | --- | --- |
| `/api/analyze-label` | POST | scan 分頁（`src/App.tsx` `sendImageForAnalysis` / `sendTextForAnalysis`） | 標籤分析主流程。body：`{imageBase64 \| ocrText, conditions[], profileId, language, analysisMode}` |
| `/api/analyze-indicators` | POST | 健身專區（`FitnessZone`） | 身體指標 → 健身建議 |
| `/api/ask-health-question` | POST | 健康問答（`HealthQASection`） | 健身/飲食自由問答；`local_only` 模式下前端直接走 `answerHealthQuestionLocally()` 不發此請求 |
| `/api/fitness-report` | POST | 健身專區 | 健身週報（NVIDIA NIM 純文字） |
| `/api/quiz-question` | POST | 食育學堂（`FoodEdClassroom`） | 生成測驗題 |
| `/api/quiz-bank` | GET `?since=<ms>` | 食育學堂 | 題庫同步（選配 Cloudflare KV `QUIZ_BANK`） |
| `/api/privacy` | GET | 設定頁 | 私隱說明文字 |
| `/api/ai-status` | GET | 開發者面板 | 各供應商 configured/冷卻/額度狀態 |
| `/api/health` | GET | 部署驗證 | 活性探針 |

安全現況：

- CORS `Access-Control-Allow-Origin: *`（刻意設計：APK WebView origin 是 `https://localhost`，必須跨來源；無 cookie/憑證所以可用 `*`），`Allow-Headers` 只有 `Content-Type`。
- **伺服器不接受前端自帶金鑰**：舊版有 `resolveClientKey(req)`（讀 `x-gemini-key` header 或 `body.apiKey`）讓客戶端塞自己的 key 走免費池，等於公開 AI 代理；已於 2026-11-27 移除，`orderedProviders()` 簽名改為 `(hasImage = false)`。
- **速率限制（2026-11-28）**：會燒 AI 額度的 5 條 POST（analyze-label / analyze-indicators / ask-health-question / fitness-report / quiz-question）有 per-IP 滑動視窗限流，預設 **10 次/60 秒**（`server/rateLimit.ts`；Express 端取 `socket.remoteAddress`、Worker 端取 `CF-Connecting-IP`，擋下回 429 + `Retry-After`）。記憶體版：Worker isolate 重啟會重置（限流是粗閘，守額度靠 DAILY_QUOTA）。測試腳本用環境變數 `RATE_LIMIT_MAX=0` 關閉。GET 端點（privacy / ai-status / health / quiz-bank）不限流。另有額度保護：OpenRouter 剩額查詢 + 每日上限（`DAILY_QUOTA = { gemini: 1500, openrouter: 50 }`）、失敗冷卻（`COOLDOWN_MS` 10 分鐘、區域封鎖 6 小時）。
- `express.json({ limit: '20mb' })`（`server.ts:52`）：保留接收舊客戶端 base64 圖的能力；現役前端 `cloud_text` 模式只送文字。

---

## 9. 專案結構

```
labelbuddy-ai/
├─ server.ts                 153 行  本機 Express 轉接層（tsx 直接跑）
├─ worker.ts                 204 行  Cloudflare Workers 轉接層
├─ server/                   15 檔，7038 行
│  ├─ core.ts               1627 行  快取/輪替/模型鏈/翻繁/後處理/normalize
│  ├─ handlers.ts           1151 行  9 個 API handler
│  ├─ smartNutritionAnalyzer.ts  773 行  本機（離線）營養引擎：18+ 病症提醒、紅黃綠文案
│  ├─ localAnalysis.ts       264 行  前端離線模式直接 import 的純函式（禁 node:*/dotenv/process.env）
│  ├─ localEngineEn.ts              離線英文引擎
│  ├─ ocrLabel.ts                   伺服器端 OCR 解析（含否定詞防護、千分位判斷）
│  ├─ labelParser.ts         441 行  標籤文字 → 結構化欄位
│  ├─ conditionAdvice.ts / conditionConstraint.ts   慢性病提醒與限制
│  ├─ smartIndicatorAnalyzer.ts / fitnessReport.ts  指標與健身週報
│  ├─ smartHealthQA.ts              離線健康問答
│  ├─ quizBank.ts / quizPrompt.ts / quizValidate.ts  題庫
├─ src/                      47 檔
│  ├─ App.tsx               4332 行  七分頁骨架 + 桌機 grid 版面
│  ├─ theme.ts               324 行  Token：TONES/TYPE/WEIGHT/BORDER/SPACE/TOUCH/RADIUS/CARD_BASE…
│  ├─ index.css                       :root font-size 20px + data-density 三級字級覆寫
│  ├─ components/            18 檔 6355 行（FitnessZone 934 / OnboardingFlow 916 / DietHealthHistory 805 / FoodEdClassroom 687 / …）
│  ├─ data/                  14 檔  analysisModes、conditions(25)、learnerProfiles(8)、quizBank、bilingual…
│  ├─ i18n/                  translations.ts 1678 行 + I18nContext（zh-TW / en）
│  ├─ ocr/ocrBrowser.ts      456 行  瀏覽器 OCR
│  ├─ utils/                 apiBase、tts(753 行)、ttsSettings、fontScale
├─ scripts/                  36 支   驗證、發布、APK、CDP 巡檢
├─ android/                  Capacitor Android 專案（compileSdkVersion 36）
├─ public/tesseract-core/    OCR 資產（gitignore，predev/prebuild 自動複製）
├─ docs/專案交接文件.md        730 行  詳細交接（部分內容較舊，以本 README 為準）
├─ AI_COLLAB.md              1237 行 多 AI 協作板（§4 訊息板只追加不覆寫）
└─ wrangler.toml             name=app、main=worker.ts、[assets] directory=./dist、run_worker_first=["/api/*"]
```

localStorage 一覽（清除資料功能會按前綴全部清掉）：

| 鍵 | 內容 | 定義處 |
| --- | --- | --- |
| `labelbuddy_selected_conditions` | 勾選的慢性病/過敏 | `src/App.tsx:273` |
| `labelbuddy_conditions_migrated_v1` | 舊資料遷移旗標 | `src/App.tsx:274` |
| `labelbuddy_custom_condition_v1` | 自訂病症 | `src/App.tsx:287` |
| `labelbuddy_diet_records_v1` | 飲食紀錄 | `src/App.tsx:290` |
| `labelbuddy_learner_profile_v1` | 身分 | `src/App.tsx:291` |
| `labelbuddy_analysis_mode_v1` | AI 模式 | `src/App.tsx:299` |
| `labelbuddy_cloud_consent_v1` | 雲端同意（預設 false） | `src/App.tsx:306` |
| `labelbuddy_onboarded_v1` | 引導完成 | `src/App.tsx:373` |
| `labelbuddy_fitness_v1` | 健身資料 | `src/components/FitnessZone.tsx:103` |
| `labelbuddy_learning_progress_v1` | 學堂進度 | `src/data/learningProgress.ts:24` |
| `labelbuddy_quiz_bank_v1` / `labelbuddy_quiz_sync_since_v1` | 題庫快取/同步點 | `src/data/quizBank.ts:32,136` |
| `labelbuddy-language` | 介面語言 | `src/i18n/I18nContext.tsx:33` |
| `labelbuddy_font_scale_v1` | 字級（comfortable/normal/compact） | `src/utils/fontScale.ts:41` |
| `labelbuddy_tts_v1` | TTS 設定 | `src/utils/ttsSettings.ts:32` |

---

## 10. AI 供應商輪替與模型鏈

`server/core.ts` 實測常數（2026-11-27）：

| 常數 | 值 | 位置 |
| --- | --- | --- |
| `DEFAULT_MODEL_CHAIN`（OpenRouter） | `dots-studio/dots-3-note-preview:free` → `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` → `qwen/qwen3.8-27b:free` | `:166` |
| `MAX_MODEL_CHAIN` | 3（OpenRouter `models` 陣列硬上限，超過回 400） | `:173` |
| `GEMINI_MODEL` | `gemini-3.6-flash` | `:140` |
| `NVIDIA_MODEL_CHAIN` | `['openai/gpt-oss-20b']`（純文字） | `:804` |
| `DAILY_QUOTA` | `{ gemini: 1500, openrouter: 50 }` | `:186` |
| `COOLDOWN_MS` / `REGION_BLOCK_COOLDOWN_MS` | 10 分鐘 / 6 小時 | `:202-203` |
| `CACHE_TTL_MS` / `CACHE_MAX_ENTRIES` | 24h / 200 筆 FIFO | `:451-452` |

輪替演算法（`orderedProviders(hasImage)`，`:258`）：

1. 過濾：無有效金鑰的供應商剔除；冷卻中剔除；帶圖請求剔除 NVIDIA（NIM 無視覺模型）。
2. 排序：按「今日已用 ÷ 每日上限」升冪 —— 兩家免費額度平均消耗。
3. `callAiModel`（`:939`）逐家嘗試：OpenRouter 先查剩額（剩 0 跳過）；失敗 `failures++`，達 2 次（或 permanent）才冷卻。
4. 成功後：`deepToTraditionalChinese()` 把簡體回應整棵轉繁體 → 後端確定性重算每日上限百分比 → `attachReminders()`。

> 免費模型的已知問題：個別中文字不可靠（鈉→鈣/鈦、無糖→低鈣），判斷與數字正確、只有敘述文字受影響；同音形近字無法用字串表修。**要根治就在 `.env` 設 `OPENROUTER_MODEL` 換付費模型，程式不用改。**
>
> 實測效能（Tech Report 2026-11-12）：關閉 reasoning 45s→1.8s；NVIDIA `reasoning_effort:low` 6.67s→2.71s；快取命中 5065ms→7ms；tessdata_best 慢 2.35×／大 4.4×，不採用。

---

## 11. 部署與三管道一致性

**三個管道必須一致**：GitHub 原始碼 ⇄ 線上 Cloudflare Worker ⇔ 桌面 APK。一致性靠 `x-build-id` 指紋驗證：

```
<meta name="x-build-id" content="<commit短雜湊>[-dirty]+<原始碼內容雜湊>" />
```

- 由 `scripts/build-stamp.mjs` 在 `vite build` 時注入 **index.html**（刻意不注入 JS —— 否則 bundle 雜湊會取決於 commit，sha256 永遠對不上）。
- `npm run check:consistency` 逐項比對：工作區乾淨、origin/main 同步、dist 指紋、線上指紋與 bundle sha256、APK 指紋。

**發布流程**：`node scripts/ship-all.mjs`（= `npm run ship`）6 步：

0. 檢查 `git status --porcelain` **必須全空**，否則直接失敗（「工作區有未提交的變更 —— 先 commit 再執行本腳本」）
1. `tsc` + 10 支 `check:*`（不含 `check:joins` 與瀏覽器型驗證；發布前建議先手動跑 `npm run verify:all`）
2. `vite build`，讀 `dist/index.html` 的 bundle 名與 build-id
3. `git push`（以 `origin/main` 是否前進判定，不看 push 結束碼）
4. `wrangler deploy` → https://app.labelbuddy-ai.workers.dev
5. `scripts/build-apk.mjs`
6. `scripts/check-consistency.ts` 終檢

ship-all **不幫你 commit**；腳本結尾提醒手動到 `AI_COLLAB.md` §4 追加訊息。Worker 的 `wrangler.toml`：`run_worker_first=["/api/*"]`、`[assets] directory="./dist"`、`APP_URL`/`AI_REQUEST_TIMEOUT_MS`/`AI_CACHE_TTL_MS` 已設。Worker **不提供** `recognizeImage`（無 tesseract.js），舊客戶端送圖會回 `OCR_NOT_AVAILABLE`。

---

## 12. APK 打包

```bash
npm run apk    # node scripts/build-apk.mjs
```

- 前置：JDK 21、Android SDK（實測 `ANDROID_HOME=C:\Users\user\Android\Sdk`，`platforms;android-36` + 任一 build-tools）。`build-apk.mjs` 從 `android/variables.gradle` 讀 `compileSdkVersion`，SDK 候選路徑含 `ANDROID_HOME`／`ANDROID_SDK_ROOT`／`%LOCALAPPDATA%\Android\Sdk`／`~/Android/Sdk`，缺料時錯誤訊息會給出對應的 `sdkmanager` 指令。
- **把 `dist/` 打進 APK 而非 `server.url` 指向線上**：這是刻意設計 ——「只在本機」承諾完全不連網，介面若從網路載入就不成立。連帶 API 必須走 `apiBase.ts` 絕對網址（WebView origin 是 `https://localhost`，CORS 因此用 `*`）。
- 相機走 `<input type="file" capture="environment">`（WebView 原生支援，**不需** Capacitor 相機外掛）；相簿 input **絕對不要加 capture**。
- `capacitor.config.ts`：`appId ai.labelbuddy.app`、`appName 營養放大鏡`、`webDir dist`、`allowMixedContent: false`。
- `AndroidManifest.xml`：`allowBackup=false`（隱私）、權限 INTERNET/CAMERA/READ_MEDIA_IMAGES/READ_EXTERNAL_STORAGE(maxSdkVersion=32)、`uses-feature camera required=false`、FileProvider `exported=false`。
- 產物輸出於專案上層目錄（如 `營養放大鏡_20261112.apk`）。

---

## 13. 桌面版面

2026-11-27 起移除「模擬手機外框」：<520px 維持手機單欄；≥520px 切換為真正的桌面 grid（`src/App.tsx` 最外層殼）：

```
┌──────────────────────────────────────────────┐
│ header（品牌左、模式 chip、tagline 右）        │ row 1，col-span-2
├──────────┬───────────────────────────────────┤
│ 側邊欄    │  main（max-w 900px，@1440 加寬     │
│ (grid    │  至 1120px)；內部 vertical scroll  │ rows 2
│ row-2~3) │                                   │
│          ├───────────────────────────────────┤
│          │ footer 操作列（與 main 同寬對齊）    │ row 3
└──────────┴───────────────────────────────────┘
```

關鍵實作：

- 側欄三級寬度：`grid-cols-[240px_1fr]`（520–899）→ `248px`（900–1199）→ `304px`（≥1200）。304px 是「說明文字單行不折」的最小寬（276px 時折兩行、列高 77→100px）。
- **Drawer 同一個 DOM 兼任手機抽屜與桌機常駐側欄**（`min-[520px]:static translate-x-0`…），不另寫一份 —— 兩份會撞 `#menu-item-*` id，自動化腳本會點錯節點。漢堡鈕與「關閉選單」在 ≥520px 隱藏。
- `<main>` 用 grid 子項必配 `min-h-0 overflow-y-auto`（grid 子項預設 `min-height:auto`，漏了就把整頁撐高、捲動條跑到瀏覽器）。
- 內容兩欄（首頁、scan、健康問答有答案時）一律 **≥900px 才生效**：600px 寬時硬切兩欄會把右欄壓碎。
- 卡片視覺桌機柔化：`min-[520px]:rounded-[18px] border-[1.5px] border-slate-200` + 兩段柔和陰影；手機保留粗藍邊（長者對比需求，見 §14）。
- 已驗證 600×800 / 1024×768 / 1366×650 / 1440×900 / 1920×1080 五種視窗無橫向溢出；360×640 長者字級版面由 `check:layout` 稽核。

引導流程（`OnboardingFlow.tsx` 893 行 + `OnboardingLanguageStep.tsx`）在桌機以 560px 置中卡片呈現；捲動提示是**佔位的底部提示條**（flex 一列），不會浮壓內容。

---

## 14. 改動前必讀的不變式

完整版在 `docs/專案交接文件.md` §3；最容易踩雷的濃縮在這（來源實測）：

1. **字級只能是 16/18/19/20px**，16 是地板；弱化靠顏色/字重，不靠縮字。`src/index.css` 有 `:root{font-size:20px}`（rem 放大 1.25×，`text-xs`=15px 是違規尺寸），要精確尺寸一律任意值 `p-[12px]`。`data-density` 三級：comfortable（長者，16→19…）、compact、normal；**新增第五種字級（如 text-[22px]）必須同時補 compact 與 comfortable，漏了不報錯**。Token 在 `src/theme.ts`。
2. **「佔每日上限幾 %」一律由後端 `normalizeNutrientFacts()` 重算**（模型算術會無聲出錯）；門檻 30%、最多 3 項；limit 與 target 方向相反（鈉 120% 壞、蛋白質 120% 好），`NutrientFactBars.tsx` 的 `factTone()` 分開處理；三條路徑（雲端成功/快取命中/本機備援）都要套用。
3. **慢性病比對是中文子字串 `.includes()`**（`server/smartNutritionAnalyzer.ts`），不是 id —— 改 `src/data/conditions.ts` 的 `name` 會靜默少警示，改完必跑 `npm run verify:conditions`。
4. 快取鍵必含身分與 mode；`RISK_TONE`/`RISK_ICON`/`RISK_LABEL` 必須一起用（紅綠色盲男性約 8%）。
5. 過敏原否定詞防護：`hasPositiveMatch()` 關鍵字前 6 字內有否定詞（無/不含/未含/未檢出）就略過；`ALLERGEN_RULES` 刻意不收單獨「魚」「卵」「麥芽」。
6. AI 稱謂規則（`server/core.ts:1404 ADDRESS_RULE`）：一律「您好」＋「您」，禁用阿公/奶奶等（不知性別年齡）。
7. **overlay 的斷點雙寫**：任何 `fixed inset-0` 全螢幕層在桌機 grid 殼下要 `min-[520px]:absolute`，否則鋪滿視窗（現全部 10 處已處理，新增 modal 時別漏）。
8. `localAnalysis.ts` 不得 import `node:*`、`dotenv`、讀 `process.env`（前端與 Worker 都要用，`check:parity` 有斷言）。
9. 自動化腳本依賴的 DOM id 是**對外契約**：`#onboarding-flow`（必須在捲動元素上）、`#onboarding-language-gate`、`#menu-item-${tab}`、`#btn-open-menu`、`#btn-home-camera`、`#btn-one-click-camera`、`#btn-pick-from-gallery`、`#btn-retake-photo`、`#qa-input` 等。改名/搬位前先 grep `scripts/`。
10. 英文翻譯拼接（翻譯字串隔著 `<strong>` 相接）必須帶尾空格，`check:joins` 會抓；中文用全形標點不需空格。

---

## 15. 驗證體系

**無單元測試框架**；驗證= 型別檢查 + 33 支專用腳本（golden fixture 比對 + CDP 瀏覽器巡檢）。

- **`npm run verify:all`**（13 關，2026-11-27 全綠）：`lint` → `verify:conditions`（病症關鍵字 ↔ 後端比對同步）→ `check:i18n`（中文漏進英文/缺鍵）→ `check:joins`（英文拼接空格）→ `check:cache`（快取鍵含身分/mode）→ `check:diet`（紀錄語言）→ `check:mode`（三模式常數一致）→ `check:lookup`（lookup 鍵）→ `check:quiz`（題庫鍵）→ `check:learn`（學堂內容映射）→ `check:privacy`（prompt 不外洩病史原文）→ `check:bank`（線上/本機題庫同步）→ `check:parity`（**後端 API ＝ 前端純函式 ＝ 重構前 golden**，32 組 fixture、18 欄位齊全、ocr_failed 不捏造、離線模組零 node 依賴）。
- **瀏覽器型**（dev server 在 3000 時手動跑）：`check:layout`（360×640 長者字級版面稽核）、`measure:onboarding`（引導頁 8 頁捲動提示斷言）、`check:ui`、`check:conditions-ui`、`check:tts`。
- **`check:consistency`**：三管道指紋比對（見 §11）。
- 基線參考：360×640 `check:layout` 目前僅剩 4 筆「孤行」警告，來源是**雲端 AI 生成的文案**（`label_reading_tip`/`alternative_advice` 在 19px/286px 框的固有現象），非硬編碼缺陷，屬已知非阻塞項。

---

## 16. 已知限制與未完成事項

誠實清單（2026-11-27）：

- **無單元測試**（見 §15 的替代驗證體系）。
- **快取是記憶體版**：重啟即清；沒有 KV 持久化分析快取。
- **端點速率限制（2026-11-28 已加）**：per-IP 滑動視窗限流（見 §安全節）。剩餘缺口只是「限流狀態在記憶體，Worker isolate 重啟會重置」——粗閘夠用，守額度靠每日上限。
- **語音輸入（2026-11-28 已實作，限定條件）**：健康問答有「用說的」按鈕（`src/utils/speechInput.ts`，Web Speech Recognition，單句模式、不自動送出）。只在 Chrome／Edge 等支援的瀏覽器顯示 —— Firefox、桌機 Safari、**Android WebView（APK）不支援**；「只在本機」模式隱藏（Chrome 語音辨識會把音訊送 Google 伺服器，與零網路承諾衝突）。TTS（朗讀）不受影響，全平台可用。
- **免費模型中文字偶發錯字**（§10）；根治靠付費模型，`.env` 一行解決。
- **Gemini 澳門/香港/大陸區域封鎖**：服務層限制，程式已自動冷卻跳過。
- **`motion` 依賴未使用**，可移除。
- **`docs/專案交接文件.md` 較舊**（寫 localOnly 布林、伺服器端 OCR、6 身分）：以本 README 為準，§3 的不變式仍然有效。
- 指標分析（`analyze-indicators`）回應的部分欄位 UI 呈現仍簡化。
- 引導頁在桌機為 560px 置中卡片（未做桌面專屬兩欄）；屬可接受現狀。

---

## 17. 授權

Apache-2.0。
