/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 瀏覽器端標籤辨識（In-browser Label OCR）
 * ============================================================================
 * 【為什麼把 OCR 從伺服器搬到瀏覽器】
 *   原本 OCR 跑在 Node 伺服器上，代表**照片必須先上傳到伺服器**才能讀取。
 *   搬到瀏覽器之後：
 *
 *   1. 【隱私】照片從來沒有離開使用者的裝置。
 *      只有「讀出來的文字」會被送到後端做分析 —— 這正是產品要承諾的事，
 *      而且是**可以驗證的事實**，不是行銷說法。
 *   2. 【後端變輕】伺服器只剩「文字 → AI」的代理，可以部署到
 *      Cloudflare Workers 這類邊緣平台（免費方案每請求只有 10ms CPU，
 *      跑不動 tesseract，但當純代理綽綽有餘）。
 *   3. 【離線】語言模型與 WASM 引擎都是本專案的靜態資源
 *      （見 scripts/copy-ocr-assets.mjs），不依賴任何 CDN。
 *
 * 【與 server/ocrLabel.ts 的關係】
 *   那個檔案仍然存在，供 `npm run ocr:smoke` 在命令列實測準確率，
 *   以及舊版客戶端送圖片時的降級路徑。
 *   解析邏輯（文字 → 營養欄位）留在伺服器端，兩邊共用同一套規則。
 *
 * 【資產位置】
 *   /tessdata/chi_tra.traineddata          ← 語言模型（7.5 MB，我們自己的）
 *   /tesseract-worker.min.js               ← Web Worker 進入點
 *   /tesseract-core/tesseract-core-*.wasm* ← 辨識引擎（依裝置能力挑一種）
 *   前兩項由 npm 腳本從 node_modules 複製，不進版控。
 */

import { createWorker, type Worker } from 'tesseract.js';

/**
 * 語言設定。
 *
 * 【實測結論：預設只用 chi_tra，不要加 eng】
 *   `chi_tra` 的模型本身就含拉丁字母，實測同一張標籤連「Nutrition Facts」
 *   都讀得出來；加上 eng 不但沒有提升準確率，還會讓 tesseract.js
 *   額外嘗試載入一個亂碼語言檔並在 console 洗出錯誤訊息。
 */
/**
 * ★★ 2026-10-04 實測後改為「兩組語言模型，兩輪各用一組」。
 *
 * 【為什麼不是固定用 chi_tra+eng】
 *   用一張**模擬實拍**（大面積彩色圖案＋表格只佔畫面一半＋模糊＋低對比＋
 *   JPEG 壓縮）的標籤實測，兩組的結果是：
 *
 *   英文標籤          只有 chi_tra         chi_tra+eng
 *     Protein         `Protean 250g` ❌   `Protein 2.509` ✅
 *     Carbohydrate    `680g` ❌           `6.80g` ✅
 *     Sugar           `100g9` ❌          `1.009` ✅
 *     Percentage      `Percenmtage` ❌    `Percentage` ✅
 *     → 小數點在 chi_tra 下**全部消失**，加 eng 後全部保留
 *
 *   中文標籤          只有 chi_tra         chi_tra+eng
 *     大卡            `大卡` ✅           `x +` ❌
 *     公克            `公克` ✅           `2%`／`公交` ❌
 *     耗時            1526ms              2593ms（+70%）
 *     → 加 eng 之後，中文的「公克」會被誤讀成「公交」，
 *        而解譯器正是靠「公克」這類關鍵字在抓數值。
 *
 * 【結論】兩邊各有勝場，**沒有一個設定是全贏的**。
 *   → 第一輪用 `chi_tra+eng`（涵蓋英文／中英混排的包裝，這是實拍最常見的情況）
 *     第二輪用 `chi_tra`（純中文標籤的救援，中文關鍵字才抓得準）
 *   這樣兩邊的優點都拿得到，代價只是第二輪才多花一次時間。
 */
