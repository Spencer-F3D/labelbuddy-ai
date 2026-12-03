/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 後端用的雙語對照資料
 * ============================================================================
 * 【為什麼需要這個檔案】
 *   分析結果（警告標題、白話摘要、營養素名稱…）是**後端產生**的。
 *   前端切成英文後，如果後端不跟著換，使用者會看到「英文介面 + 中文結論」。
 *
 * 【為什麼不直接把 learnerProfiles.ts 整個翻譯成兩份】
 *   那個檔案裡有大量敘述性欄位（audience、focusSummary、aiPersona…），
 *   整份翻成兩份會讓維護變成雙倍負擔，而且容易兩邊不同步。
 *
 *   實務上的折衷：
 *     - **封閉清單**（模型只能從中挑選的值）→ 必須提供英文，否則模型會回中文。
 *       例如 nutrient_facts.name、單位。
 *     - **開放敘述**（模型自由發揮的段落）→ 提示詞保持中文即可，
 *       只要明確指示「用英文回答」，現代模型都能正確產出英文。
 *       中文的領域描述（台灣衛福部標準）反而有助於模型理解。
 *
 * 【純資料模組】
 *   與 learnerProfiles.ts 一樣，不得引入瀏覽器或 Node 專屬 API ——
 *   前端與後端（含 Cloudflare Workers）共用同一份。
 */

import type { Language } from '../i18n/translations';

/**
 * 營養素名稱（中文 → 英文）。
 *
 * ⚠️ 這份對照必須涵蓋 learnerProfiles.ts 的 `numericLimits` 所有鍵，
 *    因為提示詞會把這份清單交給模型，並要求「只能用清單裡出現的名稱」。
 *    漏掉的話模型會不知道該用什麼名字，可能自己發明一個。
 */
export const NUTRIENT_NAME_EN: Record<string, string> = {
  鈉: 'Sodium',
  鈣: 'Calcium',
  蛋白質: 'Protein',
  飽和脂肪: 'Saturated fat',
  添加糖: 'Added sugar',
  膳食纖維: 'Dietary fiber',
  /**
   * ★ 2026-10-07 補上。
   *
   * 【為什麼原本沒有它是個 bug】
   *   只有**孕婦**身分的 `numericLimits` 有「咖啡因」，
   *   所以它會出現在 `nutrient_facts`，而 `NutrientFactBars` 會呼叫
   *   `nutrientName('咖啡因','en')` —— 查不到就**安全退回中文**，
   *   於是英文介面在孕婦身分下會出現中文的「咖啡因」。
   *
   *   `check:i18n` 測不到：三個示範樣本都沒有含咖啡因的成分。
   *   這正是本專案最怕的形狀 —— **不報錯，只在特定身分才看得到**。
   *   （補上它同時讓 `EN_TO_CANONICAL` 的往返斷言涵蓋這一項。）
   */
  咖啡因: 'Caffeine',
};

/** 單位（中文 → 英文）。營養標示的慣用縮寫。 */
export const UNIT_EN: Record<string, string> = {
  毫克: 'mg',
  公克: 'g',
  大卡: 'kcal',
  度: 'mmol/L',
};

/**
 * 學習者身分名稱（id → 英文）。
 *
 * 用在提示詞的「本次辨識的對象身分」與使用者提示詞的「判斷是否適合…購買」。
 */
