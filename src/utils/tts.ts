/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 語音朗讀（TTS）— 2026-10-03 大改：**改走原生管道**
 * ============================================================================
 *
 * ★★【為什麼要改：這是一個「完全沒聲音、卻不會報錯」的 bug】
 *
 *   原本只用瀏覽器原生的 Web Speech API
 *   （`window.speechSynthesis` / `SpeechSynthesisUtterance`）。
 *
 *   但本 App 的 APK 是 **Capacitor 打包的 Android WebView**，
 *   而 **Android WebView 不實作 Web Speech 合成 API**（那是 Chrome 瀏覽器才有）。
 *   於是 `speakText()` 每次都走進第一個檢查：
 *     `if (!('speechSynthesis' in window)) return false;`
 *   —— **安靜地回傳 false，不拋錯、不記錄、畫面上也沒有任何異狀。**
 *
 *   使用者的說法完全符合這個症狀：
 *     「語音功能用不到，完成識別後沒有聲音，按按鈕也沒有聲音」
 *   因為那不是音量太小，是**根本沒有發聲的管道**。
 *
 *   → 修法：原生環境用 `@capacitor-community/text-to-speech`
 *     （直接呼叫 Android 的 TextToSpeech 引擎）；
 *     瀏覽器環境仍用 Web Speech API。
 *
 * 【為什麼不乾脆只留原生外掛】
 *   本 App 同時要能在「電腦瀏覽器」與「手機 APK」上跑：
 *     - 開發／展示時在電腦瀏覽器（外掛不存在，要用 Web Speech）
 *     - 決賽現場用手機 APK（Web Speech 不存在，要用外掛）
 *   兩邊都必須有聲音，所以兩條路都要留，由 `Capacitor.isNativePlatform()` 分流。
 *
 * 【音量】
 *   使用者的音量設定存在 `labelbuddy_tts_v1`（見 ttsSettings.ts）。
 *   ★ 「關閉語音」是**在 speakText 最前面就擋掉**，不是把 volume 設 0 ——
 *     設 0 仍然會佔用 TTS 引擎、仍然有延遲，而且 Android 上部分引擎
 *     會把 volume 0 當成「無效參數」而改用預設音量（反而變大聲）。
 * ============================================================================
 */

import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { getTtsVolume, isTtsEnabled, resolveVoiceLang } from './ttsSettings';

export interface TTSOptions {
  rate?: number;       // 語速，預設 0.88 (慢速清晰)
  pitch?: number;      // 音調，預設 1.0
  /**
   * 音量覆寫（0～1）。不給就用使用者在設定裡選的音量。
   *
   * ⚠️ **一般呼叫端不要傳這個欄位。** 傳了就會蓋掉使用者在「設定 → 朗讀音量」
   *    選的值 —— 使用者把音量調小是刻意的（安靜環境、長者聽力），
   *    硬寫死 1.0 等於讓那個設定形同虛設，而且**不會有任何錯誤訊息**。
   *    2026-10-04 修掉的就是這種情況：有 5 處呼叫硬傳 `volume: 1.0`。
   */
  volume?: number;
  preferLanguage?: TTSLanguage; // 偏好語言（⚠️ 僅為偏好，實際由文字字集決定）
  /** 目前介面語言，用來在使用者選了英文語音卻要唸中文時決定替代語言 */
  uiLanguage?: 'zh-TW' | 'en';
  /**
   * 強制使用 `preferLanguage`，**不要**依文字字集改寫。
   *
   * ★ 只有一個地方該用：設定頁的「語言試聽」——
   *   使用者按「English」就是要聽英文，但那裡的示範文字可能剛好是中文
   *   （介面語言中文時），若照常改寫就會唸成粵語 ——
   *   使用者按 English 卻聽到粵語，會直接認為功能壞了。
   *   實測使用者回報的「網頁的英文說的話仍是粵語」就是這個。
   */
  forceLanguage?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (error: any) => void;
  /**
   * 「送出去了、沒報錯、但 1.5 秒內完全沒出聲」時回呼（2026-11-30 新增）。
   *
   * 【為什麼不重用 onError】Web Speech API 的 `'silent'` 有很大機率只是
   *   **網路語音還沒抓好**（會慢，但終究會出聲）。若走 `onError`，
   *   畫面上會跳一個「朗讀失敗」的假警報 —— 本專案踩過這個坑，所以
   *   刻意分成兩個回呼：`onSilent` 讓呼叫端把 UI 收回「可按」狀態，
   *   `onError` 仍然只留給真正的錯誤。
   */
  onSilent?: () => void;
}

