/**
 * ============================================================================
 * 每日硬上限（AC-5）：這一層之前**完全不存在**
 * ============================================================================
 *
 * 【為什麼這些測試值得寫】
 *   在 2026-12-02 之前，整個專案**沒有任何一層在硬性守每日 AI 額度**。
 *   `DAILY_QUOTA` 是輪替權重（排序分母），`usedToday` 是 module 狀態
 *   （isolate 重建就歸零），per-IP 限流只擋「同一個人猛按」。
 *   於是「一萬個人各按一下」完全沒有任何防護 —— 每個 IP 都合規，
 *   加起來把免費額度燒光。
 *
 *   這種「不存在的機制」最難用閱讀發現（沒有程式碼可以看）。
 *   所以測試的重點不是「函式回傳對不對」，而是把它**該有的性質**釘住：
 *   跨日歸零、滿了就擋、後端壞掉不會讓服務掛掉。
 */
import { describe, expect, it } from 'vitest';
import {
  consumeDailyQuota,
  createFileBackend,
  createKvBackend,
  createMemoryBackend,
  dailyCapFromEnv,
  dailyQuotaResult,
  utcDayKey,
  type FileIo,
  type QuotaBackend,
} from '../dailyQuota';

/** 測試用的可控後端：可以指定「讀到多少」，並記錄寫入。 */
function fakeBackend(initial = 0): QuotaBackend & { writes: number[]; day: string } {
  const state = {
    name: 'fake',
    day: '',
    used: initial,
    writes: [] as number[],
    async read(d: string) {
      return d === state.day ? state.used : 0;
    },
    async write(d: string, u: number) {
      state.day = d;
      state.used = u;
      state.writes.push(u);
    },
  };
  return state;
}

describe('utcDayKey：日界線必須兩邊一致', () => {
  it('用 UTC 而不是本地時間', () => {
    // 2026-12-01T16:30:00Z ＝ 台北時間 12-02 00:30。
    // 若用本地時間，這一刻在台北是「12-02」、在 Cloudflare（UTC）是「12-01」——
    // 同一秒的請求會被算進不同的一天，額度就變成看機器。
    expect(utcDayKey(Date.UTC(2026, 11, 1, 16, 30))).toBe('2026-12-01');
  });

  it('跨 UTC 午夜會換日', () => {
    const before = utcDayKey(Date.UTC(2026, 11, 1, 23, 59, 59));
    const after = utcDayKey(Date.UTC(2026, 11, 2, 0, 0, 0));
    expect(before).toBe('2026-12-01');
    expect(after).toBe('2026-12-02');
    expect(before).not.toBe(after);
  });
});

describe('consumeDailyQuota：檢查與計數必須是同一次呼叫', () => {
  it('放行時就 +1', async () => {
    const backend = fakeBackend(0);
    const first = await consumeDailyQuota(backend, 3, '2026-12-02');
    expect(first.allowed).toBe(true);
    expect(first.used).toBe(1);

    const second = await consumeDailyQuota(backend, 3, '2026-12-02');
    expect(second.used).toBe(2);
  });

  it('滿了就擋，而且不再往上加', async () => {
    const backend = fakeBackend(0);
    for (let i = 0; i < 3; i++) {
      expect((await consumeDailyQuota(backend, 3, '2026-12-02')).allowed).toBe(true);
    }
    // 第 4 次：擋下
    const blocked = await consumeDailyQuota(backend, 3, '2026-12-02');
    expect(blocked.allowed).toBe(false);
    expect(blocked.used).toBe(3);
    // ★ 被擋下的請求**不該**繼續把計數往上推 —— 否則「被擋」與「已用」
    //   會混淆，而且計數會無限長大（換日後也很難看出真實用量）。
    expect(backend.writes).toEqual([1, 2, 3]);
  });

  it('跨日自動歸零（不需要誰去呼叫 reset）', async () => {
    const backend = fakeBackend(0);
    for (let i = 0; i < 3; i++) await consumeDailyQuota(backend, 3, '2026-12-02');
    expect((await consumeDailyQuota(backend, 3, '2026-12-02')).allowed).toBe(false);

    // 隔天：後端讀到的是新的一天，自然從 0 開始
    const nextDay = await consumeDailyQuota(backend, 3, '2026-12-03');
    expect(nextDay.allowed).toBe(true);
    expect(nextDay.used).toBe(1);
  });

  it('limit <= 0 ＝ 關閉上限（測試與本機腳本用）', async () => {
    const backend = fakeBackend(0);
    const r = await consumeDailyQuota(backend, 0, '2026-12-02');
    expect(r.allowed).toBe(true);
    // 關閉時不寫入 —— 否則跑完一輪測試就在正式資料裡留下垃圾計數
    expect(backend.writes).toEqual([]);
  });

  it('決策物件帶著後端名稱，讓 /api/ai-status 能說出實際用的是哪一種', async () => {
    const memory = createMemoryBackend();
    const r = await consumeDailyQuota(memory, 5, '2026-12-02');
    expect(r.backend).toBe('memory');
  });
});

describe('createMemoryBackend：降級用，但行為要可預期', () => {
  it('記得住同一天的計數', async () => {
    const b = createMemoryBackend();
    await b.write('2026-12-02', 7);
    expect(await b.read('2026-12-02')).toBe(7);
  });

  it('換一天就讀不到（回 0）', async () => {
    const b = createMemoryBackend();
    await b.write('2026-12-02', 7);
    expect(await b.read('2026-12-03')).toBe(0);
  });
});

