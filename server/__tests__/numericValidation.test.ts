/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 數值驗證與快取鍵 — handler 層回歸測試（2026-12-01，審查報告 AC-2）
 * ============================================================================
 *
 * 【這個檔案在保護什麼】
 *   `numericInput.test.ts` 驗的是 `parseFiniteNumber()` 這個函式本身。
 *   但這個專案的 bug 從來不是「函式寫錯」，而是**某支 handler 忘了用它**：
 *   四個地方各寫一次 `Number.isFinite(Number(x))`，改了一個漏三個。
 *
 *   所以這裡直接打真的 handler，確認：
 *     1. 空值真的會回 400（而不是被當成 0 一路算到底）
 *     2. 不同的身體量測真的產生不同的快取鍵（不會吃到別人的結論）
 *
 * 【為什麼要攔 `makeCacheKey()`】
 *   快取命中與否是「安靜的」—— 回錯東西也不會報錯。
 *   唯一可靠的驗法是**看鍵值本身**：同一個標籤、不同血壓，鍵必須不同。
 *   這裡把 `makeCacheKey()` 包一層記錄引數，其餘行為不變。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

/** 每一次 `makeCacheKey()` 的引數（content + conditions 片段）。 */
const cacheKeyCalls: { content: string; parts: string[] }[] = [];
/** 每一次 AI 呼叫的 userPrompt。 */
const aiPrompts: string[] = [];

vi.mock('../core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core')>();
  return {
    ...actual,
    makeCacheKey: vi.fn((content: string, parts: string[]) => {
      cacheKeyCalls.push({ content, parts: [...parts] });
      return actual.makeCacheKey(content, parts);
    }),
    callAiModel: vi.fn(async (_req: unknown, options: any) => {
      aiPrompts.push(String(options?.userPrompt ?? ''));
      return null; // 走本機降級；提示詞已經記錄下來了
    }),
  };
});

const { handleAnalyzeLabel, handleAnalyzeIndicators, handleAskHealthQuestion, handleQuizQuestion } =
  await import('../handlers');

const headers = new Headers({ 'content-type': 'application/json' });

beforeEach(() => {
  cacheKeyCalls.length = 0;
  aiPrompts.length = 0;
});

/** 一份最小的合法標籤（本機解析得到鈉與糖）。 */
const LABEL = '營養標示 每一份量 100公克 熱量 480大卡 蛋白質 9公克 糖 8公克 鈉 2350毫克';

const VALID_INDICATORS = {
  systolicBp: 158,
  diastolicBp: 96,
  heartRate: 78,
  bloodSugar: 8.4,
  bloodSugarUnit: 'mmol/L',
  bloodSugarTiming: 'fasting',
  uricAcidStatus: 'normal',
  cholesterolStatus: 'normal',
  kidneyStatus: 'normal',
  symptoms: [] as string[],
  ageGroup: '65-74',
};

/** 呼叫 analyze-indicators，回傳 platform 結果。 */
async function postIndicators(indicators: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return handleAnalyzeIndicators(
    { indicators, localOnly: true, language: 'zh-TW', ...extra },
    headers,
    {}
  );
}

describe('AC-2 / BF-7：空值不能被當成 0（analyze-indicators）', () => {
  /**
   * 為什麼每一種空值都要各自一條：
   *   它們走的是**不同的程式路徑**（`Number(null)`、`Number('')`、
   *   `Number('   ')` 都剛好是 0，但型別不同）。之前就是只想到其中一種。
   */
  const emptyish: [string, unknown][] = [
    ['null', null],
    ['空字串', ''],
    ['純空白', '   '],
    ['undefined', undefined],
  ];

  for (const [label, value] of emptyish) {
    it(`收縮壓是 ${label} → 400，而不是血壓 0`, async () => {
      const r = await postIndicators({ ...VALID_INDICATORS, systolicBp: value });
      expect((r as any).status).toBe(400);
      expect((r as any).json?.error).toBe('INVALID_INDICATORS');
      expect((r as any).json?.fields).toContain('systolicBp');
    });
  }

  it('血糖是空字串 → 400（不會變成「血糖 0」）', async () => {
    const r = await postIndicators({ ...VALID_INDICATORS, bloodSugar: '' });
    expect((r as any).status).toBe(400);
    expect((r as any).json?.fields).toContain('bloodSugar');
  });

  it('布林值不是數字 → 400（Number(true) === 1 是陷阱）', async () => {
    const r = await postIndicators({ ...VALID_INDICATORS, diastolicBp: true });
    expect((r as any).status).toBe(400);
    expect((r as any).json?.fields).toContain('diastolicBp');
  });

  it('★ 合法的 0 仍然放行（0 是數值，空值才該擋）', async () => {
    // 這條是「不要把洞補成另一個洞」的護欄：
    // 如果實作改成「值為 0 就報錯」，真正的 0 反而進不來。
    const r = await postIndicators({ ...VALID_INDICATORS, heartRate: 0 });
    // 不是 400 就代表通過驗證（之後規則引擎要怎麼講 0 是另一回事）
    expect((r as any).status).not.toBe(400);
  });

  it('字串數字仍然可用（"158" 與 158 等價）', async () => {
    const r = await postIndicators({ ...VALID_INDICATORS, systolicBp: '158' });
    expect((r as any).status).not.toBe(400);
  });
});

