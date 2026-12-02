/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * `src/data/quizBank.ts` 的單元測試 — 2026-12-03（精簡版 AC-8）
 * ============================================================================
 *
 * 【這個檔案在保護什麼】
 *   手機端題庫是「AI 生成題」唯一的落腳處。它壞掉的方式全部是安靜的：
 *     · `localStorage` 的內容壞掉 → 題庫變空，使用者只覺得「題目變少了」
 *     · 500 題上限失效 → localStorage 被寫爆，之後**所有**寫入都靜默失敗
 *     · 去重失效 → 同一題長出兩份
 *     · 訂閱者拋錯 → 其他訂閱者不再收到通知（畫面不重繪）
 *   以上都不會拋錯、不會有型別錯誤，只會讓功能默默退化。
 *
 * 【為什麼每個測試都要「重新載入模組」】
 *   `quizBank.ts:54` 有一個 module-level 的 `let cache: LocalQuizBank | null`。
 *   一旦被填滿，**同一個檔案內的後續測試都會共用它**，
 *   於是「空題庫」的測試會看到前一個測試留下的題目。
 *   所以 `beforeEach` 一律 `vi.resetModules()` 再 `await import()`，
 *   讓每個測試拿到一個全新（cache = null）的模組實例。
 *   這也讓 `subscribeQuizBank` 的 subscribers Set 每個測試都是乾淨的。
 *
 * 【為什麼要自己裝 localStorage】
 *   `vitest.config.ts` 是 `environment: 'node'`，**沒有 localStorage**。
 *   `loadQuizBank`／`saveQuizBank` 都包在 try/catch 裡，所以沒有它也不會拋錯
 *   —— 但那就只測到「退化路徑」，測不到真正的存取行為。
 *   因此用 `vi.stubGlobal('localStorage', …)` 裝一個 Map 版本的假物件。
 *
 * 【測試原則】
 *   斷言的是**函式當前的真實行為**。若某條期望值看起來不對，
 *   正確做法是修 production code，而不是改這裡的期望值。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { QuizQuestion } from '../types';

/* ==========================================================================
 * 測試替身
 * ========================================================================== */

/** 一個最小的 localStorage 替身：Map  backed。 */
interface FakeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** 直接看底層資料，用來斷言「真的寫進去了什麼」 */
  readonly raw: Map<string, string>;
}

function makeStorage(options: { throwOnSetItem?: boolean } = {}): FakeStorage {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (key) => (raw.has(key) ? (raw.get(key) as string) : null),
    setItem: (key, value) => {
      if (options.throwOnSetItem) {
        // 模擬無痕模式／容量不足。真實瀏覽器會丟 QuotaExceededError。
        throw new Error('QuotaExceededError');
      }
      raw.set(key, String(value));
    },
    removeItem: (key) => {
      raw.delete(key);
    },
  };
}

/** 產生一題最小可用的 AI 題目。 */
function makeQuestion(id: string): QuizQuestion {
  return {
    id,
    topic: 'basics',
    question: `題目 ${id}`,
    options: ['甲', '乙', '丙'],
    correctIndex: 0,
    explanation: '詳解',
    labelKeys: [],
    source: 'ai',
  };
}

/** 產生 n 題，id 為 q0…q(n-1)。 */
function makeQuestions(n: number, prefix = 'q'): QuizQuestion[] {
  return Array.from({ length: n }, (_v, i) => makeQuestion(`${prefix}${i}`));
}

/* ==========================================================================
 * 每個測試：重設模組 + 全新的假 localStorage
 * ========================================================================== */

type QuizBankModule = typeof import('../data/quizBank');

let storage: FakeStorage;
let bank: QuizBankModule;

/**
 * 建立新的儲存與**全新載入**的模組。
 * `preload` 可以在模組載入後、測試主體前先塞入初始狀態
 * （用來測「載入時就碰到壞資料」這條路徑）。
 */
async function freshModule(options: {
  throwOnSetItem?: boolean;
  seed?: Record<string, string>;
} = {}): Promise<void> {
  storage = makeStorage({ throwOnSetItem: options.throwOnSetItem });
  if (options.seed) {
    for (const [k, v] of Object.entries(options.seed)) storage.raw.set(k, v);
  }
  vi.stubGlobal('localStorage', storage);
  vi.resetModules();
  bank = await import('../data/quizBank');
}

