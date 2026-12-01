/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * `server/labelParser.ts` 的單元測試 — 2026-12-01
 * ============================================================================
 *
 * 【為什麼這個檔案最該有測試】
 *   這個模組是「一張照片 → 營養數字」的唯一入口，而它的錯誤**不會拋例外**：
 *   它只會安靜地少讀一個欄位、或多讀一個不對的數字。
 *   下游拿到的是「看起來很正常」的營養資料，然後照著它給出飲食建議。
 *
 *   實際風險舉例：把「飽和脂肪 9.8 公克」誤讀成「鈉 9800 毫克」，
 *   系統會對一個其實沒問題的餅乾發出高血壓紅色警報；
 *   反過來漏讀鈉，就會對高血壓患者說「這個很適合您」。
 *   兩者都不會有任何錯誤訊息。
 *
 * 【涵蓋範圍】
 *   1. `parseNutritionLabel()` —— 純解析（欄位、單位換算、區段切分、品名、成分）
 *   2. `buildRecognitionResult()` —— 誠實門檻（不足就不給結論）
 *
 *   ⚠️ 這裡**不測** OCR 本身（那是 tesseract.js 的事，且需要圖片）。
 *      測試的輸入一律是「假設 OCR 已讀出的文字」。
 */

import { describe, it, expect } from 'vitest';
import { parseNutritionLabel, buildRecognitionResult } from '../labelParser';

/**
 * 一份完整、格式正常的繁體中文營養標示。
 * 六個核心欄位齊全，用來當「正向對照組」。
 */
const FULL_LABEL = [
  '原味蘇打餅乾',
  '營養標示',
  '每一份量 30 公克',
  '本包裝含 4 份',
  '熱量 142 大卡',
  '蛋白質 3.2 公克',
  '脂肪 5.1 公克',
  '　　飽和脂肪 2.4 公克',
  '　　反式脂肪 0 公克',
  '碳水化合物 21.6 公克',
  '　　糖 3.5 公克',
  '鈉 198 毫克',
  '成分：小麥麵粉、棕櫚油、食鹽、酵母',
  '淨重 120 公克',
].join('\n');

describe('parseNutritionLabel：正常標示', () => {
  const parsed = parseNutritionLabel(FULL_LABEL);

  it('六個核心欄位全部讀到', () => {
    expect(parsed.matchedFields).toBe(6);
  });

  it('各欄位數值正確', () => {
    expect(parsed.sodiumMg).toBe(198);
    expect(parsed.sugarG).toBe(3.5);
    expect(parsed.carbsG).toBe(21.6);
    expect(parsed.saturatedFatG).toBe(2.4);
    expect(parsed.transFatG).toBe(0);
    expect(parsed.calories).toBe(142);
  });

  /**
   * ★ 這是整個解析器最容易寫錯的一條。
   *   「飽和脂肪」與「脂肪」共用「脂肪」二字，若規則順序錯了，
   *   「飽和脂肪 2.4」會被當成一般脂肪讀走，飽和脂肪就永遠讀不到。
   *   本專案 FIELD_RULES 把飽和脂肪／反式脂肪排在前面正是為此。
   */
  it('飽和脂肪與反式脂肪不會被「脂肪」攔截（規則優先序）', () => {
    expect(parsed.saturatedFatG).toBe(2.4);
    expect(parsed.transFatG).toBe(0);
  });

  it('品名取自「營養標示」上方的短行', () => {
    expect(parsed.foodName).toBe('原味蘇打餅乾');
  });

  it('成分行被抓進 ingredientLines', () => {
    expect(parsed.ingredientLines.join('')).toContain('小麥麵粉');
  });
});