/**
 * 朗讀偏好語言。
 *
 * 2026-09-28（第三階段雙語）新增 `'english'`：
 * 英文介面若仍挑中文語音，會用中文腔去念英文字，決賽的英文 Demo 影片會很糟。
 * 注意：這只影響「挑哪個語音」，不會改變朗讀的文字內容。
 */
/**
 * ★ 2026-10-04 使用者指定：**在設定中加入粵語／普通話／英文的語言選擇**。
 *
 * （先前（10-03）曾要求「鎖定粵語、移除普通話」，所以這裡拿掉過；
 *   現在改為三選一，把選擇權交回使用者。）
 *
 * ⚠️ 'english' 一定要有：英文介面若用中文語音念英文，
 *    決賽的英文 Demo 影片會很難聽（比賽要求英文材料）。
 */
export type TTSLanguage = 'cantonese' | 'mandarin' | 'english';

/**
 * 依「介面語言」決定該挑哪個語音 —— **全站唯一來源**。
 *
 * 【為什麼要有這個函式】
 *   2026-10-01 使用者要求「語音改廣東話」。當時只在 `App.tsx` 改了 4 處，
 *   另外三個元件（食育學堂／健康問答／身體指標 AI 朗讀）**仍寫死 `'mandarin'`**
 *   —— 而且不會報錯，只有實際聽才會發現講的是國語。
 *   這是本專案第五次「改了 A 沒改 B」。
 *
 *   → 把判斷集中在這裡之後，任何新元件只能呼叫這個函式，
 *     「某一處忘記改」在結構上就不可能發生（而不是靠記得）。
 *
 * ⚠️ 使用者的情境是中國澳門 → 中文一律粵語，不是國語。
 * ⚠️ 英文模式必須換英文語音，否則會用中文腔念英文（決賽 Demo 影片會很難聽）。
 */
export function ttsLanguageFor(language: 'zh-TW' | 'en'): TTSLanguage {
  /**
   * ★ 2026-10-04：改為「使用者選過的優先，沒選過才依介面語言推導」。
   *
   * 【為什麼改這裡就夠了】
   *   全站 12 個朗讀呼叫點都經過這個函式 —— 改它就能一次套用到全部，
   *   不需要（也不可能記得）一個一個改。
   *   本專案已經踩過「改了 A 沒改 B」五次以上，這正是當初把它集中的理由。
   */
  return resolveVoiceLang(language);
}

/** 是否為原生（APK）環境 —— 決定走哪一條發聲管道 */
export function isNativeTts(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * 轉成 BCP-47 語言標籤（原生引擎與 Web Speech 都吃這個）。
 *
 * ⚠️ 粵語是 `zh-HK`、普通話是 `zh-TW` —— **這兩個一定要分開**：
 *    對澳門使用者而言，選「普通話」卻送 zh-HK 會唸成粵語，
 *    而兩者聽起來差很多，使用者會以為設定壞了。
 */
function bcp47(preferLang: TTSLanguage): string {
  if (preferLang === 'english') return 'en-US';
  if (preferLang === 'mandarin') return 'zh-TW';
  return 'zh-HK';
}

/**
 * 取得裝置支援的語音列表，優先選取指定的語言（**僅瀏覽器路徑使用**）
 */
export function findBestVoice(preferLang: TTSLanguage = 'cantonese'): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !window.speechSynthesis) {
    return null;
  }

  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) {
    return null;
  }

  if (preferLang === 'english') {
    // 優先英文語音；找不到就直接回 null，讓 speakText 用 en 當 lang 標籤
    const englishVoice = voices.find(
      (v) => v.lang === 'en-US' || v.lang === 'en-GB' || v.lang.startsWith('en')
    );
    return englishVoice ?? null;
  }

  if (preferLang === 'cantonese') {
    // 優先尋找粵語 (zh-HK, yue, 或名稱包含 Cantonese/廣東話/粵語)
    const cantoneseVoice = voices.find(
      (v) =>
        v.lang === 'zh-HK' ||
        v.lang.toLowerCase().includes('yue') ||
        v.name.toLowerCase().includes('cantonese') ||
        v.name.includes('粵') ||
        v.name.includes('廣東')
    );
    if (cantoneseVoice) return cantoneseVoice;
    // 找不到粵語時若直接回 null，裝置會自行挑一個 —— 但可能挑到國語。
    // 使用者明確選了粵語，所以這裡刻意**不做任何降級**（見下方說明）。
    return null;
  }

  if (preferLang === 'mandarin') {
    // 普通話：優先台灣／通用中文，其次任何 zh（但**排除**粵語）
    const mandarinVoice = voices.find(
      (v) =>
        (v.lang === 'zh-TW' || v.lang === 'zh-CN' || v.lang === 'zh-Hans') &&
        !v.lang.toLowerCase().includes('yue')
    );
    if (mandarinVoice) return mandarinVoice;
    const anyNonYue = voices.find(
      (v) => v.lang.startsWith('zh') && !v.lang.toLowerCase().includes('yue')
    );
    return anyNonYue ?? null;
  }

  /**
   * ⚠️ 2026-10-03：這裡原本會「次選 zh-TW、再次選任意 zh 語音」——
   *    那等於在使用者要粵語時**偷偷用國語朗讀**（聽起來像另一個人）。
   *    使用者明確要求移除普通話，所以拿掉這些降級。
   *
   *    ★ 但也不是直接回 null 就放生：`utterance.lang` 仍會設成 zh-HK，
   *      瀏覽器會自己挑最接近的語音。真的完全沒有中文語音時，
   *      唸出來會很怪，但那是裝置限制 —— 我們至少不會主動選國語。
   */
  return null;
}