describe('AC-2 / BF-7：analyze-label 的 vitals 也一樣', () => {
  it('vitals.systolicBp 是 null → 400', async () => {
    const r = await handleAnalyzeLabel(
      { ocrText: LABEL, conditions: [], vitals: { systolicBp: null }, localOnly: true },
      headers,
      {}
    );
    expect((r as any).status).toBe(400);
    expect((r as any).json?.error).toBe('INVALID_VITALS');
    expect((r as any).json?.fields).toContain('vitals.systolicBp');
  });

  it('vitals 不是物件 → 400（不會讓下游炸成 500）', async () => {
    const r = await handleAnalyzeLabel(
      { ocrText: LABEL, conditions: [], vitals: [1, 2, 3], localOnly: true },
      headers,
      {}
    );
    expect((r as any).status).toBe(400);
    expect((r as any).json?.error).toBe('INVALID_VITALS');
  });

  it('完全不帶 vitals 仍然正常（選填欄位不能被改成必填）', async () => {
    const r = await handleAnalyzeLabel(
      { ocrText: LABEL, conditions: [], localOnly: true },
      headers,
      {}
    );
    expect((r as any).status).not.toBe(400);
  });
});

describe('AC-2 / BF-6：不同身體量測必須是不同的快取鍵', () => {
  /** 送出一次標籤分析，回傳這次用的快取鍵片段。 */
  async function keyPartsFor(vitals: Record<string, unknown> | undefined) {
    await handleAnalyzeLabel(
      { ocrText: LABEL, conditions: [], vitals, localOnly: false },
      headers,
      {}
    );
    const last = cacheKeyCalls[cacheKeyCalls.length - 1];
    return last.parts.find((p) => p.startsWith('vitals:')) ?? '(缺少 vitals 維度)';
  }

  it('★ 血壓不同 → 快取鍵不同', async () => {
    const normal = await keyPartsFor({ systolicBp: 118, diastolicBp: 76, bloodSugar: 5.2 });
    const high = await keyPartsFor({ systolicBp: 158, diastolicBp: 96, bloodSugar: 8.4 });
    expect(normal).not.toBe(high);
  });

  it('★ 有帶 vitals 與沒帶 vitals 也要分開（不能混用同一份結論）', async () => {
    const withVitals = await keyPartsFor({ systolicBp: 158, diastolicBp: 96, bloodSugar: 8.4 });
    const without = await keyPartsFor(undefined);
    expect(without).toBe('vitals:none');
    expect(withVitals).not.toBe(without);
  });

  it('同樣的 vitals → 同樣的鍵（快取要有效，不能每次都是新的）', async () => {
    const a = await keyPartsFor({ systolicBp: 158, bloodSugar: 8.4 });
    const b = await keyPartsFor({ systolicBp: '158', bloodSugar: 8.4 });
    expect(a).toBe(b);
  });

  it('vitals 一定出現在鍵裡（防止有人日後把那一行刪掉）', async () => {
    await handleAnalyzeLabel({ ocrText: LABEL, conditions: [], localOnly: false }, headers, {});
    const parts = cacheKeyCalls[cacheKeyCalls.length - 1].parts;
    expect(parts.some((p) => p.startsWith('vitals:'))).toBe(true);
  });
});

describe('AC-2 / BF-7：健康問答與出題的數值驗證', () => {
  it('健康問答：選填的血壓帶了 null → 400（不是當成 0 塞進提示詞）', async () => {
    const r = await handleAskHealthQuestion(
      { question: '我可以吃這個嗎？', indicators: { systolicBp: null } },
      headers,
      {}
    );
    expect((r as any).status).toBe(400);
    expect((r as any).json?.fields).toContain('systolicBp');
  });

  it('健康問答：沒帶血壓仍然可以問（欄位是選填的）', async () => {
    const r = await handleAskHealthQuestion(
      { question: '我可以吃這個嗎？', indicators: {} },
      headers,
      {}
    );
    expect((r as any).status).not.toBe(400);
  });

  it('出題：labelContext.value 是 null → 400（不會出「你只吃了 0」的題目）', async () => {
    const r = await handleQuizQuestion(
      { labelKeys: ['sodium'], labelContext: { name: '鈉', value: null, unit: '毫克' } },
      headers,
      {}
    );
    expect((r as any).status).toBe(400);
    expect((r as any).json?.error).toBe('INVALID_REQUEST');
  });
});