/**
 * ★★ 2026-10-04：**不要改用 `tessdata_best` 的模型**（已實測，結論是退步）
 *
 * 使用者要求「換成 tesseract 的 best 模型」，我下載實測後**不採用**，
 * 理由如下（同一張模擬實拍的標籤）：
 *
 *   | 測試         | fast（現用）      | best                |
 *   | ------------ | ----------------- | ------------------- |
 *   | 英文輸出     | Protein 2.509 …   | **逐字相同**（連錯字 Dally 也一樣）|
 *   | 中文欄位數   | **5**             | 4（較差）           |
 *   | 中文耗時     | 1526ms            | **3580ms（2.35×）** |
 *   | 模型大小     | 6.2 MB            | **27 MB（4.4×）**   |
 *
 * ⚠️ 還有一個更硬的問題：best 模型在我們的核心上**直接崩潰** ——
 *   `RuntimeError: Aborted(missing function: _ZN9tesseract13DotProductSSE...)`
 *   （best 是全精度浮點，需要 SSE 路徑；fast 是整數量化，不需要）。
 *   必須把 `corePath` 從目錄改成**指定 SIMD 那個檔案**才跑得起來 ——
 *   但那等於放棄 tesseract.js 的「執行時自動挑核心」，
 *   **不支援 SIMD 的舊手機將完全無法使用本機 OCR**。
 *
 * → 大小 4.4 倍、速度 2.35 倍慢、精度沒有提升、還會犧牲舊裝置相容性。
 *   維持 `fast`。
 *   （當初的比較腳本已於 2026-10-06 移除；量測方式記在
 *     `.workbuddy-ai/memory/ARCHITECTURE.md` 附錄 A4，要重測就照那份記錄重建。）
 */
export const OCR_LANGS_PRIMARY = 'chi_tra+eng';
export const OCR_LANGS_FALLBACK = 'chi_tra';

/** 相容舊用法（未指定時用第一輪的設定） */
const OCR_LANGS = OCR_LANGS_PRIMARY;

/** 靜態資源路徑。Vite 會把 public/ 服務在根路徑下。 */
const ASSET_PATHS = {
  workerPath: '/tesseract-worker.min.js',
  corePath: '/tesseract-core',
  langPath: '/tessdata',
};

/**
 * ★★ 2026-12-02（AC-7）：單次辨識的硬性時限。
 *
 * 【為什麼一定要有】
 *   `enqueue()` 把辨識任務串成序列（同一時間只能有一個 recognize 搶 worker）。
 *   舊版**完全沒有時限**：只要 `worker.recognize()` 卡住不 resolve，
 *   這次任務就永遠 pending，而它是**整條佇列的頭** ——
 *   接著每一次掃描都會排在它後面，**永久排隊、永遠不會失敗也不會成功**。
 *   使用者看到的是「一直在分析中」，連錯誤訊息都沒有。
 *
 *   這正是 AC-7 驗收標準第 2 項「異常圖不讓後續永久排隊」。
 *
 * 【為什麼是 60 秒】
 *   實測一張 1000×1400 的標籤在低階手機上辨識約 3～8 秒；
 *   第二輪（1440px ＋ 灰階拉伸）約 10～20 秒。60 秒足夠涵蓋慢機，
 *   又能把「真的卡死」與「只是慢」分開。
 */
const RECOGNIZE_TIMEOUT_MS = 60_000;

/**
 * 最近一次 OCR 的診斷資訊（2026-10-03）。
 *
 * ★★【為什麼需要這個】
 *   使用者回報「本機 OCR 完全不行」，但我在電腦瀏覽器上**怎麼測都正常**：
 *   完整流水線（OCR ＋ 規則引擎）在標籤只佔畫面 25%、
 *   甚至在極低對比的情況下都還讀得出 鈉2350／糖8.5／碳水62。
 *
 *   也就是說：**問題只在他的裝置上，而我在這裡看不到。**
 *   繼續盲猜沒有意義 —— 所以改成把失敗的**具體原因**記錄下來，
 *   由開發者面板顯示，讓使用者直接回報那一行訊息。
 *
 *   ⚠️ 這裡刻意記錄的是「最後一次的結果」，不是歷史。
 *      開發者面板只需要知道「剛才那一次發生什麼事」。
 */
