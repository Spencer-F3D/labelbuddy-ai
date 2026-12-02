/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 開發者面板（隱藏）— 2026-10-03 新增
 * ============================================================================
 * 進入方式：連續點「LabelBuddy AI」主標 **7 下**。
 *
 * 【為什麼要隱藏、不做成看得見的按鈕】
 *   這個面板是給開發者／評審答辯時看的，一般使用者看到一堆
 *   「供應商冷卻中／快取 37 筆／模型鏈」只會困惑，而且會怕自己按壞什麼。
 *   所以走隱藏手勢：知道的人按得出來，不知道的人不會誤觸。
 *
 * 【為什麼是 7 下而不是 3 下】
 *   3 下太容易誤觸（連點標題在手機上很常見）。
 *   7 下幾乎不可能是意外，而且不需要記複雜手勢。
 *   ★ 點擊計數必須有**時間窗**：不能讓使用者分三天點 7 下也打開。
 *     這裡用 2 秒 —— 中間停超過 2 秒就重新算。
 *
 * 【面板要回答什麼】
 *   使用者指定「有寫 AI 用了多少等資訊」。所以核心是**用量與額度**：
 *     ① 哪幾家 AI 供應商現在可用？今天用了幾次、上限多少？
 *     ② 有沒有在冷卻？上次失敗原因是什麼？
 *     ③ 標籤辨識用哪條模型鏈？健身週報用哪條？（兩條是分開的）
 *     ④ 快取命中多少？（這是延長免費額度最有效的一層）
 *   另外附上環境資訊，因為「語音沒聲音」「本機 OCR 讀不到」這類問題
 *   幾乎都跟執行環境有關（網頁 vs APK、有無原生 TTS）。
 * ============================================================================
 */

import React, { useEffect, useRef, useState } from 'react';
import { X, RefreshCw, Cpu, Server, Activity, Smartphone, Globe } from 'lucide-react';
import { apiUrl } from '../utils/apiBase';
import { useI18n } from '../i18n/I18nContext';
import { useDialogFocusTrap } from '../utils/focusTrap';
import { isNativeTts, canSpeak } from '../utils/tts';
import { getBrowserOcrState, getLastOcrDiagnostics } from '../ocr/ocrBrowser';

/**
 * 讀取「這是第幾版」（2026-11-30）。
 *
 * ⚠️ 與 `getBuildId()` 是**兩個不同的問題**，不要合併：
 *   - `x-build-id`   → 「這份產物是用哪一份程式碼建的」（每次提交都變，含 commit）
 *   - `x-app-version` → 「這是第幾版」（人看的，改 `version.properties` 才變）
 *   使用者問的通常是後者；維護者排查三管道是否同步才需要前者。
 *
 * 顯示成 `V1.0.1`（檔案裡存 `1.0.1`，V 只在顯示時加，避免有人把 V 一起寫進設定檔）。
 * 開發模式同樣有這個 meta（`vite.config.ts` 的 `appVersionPlugin` 沒有 build-only），
 * 所以本機看到的版本與 APK、線上應一致 —— 讀不到才是異常，要說出來。
 */
function getAppVersion(): string {
  if (typeof document === 'undefined') return '—';
  const el = document.querySelector('meta[name="x-app-version"]');
  return el?.getAttribute('content') || '（讀不到版本）';
}

/**
 * 讀取「執行中的這一份」的建置指紋。
 *
 * ⚠️ 從 `<meta name="x-build-id">` 讀，**不是**用 Vite 的 `define` 注入成常數。
 *    注入進 JS 會讓 bundle 的雜湊取決於指紋（而指紋含 commit），
 *    於是「同一份程式碼、只是有人後來又提交了文件」也會產生不同的 bundle
 *    → 破壞 `scripts/check-consistency.ts` 的 sha256 比對。
 *    詳見 `vite.config.ts` 的 `buildStampPlugin` 說明。
 *
 * 開發模式（vite dev）不會注入這個 meta，所以顯示「（開發模式）」。
 */