/**
 * 最近一次朗讀嘗試的診斷（2026-10-04）。
 *
 * ★★【為什麼要這個】
 *   使用者回報「網頁的朗讀示範完全沒有聲」。實測後發現 **程式是對的** ——
 *   三種語言都挑到正確的語音、`onstart`/`onend` 都正常觸發
 *   （先前看到的 `error:not-allowed` 純粹是無頭瀏覽器沒有使用者手勢）。
 *   也就是說：**在他那邊發生什麼事，我從這裡看不出來。**
 *
 *   繼續猜沒有意義 —— 改成把「實際挑了哪個語音、結果如何」記錄下來，
 *   並顯示在設定頁：使用者一眼就能分辨是
 *     ① 音量是 0（根本沒送出去）
 *     ② 裝置沒有該語言的語音
 *     ③ 瀏覽器擋下（需要先點一下畫面）
 *     ④ 真的唸了但沒聽到（系統音量／靜音）
 *   這四種的處理方式完全不同，不該都只顯示「沒聲音」。
 */
export interface TtsDiagnostic {
  /** 有沒有真的送出朗讀請求 */
  sent: boolean;
  /** 實際使用的語言 */
  lang: TTSLanguage | null;
  /** 實際挑到的語音名稱（找不到語音時為 null） */
  voiceName: string | null;
  /**
   * 結局。
   *
   * ★ 2026-10-08 補上兩個值 —— 它們原本**沒有生產者**：
   *   `'no-voice'` 早就寫在型別裡，卻沒有任何地方產生它，
   *   於是 UI 的 `else` 分支永遠顯示「沒有送出」（`sent` 其實是 true，**訊息是錯的**）。
   *   `'silent'` 是新增的 —— 用來抓「送出去了、沒報錯、但完全沒出聲」。
   *
   * ⚠️ 本專案紅線：**UI 有 if/else 的值，都要確認每個值真有生產者。**
   *    這一條正是那條紅線的反面教材（型別有值、沒有生產者、UI 還寫了分支）。
   */
  outcome: 'started' | 'blocked' | 'unsupported' | 'disabled' | 'no-voice' | 'silent' | 'empty' | 'pending';
  /** 錯誤原文（如果有的話） */
  error: string | null;
}

let lastDiagnostic: TtsDiagnostic = {
  sent: false,
  lang: null,
  voiceName: null,
  outcome: 'pending',
  error: null,
};

/**
 * 每次呼叫 `speakText` 就 +1 的序號（2026-11-30）。
 *
 * 【為什麼需要】
 *   `lastDiagnostic` 是**模組層的單一物件** —— 任何一次朗讀都會覆寫它。
 *   於是「延遲讀診斷」的呼叫端（`App.tsx` 的 1.8 秒 timer）無法分辨
 *   讀到的是**自己這次**的結果，還是這 1.8 秒內別人朗讀留下的結果。
 *   兩種誤判都發生過：
 *     · 別人的 silent 被算到自己頭上 → 明明有出聲卻顯示「沒有聲音」
 *     · 自己的 silent 被別人後來的 started 蓋掉 → 靜悄悄卻顯示「正在朗讀」
 *
 *   有了序號，呼叫端可以「先記序號 → 稍後比對」，
 *   序號一變就代表這份診斷不是自己的，直接不做判斷。
 *   寧可不報，也不報錯的。
 */
let diagnosticSeq = 0;

export function getTtsSequence(): number {
  return diagnosticSeq;
}

export function getLastTtsDiagnostic(): TtsDiagnostic {
  return lastDiagnostic;
}

/**
 * 描述某個語言在**這台裝置上**實際會用哪個語音。
 *
 * @returns 語音名稱；`null` 代表這台裝置**沒有**該語言的語音
 *          （此時唸出來會很怪，或根本不發聲 —— 使用者需要知道這件事）
 */
