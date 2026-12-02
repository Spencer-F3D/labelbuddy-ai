/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * NutrientFactBars 的「基準 + 份量說明」組合測試（2026-12-02 AC-7 續修）
 * ============================================================================
 *
 * 【為什麼要測這個檔案，而不只測 basisNoteName()】
 *   AC-7 第一版把 `basisNoteName()` 修對（`30 公克` → `30 g`），
 *   但呼叫端 `factDetail()` 仍用全形括號把結果包起來，英文介面變成
 *   `Per serving（30 g）` —— 括號全形、內容英文。
 *
 *   純函式測試是綠的，缺陷卻在使用者眼前。所以這裡測的是**組合後的字串**：
 *   從 factDetail() 的實際回傳值檢查括號寬度、單位是否翻譯。
 *
 * 【為什麼不用 jsdom 渲染元件】
 *   factDetail() 是純函式（只依賴事實資料 + 語言 + t），
 *   渲染整張圖反而要 jsdom 與 I18nProvider 包裝，卻不增加任何保證。
 *   這裡直接呼叫它，t 的代入邏輯與 I18nContext 完全相同（見下方 makeT）。
 */

import { describe, it, expect } from 'vitest';
import { factDetail } from '../components/NutrientFactBars';
import { TRANSLATIONS } from '../i18n/translations';
import type { Language, TranslationKey } from '../i18n/translations';
import type { NutrientFact } from '../types';

/**
 * 與 `src/i18n/I18nContext.tsx` 的 `t` 等價的代入器。
 *
 * ⚠️ 刻意直接讀 `TRANSLATIONS`（真正的字典），而不是在這裡複製一份字串：
 *    否則字典改了、測試還綠，等於假通過。
 */
function makeT(language: Language) {
  return (key: TranslationKey, vars?: Record<string, string | number>): string => {
    let text = TRANSLATIONS[language][key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  };
}

const FULLWIDTH_OPEN = '\uFF08';
const FULLWIDTH_CLOSE = '\uFF09';

/** 建立一筆測試用成分資料 */
function fact(over: Partial<NutrientFact> = {}): NutrientFact {
  return {
    name: '鈉',
    value: 2350,
    unit: '毫克',
    dailyLimit: 2000,
    percent: 118,
    direction: 'limit',
    basis: 'per_serving',
    basisNote: '30 公克',
    ...over,
  };
}

describe('factDetail — 英文介面的括號寬度（AC-7 回歸）', () => {
  it('每份 + 份量說明 → 半形括號，且單位已翻譯', () => {
    const out = factDetail(fact(), 'en', makeT('en'));

    expect(out).toContain('Per serving (30 g)');
    // 缺陷本體：全形括號不得出現在英文介面
    expect(out).not.toContain(FULLWIDTH_OPEN);
    expect(out).not.toContain(FULLWIDTH_CLOSE);
    // 單位必須是 mg，不是後端的中文「毫克」
    expect(out).toContain('mg');
    expect(out).not.toContain('毫克');
  });

  it('份量說明本身含括號 → 不得產生全形括號（巢狀也不外洩）', () => {
    const out = factDetail(fact({ basisNote: '1 包（30 公克）' }), 'en', makeT('en'));

    expect(out).toContain('Per serving (1 pack (30 g))');
    expect(out).not.toContain(FULLWIDTH_OPEN);
    expect(out).not.toContain(FULLWIDTH_CLOSE);
  });

  it('沒有份量說明 → 不加括號', () => {
    const out = factDetail(fact({ basisNote: '' }), 'en', makeT('en'));

    expect(out).toContain('Per serving');
    expect(out).not.toContain('(');
    expect(out).not.toContain(FULLWIDTH_OPEN);
  });

  it('非 per_serving 基準 → 即使有份量說明也不加括號（既有行為不得改變）', () => {
    const out = factDetail(fact({ basis: 'per_100g' }), 'en', makeT('en'));

    expect(out).toContain('Per 100 g');
    expect(out).not.toContain('(');
    expect(out).not.toContain('30 g');
  });
});

describe('factDetail — 中文介面維持全形括號（排版正確性）', () => {
  it('每份 + 份量說明 → 全形括號，份量說明保持中文原樣', () => {
    const out = factDetail(fact(), 'zh-TW', makeT('zh-TW'));

    expect(out).toContain(`每份${FULLWIDTH_OPEN}30 公克${FULLWIDTH_CLOSE}`);
    // 中文介面不該混進英文基準詞
    expect(out).not.toContain('Per serving');
  });

  it('中文介面的單位維持中文', () => {
    const out = factDetail(fact(), 'zh-TW', makeT('zh-TW'));

    expect(out).toContain('毫克');
  });
});

describe('factDetail — 方向決定尾句（上限 vs 目標值）', () => {
  it('limit 方向 → 每日上限', () => {
    const out = factDetail(fact({ direction: 'limit' }), 'en', makeT('en'));
    expect(out).toContain('daily limit');
  });

  it('target 方向 → 每日建議至少', () => {
    const out = factDetail(
      fact({ direction: 'target', name: '膳食纖維', unit: '公克' }),
      'en',
      makeT('en')
    );
    expect(out).toContain('aim for at least');
    expect(out).not.toContain('daily limit');
  });
});