export const PROFILE_NAME_EN: Record<string, string> = {
  /**
   * ⚠️ 2026-10-02：原本寫成 'Senior with hypertension, high blood sugar and high
   *    cholesterol' —— 那等於把「三高」貼在長者身上。`bilingualContent.ts`
   *    的同名原則已經註明「不得寫成 Senior (3 highs)」，但這一份漏改了，
   *    而且是**英文介面才會看到**，中文模式永遠測不出來。
   *    → 改成中性描述。同理，`fitness`／`young` 也只描述情境，不作評價。
   */
  senior: 'Older adult',
  child: 'Child aged 6 to 12',
  /**
   * ★ 2026-12-03（AC-8 收尾）：補上原本漏掉的 pregnant。
   *
   * 【為什麼是 bug】
   *   `LearnerProfileId` 有 `pregnant`（2026-10-04 新增），
   *   `getProfilesInDataOrder()` 也會回傳它，但這份對照表沒有它 ——
   *   於是英文介面在孕婦身分下會顯示中文「孕婦」。
   *   這正是本檔開頭警告的形狀：**不報錯，只在特定身分才看得到**。
   *   中文模式永遠測不出來。
   *
   * 【為什麼寫 'Pregnant woman' 而不是 'Pregnancy'】
   *   與 `learnerProfiles.ts` 的命名原則一致 —— 身分卡片顯示的是「人」，
   *   不是「狀態」。同理也不寫任何評價或風險描述。
   */
  pregnant: 'Pregnant woman',
  teen: 'Teenager aged 13 to 18',
  fitness: 'Adult training for muscle gain',
  young: 'Young adult who mostly eats out or buys convenience-store food',
  middle: 'Middle-aged adult focused on preventing metabolic syndrome',
  student: 'Student on a limited budget',
};

/**
 * 慢性病與過敏原名稱（id → 英文）。
 *
 * ⚠️ 必須涵蓋 conditions.ts 的 PHYSICAL_INDICATORS 所有 id。
 *    提示詞的「使用者的慢性病史」會用到，缺漏會讓模型看到中文病名。
 */
export const CONDITION_NAME_EN: Record<string, string> = {
  hypertension: 'Hypertension',
  diabetes: 'Diabetes',
  hyperlipidemia: 'High cholesterol',
  gout: 'Gout',
  kidney_disease: 'Kidney disease',
  cardiovascular: 'Cardiovascular disease',
  gerd: 'Acid reflux (GERD)',
  osteoporosis: 'Osteoporosis',
  peanut_allergy: 'Peanut allergy',
  seafood_allergy: 'Seafood allergy',
  lactose_intolerance: 'Lactose intolerance',
  gluten_sensitivity: 'Gluten sensitivity',
  // 常見補充病症（2026-10-06）。⚠️ 缺一項，英文介面就會顯示中文病名。
  fatty_liver: 'Fatty liver',
  heart_failure: 'Heart failure',
  iron_anemia: 'Iron-deficiency anaemia',
  constipation: 'Constipation',
  insomnia: 'Insomnia',
  migraine: 'Migraine',
  /**
   * 「其他（自行填寫）」。
   * ⚠️ 使用者實際送出的字串是「其他：<自填內容>」，
   *    不會命中這個鍵 —— 它會原樣（中文）進提示詞。
   *    那是**使用者自己的資料**，不是我們漏翻的文案；
   *    模型看得懂，而且改寫它反而會讓使用者認不出自己填了什麼。
   */
  other: 'Other',
};

/** 風險等級標籤（前端與後端共用） */
export const RISK_LABEL_EN: Record<string, string> = {
  red: 'Avoid',
  yellow: 'Caution',
  green: 'Safe for you',
};

/**
 * 難字 → 簡單說法（**只給中文顯示用**，2026-09-30 使用者指定）。
 *
 * 【為什麼要做這件事】
 *   「鈉」「膳食纖維」「飽和脂肪」對長者幾乎沒有意義。
 *   使用者實測後要求改用日常說法。
 *
 * 【⚠️ 只改顯示，絕對不動內部鍵】
 *   `numericLimits`、提示詞、本機引擎、`LOCAL_KNOWLEDGE_POINTS` 的鍵
 *   **一律保持 canonical 名稱**（鈉、膳食纖維…）。
 *   本專案已經踩過三次「對照表鍵對不上」的 bug ——
 *   那種錯不會報錯，只會靜默地少一個警示或回中文。
 *   所以改名一律走這個單一對照表，並在**進出邊界**轉換：
 *     進（模型/前端送來）→ `canonicalNutrientName()`
 *     出（要顯示）      → `nutrientDisplayName()`
 *
 * ⚠️ **碳水化合物刻意不改**（使用者指定）。
 */