export function describeVoiceFor(lang: TTSLanguage): string | null {
  if (isNativeTts()) return '系統語音引擎';
  const v = findBestVoice(lang);
  return v ? `${v.name}（${v.lang}）` : null;
}

/**
 * ★★ 檢查**這台裝置**有沒有某個語言的語音（2026-10-04）。
 *
 * 【為什麼需要】
 *   使用者回報「有的手機APP只說普通話」。
 *   原因不在 App —— 是那台手機**沒有安裝粵語語音資料**，
 *   於是 Android 的 TTS 引擎收到 `zh-HK` 時退回預設語言（通常是國語）。
 *   使用者聽到的是普通話，只會覺得「App 壞了」，
 *   但實際上是系統層面的限制，而且**可以在系統設定裡安裝**。
 *
 * → 主動檢查並把結果顯示在設定頁，讓使用者知道要做什麼。
 *
 * @returns true=有 / false=沒有 / null=無法判斷（網頁版沒有這個 API）
 */
export async function isLanguageAvailable(lang: TTSLanguage): Promise<boolean | null> {
  if (!isNativeTts()) return null; // 網頁版另有 findBestVoice 可判斷
  try {
    const r = await TextToSpeech.isLanguageSupported({ lang: bcp47(lang) });
    return r.supported;
  } catch {
    return null;
  }
}

/**
 * ★★ 這台裝置上「該語言要用第幾個語音」（原生用）。
 *
 * 【為什麼不能只問 isLanguageSupported】
 *   使用者回報「有手機的語音仍是普通話，但有手機可以正常」。
 *   有些 Android TTS 引擎會**回報支援 zh-HK，實際卻用預設（通常是國語）發音** ——
 *   問「支不支援」得到 true，但使用者聽到的是普通話。
 *   → 改成**明確挑出 zh-HK 的 voice，並把它的索引傳給 speak()**。
 *     原生的 `speak()` 接受 `voice?: number`（`getSupportedVoices()` 的索引）。
 *     指定了就沒有「引擎自己挑」的空間。
 *
 * ⚠️ 快取起來：`speak()` 是同步呼叫的，但查語音是 async。
 *    沒快取的話每次朗讀都得等一次查詢。
 */
let nativeVoiceIndex: Partial<Record<TTSLanguage, number>> | null = null;

/** 預先查好語音索引（App 啟動時呼叫一次；失敗不影響其他功能） */
export async function loadNativeVoices(): Promise<void> {
  if (!isNativeTts()) return;
  try {
    const { voices } = await TextToSpeech.getSupportedVoices();
    const pick = (match: (v: { lang: string; name: string }) => boolean): number | undefined => {
      const i = voices.findIndex((v) => v.lang && match({ lang: v.lang, name: v.name ?? '' }));
      return i >= 0 ? i : undefined;
    };
    const isYue = (v: { lang: string; name: string }) =>
      v.lang === 'zh-HK' ||
      v.lang.toLowerCase().includes('yue') ||
      /cantonese|粵|廣東/i.test(v.name);

    nativeVoiceIndex = {
      cantonese: pick(isYue),
      // 普通話：排除粵語，避免「選普通話卻拿到粵語」
      mandarin: pick(
        (v) =>
          !isYue(v) && (v.lang === 'zh-TW' || v.lang === 'zh-CN' || v.lang.startsWith('zh'))
      ),
      english: pick((v) => v.lang.startsWith('en')),
    };
    console.log('[LabelBuddy AI] 原生語音索引：', JSON.stringify(nativeVoiceIndex));
  } catch {
    nativeVoiceIndex = null;
  }
}

/** 這台裝置**實際**會用來唸該語言的語音名稱（原生用） */
export async function describeNativeVoice(lang: TTSLanguage): Promise<string | null> {
  if (!isNativeTts()) return null;
  try {
    if (!nativeVoiceIndex) await loadNativeVoices();
    const idx = nativeVoiceIndex?.[lang];
    if (idx === undefined) return null;
    const { voices } = await TextToSpeech.getSupportedVoices();
    const v = voices[idx];
    return v ? `${v.name}（${v.lang}）` : null;
  } catch {
    return null;
  }
}

/** 列出這台裝置支援的語言（原生才有；網頁回 null） */
export async function listAvailableLanguages(): Promise<string[] | null> {
  if (!isNativeTts()) return null;
  try {
    const r = await TextToSpeech.getSupportedLanguages();
    return r.languages ?? [];
  } catch {
    return null;
  }
}