beforeEach(async () => {
  await freshModule();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ==========================================================================
 * 1. 儲存鍵
 * ========================================================================== */

describe('QUIZ_BANK_KEY：儲存鍵是外部契約', () => {
  /**
   * 這個鍵被三個地方依賴：
   *   ① 「清除所有資料」是**前綴掃描** `labelbuddy*`
   *   ② 舊版 App 寫入的題庫要能被新版讀到
   *   ③ 測試與除錯要靠它知道資料在哪
   * 改了它 = 使用者升級後題庫歸零。所以字面值必須釘住。
   */
  it('值固定為 labelbuddy_quiz_bank_v1，且以 labelbuddy 開頭（清除資料靠前綴）', () => {
    expect(bank.QUIZ_BANK_KEY).toBe('labelbuddy_quiz_bank_v1');
    expect(bank.QUIZ_BANK_KEY.startsWith('labelbuddy')).toBe(true);
  });
});

/* ==========================================================================
 * 2. loadQuizBank：空與壞資料
 * ========================================================================== */

describe('loadQuizBank：空儲存與壞資料', () => {
  it('儲存是空的 → {version: 0, questions: []}，且不拋錯', () => {
    expect(storage.raw.size).toBe(0);
    let loaded: ReturnType<QuizBankModule['loadQuizBank']> | undefined;
    expect(() => {
      loaded = bank.loadQuizBank();
    }).not.toThrow();
    expect(loaded).toEqual({ version: 0, questions: [] });
  });

  it('沒有 localStorage 這個全域時也不拋錯（退化為空題庫）', () => {
    // 真實的 node 測試環境就是這樣；這裡明確把 stub 拿掉再驗一次
    vi.unstubAllGlobals();
    vi.resetModules();
    return import('../data/quizBank').then((m) => {
      expect(() => m.loadQuizBank()).not.toThrow();
      expect(m.loadQuizBank()).toEqual({ version: 0, questions: [] });
    });
  });

  /**
   * ★ 惡意／損壞輸入。這些字串在真實世界都會出現：
   *   Safari 私密模式寫一半、使用者手動改、舊版格式、編碼壞掉。
   *   契約是「**絕不拋錯**，一律退化成空題庫」——
   *   題庫壞掉可以重抓，App 掛掉不行。
   */
  const CORRUPT_CASES: ReadonlyArray<readonly [string, string]> = [
    ['不是 JSON', 'not json'],
    ['截斷的物件', '{broken'],
    ['字面 null', 'null'],
    ['字串而不是物件', '"a string"'],
    ['數字', '42'],
    ['陣列而不是物件', '[1,2,3]'],
    ['version 是字串、questions 不是陣列', '{"version":"x","questions":"not-array"}'],
    ['空的物件', '{}'],
    ['只有 version', '{"version":7}'],
    ['questions 是物件不是陣列', '{"version":1,"questions":{"a":1}}'],
    ['空字串', ''],
  ];

  for (const [label, raw] of CORRUPT_CASES) {
    it(`壞資料（${label}）→ 安全的預設題庫，且不拋錯`, () => {
      storage.raw.set(bank.QUIZ_BANK_KEY, raw);

      let loaded: ReturnType<QuizBankModule['loadQuizBank']> | undefined;
      expect(() => {
        loaded = bank.loadQuizBank();
      }).not.toThrow();

      expect(loaded).toBeDefined();
      expect(Array.isArray(loaded?.questions)).toBe(true);
      expect(typeof loaded?.version).toBe('number');
      expect(Number.isFinite(loaded?.version)).toBe(true);
      // 壞掉的 questions 一律當成空的（不是 undefined、不是原字串）
      if (raw !== '{"version":7}') {
        expect(loaded?.questions).toEqual([]);
      }
    });
  }

  it('壞資料不會把內容「原樣」留在題庫裡（不會回傳字串）', () => {
    storage.raw.set(bank.QUIZ_BANK_KEY, '"a string"');
    const loaded = bank.loadQuizBank();
    expect(typeof loaded).not.toBe('string');
    expect(loaded.questions).not.toBe('a string');
  });

  it('合法資料：version 與 questions 都保留', () => {
    const questions = makeQuestions(3);
    storage.raw.set(bank.QUIZ_BANK_KEY, JSON.stringify({ version: 9, questions }));
    const loaded = bank.loadQuizBank();
    expect(loaded.version).toBe(9);
    expect(loaded.questions).toEqual(questions);
  });

  /**
   * 「合法的陣列、但裡面有垃圾」——loadQuizBank 對元素**不做**驗證
   * （只驗 `Array.isArray`）。這是刻意的：清洗留給進來的邊界
   * （`normalizeQuizQuestion()`）。這裡只確認它不會拋錯。
   */
  it('questions 陣列裡有垃圾元素 → 不拋錯（清洗是邊界的事）', () => {
    storage.raw.set(
      bank.QUIZ_BANK_KEY,
      JSON.stringify({ version: 1, questions: [null, 'x', { id: 123 }, makeQuestion('ok')] })
    );
    expect(() => bank.loadQuizBank()).not.toThrow();
    expect(bank.loadQuizBank().questions).toHaveLength(4);
  });
});

/* ==========================================================================
 * 3. 存取來回與真正的持久化契約
 * ========================================================================== */

describe('saveQuizBank / loadQuizBank：來回一致', () => {
  it('存進去再讀出來，得到同一份資料', () => {
    const questions = makeQuestions(3);
    const input = { version: 4, questions };

    bank.saveQuizBank(input);

    // 走的是真正的讀取路徑（模組已重設 → cache 為 null → 會去讀 storage）
    expect(bank.loadQuizBank()).toEqual(input);
  });

  /**
   * ★ 這才是真正的持久化契約：
   *   寫進 localStorage 的值必須是**合法 JSON**，而且放在 `QUIZ_BANK_KEY`。
   *   只斷言「讀回來一樣」是不夠的 —— 那可能只是命中記憶體快取。
   */
  it('寫入 QUIZ_BANK_KEY 的原始字串是合法 JSON，且內容就是傳入的題庫', () => {
    const input = { version: 2, questions: makeQuestions(2) };
    bank.saveQuizBank(input);

    const raw = storage.raw.get(bank.QUIZ_BANK_KEY);
    expect(typeof raw, 'saveQuizBank 沒有寫入 QUIZ_BANK_KEY').toBe('string');

    // 必須能被 JSON.parse —— 否則「下次啟動就讀不到」
    let parsed: unknown;
    expect(() => {
      parsed = JSON.parse(raw as string);
    }).not.toThrow();
    expect(parsed).toEqual(input);
  });

  it('沒有寫入其它鍵（不准污染 localStorage 的其他資料）', () => {
    bank.saveQuizBank({ version: 0, questions: makeQuestions(1) });
    expect([...storage.raw.keys()]).toEqual([bank.QUIZ_BANK_KEY]);
  });

  it('重複儲存會覆蓋，不會累積', () => {
    bank.saveQuizBank({ version: 1, questions: makeQuestions(5, 'first') });
    bank.saveQuizBank({ version: 2, questions: makeQuestions(2, 'second') });

    const loaded = bank.loadQuizBank();
    expect(loaded.version).toBe(2);
    expect(loaded.questions).toHaveLength(2);
    expect(loaded.questions.map((q) => q.id)).toEqual(['second0', 'second1']);
    // 底層也只有一個鍵
    expect(storage.raw.size).toBe(1);
  });

  it('空題庫也能正常來回', () => {
    bank.saveQuizBank({ version: 0, questions: [] });
    expect(bank.loadQuizBank()).toEqual({ version: 0, questions: [] });
  });
});

/* ==========================================================================
 * 4. 讀取輔助函式
 * ========================================================================== */

describe('getBankQuestions / getBankVersion：反映最後一次儲存', () => {
  it('空題庫時回傳空陣列與版本 0', () => {
    expect(bank.getBankQuestions()).toEqual([]);
    expect(bank.getBankVersion()).toBe(0);
  });

  it('反映最後一次 saveQuizBank 的內容', () => {
    const questions = makeQuestions(3);
    bank.saveQuizBank({ version: 12, questions });

    expect(bank.getBankVersion()).toBe(12);
    expect(bank.getBankQuestions()).toEqual(questions);
  });

  it('反映最後一次 mergeIntoBank 的內容', () => {
    bank.mergeIntoBank(makeQuestions(2), 5);
    expect(bank.getBankVersion()).toBe(5);
    expect(bank.getBankQuestions()).toHaveLength(2);
  });

  it('getBankQuestions 回傳的是題目陣列本身（可直接餵給挑題邏輯）', () => {
    const questions = makeQuestions(2);
    bank.saveQuizBank({ version: 1, questions });
    const out = bank.getBankQuestions();
    expect(Array.isArray(out)).toBe(true);
    expect(out[0]).toHaveProperty('id');
    expect(out[0]).toHaveProperty('options');
    expect(out[0]).toHaveProperty('correctIndex');
  });
});

/* ==========================================================================
 * 5. mergeIntoBank：去重、追加、版本
 * ========================================================================== */

describe('mergeIntoBank：以 id 去重', () => {
  /**
   * AI 生成題的 id 是**題目內容的雜湊**，所以同一題重複生成會拿到同一個 id。
   * 去重失效的話題庫會長出重複的題目，而且永遠不會被清掉。
   */
  it('同一題送兩次 → 只加一次，第二次回傳 0', () => {
    const q = makeQuestion('dup');
    expect(bank.mergeIntoBank([q])).toBe(1);
    expect(bank.mergeIntoBank([q])).toBe(0);
    expect(bank.getBankQuestions()).toHaveLength(1);
  });

  it('一次送進重複的 id → 只留一份，回傳值只算真正新增的', () => {
    const added = bank.mergeIntoBank([
      makeQuestion('a'),
      makeQuestion('a'),
      makeQuestion('b'),
      makeQuestion('a'),
    ]);
    expect(added).toBe(2);
    expect(bank.getBankQuestions().map((q) => q.id)).toEqual(['a', 'b']);
  });

  it('新的題目會追加在後面（既有順序不被擾動）', () => {
    bank.mergeIntoBank([makeQuestion('a'), makeQuestion('b')]);
    bank.mergeIntoBank([makeQuestion('c')]);
    expect(bank.getBankQuestions().map((q) => q.id)).toEqual(['a', 'b', 'c']);
  });

  it('混合同步：既有 + 重複 + 新增，只加真正新的', () => {
    bank.mergeIntoBank([makeQuestion('a'), makeQuestion('b')]);
    const added = bank.mergeIntoBank([
      makeQuestion('b'),
      makeQuestion('c'),
      makeQuestion('a'),
      makeQuestion('d'),
    ]);
    expect(added).toBe(2);
    expect(bank.getBankQuestions().map((q) => q.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('空陣列 → 回傳 0 且題庫完全不變', () => {
    bank.mergeIntoBank([makeQuestion('a')], 3);
    const before = bank.getBankQuestions();

    expect(bank.mergeIntoBank([])).toBe(0);
    expect(bank.getBankQuestions()).toEqual(before);
    expect(bank.getBankVersion()).toBe(3);
  });

  it('形狀不對的項目會被跳過（不是字串 id 的一律不收）', () => {
    const garbage = [
      null,
      undefined,
      'not-an-object',
      { id: 123 },
      { id: '' },
      makeQuestion('good'),
    ] as unknown as QuizQuestion[];

    // 空字串 id 是合法的字串 → 會被收下（只驗型別，不驗內容）
    const added = bank.mergeIntoBank(garbage);
    const ids = bank.getBankQuestions().map((q) => q.id);
    expect(ids).toContain('good');
    expect(ids).not.toContain(123);
    expect(ids).not.toContain(undefined);
    expect(added).toBe(ids.length);
  });
});

describe('mergeIntoBank：版本處理', () => {
  it('沒有帶版本時，版本維持原值', () => {
    bank.saveQuizBank({ version: 7, questions: [] });
    bank.mergeIntoBank([makeQuestion('a')]);
    expect(bank.getBankVersion()).toBe(7);
  });

  it('帶入較大的版本 → 版本前進', () => {
    bank.mergeIntoBank([makeQuestion('a')], 10);
    expect(bank.getBankVersion()).toBe(10);
  });

  it('帶入較小的版本 → 版本不倒退（Math.max）', () => {
    bank.saveQuizBank({ version: 10, questions: [] });
    bank.mergeIntoBank([makeQuestion('a')], 3);
    expect(bank.getBankVersion()).toBe(10);
  });

  it('空 incoming 但帶版本 → 只推進版本，題目不動', () => {
    bank.mergeIntoBank([makeQuestion('a')], 1);
    expect(bank.mergeIntoBank([], 8)).toBe(0);
    expect(bank.getBankVersion()).toBe(8);
    expect(bank.getBankQuestions()).toHaveLength(1);
  });

  it('空 incoming 帶較小版本 → 什麼都不做', () => {
    bank.mergeIntoBank([makeQuestion('a')], 8);
    expect(bank.mergeIntoBank([], 2)).toBe(0);
    expect(bank.getBankVersion()).toBe(8);
  });

  it('全部都已存在且沒帶版本 → 回傳 0，且不重寫儲存', () => {
    bank.mergeIntoBank([makeQuestion('a')], 5);
    const rawBefore = storage.raw.get(bank.QUIZ_BANK_KEY);

    expect(bank.mergeIntoBank([makeQuestion('a')])).toBe(0);

    // 沒有真正新增 → 沒有必要再寫一次 localStorage
    expect(storage.raw.get(bank.QUIZ_BANK_KEY)).toBe(rawBefore);
    expect(bank.getBankVersion()).toBe(5);
  });
});

/* ==========================================================================
 * 6. 500 題上限（模組私有常數，用行為驗證）
 * ========================================================================== */

describe('mergeIntoBank：題庫上限 500 題', () => {
  /**
   * 上限存在的理由（`quizBank.ts:40-51`）：localStorage 約 5 MB，
   * 且沒有任何機制會刪除舊題。撐爆之後**所有**寫入都會靜默失敗。
   *
   * `MAX_BANK_QUESTIONS` 是模組私有常數，所以這裡**不能用數字 500 以外的
   * 假設** —— 但 500 是檔案註解明寫的產品決策（「500 題對這個 App 的使用
   * 情境來說遠超過夠用」），而且 `server/quizBank.ts` 的分頁也對齊它。
   * 因此把它當成外部契約釘住；若日後調整上限，這支測試會提醒要一起改。
   */
  const CAP = 500;

  it('一次併入超過上限 → 題庫停在 500 題，回傳值等於實際收下的數量', () => {
    const added = bank.mergeIntoBank(makeQuestions(CAP + 20));
    expect(added).toBe(CAP);
    expect(bank.getBankQuestions()).toHaveLength(CAP);
  });

  it('已滿之後再併新題 → 回傳 0，題庫不成長', () => {
    bank.mergeIntoBank(makeQuestions(CAP));
    expect(bank.getBankQuestions()).toHaveLength(CAP);

    const added = bank.mergeIntoBank(makeQuestions(10, 'overflow'));
    expect(added).toBe(0);
    expect(bank.getBankQuestions()).toHaveLength(CAP);
    // 超出的那些真的沒進題庫
    expect(bank.getBankQuestions().some((q) => q.id.startsWith('overflow'))).toBe(false);
  });

  it('接近上限時只收「還裝得下」的那幾題（不是全有全無）', () => {
    bank.mergeIntoBank(makeQuestions(CAP - 2)); // 498 題
    expect(bank.getBankQuestions()).toHaveLength(CAP - 2);

    const added = bank.mergeIntoBank(makeQuestions(10, 'tail'));
    expect(added).toBe(2); // 只收得下 2 題
    expect(bank.getBankQuestions()).toHaveLength(CAP);
    expect(bank.getBankQuestions().filter((q) => q.id.startsWith('tail'))).toHaveLength(2);
  });

  it('上限的計算是「題庫總數」，重複的 id 不佔名額', () => {
    bank.mergeIntoBank(makeQuestions(CAP - 1)); // 499 題
    // 送 1 題重複 + 2 題新的 → 只能再收 1 題
    const added = bank.mergeIntoBank([makeQuestion('q0'), makeQuestion('new1'), makeQuestion('new2')]);
    expect(added).toBe(1);
    expect(bank.getBankQuestions()).toHaveLength(CAP);
  });

  it('上限成立時，寫進儲存的題庫也是 500 題（不是只有記憶體）', () => {
    bank.mergeIntoBank(makeQuestions(CAP + 5));
    const raw = storage.raw.get(bank.QUIZ_BANK_KEY);
    const parsed = JSON.parse(raw as string) as { questions: QuizQuestion[] };
    expect(parsed.questions).toHaveLength(CAP);
  });
});

/* ==========================================================================
 * 7. subscribeQuizBank
 * ========================================================================== */

describe('subscribeQuizBank：訂閱與取消訂閱', () => {
  it('mergeIntoBank 真的新增題目時會通知訂閱者', () => {
    const fn = vi.fn();
    bank.subscribeQuizBank(fn);

    bank.mergeIntoBank([makeQuestion('a')]);
    expect(fn).toHaveBeenCalledTimes(1);

    bank.mergeIntoBank([makeQuestion('b')]);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('沒有新增任何題目時不通知（避免無謂重繪）', () => {
    bank.mergeIntoBank([makeQuestion('a')]);
    const fn = vi.fn();
    bank.subscribeQuizBank(fn);

    // 重複的題目 → added 0
    expect(bank.mergeIntoBank([makeQuestion('a')])).toBe(0);
    // 空陣列 → added 0
    expect(bank.mergeIntoBank([])).toBe(0);

    expect(fn).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ 釘住一個**真實**的契約（與直覺不同）：
   *   `saveQuizBank()` **不會**呼叫 `emit()`，只有 `mergeIntoBank()`
   *   在 `added > 0` 時會。也就是「直接覆寫整個題庫」不會通知訂閱者。
   *
   *   目前 App 內沒有任何呼叫端直接呼叫 `saveQuizBank`
   *   （都走 `mergeIntoBank`／`syncQuizBank`），所以現在的程式是安全的；
   *   但這是容易被誤用的地方，所以用測試記錄下來。
   */
  it('saveQuizBank 不會通知訂閱者（只有 mergeIntoBank 會）', () => {
    const fn = vi.fn();
    bank.subscribeQuizBank(fn);

    bank.saveQuizBank({ version: 1, questions: makeQuestions(3) });
    expect(fn).not.toHaveBeenCalled();
  });

  it('取消訂閱之後不再收到通知', () => {
    const fn = vi.fn();
    const unsubscribe = bank.subscribeQuizBank(fn);

    bank.mergeIntoBank([makeQuestion('a')]);
    expect(fn).toHaveBeenCalledTimes(1);

    unsubscribe();
    bank.mergeIntoBank([makeQuestion('b')]);
    expect(fn).toHaveBeenCalledTimes(1); // 還是 1

    // 其他訂閱者不受影響
    const other = vi.fn();
    bank.subscribeQuizBank(other);
    bank.mergeIntoBank([makeQuestion('c')]);
    expect(other).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('重複訂閱同一個函式只算一次（Set 去重）', () => {
    const fn = vi.fn();
    bank.subscribeQuizBank(fn);
    bank.subscribeQuizBank(fn);

    bank.mergeIntoBank([makeQuestion('a')]);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('多個訂閱者都會收到通知', () => {
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    bank.subscribeQuizBank(a);
    bank.subscribeQuizBank(b);
    bank.subscribeQuizBank(c);

    bank.mergeIntoBank([makeQuestion('a')]);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
  });

  /**
   * ★★ `quizBank.ts:66-74` 的 `emit()` 有明確的 try/catch：
   *      for (const fn of subscribers) { try { fn(); } catch {} }
   *    理由是「單一訂閱者出錯不該影響其他人」。
   *    這條契約很重要但很容易在重構時被刪掉 ——
   *    刪掉之後，一個壞掉的元件會讓**所有**畫面停止重繪。
   */
  it('會拋錯的訂閱者不會阻止其他訂閱者被通知', () => {
    const bad = vi.fn(() => {
      throw new Error('這個訂閱者壞了');
    });
    const good = vi.fn();

    // 壞的排第一個（Set 保證插入順序）→ 先爆，再看後面有沒有收到
    bank.subscribeQuizBank(bad);
    bank.subscribeQuizBank(good);

    expect(() => bank.mergeIntoBank([makeQuestion('a')])).not.toThrow();

    expect(bad).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('拋錯的訂閱者不影響 mergeIntoBank 的回傳值與題庫內容', () => {
    bank.subscribeQuizBank(() => {
      throw new Error('boom');
    });

    const added = bank.mergeIntoBank([makeQuestion('a'), makeQuestion('b')]);
    expect(added).toBe(2);
    expect(bank.getBankQuestions()).toHaveLength(2);
  });

  it('取消訂閱回傳的是一個函式，重複呼叫不拋錯', () => {
    const unsubscribe = bank.subscribeQuizBank(vi.fn());
    expect(typeof unsubscribe).toBe('function');
    expect(() => {
      unsubscribe();
      unsubscribe();
    }).not.toThrow();
  });
});

/* ==========================================================================
 * 8. 寫入失敗（無痕模式／容量不足）
 * ========================================================================== */

describe('saveQuizBank：setItem 拋錯時靜默降級', () => {
  it('setItem 拋錯不會往外丟（App 不能因為存不進去而掛掉）', async () => {
    await freshModule({ throwOnSetItem: true });

    expect(() => bank.saveQuizBank({ version: 1, questions: makeQuestions(1) })).not.toThrow();
  });

  /**
   * ★ 讀 `quizBank.ts:97-104` 的實際順序：
   *      cache = bank;        ← 先更新記憶體
   *      try { localStorage.setItem(...) } catch {}
   *
   *   也就是「**這次可用**」（註解原文）。所以即使寫不進去，
   *   記憶體快取仍然反映新的題庫 —— 使用者在這次開啟期間看得到新題，
   *   下次啟動才會不見。
   *
   *   ⚠️ 這是一個**有意的取捨**（不是 bug）：先寫 localStorage 再更新 cache
   *      的話，寫入失敗時呼叫端會拿到「存好了」但讀不到的矛盾狀態。
   *      現行順序至少保證「同一個 session 內行為一致」。
   */
  it('寫入失敗時，記憶體快取仍然反映新的題庫', async () => {
    await freshModule({ throwOnSetItem: true });

    const questions = makeQuestions(2);
    bank.saveQuizBank({ version: 3, questions });

    // 記憶體這條路徑看得到
    expect(bank.getBankVersion()).toBe(3);
    expect(bank.getBankQuestions()).toEqual(questions);
  });

  it('寫入失敗時，底層儲存確實沒有被寫入（失敗是真的失敗）', async () => {
    await freshModule({ throwOnSetItem: true });

    bank.saveQuizBank({ version: 1, questions: makeQuestions(1) });
    expect(storage.raw.size).toBe(0);
  });

  it('寫入失敗後 mergeIntoBank 仍可運作（以記憶體為準）', async () => {
    await freshModule({ throwOnSetItem: true });

    const added = bank.mergeIntoBank([makeQuestion('a'), makeQuestion('b')], 2);
    expect(added).toBe(2);
    expect(bank.getBankQuestions()).toHaveLength(2);
    expect(bank.getBankVersion()).toBe(2);
  });

  it('setItem 拋錯時，訂閱者仍然收到通知（通知不依賴儲存成功）', async () => {
    await freshModule({ throwOnSetItem: true });
    const fn = vi.fn();
    bank.subscribeQuizBank(fn);

    bank.mergeIntoBank([makeQuestion('a')]);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

/* ==========================================================================
 * 9. 模組層快取的行為（測試隔離的根據）
 * ========================================================================== */

describe('模組層快取', () => {
  /**
   * 這支測試同時是「其他測試為什麼要 resetModules」的證明：
   * 同一個模組實例內，第二次 `loadQuizBank()` 不會再讀 storage
   * （`if (cache) return cache`）。所以外部改寫 storage 不會被看見。
   */
  it('同一個模組實例內，載入過的題庫會被快取（不再讀 storage）', () => {
    bank.saveQuizBank({ version: 1, questions: makeQuestions(1) });
    expect(bank.getBankQuestions()).toHaveLength(1);

    // 繞過模組直接改底層儲存
    storage.raw.set(bank.QUIZ_BANK_KEY, JSON.stringify({ version: 99, questions: [] }));

    // 還是看到快取的舊值 —— 證明真的有快取
    expect(bank.getBankVersion()).toBe(1);
    expect(bank.getBankQuestions()).toHaveLength(1);
  });

  it('重設模組之後，會重新從 storage 讀取（測試隔離的根據）', async () => {
    bank.saveQuizBank({ version: 5, questions: makeQuestions(2) });

    // 重設模組，但**保留**同一份 storage
    vi.resetModules();
    const reloaded = await import('../data/quizBank');

    expect(reloaded.getBankVersion()).toBe(5);
    expect(reloaded.getBankQuestions()).toHaveLength(2);
  });
});