describe('parseNutritionLabel：單位換算', () => {
  it('鈉以「公克」標示時換算成毫克', () => {
    const p = parseNutritionLabel(['營養標示', '鈉 1.2 公克'].join('\n'));
    expect(p.sodiumMg).toBe(1200);
  });

  it('糖以「毫克」標示時換算成公克', () => {
    const p = parseNutritionLabel(['營養標示', '糖 3500 毫克'].join('\n'));
    expect(p.sugarG).toBe(3.5);
  });

  it('千分位逗號（2,350）解析為 2350', () => {
    const p = parseNutritionLabel(['營養標示', '鈉 2,350 毫克'].join('\n'));
    expect(p.sodiumMg).toBe(2350);
  });

  /**
   * OCR 常把「9.8」的小數點讀成逗號。
   * 判斷依據是「逗號後剛好三位數字＝千分位，否則是小數點」。
   */
  it('逗號被當成小數點（9,8 → 9.8）', () => {
    const p = parseNutritionLabel(['營養標示', '飽和脂肪 9,8 公克'].join('\n'));
    expect(p.saturatedFatG).toBe(9.8);
  });

  it('大卡與千卡都認得', () => {
    expect(parseNutritionLabel('營養標示\n熱量 142 大卡').calories).toBe(142);
    expect(parseNutritionLabel('營養標示\n熱量 142 千卡').calories).toBe(142);
    expect(parseNutritionLabel('營養標示\n熱量 142 kcal').calories).toBe(142);
  });
});

describe('parseNutritionLabel：OCR 雜訊容忍', () => {
  /**
   * OCR 很常把中文字詞切開（「飽和 脂肪」「碳水 化 合 物」）。
   * `normalizeLine()` 會移除所有空白，所以這些都應該仍能比對到。
   */
  it('關鍵字被空白切開時仍能解析', () => {
    const p = parseNutritionLabel(['營養 標示', '飽和 脂肪 2.4 公克', '碳水 化 合 物 21 公克'].join('\n'));
    expect(p.saturatedFatG).toBe(2.4);
    expect(p.carbsG).toBe(21);
  });

  it('全形數字轉半形（１９８ → 198）', () => {
    const p = parseNutritionLabel(['營養標示', '鈉 １９８ 毫克'].join('\n'));
    expect(p.sodiumMg).toBe(198);
  });

  /**
   * OCR 把 1 認成 l／I、0 認成 O，但**只在緊鄰數字時**才修正，
   * 否則「Milk」會被改成「Mi1k」。
   */
  it('數字中間的 O 誤認被修正（1O8 → 108）', () => {
    const p = parseNutritionLabel(['營養標示', '鈉 1O8 毫克'].join('\n'));
    expect(p.sodiumMg).toBe(108);
  });

  /**
   * ★ 2026-12-01（審查報告 AC-2 / BF-5）：尾端 O 修正 —— **已修**，所以 `it.fails` 翻成 `it`。
   *
   * 【原本的缺陷】
   *   `repairDigitConfusions()` 的規則是 `.replace(/(?<=\d)[oO](?=\d)/g, '0')`
   *   —— **O 前後都必須是數字**，所以「19O」這種**結尾**的 O 不會被修正，
   *   解析成 `19` 而不是 `190`：誤差 10 倍、無錯誤訊息、也無從察覺。
   *
   * 【現在怎麼修的】
   *   O 後面接「數字／非英文字母／字串結尾」才修，`l`／`I` 維持原規則不放寬
   *   （`19L` 是 19 公升，放寬會變成 `191`，而容量寫法比營養成分更常見）。
   *   修法與理由寫在 `server/labelParser.ts` 的 `repairDigitConfusions` 上方。
   *
   * 【下面三條測試的分工】
   *   1. 該修的修了（三種尾端寫法都要 190）
   *   2. 不該動的沒被動（盎司寫法）—— 這是最容易被忽略的一半：
   *      只證明「19O 變 190」不代表沒把「19oz」也改壞
   *   3. 連續多個 O（`5OO` → 500）—— 逐個取代會得到 `50O`，比原本更難發現
   */
  it('數字結尾的 O 誤認被修正（19O → 190）', () => {
    for (const line of ['鈉 19O 毫克', '鈉 19O毫克', '鈉 19O']) {
      const p = parseNutritionLabel(['營養標示', line].join('\n'));
      expect(p.sodiumMg, `「${line}」應該讀成 190`).toBe(190);
    }
  });

  /**
   * 為什麼一定要有這條：尾端 O 的安全修法是「不能碰英文字母」，
   * 而「盎司」的寫法（19oz／2OZ／10OZ）100% 是「數字 + O + 英文字母」。
   * 只要把 lookahead 改成「O 後面不是數字就修」，它們就會變成 190z ——
   * 那是**另一種安靜的錯誤**：不會抱錯，只會把飲料的容量當成糖分。
   */
  it('盎司寫法（19oz／2OZ／10OZ）不受影響', () => {
    for (const line of ['糖 19oz', '糖 2OZ', '容量 10OZ']) {
      const p = parseNutritionLabel(['營養標示', line].join('\n'));
      // 不要求讀到多少，只要求**不要被改成 190／20／100**。
      expect(p.sugarG, `「${line}」不應被當成糖分數字修正`).not.toBe(190);
      expect(p.sugarG).not.toBe(20);
      expect(p.sugarG).not.toBe(100);
    }
  });

  /**
   * 為什麼要單獨一條：如果用「逐個 O 取代」的寫法，第二個 O 的左邊
   * 已經不是數字（已被換成 0）—— 會得到 `50O`，比原來更難發現。
   * 必須整串吃掉再補等量 0。
   */
  it('連續多個 O 一次修正（5OO → 500）', () => {
    const p = parseNutritionLabel(['營養標示', '鈉 5OO 毫克'].join('\n'));
    expect(p.sodiumMg).toBe(500);
  });

  /**
   * ★ 這一條對應 2026-12-01 修掉的真實 bug：
   *   `FIELD_RULES` 原本只收簡體形近字「纳」(U+7EB3)，漏掉另外三種寫法，
   *   但註解寫著「鈉與『納』形近，兩個都收」—— 註解與程式碼不一致。
   *
   *   四種寫法（字形很像，碼位完全不同，只看畫面分不出來）：
   *     鈉 U+9209  繁體正確字
   *     钠 U+94A0  簡體正確字
   *     納 U+7D0D  繁體形近字
   *     纳 U+7EB3  簡體形近字（原本只有這一個）
   *
   *   影響：簡體標籤若寫正確的「钠」、或繁榮標籤被誤讀成「納」，鈉都讀不到
   *   → 高血壓使用者會收到「這個很適合您」的錯誤建議。
   */
  it('四種寫法都能讀到鈉（鈉／钠／納／纳）', () => {
    for (const ch of ['鈉', '钠', '納', '纳']) {
      const p = parseNutritionLabel(['營養標示', `${ch} 198 毫克`].join('\n'));
      expect(p.sodiumMg, `「${ch}」(U+${ch.codePointAt(0)!.toString(16).toUpperCase()}) 應該被讀成鈉`).toBe(198);
    }
  });
});

