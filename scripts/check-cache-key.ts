/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 分析快取鍵回歸測試（Analysis cache key check）
 * ============================================================================
 *
 * 【為什麼一定要有這支】
 *   2026-09-29 實測抓到一個**會害人**的 bug：
 *   新流程（前端 OCR）下照片沒上傳，`imageBase64` 是空字串，
 *   而快取鍵卻是拿它算的 —— 於是「同一身分 ＋ 同一慢性病 ＋ 同一模式 ＋ 同一語言」
 *   的**所有商品共用一個快取鍵**。
 *
 *   實際後果：先掃燕麥片（鈉 2mg）→ 再掃泡麵（鈉 2350mg，應該紅燈）
 *   → 第二次回傳「✅ 非常適合長者食用」＋ `cached: true`。
 *
 *   這種 bug **不會報錯**，只會安靜地回錯商品的結論。
 *   靠人工掃兩包不同商品才可能發現 —— 所以用測試釘住。
 *
 * 用法：npx tsx scripts/check-cache-key.ts
 */

import { analysisCacheContent, makeCacheKey } from '../server/core';
import { vitalsCacheFingerprint } from '../server/numericInput';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name} ${extra}`);
  }
}

/** 模擬 handler 組快取鍵的方式（與 handlers.ts 保持一致） */
function keyFor(opts: {
  isTextMode: boolean;
  ocrText?: string;
  imageBase64?: string;
  conditions: string[];
  profileId: string;
  mode: 'cloud' | 'local';
  lang: 'en' | 'zh';
  vitals?: Record<string, unknown>;
}) {
  return makeCacheKey(
    analysisCacheContent({
      isTextMode: opts.isTextMode,
      ocrText: opts.ocrText,
      imageBase64: opts.imageBase64,
    }),
    [
      ...opts.conditions,
      `profile:${opts.profileId}`,
      `mode:${opts.mode}`,
      `lang:${opts.lang}`,
      // ★ 2026-12-01（AC-2 / BF-6）：身體量測也必須進鍵，見下方第 5 段。
      `vitals:${vitalsCacheFingerprint(opts.vitals)}`,
    ]
  );
}

const OATS = '營養標示 每一份量 40公克 熱量 152大卡 蛋白質 5公克 糖 1公克 鈉 2毫克 膳食纖維 4公克';
const NOODLES = '營養標示 每一份量 100公克 熱量 480大卡 蛋白質 9公克 糖 8公克 鈉 2350毫克';

const BASE = {
  isTextMode: true,
  conditions: ['高血壓'],
  profileId: 'senior',
  mode: 'cloud' as const,
  lang: 'zh' as const,
};

console.log('── 1. analysisCacheContent ──');
check(
  '文字模式用 ocrText',
  analysisCacheContent({ isTextMode: true, ocrText: 'ABC', imageBase64: '' }) === 'text:ABC'
);
check(
  '圖片模式用 base64',
  analysisCacheContent({ isTextMode: false, imageBase64: 'ZZZ', ocrText: '' }) === 'img:ZZZ'
);
check(
  '文字模式下不同文字 → 不同內容',
  analysisCacheContent({ isTextMode: true, ocrText: OATS }) !==
    analysisCacheContent({ isTextMode: true, ocrText: NOODLES })
);
check(
  '★ 文字模式不會因為沒有圖片就全部相同（原本的 bug）',
  analysisCacheContent({ isTextMode: true, ocrText: OATS, imageBase64: '' }) !==
    analysisCacheContent({ isTextMode: true, ocrText: NOODLES, imageBase64: '' })
);

console.log('── 2. 不同商品必須產生不同快取鍵（核心回歸）──');
const kOats = keyFor({ ...BASE, ocrText: OATS });
const kNoodles = keyFor({ ...BASE, ocrText: NOODLES });
check('★ 燕麥片與泡麵的快取鍵不同', kOats !== kNoodles);

console.log('── 3. 相同輸入必須命中同一鍵（快取要有效）──');
check('同一文字 → 同鍵', keyFor({ ...BASE, ocrText: OATS }) === kOats);
check(
  '慢性病順序不影響鍵',
  keyFor({ ...BASE, ocrText: OATS, conditions: ['糖尿病', '高血壓'] }) ===
    keyFor({ ...BASE, ocrText: OATS, conditions: ['高血壓', '糖尿病'] })
);

console.log('── 4. 該分開的維度必須分開 ──');
check('不同身分 → 不同鍵', keyFor({ ...BASE, ocrText: OATS, profileId: 'fitness' }) !== kOats);
check('不同語言 → 不同鍵', keyFor({ ...BASE, ocrText: OATS, lang: 'en' }) !== kOats);
check('不同模式 → 不同鍵', keyFor({ ...BASE, ocrText: OATS, mode: 'local' }) !== kOats);
check(
  '不同慢性病 → 不同鍵',
  keyFor({ ...BASE, ocrText: OATS, conditions: ['糖尿病'] }) !== kOats
);
// ★ 2026-10-02：性別與稱謂機制已全部移除，所以「性別不進快取鍵」這條斷言
//   不再需要 —— 已經沒有性別可以進來了。
//   （歷史上這裡曾有一條註解提醒「若把稱謂寫進快取內容，就必須把 gender 加進鍵」，
//     那是一個真實的風險；現在這個風險在結構上消失了。）

console.log('── 5. ★ 身體量測必須進快取鍵（AC-2 / BF-6）──');
/**
 * 【這一整段在防什麼】
 *   修好之前，快取鍵只有 ocrText + conditions + profile + mode + lang。
 *   於同一個人用**不同血壓**掃同一包餅乾時：
 *     - 第一次（血壓 118）→ 雲端算出「這包還算可以」
 *     - 第二次（血壓 158）→ 直接命中第一次的快取，回傳同一句話
 *   而且回應帶 `cached: true`，看起來一切正常 —— 這是**安靜的錯誤**，
 *   不會有人回報，只會有人照著吃。
 *
 * 【為什麼要同時驗「不同」與「相同」】
 *   只驗「不同血壓 → 不同鍵」，很容易用「每次呼叫都塞一個亂數」通過；
 *   那會讓快取永遠不命中，等於把快取關掉。所以兩邊都要釘住。
 */
const kVitalsNormal = keyFor({ ...BASE, ocrText: OATS, vitals: { systolicBp: 118, diastolicBp: 76, bloodSugar: 5.2 } });
const kVitalsHigh = keyFor({ ...BASE, ocrText: OATS, vitals: { systolicBp: 158, diastolicBp: 96, bloodSugar: 8.4 } });
check('★ 血壓不同 → 不同鍵（同一包餅乾、不同身體狀況）', kVitalsNormal !== kVitalsHigh);
check('沒有 vitals → 固定是 none', vitalsCacheFingerprint(undefined) === 'none');
check(
  '有 vitals 與沒 vitals 必須不同鍵',
  keyFor({ ...BASE, ocrText: OATS, vitals: { systolicBp: 158 } }) !==
    keyFor({ ...BASE, ocrText: OATS })
);
check(
  '同樣的 vitals → 同一個鍵（"158" 與 158 等價，否則快取會失效一半）',
  keyFor({ ...BASE, ocrText: OATS, vitals: { systolicBp: 158, bloodSugar: 8.4 } }) ===
    keyFor({ ...BASE, ocrText: OATS, vitals: { systolicBp: '158', bloodSugar: 8.4 } })
);
check(
  '血糖單位不同 → 不同鍵（提示詞文字不同）',
  keyFor({ ...BASE, ocrText: OATS, vitals: { bloodSugar: 8.4, bloodSugarUnit: 'mg/dL' } }) !==
    keyFor({ ...BASE, ocrText: OATS, vitals: { bloodSugar: 8.4, bloodSugarUnit: 'mmol/L' } })
);

console.log(`\n結果：${pass} 通過 / ${fail} 失敗`);
process.exit(fail > 0 ? 1 : 0);