export function isSpeechSupported(): boolean {
  if (isNativeTts()) return true;
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/* ── 瀏覽器路徑的狀態 ───────────────────────────────────────────── */
let activeUtterance: SpeechSynthesisUtterance | null = null;
let speakTimeoutId: any = null;

/**
 * ★★ 「靜默 no-op」偵測器（2026-10-08）。
 *
 * 【為什麼需要】
 *   Web Speech API 最惡劣的失敗模式是**什麼都不做也不報錯**：
 *   裝置沒有該語言的語音、或語音是網路語音但連不上時，
 *   `speak()` 可能既不觸發 `onstart`、也不觸發 `onerror`。
 *   呼叫端只看得到「按了、沒聲音」，與「程式壞了」完全分不出來。
 *   （2026-10-04 查了三層、結論是「程式是對的」—— 就是卡在這裡。）
 *
 * 【為什麼是 1500ms】
 *   實測本機（`scripts/probe-tts-voices.mjs`）：
 *     Chrome 的 Google 網路語音 onstart ≈ 490ms
 *     Edge 的 Microsoft Online 網路語音 onstart ≈ 713ms
 *   兩者都不到 1 秒，但都在同一個數量級 —— 門檻抓 800ms 會**誤報**。
 *   1500ms 對真正的 no-op 只是晚一點顯示，對網路語音則有足夠餘裕。
 */
const SILENT_WATCHDOG_MS = 1500;
let silentWatchdogId: any = null;

function clearSilentWatchdog(): void {
  if (silentWatchdogId) {
    clearTimeout(silentWatchdogId);
    silentWatchdogId = null;
  }
}

/**
 * 語音清單是非同步載入的 —— 這是一個很容易漏掉的坑。
 *
 * 【為什麼要處理】
 *   `getVoices()` 在**第一次呼叫時常常回空陣列**（語音包還沒載入完），
 *   要等 `voiceschanged` 事件之後才拿得到。
 *   舊版直接呼叫 `findBestVoice()`，於是第一次朗讀永遠挑不到語音 ——
 *   在部分瀏覽器上就變成「第一次沒聲音、第二次才有」這種難以重現的症狀。
 *   → 這裡在模組載入時就先觸發一次取得，並在事件來了之後再取一次。
 */
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', () => {
      window.speechSynthesis.getVoices();
    });
  } catch {
    /* 不支援就算了，朗讀時還會再試一次 */
  }
}

/* ── 原生路徑 ───────────────────────────────────────────────────── */

/**
 * 朗讀中旗標。
 *
 * 【為什麼需要】
 *   原生外掛的 `speak()` 是一個 promise，但它**在朗讀開始時就 resolve**
 *   （不是唸完才 resolve）。所以不能拿它來當「唸完了」的訊號，
 *   否則呼叫端會在聲音還沒出來時就以為結束了。
 *   → 用這個旗標讓 `isSpeaking()` 有合理的行為。
 */
let nativeSpeaking = false;
/**
 * 原生朗讀的世代號（2026-11-30）。
 *
 * 【為什麼需要】`speakNative` 的收尾是靠「估時 timer」把旗標關掉
 *   （外掛沒有「唸完」的回呼）。但連續朗讀時，**第一段的 timer 會在
 *   第二段唸到一半時到期**，把 `nativeSpeaking` 設回 false ——
 *   於是 `isSpeaking()` 說「沒在唸」，UI 回到「朗讀」按鈕，
 *   聲音卻還在出。使用者按下去就變成兩段聲音打架。
 *   → 每次朗讀領一個號碼，timer 到期時只有「自己還是最新那一段」才准關旗標。
 */
let nativeGeneration = 0;

async function speakNative(
  text: string,
  preferLanguage: TTSLanguage,
  rate: number,
  pitch: number,
  volume: number
): Promise<void> {
  const myGeneration = ++nativeGeneration;
  nativeSpeaking = true;
  try {
    await TextToSpeech.stop().catch(() => undefined);
    await TextToSpeech.speak({
      text,
      lang: bcp47(preferLanguage),
      rate,
      pitch,
      volume,
      // Flush：新的朗讀進來就停掉前一段（與瀏覽器路徑的 cancel() 行為一致）
      queueStrategy: 0,
    });
  } finally {
    // 外掛沒有「唸完」的回呼，用文字長度粗估朗讀時間來收尾
    // （中文約每秒 4～5 字；速率 0.88 再打個折）
    const estimatedMs = Math.max(1200, (text.length / 4.2 / Math.max(rate, 0.3)) * 1000);
    setTimeout(() => {
      /**
       * 只有「自己仍是最新那一段」才准關旗標（2026-11-30）。
       * 否則連續朗讀時，上一段的 timer 會在下一段唸到一半時把旗標關掉。
       */
      if (myGeneration === nativeGeneration) nativeSpeaking = false;
    }, estimatedMs);
  }
}