export interface OcrDiagnostics {
  /** 最後一次的結局 */
  outcome: 'ok' | 'engine-error' | 'image-error';
  /** 讀到的字數（成功時） */
  textLength: number;
  /** 錯誤訊息原文（失敗時） */
  error: string | null;
  /** 引擎是否已成功建立過 */
  engineReady: boolean;
  /** 花費毫秒 */
  elapsedMs: number;
  /** 發生時間 */
  at: string;
  /**
   * OCR 讀出的**原始文字**（截斷 500 字）。
   * 開發者面板要看的「上次標籤原文」—— 沒有這個就只能看到「讀到幾個字」，
   * 看不出「讀到了什麼、錯在哪」。
   */
  rawText: string;
}

let lastDiagnostics: OcrDiagnostics | null = null;

export function getLastOcrDiagnostics(): OcrDiagnostics | null {
  return lastDiagnostics;
}

function recordDiagnostics(d: OcrDiagnostics): void {
  lastDiagnostics = d;
  // 同時留在 console：使用者若截圖 console 也能給出線索
  console.log(`[LabelBuddy AI][OCR] ${d.outcome} len=${d.textLength} ${d.error ?? ''} ${d.elapsedMs}ms`);
}

export interface BrowserOcrResult {
  /** 是否成功執行 OCR（**不代表讀到的內容足夠**，那由伺服器端的誠實門檻判斷） */
  ok: boolean;
  /** OCR 讀出的原始文字 */
  text: string;
  /**
   * 失敗原因（供除錯顯示）。
   *
   * ★ 2026-10-02：這個欄位現在會被**使用者看到**（見 App.tsx 的 OCR 失敗處理）。
   *   理由：本機的兩個模式（只送文字／只在本機）都必須靠這支 OCR，
   *   而它不是「照片拍不好」那麼簡單就會失敗的 —— 最常見的失敗是
   *   **引擎本身載入不了**（要下載約 6.4 MB 的語言模型與 WASM）。
   *   以前一律顯示「請重拍」，使用者就一張一張重拍，永遠不會好。
   *   → 現在必須把「引擎問題」與「照片問題」分開講。
   */
  error?: string;
  /**
   * 失敗的種類。
   *   `engine` —— 引擎載入／初始化失敗（網路問題，重拍照片沒用）
   *   `image`  —— 圖片本身有問題（空白、格式不支援）
   */
  errorKind?: 'engine' | 'image';
  /**
   * ★ 2026-12-02（AC-7）：這次是不是「等到時限都沒回來」。
   *
   * 與 `errorKind === 'engine'` 分開的原因：兩者的使用者建議不同。
   * 逾時是「這台裝置跑不動／圖片太大」—— 重試同一張大概也不會好，
   * 應該建議換一張或改用雲端；而載入失敗是「網路沒抓到 6.4 MB」—— 重試有用。
   */
  timedOut?: boolean;
}

/**
 * 已建立的 worker，**以語言組合為鍵**（見 getWorker 的說明）。
 * 兩輪會各建一個：`chi_tra+eng` 與 `chi_tra`。
 */
const workerPromises = new Map<string, Promise<Worker>>();

/** 最近一次使用／建立的 worker（僅供水準判斷與除錯顯示） */
let workerPromise: Promise<Worker> | null = null;
/** 序列化任務，避免同一時間有兩個 recognize 搶同一個 worker */
let taskQueue: Promise<unknown> = Promise.resolve();

/**
 * ★★ 2026-12-02（AC-7）：`enqueue` 加上時限與「卡死後仍放行佇列」。
 *
 * 【原本的兩個問題】
 *   1. **沒有時限**：`task()` 永遠不 resolve 時，`run` 永遠 pending，
 *      `taskQueue` 也就永遠在等它 → 之後每一次辨識都排在這顆死結後面，
 *      永久排隊（不是失敗，是「永遠不結束」）。
 *   2. **卡死的 worker 會被沿用**：就算靠外部手段解開佇列，
 *      下一次 `getWorker()` 拿到的還是同一個壞掉的 worker。
 *
 * 【這裡的做法】
 *   逾時就 `reject`，並把該語言的 worker 從快取移除
 *   （`workerPromises.delete`），讓下一次重新建立一個乾淨的。
 *   ⚠️ 真正的 `task()` 沒辦法「取消」—— tesseract 沒有提供 abort。
 *      它可能稍後才結束，那時它的結果會被丟棄（promise 已經 reject 了），
 *      而 `taskQueue` 用的是 `run.catch(...)`，所以那顆未結束的任務
 *      不會拖住後面的任務。這正是「不讓後續永久排隊」的關鍵。
 */