export const NUTRIENT_NAME_SIMPLE: Record<string, string> = {
  鈉: '鹽分',
  膳食纖維: '纖維',
  飽和脂肪: '動物油',
  添加糖: '糖',
};

/** 簡單說法 → canonical 名稱（進邊界時用） */
export const SIMPLE_TO_CANONICAL: Record<string, string> = Object.fromEntries(
  Object.entries(NUTRIENT_NAME_SIMPLE).map(([canonical, simple]) => [simple, canonical])
);

/**
 * ★ 2026-10-07 新增：**英文 → canonical 名稱**。
 *
 * 【為什麼需要 —— 這是一個「不會報錯」的既有 bug】
 *   進邊界時 `canonicalNutrientName()` 原本只認中文簡化名（鹽分／纖維／動物油／糖）。
 *   但英文模式下，名稱**真的會以英文出現**在兩個地方：
 *     ① `translateLocalResult()` 會把 `nutrient_facts[].name` 換成
 *        `nutrientName(name,'en')` → `'Sodium'`／`'Added sugar'`…
 *        （所以 `NutrientFactBars.tsx:27` 的註解「fact.name 是 canonical」
 *          對「只在本機 ＋ 英文」這條路徑**並不成立**。）
 *     ② 英文提示詞下，模型可能直接回 `name: "Sodium"`。
 *
 *   兩種情況原本都會**靜默失敗**：
 *     - `normalizeNutrientFacts()` 查 `numericLimits['Sodium']` 查不到
 *       → 該項被整項略過 → 使用者少看到一個警示。
 *     - 任何靠 canonical 名稱比對的功能（例如「學一個小知識」挑知識卡與題目）
 *       會全部落空，而且畫面上完全看不出原因。
 *
 * ⚠️ 由 `NUTRIENT_NAME_EN` **反轉產生**，不是另外手寫一份 ——
 *    兩份表遲早會漂移，而漂移的後果就是上面那種靜默失敗。
 *    以英文為鍵，一律轉小寫比對（模型可能寫 `sodium` 或 `Sodium`）。
 */
export const EN_TO_CANONICAL: Record<string, string> = Object.fromEntries(
  Object.entries(NUTRIENT_NAME_EN).map(([canonical, en]) => [en.toLowerCase(), canonical])
);

/**
 * 把使用者／模型看到的說法還原成內部 canonical 名稱。
 *
 * 查表順序：canonical 原名 → 中文簡化名 → 英文名。
 * 都查不到就原樣回傳（可能本來就是 canonical，或是新名稱）。
 */
export function canonicalNutrientName(name: string): string {
  if (typeof name !== 'string' || !name) return name;
  return (
    SIMPLE_TO_CANONICAL[name] ??
    EN_TO_CANONICAL[name.toLowerCase()] ??
    name
  );
}

/**
 * 難字**片語** → 簡單說法（只用在中文輸出）。
 *
 * 【為什麼是「片語」而不是把單一個「鈉」字換掉】
 *   「鈉」單獨出現時要換成「鹽分」，但它也可能是化學名稱的一部分 ——
 *   L-麩酸鈉（味精）、苯甲酸鈉、碳酸鈉、亞硝酸鈉…那些換掉就變成錯的。
 *   所以只換**明確的片語**，不碰單一個「鈉」字。
 *   寧可漏換（使用者看到一個「鈉」），也不要錯換（把味精寫成鹽分）。
 *
 * ⚠️ 這是**後處理**，補的是「模型沒照提示詞用簡化名稱」的情況。
 *    提示詞本身已經給了簡化名稱（見 `nutrientName` 的用法），
 *    但模型不一定每次都聽話 —— 實測它就寫過「鈉含量」。
 */
const NUTRIENT_PHRASE_SIMPLIFY: ReadonlyArray<readonly [RegExp, string]> = [
  [/鈉含量/g, '鹽分含量'],
  [/含鈉量/g, '含鹽量'],
  [/高鈉/g, '高鹽分'],
  [/低鈉/g, '低鹽分'],
  [/鈉攝取/g, '鹽分攝取'],
  [/膳食纖維/g, '纖維'],
  [/飽和脂肪/g, '動物油'],
  [/添加糖/g, '糖'],
];

