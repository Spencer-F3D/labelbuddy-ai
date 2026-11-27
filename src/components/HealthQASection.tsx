/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 健康問答（Health Q&A）
 * ============================================================================
 * 長者用白話問一個健康或飲食問題，AI 依他的慢性病清單回答。
 * 例：「我有高血壓，喝咖啡可以嗎？」「血糖高可以吃香蕉嗎？」
 *
 * 【為什麼不帶身體數字（2026-10-02 調整）】
 *   原本問答會一起送出 `physicalIndicators`（血壓／心跳／血糖）當背景。
 *   但設定頁那個生理指標區塊已整區移除 —— App 不再收集醫療數值。
 *   若這裡還留著，就會把「元件預設值」當成使用者的真實數據送出去，
 *   等於用假數字回答他，而且**畫面完全看不出來**。
 *   現在的背景只有「他已勾選的慢性病」，那也是他真正告訴過我們的東西。
 *
 * ⚠️ 語音「輸入」：2026-11-28 已實作（`src/utils/speechInput.ts`，Web Speech Recognition）。
 *    只在「支援且非 local_only」時顯示 —— Android WebView（APK）不支援，
 *    且語音辨識要送 Google 伺服器，與「只在本機」的零網路承諾衝突，所以那個模式隱藏。
 *    語音「輸出」（唸給我聽）早就有。
 */