function enqueue<T>(task: () => Promise<T>, timeoutMs = RECOGNIZE_TIMEOUT_MS): Promise<T> {
  const run = taskQueue.then(task, task);
  /**
   * ⚠️ `taskQueue` 指的是「**有上限的**」那一條 —— 不能直接接 `run`，
   *    否則時限只是多了一個 reject，佇列本身還是被卡死的那顆拖著。
   */
  const guarded = new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`OCR_TIMEOUT:${timeoutMs}`));
    }, timeoutMs);
    run.then(
      (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    );
  });
  taskQueue = guarded.catch(() => undefined);
  return guarded;
}

/**
 * 引擎狀態（2026-11-30）。三態：還沒開始／正在下載初始化／可以掃了。
 *
 * 【為什麼要三態】
 *   舊版 `isBrowserOcrReady()` 回 `workerPromise !== null` ——
 *   而 `workerPromise` 在**按下「建 worker」的當下**就被賦值，
 *   不是等它真的載好。於是開發者面板在 6.4 MB 還在跑的時候
 *   就顯示「已載入」，使用者照著去掃，掃描立刻失敗。
 *   這種「狀態顯示與事實相反」正是本專案紅線要避免的那類 bug。
 */
export type BrowserOcrState = 'idle' | 'loading' | 'ready';

/**
 * ★★ 2026-12-02（AC-7）：狀態改成**以語言組合為鍵**。
 *
 * 【原本的 bug】
 *   舊版是單一個 `let ocrState`。第一輪（`chi_tra+eng`）建好時它就是 'ready'，
 *   但第二輪要用的 `chi_tra` 根本還沒開始下載 ——
 *   開發者面板顯示「已載入」，使用者照著去掃，第二輪卻要重新等 6.4 MB。
 *   （`getWorker` 本來就以語言為鍵建 worker，只有狀態沒有跟上。）
 */
const ocrStates = new Map<string, BrowserOcrState>();

function setOcrState(langs: string, state: BrowserOcrState): void {
  if (state === 'idle') ocrStates.delete(langs);
  else ocrStates.set(langs, state);
}

/** 指定語言組合的狀態；省略時代表「最常用的那一組」。 */
export function getBrowserOcrStateOf(langs: string = OCR_LANGS): BrowserOcrState {
  return ocrStates.get(langs) ?? 'idle';
}

/**
 * 建立（或取用既有的）worker。
 *
 * worker 的建立要下載並初始化 WASM 引擎，實測需要數秒，
 * 因此只建立一次並重複使用 —— 同一場使用中的第二次掃描會快很多。
 */
function getWorker(langs: string = OCR_LANGS): Promise<Worker> {
  /**
   * ⚠️ 用 **Map 以語言組合為鍵**，而不是單一個全域 promise。
   *
   * 【為什麼】兩輪用不同的語言模型（chi_tra+eng / chi_tra）。
   *   若只有一個 promise，第二輪會沿用第一輪的 worker ——
   *   也就是**語言模型根本沒換**，第二輪等於白跑一次，
   *   而且不會有任何錯誤訊息。
   */
  const existing = workerPromises.get(langs);
  if (existing) return existing;

  setOcrState(langs, 'loading');
  const created = createWorker(langs, 1, {
    ...ASSET_PATHS,
    // traineddata 是未壓縮的原始檔，必須關閉 gzip 期待
    gzip: false,
    logger: () => {
      /* 關閉進度輸出；載入畫面已有自己的進度提示 */
    },
  })
    .then((worker) => {
      setOcrState(langs, 'ready');
      return worker;
    })
    .catch((err) => {
      // 建立失敗就把這一筆清掉，下次掃描可以重試
      workerPromises.delete(langs);
      setOcrState(langs, 'idle');
      throw err;
    });
  workerPromises.set(langs, created);
  /** 向後相容：`isBrowserOcrReady()` 與除錯訊息仍看這個 */
  workerPromise = created;
  return created;
}

