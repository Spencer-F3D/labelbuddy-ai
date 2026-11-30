/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 語音輸入（Web Speech Recognition）包裝層 —— 2026-11-28
 * ============================================================================
 * 【為什麼要包一層】
 *   `SpeechRecognition` / `webkitSpeechRecognition` 是瀏覽器實驗性 API：
 *     - Chrome／Edge 有（`webkitSpeechRecognition` 前綴）；
 *     - Firefox / Safari（桌機）沒有；
 *     - **Android WebView（Capacitor APK）沒有** —— WebView 不內建這個 API。
 *   所以**絕不能直接假設它存在**：所有使用點必須先用 `isSpeechInputSupported()`
 *   判斷，不支援就整個按鈕不渲染（長者看到一顆按了沒反應的按鈕比沒有按鈕更糟）。
 *
 * 【隱私】
 *   Web Speech Recognition 在 Chrome 上會把音訊送到 Google 的伺服器做辨識
 *   （這是瀏覽器行為，不是我們的伺服器）。因此：
 *     - 「只在本機」模式的承諾是**零網路請求** —— 語音輸入與它直接衝突，
 *       使用點必須在 `local_only` 模式隱藏麥克風按鈕（見 HealthQASection）。
 *     - 語音辨識只產生「使用者要問的文字」，不會經過我們的後端，
 *       之後走 `cloud_text` 同級的隱私等級（只送文字）。
 *
 * 【介面設計】
 *   單句模式（`continuous = false`）：按一次 → 講一句 → 自動結束。
 *   對長者來說「按住／再按一次停」的雙態操作太容易出錯，單句最直覺。
 */

/** 最小可用介面 —— 只宣告我們實際用到的部分，避免依賴 DOM lib 的實驗型別。 */
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** 瀏覽器是否支援語音輸入（Android WebView / Firefox / 桌機 Safari → false）。 */
export function isSpeechInputSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as any;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/** 介面語言 → 辨識語言。與 tts.ts 的 `ttsLanguageFor()` 同一個對應方向。 */
export function recognitionLanguageFor(language: 'zh-TW' | 'en'): string {
  return language === 'en' ? 'en-US' : 'zh-TW';
}

export interface StartSpeechInputOptions {
  /** 辨識語言（`recognitionLanguageFor()` 的輸出） */
  language: string;
  /** 中間結果（使用者還在講的草稿）—— 通常直接塞進輸入框讓他看到 */
  onInterim: (text: string) => void;
  /** 最終結果（一句話講完了） */
  onFinal: (text: string) => void;
  /** 辨識失敗（權限被拒 / 沒聽到 / 網路問題），code 是 API 原生錯誤碼 */
  onError: (code: string) => void;
  /** 結束（正常講完或出錯），使用點據此把「聆聽中」狀態收掉 */
  onEnd: () => void;
}

export interface SpeechInputHandle {
  /** 中途取消（再按一次麥克鈕 / 切頁時呼叫） */
  stop: () => void;
}

/**
 * 開始聽一句話。回傳 handle 供取消；瀏覽器不支援時回 null（呼叫端應先檢查支援）。
 */
export function startSpeechInput(options: StartSpeechInputOptions): SpeechInputHandle | null {
  const w = window as any;
  const Ctor: SpeechRecognitionCtor | undefined =
    w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) return null;

  const recognition = new Ctor();
  recognition.lang = options.language;
  recognition.continuous = false; // 單句模式：講完自動結束
  recognition.interimResults = true; // 中間結果要即時顯示，長者才看得到「它在聽」
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: any) => {
    let interim = '';
    let finalText = '';
    // 從 resultIndex 走到尾：前面的結果可能是 isFinal，最後一筆常是草稿
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) finalText += text;
      else interim += text;
    }
    if (finalText) options.onFinal(finalText.trim());
    else if (interim) options.onInterim(interim.trim());
  };

  /**
   * ⚠️ 這裡**刻意不呼叫** `onEnd`（2026-11-30 覆核審查報告後決定）。
   *   Web Speech API 的規範保證 `error` 之後一定接著觸發 `end`，
   *   所以在 `onerror` 裡再呼叫一次 `onEnd` 會讓呼叫端收到**兩次**結束通知。
   *   現在 `HealthQASection` 的兩個 handler 都是冪等的（都只 `setListening(false)`），
   *   所以重複呼叫不會壞；但那只是「剛好安全」，不該把重複通知寫成合約。
   *   → 真正需要補的是**同步拋錯**那條路徑（見下面的 catch），
   *     因為它根本不會有 `end` 事件。
   */
  recognition.onerror = (event: any) => {
    options.onError(event?.error ?? 'unknown');
  };

  recognition.onend = () => {
    options.onEnd();
  };

  try {
    recognition.start();
  } catch {
    /**
     * ★ 2026-11-30（審查報告 LOW）：同步拋錯時**也要呼叫 `onEnd`**。
     *
     * 【為什麼】
     *   呼叫端的合約是「`onError` 之後一定會有 `onEnd`」——
     *   `HealthQASection` 就是靠 `onEnd` 把 `listening` 收回 false。
     *   舊版這裡只呼叫 `onError` 就 `return null`，於是：
     *     · `start()` 同步拋錯（重複啟動、或瀏覽器拒絕）
     *     · 呼叫端收到錯誤 → 設定了錯誤訊息
     *     · 但 `listening` 永遠停在 true，麥克鈕一直顯示「正在聽您說話…」
     *       （因為它是在 `startSpeechInput` 回傳後 `setListening(true)`）
     *   目前 `HealthQASection` 的 `onError` 剛好也做了 `setListening(false)`，
     *   所以症狀被壓住了 —— 但這是**呼叫端的巧合補救，不是模組的保證**。
     *   任何未來的呼叫端只要忘了在 onError 收狀態，就會卡住。
     *
     *   這裡補上 `onEnd()`，讓「開始失敗」與「正常結束」對呼叫端而言
     *   走同一條收尾路徑。（順序：先報錯，再結束。）
     */
    options.onError('start-failed');
    options.onEnd();
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        /* 已結束的 recognition.stop() 無害，吞掉即可 */
      }
    },
  };
}
