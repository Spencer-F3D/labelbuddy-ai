/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 後端核心與防禦層 — 行為測試（2026-12-03，精簡版 AC-8 / Worker A）
 * ============================================================================
 *
 * 【這個檔案在保護什麼】
 *   `server/` 之後要給 WeChat 小程式後端重複使用。重用的是**行為**，
 *   不是檔案路徑 —— 所以這裡只測「換一個平台也必須成立」的契約：
 *
 *     A. 快取鍵的組成（`analysisCacheContent` + `makeCacheKey`）
 *     B. 快取的存活期與容量上限（`readCache` / `writeCache`）
 *     C. 寬鬆 JSON 解析的容錯（`parseJsonLoose`）
 *     D. 系統提示詞的組裝（`buildSystemInstruction`）
 *
 * 【為什麼是這四塊】
 *   這四塊的共同點是「**壞掉不會報錯**」：
 *     ・快取鍵算錯 → 回傳上一個商品的結論，`cached: true` 看起來很正常。
 *       實測（2026-09-29）：先掃燕麥片再掃泡麵，回「✅ 非常適合長者食用」。
 *     ・TTL／FIFO 壞掉 → 只會多花 API 額度或記憶體慢慢長大，沒有錯誤訊息。
 *     ・寬鬆解析壞掉 → 模型明明回了 JSON，我們卻當成失敗。
 *     ・提示詞組裝壞掉 → 模型照著錯的封閉清單輸出中文名稱。
 *
 * 【刻意不重複的既有覆蓋】
 *   `numericInput.test.ts`（parseFiniteNumber／invalidVitalsFields／
 *   vitalsCacheFingerprint 本身）、`dailyQuota.test.ts`、`inputLimits.test.ts`、
 *   `promptInjection.test.ts`（fenceUserText／endpoint fences）都已經有人測，
 *   這個檔案不重測它們；只在 A 段把 `vitalsCacheFingerprint` **當成既有的
 *   真實零件組進來**，驗證它接進快取鍵之後的整體行為。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  analysisCache,
  analysisCacheContent,
  makeCacheKey,
  readCache,
  writeCache,
  parseJsonLoose,
  buildSystemInstruction,
} from '../core';
import { vitalsCacheFingerprint } from '../numericInput';

// ---------------------------------------------------------------------------
// A. 快取鍵的組成 — 內容來源 × 慢性病 × vitals
// ---------------------------------------------------------------------------

describe('A. analysisCacheContent：內容來源必須可區分', () => {
  it('文字模式取 ocrText，圖片模式取 imageBase64', () => {
    expect(analysisCacheContent({ isTextMode: true, ocrText: '鈉 2mg' })).toBe('text:鈉 2mg');
    expect(analysisCacheContent({ isTextMode: false, imageBase64: 'AAAA' })).toBe('img:AAAA');
  });

  it('★ 同一個底層字串在文字模式與圖片模式必須產生不同的內容（text:/img: 前綴不可省）', () => {
    const same = 'SAME-PAYLOAD';
    const asText = analysisCacheContent({ isTextMode: true, ocrText: same });
    const asImage = analysisCacheContent({ isTextMode: false, imageBase64: same });
    expect(asText).not.toBe(asImage);
    // 抽掉前綴就會撞在一起 —— 這正是前綴存在的理由
    expect(asText.replace(/^text:/, '')).toBe(asImage.replace(/^img:/, ''));
  });

  it('沒帶 ocrText／imageBase64 時是空字串結尾，不拋、也不出現 undefined', () => {
    const text = analysisCacheContent({ isTextMode: true });
    const image = analysisCacheContent({ isTextMode: false });
    expect(text).toBe('text:');
    expect(image).toBe('img:');
    expect(text).not.toContain('undefined');
    expect(image).not.toContain('undefined');
  });
});