/**
 * 在瀏覽器端辨識標籤照片的文字。
 *
 * @param imageDataUrl 圖片的 data URL（`data:image/jpeg;base64,...`）
 */
export async function recognizeLabelTextInBrowser(
  imageDataUrl: string,
  /** 語言模型組合（省略時用第一輪的 chi_tra+eng） */
  langsOverride?: string
): Promise<BrowserOcrResult> {
  if (!imageDataUrl) {
    return { ok: false, text: '', error: '沒有圖片', errorKind: 'image' };
  }

  const startedAt = Date.now();
  const langs = langsOverride ?? OCR_LANGS;
  try {
    const text = await enqueue(async () => {
      const worker = await getWorker(langs);
      // 瀏覽器端的 recognize 直接接受 data URL，不需要先轉成 Buffer
      const { data } = await worker.recognize(imageDataUrl);
      return data.text || '';
    });
    recordDiagnostics({
      outcome: 'ok',
      textLength: text.length,
      error: null,
      engineReady: true,
      elapsedMs: Date.now() - startedAt,
      at: new Date().toLocaleTimeString(),
      rawText: text.slice(0, 500),
    });
    return { ok: true, text };
  } catch (err: any) {
    /**
     * ★ 2026-10-02：把「引擎失敗」與「圖片失敗」分開。
     *
     * 這裡是使用者體驗的關鍵：引擎失敗（要下載 6.4 MB）**重拍照片沒有用**，
     * 但舊版一律顯示「請重拍」，使用者就一直在原地重拍。
     * 判斷方式：只要錯誤不是「圖片」相關，就是引擎問題。
     */
    const rawMsg = err?.message || String(err);
    /**
     * ★★ 2026-12-02（AC-7）：逾時單獨處理，而且**必須先把壞掉的 worker 丟掉**。
     *   不丟掉的話下一次 `getWorker(langs)` 會拿回同一個卡死的 worker，
     *   於是每一輪都逾時 —— 使用者看到的是「怎麼試都不行」。
     */
    const timedOut = rawMsg.startsWith('OCR_TIMEOUT:');
    if (timedOut) {
      workerPromises.delete(langs);
      setOcrState(langs, 'idle');
    }
    /**
     * ★★ 2026-12-02（AC-7）：把引擎的原文**在地化**（計畫書 FF-8）。
     *
     * 【為什麼】Tesseract 的錯誤是英文技術訊息，例如
     *   `Error: Network error: Failed to fetch tesseract-core-simd.wasm`。
     *   它會直接顯示在英文介面（甚至中文介面）給長者看 ——
     *   既看不懂，也無法行動。真正該講的是「引擎沒有載入成功，請重試」。
     *   原文仍然保留給 `recordDiagnostics`／開發者面板，只是不給使用者看。
     */
    const msg = timedOut
      ? 'OCR_TIMEOUT'
      : /圖片|image|decode|畫布/i.test(rawMsg)
        ? rawMsg
        : `引擎載入或辨識失敗（原始訊息：${rawMsg}）`;
    const isImageProblem = !timedOut && /圖片|image|decode|畫布/i.test(rawMsg);
    /**
     * ★ 把失敗的具體原因記錄下來 —— 這是「使用者說不行、我卻重現不出來」
     *   唯一的突破口（見檔案上方的 OcrDiagnostics 說明）。
     */
    recordDiagnostics({
      outcome: isImageProblem ? 'image-error' : 'engine-error',
      textLength: 0,
      /**
       * ⚠️ 這裡記的是**原始**訊息（`rawMsg`），不是給使用者看的那句。
       *    開發者面板要的正是 Tesseract 的原文 —— 那是唯一能查的原因。
       */
      error: rawMsg,
      engineReady: getBrowserOcrStateOf(langs) === 'ready',
      elapsedMs: Date.now() - startedAt,
      at: new Date().toLocaleTimeString(),
      rawText: '',
    });
    return {
      ok: false,
      text: '',
      error: msg,
      errorKind: isImageProblem ? 'image' : 'engine',
      ...(timedOut ? { timedOut: true as const } : {}),
    };
  }
}

