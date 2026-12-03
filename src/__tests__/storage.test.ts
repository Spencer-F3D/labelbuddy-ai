/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 儲存層抽象 —— 微信小程序移植的前置條件測試
 * ============================================================================
 * 【這支測試在守什麼】
 *   `src/data/learningProgress.ts` 與 `src/data/quizBank.ts` 被文件宣告成
 *   「純資料模組，前端與後端共用」，但原本它們直接呼叫 `localStorage` ——
 *   微信小程序**沒有** `localStorage`（要改用 `wx.getStorageSync`），
 *   Node 後端也沒有。那兩個模組一離開瀏覽器就整支拋錯。
 *
 *   修法是把儲存存取抽到 `src/data/storage.ts`，並允許替換 backend。
 *   這支測試釘住三個契約：
 *     ① 換成 wx 風格的 adapter 之後，兩個模組**真的**走新的 backend；
 *     ② 沒有 localStorage 的環境（純 Node）不會炸，而是降級成記憶體儲存；
 *     ③ 預設（瀏覽器）行為與原本完全一致。
 *
 * 【為什麼「真的走新的 backend」要單獨驗】
 *   只測「函式回傳正確值」是不夠的 —— 就算某支函式偷偷又寫回
 *   `localStorage`，在把 `localStorage` stub 成正常物件的測試裡
 *   照樣會綠。所以這裡**故意不提供 localStorage**，
 *   再確認資料仍然存得進去、讀得出來。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Adapter = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys?(): string[];
};

/** 造一個 wx 風格的最小 backend（就是 `wx.getStorageSync` 的行為）。 */
function createWxLikeAdapter() {
  const store = new Map<string, string>();
  const calls = { get: 0, set: 0, remove: 0 };
  const adapter: Adapter = {
    getItem(key) {
      calls.get++;
      // ⚠️ wx.getStorageSync 對不存在的鍵回空字串，不是 null
      const v = store.get(key);
      return v === undefined ? null : v;
    },
    setItem(key, value) {
      calls.set++;
      store.set(key, value);
    },
    removeItem(key) {
      calls.remove++;
      store.delete(key);
    },
    keys() {
      return Array.from(store.keys());
    },
  };
  return { adapter, store, calls };
}

describe('storage：adapter 可替換，模組不再硬綁 localStorage', () => {
  beforeEach(() => {
    // 關鍵：把 localStorage 完全拿掉，模擬微信／Node 環境。
    // 若任何模組還偷偷直接呼叫 localStorage，這裡就會 ReferenceError。
    vi.stubGlobal('localStorage', undefined);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('沒有 localStorage 時不會拋錯（降級為記憶體儲存）', async () => {
    const storage = await import('../data/storage');
    storage.configureStorage(null);

    expect(() => storage.setItem('k', 'v')).not.toThrow();
    expect(storage.getItem('k')).toBe('v');
    storage.removeItem('k');
    expect(storage.getItem('k')).toBeNull();
  });

  it('換成 wx 風格 adapter 後，寫入與讀取都走它（不是 localStorage）', async () => {
    const storage = await import('../data/storage');
    const { adapter, store, calls } = createWxLikeAdapter();
    storage.configureStorage(adapter);

    storage.setItem('labelbuddy_probe', 'hello');
    expect(store.get('labelbuddy_probe')).toBe('hello');
    expect(calls.set).toBe(1);

    const back = storage.getItem('labelbuddy_probe');
    expect(back).toBe('hello');
    expect(calls.get).toBe(1);

    storage.removeItem('labelbuddy_probe');
    expect(store.has('labelbuddy_probe')).toBe(false);
  });

  it('★ learningProgress：沒有 localStorage 也能存讀（移植關鍵）', async () => {
    const storage = await import('../data/storage');
    const { store } = createWxLikeAdapter();
    const { adapter } = (() => {
      const made = createWxLikeAdapter();
      // 重用同一個 store，讓兩個 adapter 指向同一份資料
      return {
        adapter: {
          getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
          setItem: (k: string, v: string) => void store.set(k, v),
          removeItem: (k: string) => void store.delete(k),
          keys: () => Array.from(store.keys()),
        } as Adapter,
      };
    })();
    void storage;
    const lp = await import('../data/learningProgress');
    storage.configureStorage(adapter);

    const progress = {
      readCardIds: ['card-1'],
      attempts: [{ questionId: 'q-1', correct: true, at: 123 }],
      lastVisitedAt: 456,
    };
    expect(() => lp.saveProgress(progress as never)).not.toThrow();

    const raw = store.get(lp.LEARNING_PROGRESS_KEY);
    expect(typeof raw).toBe('string');
    expect(JSON.parse(raw as string).readCardIds).toEqual(['card-1']);

    const loaded = lp.loadProgress();
    expect(loaded.readCardIds).toEqual(['card-1']);
    expect(loaded.attempts).toHaveLength(1);
    expect(loaded.lastVisitedAt).toBe(456);
  });

  it('★ quizBank：沒有 localStorage 也能存讀（移植關鍵）', async () => {
    const storage = await import('../data/storage');
    const store = new Map<string, string>();
    storage.configureStorage({
      getItem: (k) => (store.has(k) ? (store.get(k) as string) : null),
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
      keys: () => Array.from(store.keys()),
    });

    const bank = await import('../data/quizBank');
    const question = {
      id: 'q-x',
      nutrient: '鈉',
      prompt: 'Q?',
      options: ['a', 'b', 'c', 'd'],
      correctIndex: 0,
      explanation: 'because',
      createdAt: 1,
    };
    bank.saveQuizBank({ version: 1, questions: [question] } as never);

    const raw = store.get('labelbuddy_quiz_bank_v1');
    expect(typeof raw).toBe('string');
    expect(JSON.parse(raw as string).version).toBe(1);
    expect(bank.getBankQuestions()).toHaveLength(1);
    expect(bank.getBankVersion()).toBe(1);
  });
});

describe('storage：預設在瀏覽器環境行為不變', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('有 localStorage 時直接用 localStorage', async () => {
    const backing = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() {
        return backing.size;
      },
      getItem: (k: string) => (backing.has(k) ? (backing.get(k) as string) : null),
      setItem: (k: string, v: string) => void backing.set(k, String(v)),
      removeItem: (k: string) => void backing.delete(k),
      key: (i: number) => Array.from(backing.keys())[i] ?? null,
    });
    vi.resetModules();

    const storage = await import('../data/storage');
    storage.configureStorage(null); // 還原成預設 web backend

    storage.setItem('a', '1');
    expect(backing.get('a')).toBe('1');
    expect(storage.getItem('a')).toBe('1');
    storage.removeItem('a');
    expect(backing.has('a')).toBe(false);
    expect(storage.getItem('missing')).toBeNull();
  });

  it('localStorage 一存取就拋錯時（隱私模式）仍不讓呼叫端掛掉', async () => {
    vi.stubGlobal('localStorage', {
      get length(): number {
        throw new Error('blocked');
      },
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
      removeItem() {
        throw new Error('blocked');
      },
      key() {
        throw new Error('blocked');
      },
    });
    vi.resetModules();

    const storage = await import('../data/storage');
    storage.configureStorage(null);

    expect(() => storage.setItem('b', '2')).not.toThrow();
    expect(storage.getItem('b')).toBe('2'); // 退回記憶體後端
    expect(() => storage.storageKeys()).not.toThrow();
  });
});