/** 把中文說明文字裡的難字片語換成簡單說法。英文輸出不受影響。 */
export function simplifyNutrientWording(text: string): string {
  let out = text;
  for (const [re, to] of NUTRIENT_PHRASE_SIMPLIFY) out = out.replace(re, to);
  return out;
}

/**
 * 對結果物件的指定欄位套用難字簡化（支援字串與字串陣列）。
 *
 * ⚠️ 與稱謂後處理一樣，**只動我們自己產生的欄位**，不遞迴走訪整個物件 ——
 *    否則會改到使用者自己的輸入（例如他在食育學堂打的字）。
 */
export function simplifyNutrientWordingInFields(
  obj: Record<string, any> | null | undefined,
  fields: readonly string[]
): void {
  if (!obj) return;
  for (const f of fields) {
    const v = obj[f];
    if (typeof v === 'string') {
      obj[f] = simplifyNutrientWording(v);
    } else if (Array.isArray(v)) {
      obj[f] = v.map((x) => (typeof x === 'string' ? simplifyNutrientWording(x) : x));
    }
  }
}

/**
 * 取營養素名稱。找不到對照時**安全退回原名**，
 * 而不是回傳 undefined（會讓畫面出現空白或 "undefined"）。
 *
 * ⚠️ 中文會走「難字簡化」對照；英文走 NUTRIENT_NAME_EN。
 */
export function nutrientName(name: string, language: Language): string {
  // ⚠️ 先還原成 canonical 再查表：快取裡可能存著簡化前的舊名稱（或模型自己
  //    寫了簡化後的說法），不先還原就會查不到而露出中文。
  const canonical = canonicalNutrientName(name);
  if (language === 'en') return NUTRIENT_NAME_EN[canonical] ?? canonical;
  return NUTRIENT_NAME_SIMPLE[canonical] ?? canonical;
}

/** 取單位名稱。同樣安全退回中文。 */
export function unitName(unit: string, language: Language): string {
  if (language !== 'en') return unit;
  return UNIT_EN[unit] ?? unit;
}

/**
 * 中文數字 → 阿拉伯數字。只處理「份量說明」會用到的個位數與十位數。
 */
const CN_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

/** 把「三」「十二」這種中文數字轉成數字；認不得就回 null。 */
function cnNumeralToNumber(text: string): number | null {
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.startsWith('十')) {
    const rest = CN_DIGITS[text.slice(1)];
    return rest ? 10 + rest : null;
  }
  if (text.length === 2 && text[1] === '十') {
    const head = CN_DIGITS[text[0]];
    return head ? head * 10 : null;
  }
  return text.length === 1 && CN_DIGITS[text] ? CN_DIGITS[text] : null;
}

/** 計量單位 → 英文。順序在正則裡已由長到短排好（公克先於克）。 */
const MEASURE_EN: Record<string, string> = {
  毫克: 'mg',
  毫升: 'ml',
  公克: 'g',
  公斤: 'kg',
  大卡: 'kcal',
  克: 'g',
};

/** 計數詞 → 英文（可數單位，需要複數）。 */
const COUNTER_EN: Record<string, string> = {
  份: 'serving',
  包: 'pack',
  片: 'slice',
  顆: 'piece',
  粒: 'piece',
  杯: 'cup',
};