/* ── 對外 API ───────────────────────────────────────────────────── */

/**
 * 執行語音朗讀
 *
 * @returns 是否真的送出了朗讀請求（`false` 代表語音被關閉或環境不支援）
 */
/**
 * ★★ 依「要唸的文字」決定語言，而不是依介面語言（2026-10-04 修 bug）。
 *
 * 【問題（使用者回報：「手機APP的英文要真英文，你現是以英文說中文拼音」）】
 *   全站朗讀呼叫點傳進來的是 `ttsLanguageFor(介面語言)` ——
 *   也就是**用介面語言決定發音語言**。
 *   但**要唸的文字語言不一定等於介面語言**：
 *     - 介面英文、但內容是中文（飲食紀錄跟隨「標籤本身的語言」、
 *       中文知識卡、中文食品名）→ 英文語音去唸中文字
 *       → 聽起來就是「用英文念中文拼音」，完全聽不懂。
 *     - 介面中文、但內容是英文（進口包裝的英文成分表）
 *       → 中文語音去唸英文，同樣難聽。
 *
 * 【修法】以**文字本身的字集**為準：
 *   含中日韓字元 → 用使用者選定的中文語言（粵語／普通話）
 *   只有拉丁字元 → 一律英文語音
 *
 * ★ 為什麼寫在 `speakText` 裡面而不是各呼叫點：
 *   全站有 12 個朗讀呼叫點，改在呼叫端又要記得改 12 處
 *   （本專案已經踩過五次以上「改了 A 沒改 B」）。
 *   放在這裡，任何呼叫端都自動正確。
 */
function resolveLanguageForText(text: string, preferred: TTSLanguage, uiLanguage: 'zh-TW' | 'en'): TTSLanguage {
  /** 中日韓統一表意文字（含擴充 A）與相容表意文字 */
  const hasCJK = /[\u3400-\u9FFF\uF900-\uFAFF]/.test(text);

  if (!hasCJK) {
    // 純拉丁（英文、數字、符號）→ 一定要英文語音，否則會變成「中文腔念英文」
    return 'english';
  }

  // 中文內容：使用者若選了英文語音，那是衝突的組合 ——
  // 英文語音唸中文只會得到拼音般的噪音，改用中文語音。
  if (preferred === 'english') return resolveVoiceLang(uiLanguage) === 'english' ? 'cantonese' : resolveVoiceLang(uiLanguage);
  return preferred;
}