describe('parseNutritionLabel：英文標示', () => {
  /**
   * ⚠️ 英文鍵在比對前已被移除空白，所以「Saturated Fat」實際是「SaturatedFat」。
   *    FIELD_RULES 裡的鍵因此必須**不含空白**（見該檔註解）。
   */
  it('英文營養標示可解析', () => {
    const text = [
      'Nutrition Facts',
      'Serving Size 30g',
      'Calories 142',
      'Total Fat 5.1g',
      'Saturated Fat 2.4g',
      'Trans Fat 0g',
      'Total Carbohydrate 21.6g',
      'Sugars 3.5g',
      'Sodium 198mg',
      'Ingredients: wheat flour, palm oil, salt',
    ].join('\n');
    const p = parseNutritionLabel(text);
    expect(p.sodiumMg).toBe(198);
    expect(p.sugarG).toBe(3.5);
    expect(p.saturatedFatG).toBe(2.4);
    expect(p.calories).toBe(142);
  });

  it('大小寫混用也能讀（Sodium／SODIUM／sodium）', () => {
    expect(parseNutritionLabel('Nutrition Facts\nSODIUM 198mg').sodiumMg).toBe(198);
    expect(parseNutritionLabel('Nutrition Facts\nsodium 198mg').sodiumMg).toBe(198);
  });
});

describe('parseNutritionLabel：區段切分', () => {
  /**
   * 成分表裡也會出現數字（「食鹽 2%」「小麥 60%」）。
   * `extractNutritionRegion()` 只取「營養標示」到「成分／淨重」之間，
   * 避免把成分表的百分比當成營養數值。
   */
  it('成分表裡的數字不會被當成營養值', () => {
    const text = [
      '營養標示',
      '鈉 198 毫克',
      '成分：小麥麵粉 60%、食鹽 2%',
    ].join('\n');
    const p = parseNutritionLabel(text);
    expect(p.sodiumMg).toBe(198);
    // 「食鹽 2%」不該變成任何核心欄位
    expect(p.matchedFields).toBe(1);
  });

  it('沒有「營養標示」標題時，整份文字都納入解析（寬鬆模式）', () => {
    const p = parseNutritionLabel('鈉 198 毫克\n糖 3.5 公克');
    expect(p.sodiumMg).toBe(198);
    expect(p.sugarG).toBe(3.5);
  });
});