/* ---------------------------------------------------------------------------
 * 前處理與高品質重試（2026-10-02 新增）
 *
 * 【為什麼需要】
 *   本機的兩個模式（只送文字／只在本機）都吃這支 OCR。真實回報是
 *   「影得多好也不行」—— 但真正的問題往往不是照片，而是**引擎沒載入成功**。
 *   不過照片端確實也有一個可以便宜改善的地方：
 *
 *   App 在 OCR 模式下把照片縮到長邊 1024px、JPEG 品質 0.8。
 *   對「整包裝入鏡、營養表只佔一小塊」的構圖，小字會變得很吃力。
 *   而本機模式**不需要上傳照片**，所以提高解析度不吃任何網路成本，
 *   只多花一點 CPU。因此策略是：
 *     第一輪：1024px（快，涵蓋大多數情況）
 *     第二輪（只在第一輪失敗時）：1440px ＋ 灰階對比拉伸
 *   只在需要時多付 CPU，平常不多花時間。
 * ------------------------------------------------------------------------- */

/* 註：原本有一個 OCR_RETRY_MAX_DIM 常數（第二輪放大用），
   2026-10-03 已移除 —— 第二輪改成「換一種前處理」而不是「放大更多」。
   理由見 App.tsx 的 runBrowserOcr 說明。 */

/**
 * 灰階 + 對比拉伸。
 *
 * 【為什麼是這兩個，不是二值化】
 *   二值化（黑白切一個門檻）在**打光不均勻**的照片上很危險 ——
 *   反光那半邊會整片變白、陰影那半邊整片變黑，字直接消失。
 *   灰階 + 依直方圖拉伸對比則不會有這個問題：它只是把偏灰的影像拉開，
 *   不會把任何區域「判死」。
 *
 * 實作在 canvas 上做（不需要額外 WASM），成本約幾十毫秒。
 */
export function preprocessDataUrlForOcr(imageDataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(imageDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const px = data.data;

        // 1) 灰階（BT.601 亮度）
        const lum = new Uint8Array(canvas.width * canvas.height);
        for (let i = 0, j = 0; i < px.length; i += 4, j++) {
          lum[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
        }

        // 2) 找 2% / 98% 百分位當黑白點（避開反光點與陰影這種極端值）
        const hist = new Uint32Array(256);
        for (let i = 0; i < lum.length; i++) hist[lum[i]]++;
        const total = lum.length;
        let lo = 0;
        let hi = 255;
        let acc = 0;
        for (let v = 0; v < 256; v++) {
          acc += hist[v];
          if (acc >= total * 0.02) {
            lo = v;
            break;
          }
        }
        acc = 0;
        for (let v = 255; v >= 0; v--) {
          acc += hist[v];
          if (acc >= total * 0.02) {
            hi = v;
            break;
          }
        }

        // 沒有足夠的對比 → 原樣回傳（硬拉只會放大雜訊）
        if (hi - lo < 10) {
          resolve(imageDataUrl);
          return;
        }

        const scale = 255 / (hi - lo);
        const lut = new Uint8Array(256);
        for (let v = 0; v < 256; v++) {
          lut[v] = Math.max(0, Math.min(255, Math.round((v - lo) * scale)));
        }

        for (let i = 0, j = 0; i < px.length; i += 4, j++) {
          const v = lut[lum[j]];
          px[i] = px[i + 1] = px[i + 2] = v;
        }
        ctx.putImageData(data, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
      } catch {
        // 前處理失敗不是致命錯誤 —— 用原圖繼續
        resolve(imageDataUrl);
      }
    };
    img.onerror = () => resolve(imageDataUrl);
    img.src = imageDataUrl;
  });
}

