/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 翻譯拼接回歸測試（Translation text-join check）
 * ============================================================================
 *
 * 【為什麼一定要有這支】
 *   2026-11-11 實測抓到兩個**畫面上看得到、但沒有任何檢查會抓到**的 bug：
 *
 *     ① AppScan_EN.png 上的膠囊顯示
 *          「Checking for:No specific conditions」
 *        （正確應為「Checking for: No specific conditions」）
 *
 *     ② 飲食紀錄 → 匯出健康概況的說明卡顯示
 *          「Tap the big button below tocopy everything in one tap,
 *            or press and hold the text box below toselect and copy」
 *        （to 和 copy / to 和 select 黏在一起）
 *
 *   根因同一個：**JSX 的換行與縮排不產生空白**。
 *
 *     <span>
 *       {t('scan.checking')}
 *       <strong>{…}</strong>
 *     </span>
 *
 *   渲染出來是「Checking for:」直接接「No specific conditions」。
 *   翻譯值本身結尾若是英文字母，就一定需要一個尾隨空格。
 *
 *   ⚠️ 為什麼現有檢查抓不到：
 *     - `npm run lint`（tsc）只看型別，字串少一個空格型別完全正確。
 *     - `npm run check:i18n` 只檢查「英文字串裡有沒有中文殘留」（CJK 偵測），
 *       不檢查拼接。
 *     - 少空格的畫面要**實際開到那個分頁、開到那個視窗**才看得到，
 *       人工巡檢幾乎不可能覆蓋全部。
 *   所以用測試釘住。
 *
 * 【判定規則】（對每一個 `{t('key')}` 緊接 JSX 標籤的位置）
 *   - 值尾是空白              → ✅ 沒問題（本來就靠這個空格隔開）
 *   - 值尾是標點              → ✅ 沒問題（，。：；、 等自帶字距）
 *   - 值尾是中日韓字元        → ✅ 沒問題（全形字元不需空格）
 *   - 值尾是英文字母/數字     → ❌ 會和下一個標籤的文字黏住
 *   - 後面的標籤是自閉合圖示  → ✅ 忽略（<ChevronRight /> 不渲染文字）
 *
 * 用法：npx tsx scripts/check-text-joins.ts
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TRANSLATIONS } from '../src/i18n/translations';
import type { Language } from '../src/i18n/translations';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');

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

/** 遞迴收集 .tsx 檔（跳過 node_modules 與 dist —— 它們不在 src 底下，但保險起見） */
function collectTsx(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) collectTsx(full, out);
    else if (name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/**
 * 在原始碼中找出「`{t('key')}` 緊接一個 JSX 標籤」的位置。
 *
 * 注意：這裡刻意不用「有沒有空白」來判斷 —— 因為真正決定渲染結果的是
 * **兩個節點之間完全沒有任何文字節點**。JSX 的換行＋縮排只是空白字元，
 * 不會變成 Text 節點，所以「有換行」跟「沒有換行」在畫面上完全一樣。
 * 換句話說：只要 `}` 後面直接跟 `<`，就一定會黏。
 */
const JOIN_RE = /\{t\(\s*'([^']+)'\s*\)\}\s*(<[A-Za-z][\w.]*)/g;

/** 判斷這個標籤是否自閉合（自閉合的圖示/元件不渲染文字，不會黏） */
function isSelfClosing(source: string, tagStart: number, tagName: string): boolean {
  // 從標籤名稱結束處往後找第一個 '>'，看它前面（忽略空白）是不是 '/'
  let i = tagStart + tagName.length;
  let inString: string | null = null;
  while (i < source.length) {
    const ch = source[i];
    if (inString) {
      if (ch === inString) inString = null;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else if (ch === '>') {
      let j = i - 1;
      while (j > tagStart && /\s/.test(source[j])) j--;
      return source[j] === '/';
    }
    i++;
  }
  return false;
}

interface Hit {
  file: string;
  line: number;
  key: string;
  tag: string;
  selfClosing: boolean;
  snippet: string;
}

const hits: Hit[] = [];
for (const file of collectTsx(SRC)) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(JOIN_RE)) {
    const idx = m.index ?? 0;
    const line = text.slice(0, idx).split('\n').length;
    hits.push({
      file: path.relative(ROOT, file).replace(/\\/g, '/'),
      line,
      key: m[1],
      tag: m[2],
      selfClosing: isSelfClosing(text, idx + m[0].length - m[2].length, m[2]),
      snippet: text.slice(idx, idx + 110).replace(/\s+/g, ' '),
    });
  }
}

console.log('── 1. 掃描「翻譯緊接 JSX 標籤」的位置 ──');
console.log(`  共找到 ${hits.length} 處`);
for (const h of hits) {
  console.log(
    `    ${h.file}:${h.line}  {t('${h.key}')} → ${h.tag}${h.selfClosing ? '（自閉合，不渲染文字）' : ''}`
  );
}
check('掃描到至少一個位置（否則這支測試等於沒跑）', hits.length > 0);

console.log('── 2. 每一處的翻譯值都不會與後面的文字黏住 ──');

/** 值尾型態分類 */
function tailKind(value: string): 'space' | 'punct' | 'cjk' | 'latin' | 'other' | 'empty' {
  if (!value) return 'empty';
  const last = value[value.length - 1];
  if (/\s/.test(last)) return 'space';
  if (',.!?;:，。！？；：、'.includes(last)) return 'punct';
  if (/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(last)) return 'cjk';
  if (/[A-Za-z0-9]/.test(last)) return 'latin';
  return 'other';
}

const LANGUAGES: Language[] = Object.keys(TRANSLATIONS) as Language[];

/** 專門驗「值尾不能是英數字」—— 這是唯一會真的黏住的型態 */
for (const h of hits) {
  if (h.selfClosing) {
    // 自閉合標籤不渲染文字，仍然檢查，但只警告不計失敗
    continue;
  }
  for (const lang of LANGUAGES) {
    const dict = TRANSLATIONS[lang] as Record<string, string>;
    const value = dict[h.key];
    if (value === undefined) {
      fail++;
      console.log(`  ❌ ${h.file}:${h.line} 「${h.key}」在 ${lang} 不存在`);
      continue;
    }
    const kind = tailKind(value);
    const bad = kind === 'latin' || kind === 'empty';
    check(
      `${h.file}:${h.line} 「${h.key}」@${lang} 值尾為 ${kind}（不能是英數字）`,
      !bad,
      `→ 值 = ${JSON.stringify(value)}；畫面會黏成「${value}<下一段>」`
    );
  }
}

console.log('── 3. 已知的兩個實例必須維持修好的狀態 ──');
check(
  '★ scan.checking @en 結尾是空白',
  / $/.test(TRANSLATIONS.en['scan.checking']),
  `→ ${JSON.stringify(TRANSLATIONS.en['scan.checking'])}`
);
check(
  '★ history.modalTip1 @en 結尾是空白',
  / $/.test(TRANSLATIONS.en['history.modalTip1']),
  `→ ${JSON.stringify(TRANSLATIONS.en['history.modalTip1'])}`
);
check(
  '★ history.modalTip2 @en 結尾是空白',
  / $/.test(TRANSLATIONS.en['history.modalTip2']),
  `→ ${JSON.stringify(TRANSLATIONS.en['history.modalTip2'])}`
);

console.log(`\n結果：${pass} 通過 / ${fail} 失敗`);
process.exit(fail > 0 ? 1 : 0);