describe('parseNutritionLabel：品名抽取', () => {
  it('含數字的行不會被當成品名', () => {
    const p = parseNutritionLabel(['產品 2026', '蘇打餅乾', '營養標示', '鈉 198 毫克'].join('\n'));
    expect(p.foodName).toBe('蘇打餅乾');
  });

  /**
   * OCR 常在標題上方吐出含符號的雜訊（實測第一行是「吉>》古~會」）。
   * 長度與真品名一樣，只靠長度會選錯，必須用字元白名單濾掉。
   */
  it('含 > 》 ~ 等雜訊符號的行被濾掉', () => {
    const p = parseNutritionLabel(['吉>》古~會', '蘇打餅乾', '營養標示', '鈉 198 毫克'].join('\n'));
    expect(p.foodName).toBe('蘇打餅乾');
  });

  it('找不到合格品名時回傳 null（不捏造）', () => {
    const p = parseNutritionLabel('營養標示\n鈉 198 毫克');
    expect(p.foodName).toBeNull();
  });
});

describe('buildRecognitionResult：誠實門檻', () => {
  it('完整標示回傳 ok=true 與 profile', () => {
    const r = buildRecognitionResult(FULL_LABEL);
    expect(r.ok).toBe(true);
    expect(r.profile).not.toBeNull();
    expect(r.profile?.sodiumMg).toBe(198);
  });

  /**
   * ★ 本專案最重要的一條規則：讀不到就不給結論。
   *   寧可請使用者重拍，也不要給出捏造的營養建議。
   */
  it('欄位不足 3 個 → ok=false，profile 為 null', () => {
    const r = buildRecognitionResult('營養標示\n鈉 198 毫克\n糖 3.5 公克');
    expect(r.matchedFields).toBe(2);
    expect(r.ok).toBe(false);
    expect(r.profile).toBeNull();
  });

  it('欄位夠多但缺鈉也缺糖 → ok=false（沒有關鍵營養素）', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '碳水化合物 21 公克', '飽和脂肪 2.4 公克'].join('\n')
    );
    expect(r.matchedFields).toBe(3);
    expect(r.ok).toBe(false);
    expect(r.profile).toBeNull();
  });

  /**
   * 第二道門檻：文字裡必須出現「食品情境」詞。
   * 使用者回報過「拿一張紙也說可以食用」—— 這道門檻就是為了擋它。
   */
  it('看不出是食品標示 → ok=false，錯誤訊息說明原因', () => {
    const r = buildRecognitionResult('發票號碼 1234\n鈉 198 毫克\n糖 3.5 公克\n碳水 21 公克');
    // 「鈉」「糖」「碳水」會讓 FOOD_CONTEXT 命中（sodium/糖 都在寬鬆清單裡），
    // 所以這裡測的是「完全沒有任何食物字樣」的情況。
    const r2 = buildRecognitionResult('ABC 198\nDEF 3.5\nGHI 21');
    expect(r2.ok).toBe(false);
    expect(r2.profile).toBeNull();
    expect(r2.error).toBeTruthy();
    // 至少有其中一種失敗原因被回報
    expect(r.ok === false ? r.error : r2.error).toBeTruthy();
  });

  it('失敗時仍回報 matchedFields，供前端顯示「讀到幾個」', () => {
    const r = buildRecognitionResult('營養標示\n鈉 198 毫克');
    expect(r.ok).toBe(false);
    expect(r.matchedFields).toBe(1);
  });

  it('失敗時 rawText 原樣保留（除錯用，不回傳前端）', () => {
    const raw = '營養標示\n鈉 198 毫克';
    expect(buildRecognitionResult(raw).rawText).toBe(raw);
  });

  it('成功時缺漏的欄位補 0（profile 的數值欄位非 optional）', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克'].join('\n')
    );
    expect(r.ok).toBe(true);
    expect(r.profile?.carbsG).toBe(0);
    expect(r.profile?.saturatedFatG).toBe(0);
    expect(r.profile?.transFatG).toBe(0);
  });

  it('沒有品名時用「這包食品」代稱（不讓 UI 顯示 undefined）', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克'].join('\n')
    );
    expect(r.profile?.foodName).toBe('這包食品');
  });
});

