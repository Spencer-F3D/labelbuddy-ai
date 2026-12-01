/**
 * `parseFiniteNumber()` 與快取指紋的單元測試。
 *
 * 【為什麼這一支特別重要】
 *   它測的不是「功能對不對」，而是**「空值不會被當成 0」**。
 *   這個 bug 的危險之處在於：它不會拋錯、不會留 log、結果看起來很合理。
 *   使用者把血壓欄位清空 → 系統當成 0/0 → 規則引擎給出一個很肯定的結論。
 *   唯一的防線就是這幾條測試。
 *
 * 【每個 it 都標了它釘住的是哪一個洞】
 *   之後有人想「簡化」`parseFiniteNumber()`（例如改回 `Number()`），
 *   對應的測試會立刻紅燈，而不是等到使用者抱怨「血壓顯示 0」。
 */

import { describe, expect, it } from 'vitest';
import {
  VITALS_FINGERPRINT_FIELDS,
  invalidVitalsFields,
  parseFiniteNumber,
  vitalsCacheFingerprint,
} from '../numericInput';

describe('parseFiniteNumber：有效數字', () => {
  it('整數與小數', () => {
    expect(parseFiniteNumber(158)).toBe(158);
    expect(parseFiniteNumber(6.8)).toBe(6.8);
    expect(parseFiniteNumber(-3)).toBe(-3);
    expect(parseFiniteNumber(0)).toBe(0);
  });

  it('數字字串（含前後空白）', () => {
    expect(parseFiniteNumber('158')).toBe(158);
    expect(parseFiniteNumber(' 158 ')).toBe(158);
    expect(parseFiniteNumber('6.8')).toBe(6.8);
    expect(parseFiniteNumber('+7')).toBe(7);
    expect(parseFiniteNumber('-2.5')).toBe(-2.5);
    expect(parseFiniteNumber('.5')).toBe(0.5);
  });
});

describe('parseFiniteNumber：★ 空值一律不能變成 0（BF-7 的核心）', () => {
  /**
   * 這四條是這個 bug 的全部面貌。
   * 只要有人把實作換回 `Number()`，這四條會同時紅燈 —— 那是刻意的。
   */
  it('null → 沒有值（不是 0）', () => {
    expect(parseFiniteNumber(null)).toBeNull();
  });

  it("空字串 → 沒有值（不是 0）", () => {
    expect(parseFiniteNumber('')).toBeNull();
  });

  it('純空白 → 沒有值（不是 0）', () => {
    expect(parseFiniteNumber('   ')).toBeNull();
    expect(parseFiniteNumber('\t\n')).toBeNull();
  });

  it('undefined → 沒有值', () => {
    expect(parseFiniteNumber(undefined)).toBeNull();
  });
});

describe('parseFiniteNumber：看起來像數字但不是的東西', () => {
  it('NaN／Infinity 不是可用數值', () => {
    expect(parseFiniteNumber(NaN)).toBeNull();
    expect(parseFiniteNumber(Infinity)).toBeNull();
    expect(parseFiniteNumber(-Infinity)).toBeNull();
    expect(parseFiniteNumber('NaN')).toBeNull();
    expect(parseFiniteNumber('Infinity')).toBeNull();
  });

  it('★ 布林值不算數字（Number(true) === 1 是陷阱）', () => {
    // 舊寫法 `Number.isFinite(Number(indicators[f]))` 會讓 `systolicBp: true`
    // 通過驗證，變成血壓 1 —— 比 0 更莫名其妙，而且更難追。
    expect(parseFiniteNumber(true)).toBeNull();
    expect(parseFiniteNumber(false)).toBeNull();
  });

  it('物件與陣列不算數字', () => {
    expect(parseFiniteNumber({})).toBeNull();
    expect(parseFiniteNumber([1])).toBeNull();
    expect(parseFiniteNumber([])).toBeNull();
  });

  it('數字後面黏著文字 → 不猜（那是 OCR／輸入錯誤）', () => {
    expect(parseFiniteNumber('158mmHg')).toBeNull();
    expect(parseFiniteNumber('12abc')).toBeNull();
  });

  it('千分位逗號 → 不猜（寧可請使用者重填）', () => {
    // "1,200" 是 1200 還是「1 與 200」？`Number('1,200')` 其實是 NaN，
    // 但某些寬鬆解析會給 1 —— 兩種都不是我們想要的。
    expect(parseFiniteNumber('1,200')).toBeNull();
  });

  it('十六進位／八進位寫法 → 不猜', () => {
    // `Number('0x10')` 是 16。血壓欄位收到 0x10 只可能是亂填或攻擊。
    expect(parseFiniteNumber('0x10')).toBeNull();
  });
});

describe('invalidVitalsFields：只回報「帶了卻讀不成數字」的欄位', () => {
  it('沒帶的欄位不算錯（vitals 是選填）', () => {
    expect(invalidVitalsFields({})).toEqual([]);
    expect(invalidVitalsFields({ systolicBp: 130 })).toEqual([]);
  });

  it('★ 帶了 null 或空字串才算錯', () => {
    expect(invalidVitalsFields({ systolicBp: null })).toEqual(['vitals.systolicBp']);
    expect(invalidVitalsFields({ diastolicBp: '' })).toEqual(['vitals.diastolicBp']);
    expect(invalidVitalsFields({ bloodSugar: '   ' })).toEqual(['vitals.bloodSugar']);
  });

  it('欄位名帶 vitals. 前綴（前端要對得上表單）', () => {
    expect(invalidVitalsFields({ heartRate: 'abc' })).toEqual(['vitals.heartRate']);
  });
});

describe('vitalsCacheFingerprint：★ 血壓不同就不能共用快取（BF-6）', () => {
  it('沒有 vitals 時固定是 none（既有快取不會失效）', () => {
    expect(vitalsCacheFingerprint(undefined)).toBe('none');
    expect(vitalsCacheFingerprint(null)).toBe('none');
    expect(vitalsCacheFingerprint([])).toBe('none');
    expect(vitalsCacheFingerprint('abc')).toBe('none');
  });

  it('★ 血壓不同 → 指紋不同', () => {
    const a = vitalsCacheFingerprint({ systolicBp: 118, diastolicBp: 76, bloodSugar: 5.2 });
    const b = vitalsCacheFingerprint({ systolicBp: 158, diastolicBp: 96, bloodSugar: 8.4 });
    expect(a).not.toBe(b);
  });

  it('★ "158" 與 158 是同一個指紋（同一份資料不能有兩個鍵）', () => {
    expect(vitalsCacheFingerprint({ systolicBp: '158', bloodSugar: '8.4' })).toBe(
      vitalsCacheFingerprint({ systolicBp: 158, bloodSugar: 8.4 })
    );
  });

  it('血糖單位與量測時機也算不同情境', () => {
    const base = { bloodSugar: 8.4 };
    expect(vitalsCacheFingerprint({ ...base, bloodSugarUnit: 'mg/dL' })).not.toBe(
      vitalsCacheFingerprint({ ...base, bloodSugarUnit: 'mmol/L' })
    );
    expect(vitalsCacheFingerprint({ ...base, bloodSugarTiming: 'post_meal' })).not.toBe(
      vitalsCacheFingerprint({ ...base, bloodSugarTiming: 'fasting' })
    );
  });

  it('四個會影響結論的欄位都在指紋裡', () => {
    for (const field of VITALS_FINGERPRINT_FIELDS) {
      expect(vitalsCacheFingerprint({ [field]: 100 })).toContain(`${field}:100`);
    }
  });
});
