/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 對話框的鍵盤可及性（AC-6，2026-12-02）
 * ============================================================================
 *
 * 【為什麼需要這個檔案】
 *   全專案有 5 個 `role="dialog" aria-modal="true"` 的彈出視窗，但它們
 *   原本**只宣告了語意，沒有實作對應的行為**。`aria-modal="true"` 是對
 *   輔助科技的一句承諾：「框外的東西現在不存在，請忽略它們」。
 *
 *   沒有實作時會發生的事（用鍵盤或螢幕閱讀器實際走一次就會看到）：
 *     ① 焦點還在彈出前那個按鈕上。使用者按 Tab，焦點會跑到**彈窗背後**
 *        的頁面元素 —— 螢幕閱讀器會唸出畫面上根本看不到的內容。
 *     ② 彈窗開著時沒有 Escape 可以關，只能找到關閉鈕（而焦點可能根本不在框內）。
 *     ③ 關閉之後焦點掉到 `<body>`，使用者要從頁首重新 Tab 一輪才回到原位。
 *
 *   第 ①③ 點對長者特別致命：這個 App 的目標使用者是按鍵盤／用畫面放大鏡
 *   的族群，而「焦點跑去看不見的地方」正是他們最容易徹底迷失的情況。
 *
 * 【為什麼寫成 hook 而不是元件】
 *   5 個彈窗的 DOM 結構、尺寸、捲動方式都不一樣（有的全螢幕、有的置中、
 *   有的可內部捲動）。包成一個 `<Modal>` 元件等於要重寫這 5 個地方，
 *   而那些檔案都有各自的版面細節與註解在維護。用 hook 只加三行、不動結構。
 */

import React, { useEffect, useRef, useState } from 'react';

/**
 * 可以在對話框內取得焦點的元素。
 *
 * ⚠️ `[tabindex="-1"]` 要排除（那是有意義的「可程式聚焦但不可 Tab 到」，
 *    例如容器本身），但 `[tabindex="0"]` 要包含。用 `:not([tabindex="-1"])`
 *    比正面列出所有值安全 —— 漏掉一種就會讓該元素永遠按不到。
 *
 * ⚠️ `:not([disabled])` 是必要的：表單在載入中常有 disabled 的按鈕，
 *    把它們算進循環會讓 Tab 停在那裡按不下去（看起來像卡住）。
 *
 * ⚠️ 用 `offsetParent !== null` 過濾隱藏元素。`display:none` 的元素仍會
 *    被 `querySelectorAll` 選到，若把它們算進循環，Tab 看起來就會「跳過一格」。
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableInside(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null,
  );
}

/**
 * 把焦點鎖在對話框內，並提供 Escape 關閉。
 *
 * @param open 是否開著。`false` 時完全不做任何事（hook 必須無條件呼叫，
 *             所以用參數控制而不是條件渲染 —— 條件渲染會違反 hooks 規則）。
 * @param onClose Escape 時要呼叫的關閉函式。
 * @returns 要掛在**最外層對話框容器**上的 ref。
 */