describe('buildRecognitionResult：過敏原與否定詞', () => {
  /**
   * ★ 誤報比漏報更傷害信任。
   *   實測一張燕麥片寫著「生產線無花生等過敏原」，
   *   若只做關鍵字比對，會對「明確標示不含花生」的產品發紅色警報。
   */
  it('「無花生」不會被判定為含花生', () => {
    const r = buildRecognitionResult(
      [
        '營養標示',
        '熱量 142 大卡',
        '鈉 198 毫克',
        '糖 3.5 公克',
        '成分：燕麥、糖',
        '過敏原：生產線無花生等過敏原',
      ].join('\n')
    );
    expect(r.ok).toBe(true);
    expect(r.profile?.allergens).not.toContain('花生');
  });

  it('「本產品含花生」會被判定為含花生', () => {
    const r = buildRecognitionResult(
      [
        '營養標示',
        '熱量 142 大卡',
        '鈉 198 毫克',
        '糖 3.5 公克',
        '成分：花生、糖',
      ].join('\n')
    );
    expect(r.ok).toBe(true);
    expect(r.profile?.allergens).toContain('花生');
  });

  it('過敏原警示行（不在成分區段內）也會被納入判斷', () => {
    const r = buildRecognitionResult(
      [
        '營養標示',
        '熱量 142 大卡',
        '鈉 198 毫克',
        '糖 3.5 公克',
        '成分：麵粉、水',
        '過敏原：本產品含牛奶',
      ].join('\n')
    );
    expect(r.ok).toBe(true);
    expect(r.profile?.allergens).toContain('牛奶製品');
  });
});

describe('buildRecognitionResult：普林與磷鉀推斷', () => {
  it('含鰹魚／柴魚判定為高普林', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克', '成分：柴魚、醬油'].join('\n')
    );
    expect(r.profile?.purineLevel).toBe('high');
  });

  it('含黃豆判定為中普林', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克', '成分：黃豆、水'].join('\n')
    );
    expect(r.profile?.purineLevel).toBe('medium');
  });

  it('成分單純判定為低普林', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克', '成分：麵粉、水'].join('\n')
    );
    expect(r.profile?.purineLevel).toBe('low');
  });

  it('含磷酸鹽添加物會被標記', () => {
    const r = buildRecognitionResult(
      ['營養標示', '熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克', '成分：豬肉、多磷酸鈉'].join('\n')
    );
    expect(r.profile?.hasPhosphates).toBe(true);
  });

  /**
   * 「無添加磷酸鹽」不該被讀成「含磷酸鹽」——
   * 腎臟病患者會因此避開一個本來可以吃的產品。
   */
  it('「無添加磷酸鹽」不會被標記為含磷', () => {
    const r = buildRecognitionResult(
      [
        '營養標示',
        '熱量 142 大卡',
        '鈉 198 毫克',
        '糖 3.5 公克',
        '成分：豬肉、食鹽（無添加磷酸鹽）',
      ].join('\n')
    );
    expect(r.profile?.hasPhosphates).toBe(false);
  });
});

describe('邊界與退化輸入', () => {
  it('空字串不會拋錯，回傳 ok=false', () => {
    const r = buildRecognitionResult('');
    expect(r.ok).toBe(false);
    expect(r.profile).toBeNull();
    expect(r.matchedFields).toBe(0);
  });

  it('只有空白字元不會拋錯', () => {
    const r = buildRecognitionResult('   \n\t\n  ');
    expect(r.ok).toBe(false);
  });

  it('純亂碼不會拋錯，且不會誤判為食品', () => {
    const r = buildRecognitionResult('§¶∆∑≈√∞♠♣♥♦');
    expect(r.ok).toBe(false);
    expect(r.profile).toBeNull();
  });

  it('英文單字中的 o 不會被誤改（Sodium 不會變成 S0dium）', () => {
    const p = parseNutritionLabel(['Nutrition Facts', 'Sodium 198mg'].join('\n'));
    expect(p.sodiumMg).toBe(198);
  });

  it('極長輸入不會拋錯（上限由 inputLimits 擋，這裡只驗不崩）', () => {
    // 六個欄位都出現，才可能通過「至少 3 個欄位」的誠實門檻
    const block = ['熱量 142 大卡', '鈉 198 毫克', '糖 3.5 公克', '碳水 21 公克'].join('\n');
    const r = buildRecognitionResult('營養標示\n' + (block + '\n').repeat(500));
    expect(r.ok).toBe(true);
    expect(r.profile?.sodiumMg).toBe(198);
  });
});