describe('createKvBackend：Worker 上唯一的持久選項', () => {
  it('讀得到寫進去的值', async () => {
    const store = new Map<string, string>();
    const b = createKvBackend({
      async get(k) {
        return store.get(k) ?? null;
      },
      async put(k, v) {
        store.set(k, v);
      },
    });

    await b.write('2026-12-02', 42);
    expect(await b.read('2026-12-02')).toBe(42);
    // key 帶日期 —— 換日後自然讀不到舊值，不需要清理邏輯
    expect(store.has('quota:ai:2026-12-02')).toBe(true);
  });

  it('key 不存在時回 0，不是 NaN', async () => {
    const b = createKvBackend({
      async get() {
        return null;
      },
      async put() {},
    });
    expect(await b.read('2026-12-02')).toBe(0);
  });

  it('KV 裡存了垃圾字串時回 0（不要把 NaN 傳進比較）', async () => {
    const b = createKvBackend({
      async get() {
        return 'not-a-number';
      },
      async put() {},
    });
    expect(await b.read('2026-12-02')).toBe(0);
  });
});

describe('createFileBackend：本機 Node 用', () => {
  function ioWith(initial: string | null): FileIo & { written: string[] } {
    let content = initial;
    return {
      written: [],
      readFile() {
        return content;
      },
      writeFile(_p: string, c: string) {
        content = c;
        this.written.push(c);
      },
    };
  }

  it('讀得回前一天寫的計數', async () => {
    const io = ioWith(JSON.stringify({ day: '2026-12-02', used: 12 }));
    const b = createFileBackend('/tmp/quota.json', io);
    expect(await b.read('2026-12-02')).toBe(12);
  });

  it('檔案裡的日期不是今天 → 回 0', async () => {
    const io = ioWith(JSON.stringify({ day: '2026-12-01', used: 12 }));
    const b = createFileBackend('/tmp/quota.json', io);
    expect(await b.read('2026-12-02')).toBe(0);
  });

  it('檔案不存在 → 回 0（第一次啟動的正常情況）', async () => {
    const io = ioWith(null);
    const b = createFileBackend('/tmp/quota.json', io);
    expect(await b.read('2026-12-02')).toBe(0);
  });

  it('★ 檔案格式壞掉 → 回 0 且不拋 —— 護欄失效不該讓整個服務掛掉', async () => {
    const io = ioWith('{ 這不是 JSON');
    const b = createFileBackend('/tmp/quota.json', io);
    expect(await b.read('2026-12-02')).toBe(0);
  });

  it('★ 寫入失敗 → 不拋（同上）', async () => {
    const io: FileIo = {
      readFile: () => null,
      writeFile() {
        throw new Error('disk full');
      },
    };
    const b = createFileBackend('/tmp/quota.json', io);
    await expect(b.write('2026-12-02', 1)).resolves.toBeUndefined();
  });
});

describe('dailyCapFromEnv：0 不能在生產被靜默接受', () => {
  const originalEnv = process.env.NODE_ENV;

  function withEnv(nodeEnv: string | undefined, run: () => void) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.env as any).NODE_ENV = nodeEnv;
    try {
      run();
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (process.env as any).NODE_ENV = originalEnv;
    }
  }

  it('沒設 → 用預設值', () => {
    expect(dailyCapFromEnv({})).toBe(300);
  });

  it('設了有效數字 → 採用', () => {
    expect(dailyCapFromEnv({ AI_DAILY_HARD_CAP: '50' })).toBe(50);
  });

  it('★ 生產環境設 0 → 忽略並走預設（不能靜默關閉整個護欄）', () => {
    withEnv('production', () => {
      expect(dailyCapFromEnv({ AI_DAILY_HARD_CAP: '0' })).toBe(300);
    });
  });

  it('測試環境設 0 → 允許（讓測試與腳本可以關掉）', () => {
    withEnv('test', () => {
      expect(dailyCapFromEnv({ AI_DAILY_HARD_CAP: '0' })).toBe(0);
    });
  });

  it('不是數字 → 走預設', () => {
    expect(dailyCapFromEnv({ AI_DAILY_HARD_CAP: 'abc' })).toBe(300);
  });

  it('負數 → 走預設', () => {
    expect(dailyCapFromEnv({ AI_DAILY_HARD_CAP: '-5' })).toBe(300);
  });
});

describe('dailyQuotaResult：429 的形狀要與 rateLimit 一致', () => {
  it('回 429 與 DAILY_QUOTA_EXCEEDED', () => {
    const r = dailyQuotaResult({ allowed: false, used: 300, limit: 300, day: '2026-12-02', backend: 'kv' });
    expect(r.status).toBe(429);
    expect(r.json.error).toBe('DAILY_QUOTA_EXCEEDED');
  });

  it('訊息要說得出「明天再試」而不是「稍後再試」', () => {
    const r = dailyQuotaResult({ allowed: false, used: 300, limit: 300, day: '2026-12-02', backend: 'kv' });
    // 「請稍後再試」會讓人一直重試，而重試只會讓已經滿的計數更滿。
    expect(r.json.message).toContain('明天');
    expect(r.json.message).not.toContain('稍後再試一次');
  });
});