function getBuildId(): string {
  if (typeof document === 'undefined') return '—';
  const el = document.querySelector('meta[name="x-build-id"]');
  return el?.getAttribute('content') || '（開發模式）';
}

/** `/api/ai-status` 的回應形狀（只宣告我們用到的欄位） */
interface AiStatus {
  status?: string;
  hasKey?: boolean;
  providers?: Array<{
    name: string;
    configured: boolean;
    available: boolean;
    usedToday: number;
    dailyQuota: number;
    coolingDownUntil: string | null;
    lastError: string | null;
    /** 最後一次呼叫的耗時（毫秒，-1 = 還沒跑過） */
    lastLatencyMs?: number;
  }>;
  models?: string[];
  /** NIM 的補充資訊。⚠️ NIM 已在輪替鏈上（見 providers）—— 這裡只是模型清單。 */
  nvidia?: { configured: boolean; models: string[] };
  cacheEntries?: number;
  openrouterQuota?: { remaining?: number; limit?: number } | null;
  message?: string;
}

export interface DeveloperPanelProps {
  onClose: () => void;
  /**
   * 上一次分析的 AI 結果（2026-10-03 使用者要求「增加上次標籤原文」）。
   *
   * ⚠️ 由 App 傳進來而不是面板自己去抓 —— 面板是純顯示元件，
   *    不應該為了顯示而再發一次請求（那會多花一次 AI 額度）。
   */
  lastAi?: {
    provider?: string;
    model?: string;
    rawText?: string;
  } | null;
  /** 目前的執行環境資訊（由 App 提供，避免面板自己去猜） */
  context: {
    analysisMode: string;
    profileId: string;
    language: string;
    userAgent: string;
  };
}