/**
 * 預先建立 worker。
 *
 * 可在使用者還在對準標籤時就先呼叫，讓正式掃描時不必等引擎初始化。
 * 失敗不拋錯 —— 這只是加速，不影響正確性。
 *
 * ★★ 2026-10-02：**這支函式存在了很久，但從來沒有被呼叫過**（死匯入）。
 *
 * 【為什麼這是一個嚴重的 bug，而不是「少了個加速」】
 *   引擎要下載：語言模型 2.37 MB ＋ WASM 核心約 4 MB ＋ worker 62 KB
 *   ＝ **約 6.4 MB**。
 *   沒有預熱＝這 6.4 MB 會在**使用者按下快門的那一刻**才開始下載。
 *   在超市（訊號最差的地方）下載一個 6.4 MB 的檔案，失敗機率很高；
 *   一旦失敗，`createWorker()` 會拋錯 → OCR 失敗 → App 卻顯示
 *   「看不清楚標籤數字，請重拍」→ **使用者一直重拍，而照片從來不是問題**。
 *
 *   這正是「本機的兩個模式 scan 唔到嘢，影得多好也不行」最合理的解釋：
 *   只有那兩個模式需要這 6.4 MB，而「直接雲端」完全不需要。
 *
 * → 現在在 App 進入主頁／掃描頁時就會呼叫（見 App.tsx 的 useEffect）。
 */
export function warmUpBrowserOcr(): void {
  void getWorker().catch(() => {
    /* 預熱失敗就等正式掃描時再試 */
  });
  /**
   * ★★ 2026-12-02（AC-7 / BS-10）：**第二輪的語言也要預熱**。
   *
   * 【原本的 bug】
   *   只預熱 `OCR_LANGS_PRIMARY`（`chi_tra+eng`）。第二輪改用
   *   `OCR_LANGS_FALLBACK`（`chi_tra`）—— 那是**另一份語言模型**，
   *   從沒下載過。於是「第一輪讀不清楚 → 自動第二輪」這條補救路徑，
   *   會在超市（訊號最差的地方）臨時再抓一次模型，然後失敗。
   *   補救機制在最需要它的時候最脆弱。
   *
   * 【為什麼可以排隊而不阻塞】
   *   `getWorker()` 只回 promise，不 await；兩份模型會依序下載。
   *   第二份只在「真的需要第二輪」時才用得到，先抓好純粹是備援。
   */
  void getWorker(OCR_LANGS_FALLBACK).catch(() => {
    /* 第二輪的模型抓不到不影響第一輪，等真的要用時再試一次 */
  });
}

/**
 * 引擎是否**真的載好**了（給 UI 顯示用）。
 *
 * ⚠️ 只有 worker 的 promise 已經 resolve 才回 true（2026-11-30 修）。
 *    舊版回 `workerPromise !== null`，初始化中就回 true，
 *    開發者面板會顯示「已載入」而實際還在下載。
 *
 * ⚠️ 這裡只回報「有沒有載好」，不做「正在載」的細部狀態 ——
 *    tesseract 的 logger 進度在不同版本格式不一，拿它做 UI 反而容易誤導。
 *    要三態請用 `getBrowserOcrState()`。
 */
export function isBrowserOcrReady(): boolean {
  return getBrowserOcrStateOf(OCR_LANGS) === 'ready';
}

/**
 * 引擎三態（給開發者面板顯示用）。
 *
 * ⚠️ 2026-12-02（AC-7）：現在回報的是**第一輪那組語言**（`chi_tra+eng`）的狀態。
 *    開發者面板代表的是「能不能掃」，而能不能掃取決於第一輪的模型。
 *    要看特定語言的狀態請用 `getBrowserOcrStateOf(langs)`。
 */
export function getBrowserOcrState(): BrowserOcrState {
  return getBrowserOcrStateOf(OCR_LANGS);
}

/**
 * 關閉 worker 並釋放資源。
 *
 * ⚠️ 一般使用**不需要**呼叫（worker 就是要重複使用）。
 *    只有要徹底重置狀態時才用得到。
 */
export async function shutdownBrowserOcr(): Promise<void> {
  const pending = workerPromise;
  workerPromise = null;
  /**
   * ⚠️ 全部清掉，不只最後一個（2026-11-30 修）。
   *    兩輪辨識各建一個 worker（`chi_tra+eng` 與 `chi_tra`），
   *    舊版只終止 `workerPromise` 指到的那一個 → 另一個永遠活著，
   *    每次「重置」都留一份 WASM 記憶體沒放掉。
   */
  const all = Array.from(workerPromises.values());
  workerPromises.clear();
  ocrStates.clear();
  if (pending) all.push(pending);
  for (const p of new Set(all)) {
    try {
      const worker = await p;
      await worker.terminate();
    } catch {
      /* 已經壞掉的 worker 直接放棄 */
    }
  }
}
