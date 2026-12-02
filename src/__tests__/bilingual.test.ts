/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * `src/data/bilingual.ts` 的單元測試 — 2026-12-02（AC-7 / BS-10）
 * ============================================================================
 *
 * 【這個檔案在保護什麼】
 *   `basisNoteName()` 處理的是**模型從標籤照抄下來的自由文字**
 *   （`basis_note`，例如「30 公克」「1 包（30 公克）」）。
 *   它不像 `fact.unit` 只有幾個固定值，所以沒有現成的對照表可以窮舉。
 *
 *   這個函式壞掉的方式很安靜：
 *     · 不會拋錯，不會有型別錯誤
 *     · 只會在英文介面上留下中文字，或把份量講錯
 *   前者是 i18n 洩漏，後者是**健康資訊錯誤** —— 兩者都不會有人回報，
 *   只會讓使用者默默看到怪句子。所以需要測試把它釘住。
 *
 * 【這一組測試的由來】
 *   原本 `basisNoteName('1 包（30 公克）', 'en')` 會回
 *   `'1 pack（30 g）'` —— 單位換對了，但**全形括號沒換**，
 *   英文介面因此留著中文字形的括號。這個檔案把那個回歸釘死。
 *
 * 【測試原則】
 *   這裡斷言的是**函式當前的真實行為**，不是「我覺得應該要是什麼」。
 *   若某條期望值看起來不對，正確的做法是修 `basisNoteName()`，
 *   而不是把這裡的期望值改成錯的。
 */

import { describe, it, expect } from 'vitest';
import { basisNoteName } from '../data/bilingual';

describe('basisNoteName：英文介面的份量說明在地化', () => {
  it('把「數字 + 公克」換成英文單位', () => {
    expect(basisNoteName('30 公克', 'en')).toBe('30 g');
  });

  it('數字與單位之間沒有空白也能換', () => {
    expect(basisNoteName('30公克', 'en')).toBe('30 g');
  });

  /**
   * ★ 本檔案存在的理由：AC-7 的回歸案例。
   *   修好之前這裡會拿到 `'1 pack（30 g）'`（全形括號殘留）。
   */
  it('全形括號要換成半形，且括號前後各留一個空白', () => {
    expect(basisNoteName('1 包（30 公克）', 'en')).toBe('1 pack (30 g)');
  });

  it('全形括號在沒有空白的中文輸入上也要正確斷詞', () => {
    expect(basisNoteName('1包（30公克）', 'en')).toBe('1 pack (30 g)');
  });

  it('「每份」換成 per serving', () => {
    expect(basisNoteName('每份', 'en')).toBe('per serving');
  });

  it('「每份 + 數值」保留兩段結構', () => {
    expect(basisNoteName('每份 30 公克', 'en')).toBe('per serving 30 g');
  });

  it('「每份（數值）」—— 每份與括號同時出現', () => {
    expect(basisNoteName('每份（30 公克）', 'en')).toBe('per serving (30 g)');
  });

  it('單數計數詞不加 s', () => {
    expect(basisNoteName('1包', 'en')).toBe('1 pack');
    expect(basisNoteName('一份', 'en')).toBe('1 serving');
  });

  it('複數計數詞加 s', () => {
    expect(basisNoteName('兩份', 'en')).toBe('2 servings');
    expect(basisNoteName('三片', 'en')).toBe('3 slices');
  });

  it('中文數字換成阿拉伯數字（含十位數）', () => {
    expect(basisNoteName('十二份', 'en')).toBe('12 servings');
  });

  it('小數份量保留小數點', () => {
    expect(basisNoteName('1.5 份', 'en')).toBe('1.5 servings');
  });

  it('毫升與杯同時出現時各自換對單位', () => {
    expect(basisNoteName('1 杯（240 毫升）', 'en')).toBe('1 cup (240 ml)');
  });

  it('開頭的括號也能換乾淨', () => {
    expect(basisNoteName('（30 公克）', 'en')).toBe('(30 g)');
  });

  /**
   * ⚠️ 最重要的安全網：換不乾淨就整串丟掉，**絕不半翻譯**。
   *    「一serving」這種輸出比不顯示更難懂，而且直接違反
   *    「英文介面不得出現中文」這條紅線。
   */
  it('無法換算的中文 → 整串回空字串，絕不半翻譯', () => {
    expect(basisNoteName('約莫手掌大', 'en')).toBe('');
  });

  it('只換掉一部分、仍殘留中文時，整串一樣丟掉', () => {
    expect(basisNoteName('兩份（各 30 公克）', 'en')).toBe('');
    expect(basisNoteName('30 公克（約 1 包）', 'en')).toBe('');
  });

  it('空字串原樣回傳', () => {
    expect(basisNoteName('', 'en')).toBe('');
  });

  it('前後多餘空白會被收乾淨', () => {
    expect(basisNoteName('  30 公克  ', 'en')).toBe('30 g');
  });
});

describe('basisNoteName：中文介面直接放行', () => {
  /**
   * 中文介面不需要在地化 —— 標籤原文就是中文，原樣顯示最準確。
   * 這裡同時確認函式**沒有**對中文介面動任何手腳（包含全形括號）。
   */
  it('中文介面原樣回傳，不轉單位也不改括號', () => {
    expect(basisNoteName('30 公克', 'zh-TW')).toBe('30 公克');
    expect(basisNoteName('1 包（30 公克）', 'zh-TW')).toBe('1 包（30 公克）');
    expect(basisNoteName('約莫手掌大', 'zh-TW')).toBe('約莫手掌大');
  });
});