export const DeveloperPanel: React.FC<DeveloperPanelProps> = ({ onClose, context, lastAi }) => {
  const { t } = useI18n();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(true);

  /**
   * AC-6：焦點鎖在面板內 + Escape 關閉 + 關閉後焦點歸還。
   *
   * 這個面板是「一直開著」的工具型介面（開發者會反覆看數字），
   * Escape 關閉對它特別重要 —— 否則只能想辦法把焦點移回右上角的 X。
   */
  const panelRef = useDialogFocusTrap(true, onClose);
  const [failed, setFailed] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string>('');

  /**
   * ★ 2026-10-07：「只在本機」時**不查雲端狀態**。
   *
   * 【為什麼】
   *   這個面板是連點標題 7 下才會開的診斷工具，它會打 `/api/ai-status`。
   *   但「只在本機」的定義是**零網路請求** —— 留這個例外，
   *   那句話就不是事實了（而且這個面板剛好是使用者最容易拿來「驗證」
   *   有沒有連線的地方，留例外反而最容易被誤解）。
   *
   * 【為什麼不是顯示「連不上」】
   *   那不是錯誤，是那個模式**應有的行為**。顯示紅色的「連不上」
   *   會讓人以為壞了，還會誘導他去換模式。所以另外給一句說明。
   */
  const isLocalOnly = context.analysisMode === 'local_only';

  /**
   * ★ 2026-12-02（AC-7）：面板被關掉／元件卸載時，請求要停。
   *
   * 這個面板的 `load()` 會打 `/api/ai-status`，而它可能很慢
   * （Worker 冷啟動、供應商探測）。使用者在等待時按 X 關閉面板，
   * 請求照樣回來 `setStatus` / `setFetchedAt` 對已卸載的元件。
   */
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const load = async () => {
    if (isLocalOnly) {
      setStatus(null);
      setFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    /** 手動「重新整理」連按兩次時，先收掉前一個，避免兩份結果互相比賽 */
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(apiUrl('/api/ai-status'), { signal: controller.signal });
      /**
       * ★★ 2026-12-02（AC-7）：先看 `res.ok`。
       *
       * 【原本的 bug】
       *   舊版直接 `await res.json()` 然後 `setStatus(json)` —— **完全不看狀態碼**。
       *   `/api/ai-status` 失敗時回的是 `{error, message}`（本專案所有錯誤都是這個形狀），
       *   那也是一個合法的 JSON 物件，於是被當成「AI 狀態」原樣顯示：
       *   面板上出現一整排「—」，看起來像「供應商全掛了」，
       *   而真正的原因（例如 404 打錯路徑、500 內部錯誤）反而看不到。
       *   若平台回的是 HTML 錯誤頁，`res.json()` 會拋，`failed` 才會變 true ——
       *   也就是說**同一個故障，回 JSON 時靜默、回 HTML 時才報錯**。
       *
       * 【為什麼這裡不顯示「失敗原因」給使用者看】
       *   這是開發者面板，但使用者也可能點進來（連點 7 下標題）。
       *   顯示 `HTTP 500` 這種字對他們沒有意義，所以仍然只顯示既有的
       *   「無法取得」文案；技術細節留在 console。
       */
      const json: any = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!res.ok) {
        console.warn('[LabelBuddy AI] ai-status 失敗', res.status, json?.error);
        setFailed(true);
        return;
      }
      setStatus(json as AiStatus);
      setFetchedAt(new Date().toLocaleTimeString());
    } catch (err: any) {
      /** AbortError 是我們自己取消的，不是失敗 —— 不要顯示紅字 */
      if (err?.name === 'AbortError') return;
      if (!mountedRef.current) return;
      setFailed(true);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    /**
     * ★ 2026-11-30（審查報告「待驗證群」）：依賴改成 `[isLocalOnly]`。
     *
     * 【原本的 bug】
     *   舊版依賴是空陣列（還加了 eslint-disable 把規則關掉）。
     *   `load()` 在 mount 那一刻把 `isLocalOnly` 捕捉進閉包，
     *   之後不論模式怎麼變，它看到的永遠是「開啟面板時的模式」。
     *   於是面板開著時切到「只在本機」：
     *     · 按「重新整理」仍會打 `/api/ai-status` → 違反零網路承諾
     *   反過來，面板開著時從「只在本機」切回雲端：
     *     · 按「重新整理」永遠不 fetch，畫面停在「此模式不查雲端」
     *   兩種都靜默（沒有錯誤訊息），而且這個面板正是使用者拿來
     *   驗證「到底有沒有連線」的地方 —— 錯在這裡最傷。
     *
     * 【為什麼這樣就對】
     *   `load` 每次 render 都是新的閉包，`isLocalOnly` 一變 effect 就重跑，
     *   重跑時拿到的是**當下**那個閉包 → 判斷與顯示永遠一致。
     *   順帶把 eslint-disable 拿掉（不再需要壓抑規則）。
     */
  }, [isLocalOnly]);

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-start gap-[8px] text-[16px] leading-snug">
      <span className="shrink-0 font-black text-slate-500 min-w-[104px]">{label}</span>
      {/* ⚠️ 用 break-all 而不是 break-words：
          模型 ID（dots-studio/dots-3-note-preview:free）這種字串**沒有空白**，
          break-words 找不到斷點 → 直接穿出框框（使用者回報的溢出問題）。
          break-all 允許在任何字元斷行，長 token 才不會溢出。 */}
      <span className="flex-1 min-w-0 font-bold text-slate-900 break-all">{value}</span>
    </div>
  );

  return (
    <div
      ref={panelRef}
      className="fixed inset-0 min-[520px]:absolute z-[80] bg-black/70 flex items-start justify-center overflow-y-auto p-[12px] focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-label={t('dev.title')}
      /* 讓容器本身接得住焦點（見 utils/focusTrap.ts 的 fallback 說明） */
      tabIndex={-1}
    >
      <div className="w-full max-w-[420px] bg-white rounded-2xl border-2 border-slate-800 flex flex-col my-[16px]">
        {/* ── 標題列 ── */}
        <div className="flex items-center gap-[8px] px-[14px] py-[12px] border-b-2 border-slate-200">
          <Cpu className="w-[24px] h-[24px] shrink-0 text-slate-800" aria-hidden="true" />
          <h2 className="flex-1 min-w-0 text-[19px] font-black text-slate-950">{t('dev.title')}</h2>
          <button
            type="button"
            onClick={() => void load()}
            aria-label={t('dev.refresh')}
            className="w-[44px] h-[44px] shrink-0 rounded-xl border-2 border-slate-300 flex items-center justify-center cursor-pointer active:scale-90"
          >
            <RefreshCw className={`w-[20px] h-[20px] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            id="dev-panel-close"
            onClick={onClose}
            aria-label={t('dev.close')}
            className="w-[44px] h-[44px] shrink-0 rounded-xl border-2 border-slate-300 flex items-center justify-center cursor-pointer active:scale-90"
          >
            <X className="w-[20px] h-[20px]" aria-hidden="true" />
          </button>
        </div>

        {/* ★★ 2026-10-04：容器層級加 `overflow-wrap: anywhere`。
            【為什麼不是一個一個元素補】
              使用者回報「OpenRouter quota API 下一行仍然穿出框框」——
              我上一輪是「看到哪個元素會溢出就補 break-all」，
              結果漏了 openrouterQuota 那一行。這種補法天生會漏。
            ★ `overflow-wrap: anywhere` 是**繼承屬性**，設在最外層容器上，
              底下所有文字自動生效；而且它與 `break-word` 不同：
              **會影響 min-content 尺寸**，所以 flex 子項也算得對。
            → 之後面板再加任何欄位，都不需要記得補斷行。 */}
        <div className="flex flex-col gap-[16px] p-[14px] [overflow-wrap:anywhere]">
          {/* ── 1. AI 用量 ─────────────────────────────────── */}
          <section className="flex flex-col gap-[8px]">
            <h3 className="flex items-center gap-[6px] text-[18px] font-black text-slate-900">
              <Activity className="w-[20px] h-[20px] text-emerald-700" aria-hidden="true" />
              {t('dev.aiUsage')}
            </h3>

            {/* ★ 2026-10-07：只在本機時顯示「本來就不查」，不是「連不上」 */}
            {isLocalOnly && (
              <p className="text-[16px] font-bold text-emerald-800 bg-emerald-50 rounded-lg px-[10px] py-[8px]">
                {t('dev.localOnlyNote')}
              </p>
            )}

            {loading && !status && !isLocalOnly && (
              <p className="text-[16px] font-bold text-slate-500">{t('dev.loading')}</p>
            )}
            {failed && (
              <p className="text-[16px] font-bold text-rose-800 bg-rose-50 rounded-lg px-[10px] py-[8px]">
                {t('dev.cannotReach')}
              </p>
            )}

            {status?.providers?.map((p) => {
              /**
               * ⚠️ 「已設定但冷卻中」與「沒設定金鑰」要分開講。
               *    前者等一下會自己好，後者永遠不會 —— 混在一起講會讓人誤判。
               */
              const state = !p.configured
                ? t('dev.noKey')
                : p.coolingDownUntil
                  ? t('dev.cooling')
                  : t('dev.available');
              return (
                <div
                  key={p.name}
                  className="rounded-xl border-2 border-slate-200 bg-slate-50 px-[10px] py-[8px] flex flex-col gap-[4px]"
                >
                  <div className="flex items-center gap-[8px] min-w-0">
                    <span
                      className={`w-[10px] h-[10px] rounded-full shrink-0 ${
                        p.available ? 'bg-emerald-600' : p.coolingDownUntil ? 'bg-amber-500' : 'bg-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-[18px] font-black text-slate-900">{p.name}</span>
                    <span className="text-[16px] font-bold text-slate-600">{state}</span>
                    <span className="ml-auto shrink-0 text-[16px] font-black text-slate-900">
                      {p.usedToday} / {p.dailyQuota}
                      {/* 最後一次耗時 —— 使用者反映「NVIDIA API 過慢」，
                          有數字才能判斷是冷啟動還是模型本身慢 */}
                      {typeof p.lastLatencyMs === 'number' && p.lastLatencyMs >= 0 && (
                        <span className="ml-[6px] font-bold text-slate-500">
                          {(p.lastLatencyMs / 1000).toFixed(1)}s
                        </span>
                      )}
                    </span>
                  </div>
                  {/* 用量長條：一眼看出離上限多遠 */}
                  <div className="h-[8px] rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
                    <div
                      className="h-full bg-blue-700"
                      style={{ width: `${Math.min(100, (p.usedToday / Math.max(p.dailyQuota, 1)) * 100)}%` }}
                    />
                  </div>
                  {p.lastError && (
                    <p className="text-[16px] font-bold text-rose-800 break-all">{t('dev.lastError')}: {p.lastError}</p>
                  )}
                  {p.coolingDownUntil && (
                    <p className="text-[16px] font-bold text-amber-800">
                      {t('dev.cooldownUntil')} {new Date(p.coolingDownUntil).toLocaleTimeString()}
                    </p>
                  )}
                </div>
              );
            })}

            {status?.openrouterQuota && (
              <p className="text-[16px] font-bold text-slate-600 break-all">
                OpenRouter quota API: {JSON.stringify(status.openrouterQuota)}
              </p>
            )}

            {row(t('dev.models'), (status?.models ?? []).join(' · ') || '—')}
            {row(t('dev.cache'), status?.cacheEntries != null ? t('dev.entries', { n: status.cacheEntries }) : '—')}
            {row(t('dev.updated'), fetchedAt || '—')}
          </section>

          {/* ── 2. NVIDIA（獨立一條路，不進輪替鏈）──────────── */}
          <section className="flex flex-col gap-[8px]">
            <h3 className="flex items-center gap-[6px] text-[18px] font-black text-slate-900">
              <Server className="w-[20px] h-[20px] text-indigo-700" aria-hidden="true" />
              {t('dev.nvidiaTitle')}
            </h3>
            {row(t('dev.key'), status?.nvidia?.configured ? t('dev.configured') : t('dev.missing'))}
            {row(t('dev.models'), (status?.nvidia?.models ?? []).join(' · ') || '—')}
            {/* ⚠️ 這一句是給答辯用的：明確說明它為什麼不在上面的輪替鏈裡 */}
            <p className="text-[16px] font-bold text-slate-500 leading-snug">
              {t('dev.rotationNote')}
            </p>
          </section>

          {/* ── 3. 執行環境 ─────────────────────────────────── */}
          <section className="flex flex-col gap-[8px]">
            <h3 className="flex items-center gap-[6px] text-[18px] font-black text-slate-900">
              {context.userAgent.toLowerCase().includes('android') || isNativeTts() ? (
                <Smartphone className="w-[20px] h-[20px] text-slate-700" aria-hidden="true" />
              ) : (
                <Globe className="w-[20px] h-[20px] text-slate-700" aria-hidden="true" />
              )}
              {t('dev.runtime')}
            </h3>
            {row(t('dev.platform'), isNativeTts() ? t('dev.platformNative') : t('dev.platformBrowser'))}
            {/* ★ 建置指紋（2026-10-04）
                「我手機上裝的是哪一版？」以前只能靠檔名日期猜。
                現在 APK／線上網站的首頁都帶著同一個 `<meta name="x-build-id">`，
                面板直接把執行中的這一份顯示出來。
                ⚠️ 值本身不翻譯 —— 它是識別碼，不是給人讀的句子。 */}
            {/* ★ 版本號（2026-11-30）。放在建置指紋之前 —— 使用者先想知道
                「這是哪一版」，只有排查問題時才需要看指紋。 */}
            {row(t('dev.appVersion'), getAppVersion())}
            {row(t('dev.buildId'), getBuildId())}
            {row(t('dev.speech'), !canSpeak() ? t('dev.speechNone') : isNativeTts() ? t('dev.speechNative') : t('dev.speechWeb'))}
            {/*
              ⚠️ 三態顯示（2026-11-30 修）。
              舊版只有「已載入／尚未載入」兩種，而判定用的是
              `workerPromise !== null` —— 那個 promise 在**開始建 worker 的當下**
              就有值，還沒真載好。於是 6.4 MB 還在跑的時候面板就寫「引擎已載入」，
              照著去掃卻立刻失敗。
              現在多一個「載入中」，讓面板說的話與事實一致。
            */}
            {row(
              t('dev.localOcr'),
              getBrowserOcrState() === 'ready'
                ? t('dev.ocrLoaded')
                : getBrowserOcrState() === 'loading'
                  ? t('dev.ocrLoading')
                  : t('dev.ocrNotLoaded')
            )}
            {/* ★ 上次 OCR 的具體結果（2026-10-03）。
                這是「使用者說不行、開發者重現不出來」時唯一的線索來源 ——
                引擎載入失敗的原始錯誤訊息會直接顯示在這裡。
                ⚠️ 錯誤訊息本身不翻譯（那是引擎原文），只翻譯標籤。 */}
            {(() => {
              const d = getLastOcrDiagnostics();
              if (!d) return null;
              return (
                <p
                  className={`text-[16px] font-bold rounded-lg px-[10px] py-[6px] break-words leading-snug ${
                    d.outcome === 'ok'
                      ? 'bg-emerald-50 text-emerald-900'
                      : 'bg-rose-50 text-rose-900'
                  }`}
                >
                  {t('dev.ocrLast')}: {d.outcome} · {d.textLength} chars · {d.elapsedMs}ms
                  {d.error ? ` · ${d.error}` : ''}
                </p>
              );
            })()}
            {row(t('dev.analyzeMode'), context.analysisMode)}
            {row(t('dev.profile'), context.profileId)}
            {row(t('dev.language'), context.language)}
          </section>

          {/* ── 4. 上次標籤原文（2026-10-03 使用者要求）─────────────
              排查「模型／引擎到底回了什麼」時，只看解析後的欄位是不夠的。
              ⚠️ 用 <pre> + whitespace-pre-wrap + break-all：
                 原文可能很長且沒有空白，不這樣設定會直接穿出框框。 */}
          <section className="flex flex-col gap-[8px]">
            <h3 className="text-[18px] font-black text-slate-900">{t('dev.rawTitle')}</h3>

            {(() => {
              const d = getLastOcrDiagnostics();
              return (
                <div className="flex flex-col gap-[4px]">
                  <span className="text-[16px] font-black text-slate-600">{t('dev.rawOcr')}</span>
                  {d?.rawText ? (
                    <pre className="text-[16px] font-bold text-slate-800 bg-slate-50 border border-slate-300 rounded-lg p-[8px] whitespace-pre-wrap break-all max-h-[160px] overflow-y-auto m-0">
                      {d.rawText}
                    </pre>
                  ) : (
                    <p className="text-[16px] font-bold text-slate-400">{t('dev.rawEmpty')}</p>
                  )}
                </div>
              );
            })()}

            <div className="flex flex-col gap-[4px]">
              <span className="text-[16px] font-black text-slate-600">
                {t('dev.rawAi')}
                {lastAi?.provider ? ` · ${lastAi.provider}` : ''}
                {lastAi?.model ? ` · ${lastAi.model}` : ''}
              </span>
              {lastAi?.rawText ? (
                <pre className="text-[16px] font-bold text-slate-800 bg-slate-50 border border-slate-300 rounded-lg p-[8px] whitespace-pre-wrap break-all max-h-[200px] overflow-y-auto m-0">
                  {lastAi.rawText}
                </pre>
              ) : (
                <p className="text-[16px] font-bold text-slate-400">{t('dev.rawEmpty')}</p>
              )}
            </div>
          </section>

          <p className="text-[16px] font-bold text-slate-400 break-all">{context.userAgent}</p>
        </div>
      </div>
    </div>
  );
};
