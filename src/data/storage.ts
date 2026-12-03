/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 儲存層抽象（2026-12-03，微信小程序移植前置）
 * ============================================================================
 * 【為什麼需要這個檔案】
 *   `src/data/` 底下的模組被宣告成「純資料模組、前端與後端共用」，
 *   但 `learningProgress.ts` 與 `quizBank.ts` 直接呼叫 `localStorage` ——
 *   在微信小程序裡 **沒有 `localStorage`**（要改用 `wx.getStorageSync`
 *   / `wx.setStorageSync`），在 Node 後端也沒有。
 *
 *   結果是：那兩個模組一旦離開瀏覽器就整支拋錯，
 *   而它們正是 AC-8 指定要「微信可復用」的模組。
 *
 * 【做法：只抽掉儲存存取，不動任何業務邏輯】
 *   這裡提供一組 `getItem / setItem / removeItem`，
 *   背後由一個可替換的 adapter 實作。預設 adapter 的行為與直接呼叫
 *   `localStorage` **完全一致**，所以網頁版行為不變。
 *   搬到小程序時只要在最外層呼叫一次 `configureStorage()`，
 *   換成 `wx` 版本即可，其餘程式碼不用改。
 *
 * 【為什麼在呼叫當下才解析 localStorage，而不是在模組載入時抓】
 *   測試會用 `vi.stubGlobal('localStorage', …)` 換掉它，
 *   而且 `vi.resetModules()` 之後可能重載本模組。
 *   若在模組頂層就把 `localStorage` 存成常數，會抓到替換前的舊物件
 *   （或直接抓到 undefined），測試就會時好時壞。
 *   → 一律在每次呼叫時才看 `globalThis.localStorage`。
 *
 * 【刻意不做的事】
 *   不提供非同步 API、不做命名空間前綴、不做 JSON 序列化。
 *   那些留給呼叫端 —— 這一層只負責「把一段字串存進去、拿出來」，
 *   職責越小越不容易在移植時出錯。
 */

/** 儲存後端必須提供的三個方法。故意與 Web Storage API 同名同語意。 */
export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** 選填：`ClearAllDataSection` 會列舉全部鍵，但並非所有平台都支援。 */
  keys?(): string[];
}

/**
 * 記憶體後端：沒有 localStorage 的環境（Node、小程序在設定 adapter 之前）用。
 *
 * ⚠️ 這是**降級**行為，不是持久化 —— 重啟就沒了。
 *    它的用途是「讓功能不炸」而不是「讓資料留著」，
 *    與原本 `localStorage` 在無痕模式下拋錯時靜默失敗的處理一致。
 */
export function createMemoryAdapter(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => Array.from(map.keys()),
  };
}

/**
 * 瀏覽器後端：包住 `globalThis.localStorage`。
 *
 * 每次呼叫都重新取得 `localStorage`，理由見檔頭說明。
 * 取不到（或隱私模式下一存取就拋錯）時退回記憶體後端。
 */
function createWebAdapter(): StorageAdapter {
  const fallback = createMemoryAdapter();
  const get = (): Storage | null => {
    try {
      return typeof globalThis !== 'undefined' && globalThis.localStorage
        ? globalThis.localStorage
        : null;
    } catch {
      // 某些瀏覽器在封鎖第三方儲存時，光是「存取這個屬性」就會拋錯
      return null;
    }
  };
  return {
    getItem: (key) => {
      try {
        const ls = get();
        return ls ? ls.getItem(key) : fallback.getItem(key);
      } catch {
        return fallback.getItem(key);
      }
    },
    setItem: (key, value) => {
      try {
        const ls = get();
        if (ls) ls.setItem(key, value);
        else fallback.setItem(key, value);
      } catch {
        // 容量不足／無痕模式：與原本的靜默失敗一致，不讓呼叫端掛掉
        fallback.setItem(key, value);
      }
    },
    removeItem: (key) => {
      try {
        const ls = get();
        if (ls) ls.removeItem(key);
        else fallback.removeItem(key);
      } catch {
        fallback.removeItem(key);
      }
    },
    keys: () => {
      try {
        const ls = get();
        if (!ls) return fallback.keys?.() ?? [];
        const out: string[] = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (k !== null) out.push(k);
        }
        return out;
      } catch {
        return fallback.keys?.() ?? [];
      }
    },
  };
}

let adapter: StorageAdapter = createWebAdapter();

/**
 * 換掉儲存後端。搬到微信小程序時在啟動處呼叫一次：
 *
 * ```ts
 * configureStorage({
 *   getItem: (k) => {
 *     const v = wx.getStorageSync(k);
 *     return v === '' || v === undefined || v === null ? null : String(v);
 *   },
 *   setItem: (k, v) => wx.setStorageSync(k, v),
 *   removeItem: (k) => wx.removeStorageSync(k),
 *   keys: () => wx.getStorageInfoSync().keys,
 * });
 * ```
 *
 * ⚠️ 傳 `null` 會還原成預設的瀏覽器後端（測試用）。
 */
export function configureStorage(next: StorageAdapter | null): void {
  adapter = next ?? createWebAdapter();
}

/** 目前的後端（測試用；正式程式碼不該依賴它）。 */
export function getStorageAdapter(): StorageAdapter {
  return adapter;
}

export function getItem(key: string): string | null {
  try {
    return adapter.getItem(key);
  } catch {
    return null;
  }
}

export function setItem(key: string, value: string): void {
  try {
    adapter.setItem(key, value);
  } catch {
    /* 靜默失敗：與既有行為一致 */
  }
}

export function removeItem(key: string): void {
  try {
    adapter.removeItem(key);
  } catch {
    /* 靜默失敗 */
  }
}

/** 列出所有鍵（僅在後端支援時有值，否則回空陣列）。 */
export function storageKeys(): string[] {
  try {
    return adapter.keys ? adapter.keys() : [];
  } catch {
    return [];
  }
}