/**
 * ★ 2026-12-02（AC-7 / BS-10）：把標籤抄下來的「份量說明」在地化。
 *
 * 【問題】
 *   `basis_note` 是**模型照抄標籤**的自由文字（見 server/core.ts:1166
 *   「標籤有寫份量時照抄，例如 "30 公克"」）。它不像 `fact.unit` 只有幾個
 *   固定值，所以沒有現成的對照表可用。結果是 `NutrientFactBars` 把它
 *   直接接在英文句尾：
 *
 *       每份（30 公克）        ← 中文介面，正確
 *       Per serving（30 公克）  ← 英文介面，中英夾雜
 *
 *   而且**不會報錯**：句子讀起來只是「有點怪」，不會有人回報。
 *
 * 【做法：逐詞換算，換不乾淨就整串不顯示】
 *   只處理「數字 + 單位」與「數字 + 計數詞」這兩種**有結構**的片段：
 *       30 公克 → 30 g      一包 → 1 pack      每份 → per serving
 *   刻意不做句型重組或機器翻譯 —— 那類做法在奇怪標籤上會**講錯份量**，
 *   比中英夾雜嚴重得多。
 *
 *   ⚠️ 換完若還留著中文（例如「約莫手掌大」），**整串丟掉回空字串**。
 *      理由是半翻譯的句子更糟：`一serving` 這種輸出比不顯示更難懂，
 *      而且會直接違反「英文介面不得出現中文」這條紅線。
 *      上層看到空字串就只顯示「Per serving」，資訊少一點但不會說錯話。
 */
export function basisNoteName(note: string, language: Language): string {
  if (language !== 'en' || !note) return note;
  let out = note.trim();

  // ① 「每份 / 每包 / 每片」先處理，否則會被 ② 的數字規則吃成「每1 serving」
  out = out.replace(/每\s*(份|包|片|顆|粒|杯)/g, (_m, counter: string) => `per ${COUNTER_EN[counter]}`);

  // ② 數字 + 計量單位（公克要排在克前面，否則「公克」會被「克」先吃掉）
  out = out.replace(
    /(\d+(?:\.\d+)?|[一二兩两三四五六七八九十]{1,2})\s*(毫克|毫升|公克|公斤|大卡|克)/g,
    (_m, num: string, unit: string) => {
      const value = cnNumeralToNumber(num);
      return value === null ? _m : `${value} ${MEASURE_EN[unit]}`;
    }
  );

  // ③ 數字 + 計數詞
  out = out.replace(
    /(\d+(?:\.\d+)?|[一二兩两三四五六七八九十]{1,2})\s*(份|包|片|顆|粒|杯)/g,
    (_m, num: string, counter: string) => {
      const value = cnNumeralToNumber(num);
      if (value === null) return _m;
      const word = COUNTER_EN[counter];
      return `${value} ${value === 1 ? word : `${word}s`}`;
    }
  );

  // ④ 全形括號 → 半形（標籤常寫「1 包（30 公克）」，單位換完後括號會原樣
  //    留在英文字串裡，變成 `1 pack（30 g）`。全形括號是 U+FF08 / U+FF09，
  //    不在 ⑤ 的 CJK 範圍內，所以**不會**被 ⑤ 攔下來，必須在這裡主動換掉，
  //    否則英文介面就會留下中文字形。）
  //    另外全形括號本身帶有字側空白，換成半形 `(` `)` 後要補上對應空格，
  //    否則會黏成 `1 pack(30 g)`。補多了沒關係，⑥ 會把連續空白收乾淨。
  out = out.replace(/（/g, ' (').replace(/）/g, ') ');

  // ⑤ 還留著中文 → 整串丟掉（見上方說明）
  if (/[\u4e00-\u9fff]/.test(out)) {
    return '';
  }

  // ⑥ 收尾：多餘空白、純數字結尾的殘留
  return out.replace(/\s+/g, ' ').trim();
}

/** 取身分名稱。 */
export function profileName(profileId: string, fallback: string, language: Language): string {
  if (language !== 'en') return fallback;
  return PROFILE_NAME_EN[profileId] ?? fallback;
}

/**
 * 取慢性病名稱。fallback 是中文原名，找不到英文對照時退回它。
 *
 * ⚠️ 這個函式被前端與後端共用：
 *    前端（慢性病清單、提醒卡片）與後端（提示詞的病史段落）都要一致，
 *    否則會出現「提示詞說 Hypertension，畫面顯示高血壓」的不一致。
 */
export function conditionName(
  conditionId: string,
  fallback: string,
  language: Language
): string {
  if (language !== 'en') return fallback;
  return CONDITION_NAME_EN[conditionId] ?? fallback;
}