export function speakText(text: string, options: TTSOptions = {}): boolean {
  /**
   * ★ 每次呼叫先遞增序號（2026-11-30）。
   *
   *   放在**最前面**、包含所有提早 return 的分支（未啟用語音、空字），
   *   因為那些分支同樣會覆寫 `lastDiagnostic` —— 如果只在真正送出時遞增，
   *   「上一次朗讀還沒出聲、這次呼叫因為空字直接 return」的情況下，
   *   序號不變，延遲讀診斷的呼叫端就會把上一次的結果當成這一次的。
   */
  diagnosticSeq += 1;

  /**
   * ★★ 第一道關卡：使用者關掉了語音就直接結束。
   *    這是**唯一**該擋掉的地方 —— 設 volume 0 不算關閉（見檔頭說明）。
   */
  if (!isTtsEnabled()) {
    lastDiagnostic = { sent: false, lang: null, voiceName: null, outcome: 'disabled', error: null };
    return false;
  }

  if (!text || text.trim() === '') {
    /**
     * ★ 2026-11-30：空字也要留診斷。
     *   舊版直接 `return false`，`lastDiagnostic` 停在上一輪的值 ——
     *   設定頁會顯示**上一次**的結果（例如「已送出朗讀」），
     *   使用者按了試聽沒聲音，看到的卻是上一次的成功訊息。
     */
    lastDiagnostic = { sent: false, lang: null, voiceName: null, outcome: 'empty', error: 'empty-text' };
    return false;
  }

  const rate = options.rate ?? 0.88;
  const pitch = options.pitch ?? 1.0;
  const volume = options.volume ?? getTtsVolume();
  /**
   * ⚠️ 呼叫端傳進來的語言只是「偏好」——
   *    真正的語言由**文字本身的字集**決定（見 resolveLanguageForText）。
   *    這裡刻意不信任呼叫端，因為呼叫端只知道介面語言，不知道要唸什麼。
   */
  const preferLanguage = options.forceLanguage
    ? (options.preferLanguage ?? 'cantonese')
    : resolveLanguageForText(
        text,
        options.preferLanguage ?? 'cantonese',
        (options.uiLanguage ?? 'zh-TW') as 'zh-TW' | 'en'
      );

  /* ── 原生（APK）路徑 ─────────────────────────────────────────── */
  if (isNativeTts()) {
    // 第一次朗讀時背景補上語音索引（不阻塞這次朗讀）
    if (!nativeVoiceIndex) void loadNativeVoices();
    /**
     * ★★ 2026-11-30：**等外掛真的把 `speak()` 接下來，才標 `'started'`。**
     *
     * 【為什麼】舊版在這裡就寫 `outcome: 'started'` 並呼叫 `options.onStart()`，
     *   但那時 `TextToSpeech.speak()` 根本還沒被呼叫（它在下面才 await）——
     *   外掛不存在、權限被拒、或裝置根本沒有裝 TTS 引擎時，這段程式照樣宣告
     *   「已送出朗讀」，設定頁與 UI 全部亮綠燈，長者卻一個字都聽不到。
     *   **訊息與事實相反，而且沒有任何紅燈** —— 與 `'no-voice'` 那次是同一類錯誤。
     *
     * 【為什麼可以搬到 await 之後】外掛的 `speak()` 在**開始朗讀時就 resolve**
     *   （不是唸完才 resolve，見 `nativeSpeaking` 的說明）—— 正好就是
     *   「現在真的開始出聲了」這個時機點。
     */
    void speakNative(text, preferLanguage, rate, pitch, volume)
      .then(() => {
        lastDiagnostic = { sent: true, lang: preferLanguage, voiceName: 'native', outcome: 'started', error: null };
        options.onStart?.();
      })
      .catch((err) => {
        nativeSpeaking = false;
        lastDiagnostic = { sent: true, lang: preferLanguage, voiceName: 'native', outcome: 'unsupported', error: String(err) };
        options.onError?.(err);
      });
    return true;
  }

  /* ── 瀏覽器路徑（Web Speech API）────────────────────────────── */
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    // 兩條路都不通：明確回報，不要再靜默失敗
    lastDiagnostic = {
      sent: false,
      lang: preferLanguage,
      voiceName: null,
      outcome: 'unsupported',
      error: '瀏覽器沒有 Web Speech API',
    };
    options.onError?.(new Error('此環境不支援語音朗讀（既非原生 App，瀏覽器也沒有 Web Speech API）'));
    return false;
  }

  // 清除待播排程
  if (speakTimeoutId) {
    clearTimeout(speakTimeoutId);
    speakTimeoutId = null;
  }

  // 若當前已在播放，平順停止前一段
  try {
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
  } catch {
    // 忽略特定瀏覽器取消過程的非致命例外
  }

  const utterance = new SpeechSynthesisUtterance(text);
  activeUtterance = utterance;

  utterance.rate = rate;
  utterance.pitch = pitch;
  utterance.volume = volume;

  const voice = findBestVoice(preferLanguage);

  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    // 找不到對應語音時，至少把 lang 標籤設對（瀏覽器會自行挑一個最接近的）
    utterance.lang = bcp47(preferLanguage);
  }

  /**
   * ★★ 2026-10-08：`voice === null` 要**明確記成 `no-voice`**。
   *
   * 【為什麼】
   *   這裡原本無條件寫 `outcome: 'started'` —— 但 `speak()` 根本還沒被呼叫。
   *   於是「這台裝置沒有粵語語音、瀏覽器什麼都沒做」的情況下，
   *   設定頁顯示的是「已送出朗讀」，使用者卻聽不到任何聲音。
   *   **訊息與事實相反，而且不會有任何紅燈。**
   *
   *   型別裡早就有 `'no-voice'` 這個值，卻沒有任何生產者 ——
   *   正是本專案紅線「UI 有 if/else 的值，都要確認每個值真有生產者」的反面案例。
   *
   * ⚠️ 這裡**不做語言降級**（粵語找不到就回 null 是刻意的，
   *    見 `findBestVoice` 的說明）—— 我們只是把「找不到」講出來，
   *    不偷偷改用別的語言。
   */
  lastDiagnostic = {
    sent: true,
    lang: preferLanguage,
    voiceName: voice ? `${voice.name}（${voice.lang}）` : null,
    outcome: voice ? 'started' : 'no-voice',
    error: null,
  };

  /** 有沒有真的開始發聲（給 watchdog 用） */
  let started = false;

  utterance.onstart = () => {
    started = true;
    clearSilentWatchdog();
    // 先前標記的「找不到語音」或「沒出聲」都已被推翻 —— 它其實有出聲
    if (lastDiagnostic.outcome === 'no-voice' || lastDiagnostic.outcome === 'silent') {
      lastDiagnostic = { ...lastDiagnostic, outcome: 'started' };
    }
    options.onStart?.();
  };

  utterance.onend = () => {
    clearSilentWatchdog();
    if (activeUtterance === utterance) {
      activeUtterance = null;
    }
    options.onEnd?.();
  };

  utterance.onerror = (e: any) => {
    clearSilentWatchdog();
    if (activeUtterance === utterance) {
      activeUtterance = null;
    }
    // 在 Chrome 等瀏覽器中，當呼叫 cancel() 或切換新音訊時，會觸發 'canceled' 或 'interrupted' 事件
    // 這是預期的正常行為，不應當作異常錯誤記錄
    if (e.error === 'canceled' || e.error === 'interrupted') {
      options.onEnd?.();
      return;
    }
    /**
     * ★ `not-allowed` = 瀏覽器以「沒有使用者手勢」為由擋下。
     *   這是最容易被誤認為「功能壞了」的一種 —— 要明確講出來。
     */
    lastDiagnostic = {
      sent: true,
      lang: preferLanguage,
      voiceName: lastDiagnostic.voiceName,
      outcome: 'blocked',
      error: String(e?.error ?? e),
    };
    // 僅在發生非取消的真正錯誤時回呼
    options.onError?.(e);
  };

  // 在 Chrome 與 Webview 中，cancel() 後立即 speak() 會導致新語音被連帶取消
  // 透過微小的 setTimeout(40ms) 確保瀏覽器底層音訊佇列完全就緒
  speakTimeoutId = setTimeout(() => {
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
      /**
       * ★★ 靜默 no-op 偵測（2026-10-08）。
       *
       * 送出去之後等一段時間 —— 若 `onstart` 一直沒來、`onerror` 也沒來，
       * 就是「有送出、沒出聲」。這是 Web Speech API 唯一無法從回呼得知的失敗，
       * 也是三次「使用者說沒聲音、我們重現不出來」的元凶。
       *
       * ⚠️ 刻意**不呼叫 `options.onError`** —— 網路語音只是慢，
       *    對它報錯會在畫面上出現假警報。這裡只更新診斷，讓設定頁說得清楚。
       */
      clearSilentWatchdog();
      silentWatchdogId = setTimeout(() => {
        if (!started) {
          lastDiagnostic = { ...lastDiagnostic, outcome: 'silent' };
          /**
           * ★ 2026-11-30：也要通知呼叫端（見 `onSilent` 的說明）。
           *   只改診斷的話，UI 仍停在「朗讀中」——設定頁說「沒出聲」、
           *   按鈕卻說「正在念」，兩個畫面互相矛盾。
           *   ⚠️ 仍然**不呼叫 `onError`**（可能只是網路語音慢，不是真錯）。
           */
          options.onSilent?.();
        }
      }, SILENT_WATCHDOG_MS);
    } catch (e) {
      options.onError?.(e);
    }
  }, 40);

  return true;
}