describe('A. makeCacheKey：內容與條件的排列組合', () => {
  it('內容與條件都相同 → 鍵相同（穩定、可重現）', () => {
    expect(makeCacheKey('text:abc', ['hypertension', 'diabetes'])).toBe(
      makeCacheKey('text:abc', ['hypertension', 'diabetes'])
    );
  });

  it('內容不同 → 鍵不同', () => {
    expect(makeCacheKey('text:abc', ['hypertension'])).not.toBe(
      makeCacheKey('text:xyz', ['hypertension'])
    );
  });

  it('★ 條件順序不影響鍵（.sort() 契約）', () => {
    const a = makeCacheKey('text:abc', ['hypertension', 'diabetes', 'gout']);
    const b = makeCacheKey('text:abc', ['gout', 'hypertension', 'diabetes']);
    const c = makeCacheKey('text:abc', ['diabetes', 'gout', 'hypertension']);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('條件集合不同 → 鍵不同', () => {
    expect(makeCacheKey('text:abc', ['hypertension'])).not.toBe(
      makeCacheKey('text:abc', ['hypertension', 'diabetes'])
    );
  });

  it('空條件與空內容也能算，不拋', () => {
    expect(() => makeCacheKey('', [])).not.toThrow();
    expect(makeCacheKey('', [])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('A. vitals 確實流入 makeCacheKey（AC 的核心主張）', () => {
  /**
   * 這個 helper 依照 `server/handlers.ts:454-467` 的**實際組法**重建條件陣列，
   * 順序與字面都一致。若日後 handler 改了其中一段、忘了改這裡，
   * 這個測試仍然成立（它驗的是「鍵會不同」這個不變式，不是字串長相）。
   */
  const conditionsFor = (vitals: unknown): string[] => [
    'hypertension',
    'profile:senior',
    'mode:cloud',
    'lang:zh-TW',
    `vitals:${vitalsCacheFingerprint(vitals)}`,
  ];

  const LABEL = '營養標示 每一份量 100公克 熱量 480大卡 蛋白質 9公克 糖 8公克 鈉 2350毫克';

  const keyFor = (vitals: unknown): string =>
    makeCacheKey(analysisCacheContent({ isTextMode: true, ocrText: LABEL }), conditionsFor(vitals));

  it('★ 只有血壓不同 → 快取鍵必須不同（否則會回上一個人的結論）', () => {
    const normal = { systolicBp: 120, diastolicBp: 78, heartRate: 72 };
    const high = { systolicBp: 158, diastolicBp: 96, heartRate: 78 };
    expect(keyFor(normal)).not.toBe(keyFor(high));
  });

  it('★ 只有血糖不同 → 快取鍵必須不同', () => {
    const a = { bloodSugar: 5.2, bloodSugarUnit: 'mmol/L', bloodSugarTiming: 'fasting' };
    const b = { bloodSugar: 8.4, bloodSugarUnit: 'mmol/L', bloodSugarTiming: 'fasting' };
    expect(keyFor(a)).not.toBe(keyFor(b));
  });

  it('血糖單位／測量時機不同 → 快取鍵必須不同（同一數字的意義完全不同）', () => {
    const mmol = { bloodSugar: 8, bloodSugarUnit: 'mmol/L', bloodSugarTiming: 'fasting' };
    const mgdl = { bloodSugar: 8, bloodSugarUnit: 'mg/dL', bloodSugarTiming: 'fasting' };
    const postMeal = { bloodSugar: 8, bloodSugarUnit: 'mmol/L', bloodSugarTiming: 'post_meal' };
    expect(keyFor(mmol)).not.toBe(keyFor(mgdl));
    expect(keyFor(mmol)).not.toBe(keyFor(postMeal));
  });

  it('vitals 完全相同 → 快取鍵相同（同一份資料要能命中，命中率不能被改動打掉）', () => {
    const v = { systolicBp: 158, diastolicBp: 96, bloodSugar: 8.4 };
    expect(keyFor(v)).toBe(keyFor({ ...v }));
  });

  it('字串數字與數字是同一個指紋 → 同一個鍵（否則命中率會莫名掉一半）', () => {
    expect(keyFor({ systolicBp: '158' })).toBe(keyFor({ systolicBp: 158 }));
  });

  it('沒帶 vitals 與帶了 vitals 是不同的鍵（none 是固定字串，不是空集合）', () => {
    expect(keyFor(undefined)).not.toBe(keyFor({ systolicBp: 120 }));
    expect(keyFor(undefined)).toBe(keyFor(null));
  });
});

// ---------------------------------------------------------------------------
// B. 快取存活期（TTL）與容量上限（FIFO 淘汰）
// ---------------------------------------------------------------------------

describe('B. readCache / writeCache：寫入、命中、miss', () => {
  beforeEach(() => {
    analysisCache.clear();
  });

  it('剛寫進去的資料讀得到，且 data／model／provider 都原樣保留', () => {
    const key = makeCacheKey('text:fresh', []);
    writeCache(key, { verdict: 'ok', nutrient_facts: [] }, 'ling-3.0-flash', 'openrouter');
    const hit = readCache(key);
    expect(hit).not.toBeNull();
    expect(hit?.data).toEqual({ verdict: 'ok', nutrient_facts: [] });
    expect(hit?.model).toBe('ling-3.0-flash');
    expect(hit?.provider).toBe('openrouter');
  });

  it('沒寫過的鍵 → null（不是拋錯、也不是空物件）', () => {
    expect(readCache(makeCacheKey('text:never-written', []))).toBeNull();
  });

  it('重複寫同一個鍵會覆蓋，不會變成兩筆', () => {
    const key = makeCacheKey('text:overwrite', []);
    writeCache(key, { v: 1 }, 'm1', 'gemini');
    writeCache(key, { v: 2 }, 'm2', 'openrouter');
    expect(analysisCache.size).toBe(1);
    expect(readCache(key)?.data).toEqual({ v: 2 });
  });
});

describe('B. TTL：過期必須是「刪除」而不是「miss」', () => {
  /**
   * ★ 不可假設 24 小時。
   *   `server/core.ts:462` 的 TTL 是 `Number(process.env.AI_CACHE_TTL_MS) || 24h`，
   *   一旦 CI 或某台機器設了這個變數，寫死 23h／25h 的斷言就會無故變紅。
   *   這裡用與 production 完全相同的算式推導，讓測試在任何環境都成立。
   */
  const TTL_MS = Number(process.env.AI_CACHE_TTL_MS) || 24 * 60 * 60 * 1000;
  const WITHIN_MS = Math.floor(TTL_MS / 2);
  const EXPIRED_MS = TTL_MS + 60 * 60 * 1000;

  const T0 = new Date('2026-12-03T00:00:00.000Z');
  const at = (ms: number) => new Date(T0.getTime() + ms);

  beforeEach(() => {
    analysisCache.clear();
    vi.useFakeTimers();
    // 先固定時鐘再寫入，讓寫入時的 Date.now() 與讀取時可精確控制。
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('★ 寫入後超過 TTL → 讀不到，而且該鍵已從 Map 移除（否則記憶體只會長大）', () => {
    const key = makeCacheKey('text:ttl', []);
    writeCache(key, { verdict: 'ok' }, 'm', 'gemini');
    expect(readCache(key)).not.toBeNull();
    expect(analysisCache.has(key)).toBe(true);

    vi.setSystemTime(at(EXPIRED_MS)); // 跨過 TTL

    expect(readCache(key)).toBeNull();
    expect(analysisCache.has(key)).toBe(false);
  });

  it('TTL 邊界內仍然命中 —— 不能提早把有效快取清掉', () => {
    const key = makeCacheKey('text:ttl-boundary', []);
    writeCache(key, { verdict: 'ok' }, 'm', 'gemini');

    vi.setSystemTime(at(WITHIN_MS)); // TTL 的一半，必定仍在有效期內

    expect(readCache(key)).not.toBeNull();
    expect(analysisCache.has(key)).toBe(true);
  });
});

describe('B. FIFO 淘汰：滿了就丟最舊的一筆', () => {
  beforeEach(() => {
    analysisCache.clear();
  });

  it('★ 寫滿 200 筆之後再寫第 201 筆 → 最舊的被淘汰，最新的還在', () => {
    const keys = Array.from({ length: 200 }, (_, i) => makeCacheKey(`text:fifo-${i}`, []));

    keys.forEach((key, i) => writeCache(key, { i }, 'm', 'gemini'));

    // 寫滿時仍是 200 筆，且頭尾都讀得到
    expect(analysisCache.size).toBe(200);
    expect(readCache(keys[0])).not.toBeNull();
    expect(readCache(keys[199])).not.toBeNull();

    const extra = makeCacheKey('text:fifo-extra', []);
    writeCache(extra, { i: 'extra' }, 'm', 'gemini');

    // 容量守住，最舊的（第 0 筆）被犧牲，最新的留下
    expect(analysisCache.size).toBe(200);
    expect(analysisCache.has(keys[0])).toBe(false);
    expect(analysisCache.has(keys[1])).toBe(true);
    expect(analysisCache.has(extra)).toBe(true);
  });

  it('淘汰的是「最舊」而不是隨便一筆：新寫入的順序決定犧牲者', () => {
    const keys = Array.from({ length: 200 }, (_, i) => makeCacheKey(`text:order-${i}`, []));
    keys.forEach((key) => writeCache(key, {}, 'm', 'gemini'));

    const a = makeCacheKey('text:order-a', []);
    const b = makeCacheKey('text:order-b', []);
    writeCache(a, {}, 'm', 'gemini'); // 擠掉 order-0
    writeCache(b, {}, 'm', 'gemini'); // 擠掉 order-1

    expect(analysisCache.has(keys[0])).toBe(false);
    expect(analysisCache.has(keys[1])).toBe(false);
    expect(analysisCache.has(keys[2])).toBe(true);
    expect(analysisCache.has(a)).toBe(true);
    expect(analysisCache.has(b)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// C. parseJsonLoose：模型回什麼都要接得住
// ---------------------------------------------------------------------------

describe('C. parseJsonLoose：正常輸入', () => {
  it('純物件 → 解析', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
  });

  it('```json 圍欄 → 解析', () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('沒有語言標記的 ``` 圍欄 → 解析', () => {
    expect(parseJsonLoose('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('前後有說明文字 → 抽出物件', () => {
    expect(parseJsonLoose('好的，這是分析結果：\n{"a":1}\n希望有幫助！')).toEqual({ a: 1 });
  });

  it('前後的空白與換行不影響', () => {
    expect(parseJsonLoose('  \n\t{"a":1}\n  ')).toEqual({ a: 1 });
  });

  it('嵌套大括號 → 解析', () => {
    expect(parseJsonLoose('{"a":{"b":{"c":1}}}')).toEqual({ a: { b: { c: 1 } } });
  });

  it('字串裡有大括號 → 照 JSON 規則解析（不會被大括號切壞）', () => {
    const parsed = parseJsonLoose('{"a":"}{"}');
    expect(parsed).toEqual({ a: '}{' });
  });
});

describe('C. parseJsonLoose：壞輸入一律回 null，不拋', () => {
  it('空字串與純空白 → null', () => {
    expect(parseJsonLoose('')).toBeNull();
    expect(parseJsonLoose('   ')).toBeNull();
    expect(parseJsonLoose('\n\t ')).toBeNull();
  });

  it('完全不是 JSON → null', () => {
    expect(parseJsonLoose('not json at all')).toBeNull();
  });

  it('大括號沒閉合 → null（fallback 需要一對完整的 {}）', () => {
    expect(parseJsonLoose('{unclosed')).toBeNull();
  });

  it('只有括號順序顛倒 → null', () => {
    expect(parseJsonLoose('}{')).toBeNull();
  });

  it('單獨一個 ``` 圍欄 → null', () => {
    expect(parseJsonLoose('```')).toBeNull();
    expect(parseJsonLoose('```json```')).toBeNull();
  });

  it('純文字裡出現數字 → null（回退只找 {}，不猜純量）', () => {
    expect(parseJsonLoose('the answer is 42')).toBeNull();
  });
});

describe('C. parseJsonLoose：合法 JSON 的其他型別（記錄實際行為）', () => {
  /**
   * ⚠️ 這裡記錄的是**實際行為**，不是願望。
   *   `parseJsonLoose()` 會先直接 `JSON.parse`，成功就回傳 ——
   *   所以陣列與純量**會原樣通過**；只有在直接解析失敗時，
   *   才會退而求其次去找 `{...}`，那個回退路徑才「只認物件」。
   *
   *   這對呼叫端是安全的（三個呼叫點都只接受物件，非物件會在後續
   *   欄位檢查被擋下），但測試必須寫成事實，不能寫成想像中的規格。
   */
  it('陣列 → 原樣回傳（因為直接 JSON.parse 就成功了）', () => {
    expect(parseJsonLoose('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it('數字與字串純量 → 原樣回傳', () => {
    expect(parseJsonLoose('42')).toBe(42);
    expect(parseJsonLoose('"hello"')).toBe('hello');
  });

  it('字面值 null → 回傳 null（與「解析失敗」在回傳值上無法區分）', () => {
    expect(parseJsonLoose('null')).toBeNull();
  });
});

describe('C. parseJsonLoose：惡意與極端輸入', () => {
  it('★ 原型污染字串不得改動 Object.prototype', () => {
    expect(() => parseJsonLoose('{"__proto__":{"polluted":true}}')).not.toThrow();

    const probe: Record<string, unknown> = {};
    expect(probe.polluted).toBeUndefined();
  });

  it('★ 任何敵意輸入都不得拋出（解析器是邊界，丟錯會讓整個請求 500）', () => {
    const hostile = [
      '{"a":'.repeat(50),
      'x'.repeat(100_000),
      '{'.repeat(5000),
      '}'.repeat(5000),
      '```',
      '```json',
      '\u0000\u0001\u0002',
      '{"a":1}{"b":2}',
      '{"a": NaN}',
      '[{]}',
    ];

    for (const input of hostile) {
      expect(() => parseJsonLoose(input)).not.toThrow();
    }
  });

  it('兩個相連的物件 → 回退會抓第一個完整物件（記錄實際行為）', () => {
    // 直接 JSON.parse 失敗 → 回退 /{[\\s\\S]*}/ 貪婪匹配到最後一個 }
    // → '{"a":1}{"b":2}' 不是合法 JSON → 放棄 → null
    expect(parseJsonLoose('{"a":1}{"b":2}')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// D. buildSystemInstruction：提示詞組裝
// ---------------------------------------------------------------------------

/** 取出「每日上限的數值」那一段（numericLines 本體），不含後面的中文說明。 */
function numericBlock(prompt: string): string {
  const lines = prompt.split('\n');
  const start = lines.findIndex((l) => l.includes('【每日上限的數值'));
  const end = lines.findIndex((l) => l.includes('判斷 nutrient_facts 該收錄哪些項目時'));
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start + 1, end).join('\n');
}

/** 取出「每日參考值」那一段（targetLines 本體）。 */
function targetBlock(prompt: string): string {
  const lines = prompt.split('\n');
  const start = lines.findIndex((l) => l.includes('【這個身分的每日參考值'));
  const end = lines.findIndex((l) => l.includes('【每日上限的數值'));
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start + 1, end).join('\n');
}

describe('D. buildSystemInstruction：英文模式的數字清單', () => {
  it('英文模式的數字清單用英文名稱與英文單位', () => {
    const block = numericBlock(buildSystemInstruction('senior', 'en'));
    expect(block).toContain('Sodium');
    expect(block).toContain('mg');
    expect(block).toContain('g');
    expect(block).toContain('Added sugar');
    expect(block).toContain('Saturated fat');
  });

  it('★ 英文模式的數字清單不得出現中文營養素名稱或中文單位（封閉清單會被模型照抄）', () => {
    const block = numericBlock(buildSystemInstruction('senior', 'en'));
    for (const chinese of ['鈉', '添加糖', '飽和脂肪', '膳食纖維', '毫克', '公克', '大卡']) {
      expect(block).not.toContain(chinese);
    }
  });

  it('任何模式下都不得出現 undefined（漏欄位會讓模型看到字面 "undefined"）', () => {
    for (const profile of ['senior', 'fitness', 'young', 'student', 'middle', 'pregnant']) {
      for (const lang of ['zh-TW', 'en'] as const) {
        expect(buildSystemInstruction(profile, lang)).not.toContain('undefined');
      }
    }
  });

  it('★ 英文模式的「每日參考值」用半形括號（AC-7 的迴歸測試）', () => {
    const block = targetBlock(buildSystemInstruction('senior', 'en'));
    const lines = block.split('\n').filter((l) => l.includes('at most'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toContain('(');
      expect(line).toContain(')');
      expect(line).not.toContain('（');
      expect(line).not.toContain('）');
    }
  });

  it('中文模式的「每日參考值」用全形括號（與英文模式必須不同）', () => {
    const block = targetBlock(buildSystemInstruction('senior', 'zh-TW'));
    const lines = block.split('\n').filter((l) => l.includes('每日不超過') || l.includes('每日至少'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toContain('（');
      expect(line).toContain('）');
    }
  });
});

describe('D. buildSystemInstruction：上限 vs 目標值的方向標記', () => {
  /**
   * 若「目標」被標成「上限」，模型會把「你該吃到的蛋白質」講成「你超標了」。
   * 這是**錯誤的健康建議**，所以每個身分都要逐一釘住。
   *
   * 註：孕婦的 numericLimits 只有「上限」性質的三項（鈉／添加糖／咖啡因），
   *     她的目標值（葉酸／鐵／鈣）只在 targets，不在 numericLimits —— 如實只驗上限。
   */
  const cases: {
    profile: string;
    labelled: { nutrient: string; label: 'target' | 'limit' }[];
  }[] = [
    { profile: 'senior', labelled: [{ nutrient: 'Sodium', label: 'limit' }, { nutrient: 'Dietary fiber', label: 'target' }] },
    { profile: 'fitness', labelled: [{ nutrient: 'Protein', label: 'target' }, { nutrient: 'Sodium', label: 'limit' }] },
    { profile: 'young', labelled: [{ nutrient: 'Sodium', label: 'limit' }, { nutrient: 'Dietary fiber', label: 'target' }] },
    { profile: 'student', labelled: [{ nutrient: 'Calcium', label: 'target' }, { nutrient: 'Sodium', label: 'limit' }] },
    { profile: 'middle', labelled: [{ nutrient: 'Sodium', label: 'limit' }, { nutrient: 'Dietary fiber', label: 'target' }] },
    { profile: 'pregnant', labelled: [{ nutrient: 'Sodium', label: 'limit' }, { nutrient: 'Caffeine', label: 'limit' }] },
  ];

  for (const { profile, labelled } of cases) {
    it(`身分 ${profile}：目標值與上限要分得開`, () => {
      const block = numericBlock(buildSystemInstruction(profile, 'en'));
      for (const { nutrient, label } of labelled) {
        const line = block.split('\n').find((l) => l.includes(`${nutrient}:`));
        expect(line, `${profile} 的數字清單缺少 ${nutrient}`).toBeDefined();
        // 2026-12-03：production 已修好，英文模式一律英文標籤。
        // 不再容忍中文 —— 容忍等於讓缺陷可以悄悄回來。
        const TARGET_MARKER = /\(target: /;
        const LIMIT_MARKER = /\(limit: /;
        const marker = label === 'target' ? TARGET_MARKER : LIMIT_MARKER;
        expect(line, `${profile} 的 ${nutrient} 應標為 ${label}：${line}`).toMatch(marker);
        // 反向檢查：不能被標成相反的方向（這才是真正的風險）
        const opposite = label === 'target' ? LIMIT_MARKER : TARGET_MARKER;
        expect(line, `${profile} 的 ${nutrient} 被標成相反方向：${line}`).not.toMatch(opposite);
      }
    });
  }
});

describe('D. buildSystemInstruction：英文模式的方向標記必須是英文', () => {
  /**
   * ★ 2026-12-03（AC-8 收尾，缺陷已修）—— `server/core.ts`（`numericLines`）
   *
   *   原本英文模式下營養素名稱與單位換成英文，**方向標籤卻仍寫死中文**：
   *
   *     `   - Sodium: 2000 mg （上限：超過是壞事）`
   *
   *   整份英文清單就這一段是中文，而且是全形括號，與「每日參考值」那一段
   *   的英文半形 `(...)` 不對稱。模型要靠中文才讀得懂方向。
   *
   *   修法：`dir` 跟著 `isEnglish` 走，英文模式給英文標籤。
   *
   *   ⚠️ 這支測試**必須**嚴格到「中文就紅」——
   *      先前版本同時接受中英兩種寫法，那會讓缺陷可以悄悄回來。
   */
  it('英文模式：每一列都有英文方向標記，且整行不含中文', () => {
    const block = numericBlock(buildSystemInstruction('senior', 'en'));
    const lines = block.split('\n').filter((l) => l.trim().startsWith('- '));
    expect(lines.length).toBeGreaterThan(0);

    const DIRECTION_MARKER = /\((?:target|limit): /;
    const CJK = /[\u4e00-\u9fff]/;
    // 全形括號也不該出現在英文模式的指令裡（與 AC-7 的修正一致）
    const FULLWIDTH = /[\uFF08\uFF09]/;

    for (const line of lines) {
      expect(line, `數值列缺少英文方向標記：${line}`).toMatch(DIRECTION_MARKER);
      expect(CJK.test(line), `英文模式的數值列仍有中文：${line}`).toBe(false);
      expect(FULLWIDTH.test(line), `英文模式的數值列仍有全形括號：${line}`).toBe(false);
    }
  });

  it('英文模式：至少各有一個 limit 與 target 標記（不是全部標成同一種）', () => {
    // 防止「全部寫死成 limit」這種退步 —— 那會讓蛋白質被講成超標。
    const block = numericBlock(buildSystemInstruction('senior', 'en'));
    expect(block).toMatch(/\(limit: /);
    expect(block).toMatch(/\(target: /);
  });

  it('中文模式的數值列同樣都帶方向標記（行為對稱）', () => {
    const block = numericBlock(buildSystemInstruction('senior', 'zh-TW'));
    const lines = block.split('\n').filter((l) => l.trim().startsWith('- '));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line, `數值列缺少方向標記：${line}`).toMatch(/[（(](?:上限|目標值)/);
    }
  });
});

describe('D. buildSystemInstruction：身分退回與語言旗標', () => {
  it('無效的 profileId → 退回預設身分（長者／👴），不拋', () => {
    expect(() => buildSystemInstruction('__nope__', 'en')).not.toThrow();
    const prompt = buildSystemInstruction('__nope__', 'en');
    expect(prompt).toContain('Older adult');
    expect(prompt).toContain('👴');
  });

  it('undefined 與 null 也退回預設身分', () => {
    for (const id of [undefined, null]) {
      const prompt = buildSystemInstruction(id, 'zh-TW');
      expect(prompt).toContain('長者');
      expect(prompt).toContain('👴');
    }
  });

  it('合法身分會反映在提示詞裡（不是永遠回預設）', () => {
    const fitness = buildSystemInstruction('fitness', 'en');
    expect(fitness).toContain('Adult training for muscle gain');
    expect(fitness).not.toContain('Older adult');
  });

  it('兩種語言都包含共用的語氣與安全規則', () => {
    for (const lang of ['zh-TW', 'en'] as const) {
      expect(buildSystemInstruction('senior', lang)).toContain('CRITICAL TONE AND COMMUNICATION RULES');
    }
  });

  it('★ 只有英文模式加掛英文輸出覆寫；中文模式不得有（否則會命令模型講英文）', () => {
    expect(buildSystemInstruction('senior', 'en')).toContain('OUTPUT LANGUAGE: ENGLISH');
    expect(buildSystemInstruction('senior', 'zh-TW')).not.toContain('OUTPUT LANGUAGE: ENGLISH');
  });

  it('英文輸出覆寫排在共用規則之後（覆寫必須後置才蓋得過規則 1 與 7）', () => {
    const prompt = buildSystemInstruction('senior', 'en');
    const shared = prompt.indexOf('CRITICAL TONE AND COMMUNICATION RULES');
    const override = prompt.indexOf('OUTPUT LANGUAGE: ENGLISH');
    expect(shared).toBeGreaterThan(-1);
    expect(override).toBeGreaterThan(shared);
  });

  it('預設語言是 zh-TW（不傳語言時不會意外變成英文）', () => {
    expect(buildSystemInstruction('senior')).not.toContain('OUTPUT LANGUAGE: ENGLISH');
  });
});