import React, { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../utils/apiBase';
import { MessageCircleQuestion, Mic, Square, Volume2 } from 'lucide-react';
import { AnalysisMode, HealthQuestionAnswer } from '../types';
import { speakText, stopSpeech, ttsLanguageFor } from '../utils/tts';
import { useI18n } from '../i18n/I18nContext';
import {
  isSpeechInputSupported,
  recognitionLanguageFor,
  startSpeechInput,
  type SpeechInputHandle,
} from '../utils/speechInput';
// ★ 2026-10-07：「只在本機」時直接在裝置上回答（零網路）。
//   與後端 `handleAskHealthQuestion` 的 localOnly 分支是**同一支引擎**。
import { answerHealthQuestionLocally } from '../../server/localAnalysis';

interface HealthQASectionProps {
  /**
   * 分析模式（2026-09-30）。
   * ⚠️ 這是**同意閘門**：`local_only` 時後端不會呼叫雲端。
   *    使用者的提問往往比標籤文字更私密（例如「我這樣是不是快中風了」），
   *    所以這個閘門比標籤那邊更需要。
   */
  analysisMode?: AnalysisMode;
}

export const HealthQASection: React.FC<HealthQASectionProps> = ({ analysisMode }) => {
  const { t, language } = useI18n();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<HealthQuestionAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  /**
   * ★ 語音輸入（2026-11-28）。
   *
   * 【顯示條件 —— 三個都成立才渲染麥克鈕】
   *   ① 瀏覽器支援 Web Speech Recognition（Chrome/Edge 有；Firefox、
   *      桌機 Safari、**Android WebView（APK）沒有**）。
   *   ② 不是 `local_only` 模式 —— 語音辨識會把音訊送 Google 伺服器，
   *      與「零網路請求」的承諾直接衝突。
   *   ③ 正在等待提問（busy 時不給開新的一句）。
   *
   * 【互動】單句模式：按 → 講一句 → 自動結束並填入輸入框（不自動送出 ——
   *   讓長者先看到辨識出的字，錯字可以改，再自己按「問 AI」）。
   */
  const voiceSupported = isSpeechInputSupported() && analysisMode !== 'local_only';
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState(false);
  const speechHandleRef = useRef<SpeechInputHandle | null>(null);

  // 切頁／卸載時收掉進行中的辨識（不收的話 recognition 可能還在聽）
  useEffect(() => {
    return () => {
      speechHandleRef.current?.stop();
      speechHandleRef.current = null;
    };
  }, []);

  const stopListening = () => {
    speechHandleRef.current?.stop();
    speechHandleRef.current = null;
    setListening(false);
  };

  const toggleVoice = () => {
    if (listening) {
      stopListening();
      return;
    }
    setVoiceError(false);
    setQuestion('');
    const handle = startSpeechInput({
      language: recognitionLanguageFor(language),
      onInterim: (text) => setQuestion(text),
      onFinal: (text) => setQuestion(text),
      onError: () => {
        setVoiceError(true);
        setListening(false);
        speechHandleRef.current = null;
      },
      onEnd: () => {
        setListening(false);
        speechHandleRef.current = null;
      },
    });
    if (handle) {
      speechHandleRef.current = handle;
      setListening(true);
    }
  };

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setError(false);
    try {
      /**
       * ★★ 2026-10-07：「只在本機」時**完全不發請求**。
       *
       * 【為什麼這個模式要連這一條都離線】
       *   使用者打的健康問題往往比標籤文字更私密 ——
       *   例如「我這樣是不是快中風了」。原本即使在「只在本機」，
       *   這句問題仍然會 POST 到我們的伺服器（只是後端不轉送給 AI）。
       *   「只在本機」應該是真的不連出去，而不是「連出去但我們說不會轉送」。
       *
       * 【為什麼可以這樣做】
       *   後端在 `localOnly` 時**本來就**跳過 AI、走 `smartHealthQA` 那支
       *   確定性引擎。我們只是把**同一支引擎**搬到裝置上跑
       *   （`server/localAnalysis.ts` 的 `answerHealthQuestionLocally`），
       *   所以答案與原本伺服器回的完全一樣。
       *
       * ⚠️ `reason` 固定是 `'user_choice'`：使用者是有連線的、
       *    是**主動選擇**不送給 AI。回覆寫「連不上 AI」是假的，
       *    而且會讓他以為「網路好一點就會有 AI 回答」。
       */
      if (analysisMode === 'local_only') {
        setAnswer(
          answerHealthQuestionLocally({ question: q, language, reason: 'user_choice' })
        );
        return;
      }

      const response = await fetch(apiUrl('/api/ask-health-question'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // ⚠️ 一定要帶 language，否則英文介面會拿到中文回答
        // ⚠️ 不再送 indicators（血壓／心跳／血糖）—— 見檔頭說明。
        // ⚠️ 不再送 gender（性別與稱謂機制已於 2026-10-02 移除）。
        body: JSON.stringify({
          question: q,
          language,
          /**
           * ★ 2026-10-07：這裡**一定是 false**。
           *
           * 因為上面 `analysisMode === 'local_only'` 已經提早 return 了 ——
           * 走到這裡就代表不是那個模式。
           *
           * ⚠️ 原本寫的是 `analysisMode === 'local_only'`，而 TypeScript
           *    **直接把它標成錯誤**（「這兩個型別沒有交集」）：型別系統幫我們
           *    證明了那個判斷在執行時永遠不成立。
           *    留著它會讓下一個讀的人以為「這個分支還可能帶 true」。
           *
           * ★ 後端的閘門（`handlers.ts` 的 `localOnly` 檢查）**完全沒有動** ——
           *   前端不再送這個請求，不等於後端可以鬆懈。
           */
          localOnly: false,
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload?.success) throw new Error('bad response');
      setAnswer(payload.data as HealthQuestionAnswer);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const readAloud = () => {
    if (!answer) return;
    stopSpeech();
    // ttsLanguageFor() 是「介面語言 → 語音」的唯一來源：
    // 中文（含粵語情境）→ 粵語、英文 → 英文語音。
    speakText(answer.voice_script, {
      rate: 0.9,
      preferLanguage: ttsLanguageFor(language),
    });
  };

  // 常見問題：直接點就能問，長者不必打字
  const SUGGESTIONS = [
    'qa.suggestCoffee',
    'qa.suggestBanana',
    'qa.suggestTofu',
    'qa.suggestGrapefruit',
  ] as const;

  /**
   * 桌機版面：左欄提問、右欄回答（≥900px）。
   *
   * ★ 只有在「已經有答案」時才分兩欄 —— 沒有答案時右欄是空的，
   *   硬切成兩欄只會把提問框壓成不到一半寬，比單欄更難用。
   * ★ 手機（<900px）完全不變：`flex flex-col space-y-4` 原樣保留。
   */
  const answerLayout = answer
    ? 'min-[900px]:grid min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] min-[900px]:gap-[24px] min-[900px]:items-start min-[900px]:space-y-0'
    : '';

  return (
    <div className={`flex flex-col space-y-4 ${answerLayout}`}>
      {/* ── 左欄：說明＋快選＋（本機限制）＋輸入框＋錯誤訊息 ─────────── */}
      <div className={`flex flex-col space-y-4 ${answer ? 'min-[900px]:space-y-[16px]' : ''}`}>
      {/* ★ 2026-10-07：開頭這一句要**依模式**不同。
          原本固定寫「AI 會看您上面填的數字」，那有兩個問題：
            ① 只在本機模式根本沒有 AI —— 與下方的限制說明直接矛盾
            ② 「您上面填的數字」是舊文案：生理指標輸入區早就移除了
               （見 `check-ui-cjk.mjs` 的說明），使用者根本沒有地方填。 */}
      <p className="text-[16px] font-bold text-slate-800 leading-relaxed">
        {analysisMode === 'local_only' ? t('qa.hintLocal') : t('qa.hint')}
      </p>

      {/* 常見問題快選 —— 對長者來說打字很吃力，這排按鈕比輸入框更重要 */}
      <div className="flex flex-col gap-2">
        <span className="text-[16px] font-black text-slate-900">{t('qa.commonTitle')}</span>
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                const text = t(key);
                setQuestion(text);
                void ask(text);
              }}
              disabled={busy}
              className="min-h-[48px] px-3 py-2 rounded-xl bg-white border-2 border-blue-800 text-blue-900 text-[16px] font-black cursor-pointer disabled:opacity-60 text-left"
            >
              {t(key)}
            </button>
          ))}
        </div>
      </div>

      {/* ── 只在本機模式的限制說明（2026-10-07 使用者指定）───────────────
          ★ 放在**提問之前**，不是回答之後。
            使用者在送出問題之前就該知道這個模式能給什麼、不能給什麼；
            等他看到回答了才說「這不是 AI」，說服力弱得多。
          ★ 為什麼一定要寫：這個模式的回答是**內建知識庫的規則式答案**，
            不是 AI 生成的 —— 問法換一個字就可能對不上，然後掉到通用回覆。
            使用者若以為它是 AI，就會對回答的「針對性」有錯誤期待。 */}
      {analysisMode === 'local_only' && (
        <p className="text-[16px] font-bold text-amber-900 bg-amber-50 border-2 border-amber-300 rounded-xl px-[12px] py-[10px] leading-relaxed">
          {t('qa.localLimitation')}
        </p>
      )}

      {/* 自己輸入 */}
      <div className="flex flex-col gap-2">
        <label htmlFor="qa-input" className="text-[16px] font-black text-slate-900">
          {t('qa.inputLabel')}
        </label>
        <textarea
          id="qa-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={listening ? t('qa.voiceListening') : t('qa.placeholder')}
          rows={2}
          className="w-full rounded-xl border-2 border-slate-300 p-3 text-[18px] font-bold text-slate-900 bg-white leading-relaxed"
        />
        {/* ★ 語音輸入（2026-11-28）：支援的瀏覽器 + 非 local_only 才顯示。
            麥克鈕與輸入框同寬列排 —— 長者的主要輸入方式就是講話，字要大要顯眼。 */}
        {voiceSupported && (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={toggleVoice}
              disabled={busy}
              aria-pressed={listening}
              id="qa-voice-button"
              className={`w-full min-h-[56px] px-4 py-2 rounded-xl text-[18px] font-black whitespace-nowrap cursor-pointer flex items-center justify-center gap-2 border-2 transition-colors ${
                listening
                  ? 'bg-rose-700 hover:bg-rose-800 border-rose-900 text-white animate-pulse'
                  : 'bg-white border-blue-800 text-blue-900 hover:bg-slate-50'
              }`}
            >
              {listening ? (
                <>
                  <Square className="w-[22px] h-[22px]" aria-hidden="true" />
                  {t('qa.voiceListening')}
                </>
              ) : (
                <>
                  <Mic className="w-[22px] h-[22px]" aria-hidden="true" />
                  {t('qa.voice')}
                </>
              )}
            </button>
            {!listening && !voiceError && (
              <p className="text-[16px] font-bold text-slate-600 leading-relaxed">{t('qa.voiceHint')}</p>
            )}
            {voiceError && (
              <p
                role="alert"
                className="text-[16px] font-black text-amber-950 bg-amber-50 border-2 border-amber-400 rounded-xl px-[12px] py-[8px] leading-relaxed"
              >
                {t('qa.voiceError')}
              </p>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={() => void ask(question)}
          disabled={busy || !question.trim()}
          className="self-start min-h-[48px] px-4 py-2 rounded-xl bg-blue-800 text-white text-[18px] font-black whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {busy ? t('qa.busy') : t('qa.ask')}
        </button>
      </div>

      {error && (
        <p className="text-[16px] font-black text-rose-950 bg-rose-100 border-2 border-rose-400 rounded-xl p-3">
          {t('qa.error')}
        </p>
      )}
      </div>

      {/* ── 右欄：回答（≥900px 時在右邊，手機時接在下面）─────────────── */}
      {answer && (
        <div className="flex flex-col space-y-3 pt-1 min-[900px]:rounded-[18px] min-[900px]:border-[1.5px] min-[900px]:border-slate-200 min-[900px]:bg-white min-[900px]:p-[20px] min-[900px]:pt-[20px] min-[900px]:shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_28px_-20px_rgba(15,23,42,0.35)]">
          {/* 走雲端還是走離線？跟指標分析一樣要講清楚。
              ★ 2026-10-07：離線要再分兩種 ——
                「使用者自己選了只在本機」與「臨時連不上 AI」是**不同的事**，
                原本的文案寫「目前沒有連線」，對前者是錯的（他是有連線，只是不送出去）。 */}
          <span
            className={`self-start px-3 py-1.5 rounded-lg text-[16px] font-black border-2 ${
              answer.source === 'cloud_ai'
                ? 'bg-sky-100 text-sky-950 border-sky-400'
                : 'bg-amber-100 text-amber-950 border-amber-400'
            }`}
          >
            {answer.source === 'cloud_ai'
              ? t('qa.modeCloud')
              : analysisMode === 'local_only'
                ? t('qa.modeLocalByChoice')
                : t('qa.modeLocal')}
          </span>

          <p className="text-[19px] font-black text-slate-950">{answer.key_takeaway}</p>

          <p className="text-[16px] font-bold text-slate-800 bg-white rounded-xl p-3 border-2 border-slate-200 whitespace-pre-line leading-relaxed">
            {answer.answer}
          </p>

          {answer.safe_tips.length > 0 && (
            <div className="bg-white rounded-xl p-3 border-2 border-slate-200 flex flex-col gap-1.5">
              <span className="text-[18px] font-black text-slate-950">{t('qa.tips')}</span>
              {answer.safe_tips.map((tip, i) => (
                <p key={`qa-tip-${i}`} className="text-[16px] font-bold text-slate-800 leading-relaxed">
                  {tip}
                </p>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={readAloud}
            className="self-start min-h-[48px] px-4 py-2 rounded-xl bg-white border-2 border-blue-800 text-blue-900 text-[16px] font-black whitespace-nowrap cursor-pointer flex items-center gap-2"
          >
            <Volume2 className="w-5 h-5" aria-hidden="true" />
            {t('qa.readAloud')}
          </button>
        </div>
      )}
    </div>
  );
};

/** 供 App.tsx 的 SettingsSection 使用 */
export const HealthQAIcon = MessageCircleQuestion;