/**
 * 停止當前正在播放的語音
 */
export function stopSpeech(): void {
  if (isNativeTts()) {
    /**
     * 停止時把世代號推進一格（2026-11-30）。
     * 這樣「暫停前那一段」的估時 timer 到期時就不會再動旗標 ——
     * 否則停掉朗讀後過幾秒，舊 timer 又把 `nativeSpeaking` 設成 false
     * （事實上也已經是 false，無害），但若使用者立刻重新朗讀，
     * 舊 timer 會把**新那一段**的旗標關掉。
     */
    nativeGeneration += 1;
    nativeSpeaking = false;
    void TextToSpeech.stop().catch(() => undefined);
    return;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    if (speakTimeoutId) {
      clearTimeout(speakTimeoutId);
      speakTimeoutId = null;
    }
    // ★ 2026-10-08：停止時也要收掉「沒出聲」偵測器，否則它會在停止之後
    //   才把 outcome 改成 'silent'（使用者明明是主動停掉的）
    clearSilentWatchdog();
    try {
      window.speechSynthesis.cancel();
    } catch {
      // 容錯防護
    }
    activeUtterance = null;
  }
}

/**
 * 檢查當前是否正在播放語音
 */
export function isSpeaking(): boolean {
  if (isNativeTts()) return nativeSpeaking;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    return window.speechSynthesis.speaking;
  }
  return false;
}

/**
 * 這個環境**能不能**發出聲音（給設定頁顯示用）。
 *
 * 【為什麼要單獨做一個檢查】
 *   使用者說「沒有聲音」時，最需要知道的是「是設定關掉了」還是「這個裝置做不到」。
 *   兩者的處理方式完全不同（一個是去設定打開，一個是無法解決）。
 *   設定頁要能直接告訴使用者是哪一種。
 */
export function canSpeak(): boolean {
  if (isNativeTts()) return true;
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}