export function useDialogFocusTrap(
  open: boolean,
  onClose: () => void,
): React.RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  /**
   * 開啟前的焦點位置。
   *
   * ⚠️ 用 `useRef` 而不是 `useState`：它不需要觸發重繪，
   *    而且用 state 會讓「關閉 → 還原焦點」多繞一次 render。
   */
  const previouslyFocused = useRef<HTMLElement | null>(null);

  /** 開 / 關時處理焦點的進入與歸還。 */
  useEffect(() => {
    if (!open) return;

    previouslyFocused.current = document.activeElement as HTMLElement | null;

    /**
     * 把焦點送進對話框。
     *
     * 【為什麼優先找 `[data-autofocus]`】
     *   有些對話框的主要操作是輸入框（自填病症），有些是「取消」鈕
     *   （清除資料 —— 預設聚焦在破壞性操作上很危險）。
     *   交給各對話框用 `data-autofocus` 指定，比在這裡統一猜安全。
     *
     * 【為什麼 fallback 是容器本身而不是第一個按鈕】
     *   決定破壞性操作時，聚焦在第一個按鈕上等於幫使用者「預選」了它。
     *   容器本身（`tabindex="-1"`）能接住焦點，螢幕閱讀器會唸出對話框標題，
     *   使用者的第一個 Tab 才自己決定要去哪裡。
     *
     * 【為什麼要 setTimeout】
     *   對話框剛 render，`offsetParent` 可能還是 null（父層還沒 layout），
     *   而 `focusableInside` 會把它們過濾掉 —— 直接呼叫會什麼都找不到。
     */
    const timer = window.setTimeout(() => {
      const container = containerRef.current;
      if (!container) return;
      const preferred = container.querySelector<HTMLElement>('[data-autofocus]');
      if (preferred && preferred.offsetParent !== null) {
        preferred.focus();
        return;
      }
      container.focus();
    }, 30);

    return () => {
      window.clearTimeout(timer);
      /**
       * 關閉時把焦點還回去。
       *
       * ⚠️ 要檢查元素是否還在文件裡：觸發彈窗的按鈕可能因為狀態改變
       *    已經被移除（例如「確定」之後整列消失）。對已脫離文件的元素
       *    呼叫 focus() 是無效操作，會讓焦點停在 <body>。
       */
      const previous = previouslyFocused.current;
      /**
       * ⚠️ 若開啟前焦點其實在 `<body>`／`<html>` 上，就不要「還回去」。
       *
       * 那代表使用者是用滑鼠點開的（某些瀏覽器在 mousedown 前不聚焦），
       * 或根本沒有上一個焦點。這時硬呼叫 `body.focus()` 是無效操作，
       * 焦點留在 body —— 和「沒做事」的結果一樣，但會讓
       * 「有沒有還原焦點」這種檢查無法分辨「還原了」與「本來就在那」。
       * 留空比假裝成功誠實。
       */
      if (
        previous &&
        previous.isConnected &&
        previous !== document.body &&
        previous !== document.documentElement
      ) {
        previous.focus();
      }
    };
  }, [open]);

  /** Tab / Shift+Tab 循環 + Escape 關閉。 */
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        /**
         * ⚠️ 不檢查 `event.defaultPrevented` 之外的情境，但**要**在
         *    IME 組字時放行：中文輸入法按 Esc 是「取消組字」，
         *    不是「關閉對話框」。`isComposing` 在組字中的按鍵為 true。
         */
        if (event.isComposing) return;
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const list = focusableInside(containerRef.current);
      if (list.length === 0) {
        // 沒有可聚焦元素：把 Tab 吃掉，避免焦點逃到背景頁面
        event.preventDefault();
        return;
      }

      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement as HTMLElement | null;

      /**
       * 焦點不在框內（例如剛開啟、或使用者用滑鼠點了背景）→ 拉回來。
       * 這是「鎖」這個字真正的意思：不是禁止移動，而是**範圍**只在框內。
       */
      if (!active || !containerRef.current?.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return containerRef;
}

/**
 * 監聽一個 CSS media query，回傳目前是否命中。
 *
 * 【為什麼不直接用 `window.innerWidth`】
 *   這個 App 的斷點是 `min-[520px]`（Tailwind 任意值），寫在 CSS 裡。
 *   若 JS 另外寫一個 `innerWidth >= 520`，兩邊就會**各自漂移** ——
 *   改 CSS 斷點時忘記改 JS，於是「桌機側邊欄」與「aria-hidden」
 *   對「算不算桌機」有不同答案，正是無障礙修好一半的典型長相。
 *   直接問 `matchMedia` 同一條字串，答案必然一致。
 *
 * @param query 例如 `'(min-width: 520px)'`
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    // 先同步一次：SSR / 首次 render 與掛載之間視窗可能已經變了
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}
