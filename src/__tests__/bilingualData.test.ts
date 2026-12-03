/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * `src/data/bilingual.ts` 的純邏輯測試 — 2026-12-03（精簡版 AC-8）
 * ============================================================================
 *
 * 【這個檔案在保護什麼】
 *   上一支測試 `bilingual.test.ts` 只涵蓋 `basisNoteName()`。
 *   `bilingual.ts` 其餘的匯出（`nutrientName`／`unitName`／`profileName`／
 *   `conditionName`／`canonicalNutrientName`／`simplifyNutrientWording*`
 *   以及五張英文對照表）**完全沒有測試**。
 *
 *   這些東西壞掉的方式跟 `basisNoteName` 一樣安靜：
 *     · 不回傳 undefined、不拋錯、型別也正確
 *     · 只是英文介面默默露出中文，或對照表的鍵悄悄少一個
 *   本專案的檔案註解自己寫過「踩過 3～4 次對照表鍵對不上的靜默 bug」，
 *   所以這裡的重點不是背字典，而是釘住**契約**：
 *     ① 查不到一定安全退回輸入值（不是 undefined／不是空字串）
 *     ② 英文對照表的值不得含中文字
 *     ③ 對照表彼此之間（canonical ↔ 簡化名 ↔ 英文名）不得漂移
 *
 * 【測試原則】
 *   斷言的是**函式當前的真實行為**，不是「我覺得應該要是什麼」。
 *   若某條期望值看起來不對，正確做法是修 production code，而不是改這裡。
 *   （例如 `profileName('pregnant', …)` 曾退回中文，那是 2026-12-03 修掉的
 *     缺口 —— 當時本檔把它標成「已知缺口」而不是「正確行為」，
 *     修好後改為要求 100% 覆蓋。）
 */

import { describe, it, expect } from 'vitest';
import {
  NUTRIENT_NAME_EN,
  UNIT_EN,
  PROFILE_NAME_EN,
  CONDITION_NAME_EN,
  RISK_LABEL_EN,
  NUTRIENT_NAME_SIMPLE,
  SIMPLE_TO_CANONICAL,
  EN_TO_CANONICAL,
  nutrientName,
  unitName,
  profileName,
  conditionName,
  canonicalNutrientName,
  simplifyNutrientWording,
  simplifyNutrientWordingInFields,
} from '../data/bilingual';
// ★ 跨模組契約：這兩張表的鍵「必須」涵蓋這兩個來源（見各表上方註解）。
import { getProfilesInDataOrder } from '../data/learnerProfiles';
import { PHYSICAL_INDICATORS } from '../data/conditions';

/** 中文字（含增補區與相容區）。英文標籤出現這種字＝i18n 洩漏。 */
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/* ==========================================================================
 * 1. 對照表本身的一致性
 * ========================================================================== */

/**
 * 五張「中文 → 英文」對照表。
 *
 * ⚠️ `NUTRIENT_NAME_SIMPLE` 與 `SIMPLE_TO_CANONICAL` 刻意不在這裡：
 *    它們是**中文 → 中文**，值本來就該是中文。
 */
const EN_MAPS: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ['NUTRIENT_NAME_EN', NUTRIENT_NAME_EN],
  ['UNIT_EN', UNIT_EN],
  ['PROFILE_NAME_EN', PROFILE_NAME_EN],
  ['CONDITION_NAME_EN', CONDITION_NAME_EN],
  ['RISK_LABEL_EN', RISK_LABEL_EN],
];

describe('英文對照表：不得有空白鍵，也不得漏中文', () => {
  for (const [mapName, map] of EN_MAPS) {
    it(`${mapName}：不是空表`, () => {
      expect(Object.keys(map).length).toBeGreaterThan(0);
    });

    /**
     * ★ 這個迴圈抓的是本專案最常見的 bug 形狀：
     *   英文介面出現中文，而且**不會有任何錯誤訊息**。
     *   只要有人把中文複製貼上當成英文值，這裡就會紅。
     */
    it(`${mapName}：每個鍵都非空白，英文值不含任何中文字`, () => {
      for (const [key, value] of Object.entries(map)) {
        expect(key.trim(), `${mapName} 的鍵不得為空白`).not.toBe('');
        expect(key, `${mapName}['${key}'] 的鍵不得有前後空白`).toBe(key.trim());

        expect(typeof value, `${mapName}['${key}'] 必須是字串`).toBe('string');
        expect(value.trim(), `${mapName}['${key}'] 不得為空白`).not.toBe('');
        expect(value, `${mapName}['${key}'] 不得有前後空白`).toBe(value.trim());

        // 中文字出現在英文對照表裡 → 英文介面會中英夾雜
        expect(CJK.test(value), `${mapName}['${key}'] = ${JSON.stringify(value)} 含中文字`).toBe(
          false
        );
      }
    });
  }

  /**
   * `RISK_LABEL_EN` 只有三個鍵，而且三個都是封閉值域（紅／黃／綠）。
   * 這種小表的值**就是契約**，逐一釘住比「不含中文」更精確。
   */
  it('RISK_LABEL_EN：三個風險等級的英文標籤固定', () => {
    expect(RISK_LABEL_EN).toMatchObject({
      red: 'Avoid',
      yellow: 'Caution',
      green: 'Safe for you',
    });
    expect(Object.keys(RISK_LABEL_EN).sort()).toEqual(['green', 'red', 'yellow']);
  });

  /**
   * `UNIT_EN` 是營養標示的慣用縮寫，前端會直接接在數字後面。
   * 這四組是檔案裡註明的實際值。
   */
  it('UNIT_EN：四個單位的英文縮寫固定', () => {
    expect(UNIT_EN['毫克']).toBe('mg');
    expect(UNIT_EN['公克']).toBe('g');
    expect(UNIT_EN['大卡']).toBe('kcal');
    expect(UNIT_EN['度']).toBe('mmol/L');
  });
});

/* ==========================================================================
 * 2. 對照表之間的漂移（derived maps 必須跟來源一致）
 * ========================================================================== */

describe('對照表之間的派生關係不得漂移', () => {
  /**
   * `SIMPLE_TO_CANONICAL` 是由 `NUTRIENT_NAME_SIMPLE` 反轉產生的
   * （`bilingual.ts:159`），不是手寫的第二份。
   * 這裡直接把「反轉」這件事本身釘住：兩邊一旦不同步就會紅。
   */
  it('SIMPLE_TO_CANONICAL 正好是 NUTRIENT_NAME_SIMPLE 的反轉', () => {
    const expected = Object.fromEntries(
      Object.entries(NUTRIENT_NAME_SIMPLE).map(([canonical, simple]) => [simple, canonical])
    );
    expect(SIMPLE_TO_CANONICAL).toEqual(expected);
    // 逆向也要成立：每個簡化名都查得回自己的 canonical 名稱
    for (const [canonical, simple] of Object.entries(NUTRIENT_NAME_SIMPLE)) {
      expect(SIMPLE_TO_CANONICAL[simple], `簡化名「${simple}」查不回「${canonical}」`).toBe(
        canonical
      );
    }
  });

  /**
   * `EN_TO_CANONICAL` 是由 `NUTRIENT_NAME_EN` 反轉並轉小寫產生的
   * （`bilingual.ts:185`）。這是「英文進邊界」那條路徑的唯一依靠：
   * 少了任一項，`normalizeNutrientFacts()` 會靜默略過該營養素。
   */
  it('EN_TO_CANONICAL 涵蓋 NUTRIENT_NAME_EN 的每一項（且一律小寫為鍵）', () => {
    for (const [canonical, en] of Object.entries(NUTRIENT_NAME_EN)) {
      const key = en.toLowerCase();
      expect(EN_TO_CANONICAL[key], `英文「${en}」沒有對應的 canonical 名稱`).toBe(canonical);
      // 鍵一律是小寫，否則模型回 `Sodium` 就查不到
      expect(key).toBe(key.toLowerCase());
    }
  });

  /**
   * 簡化名不得與既有 canonical 名稱撞名，否則 `canonicalNutrientName()`
   * 的查表順序（簡化名優先）會把某個 canonical 名稱錯改成另一個。
   */
  it('簡化名不與 canonical 名稱撞名（否則查表會誤轉）', () => {
    for (const simple of Object.keys(SIMPLE_TO_CANONICAL)) {
      expect(
        Object.prototype.hasOwnProperty.call(NUTRIENT_NAME_EN, simple),
        `簡化名「${simple}」同時是 canonical 名稱，查表順序會造成誤轉`
      ).toBe(false);
    }
  });
});

/* ==========================================================================
 * 3. 跨模組覆蓋率（檔案註解明寫「必須涵蓋」，所以這是契約）
 * ========================================================================== */

describe('身分／病症的英文表必須涵蓋各自來源的每一個 id', () => {
  /**
   * `bilingual.ts:93` 明寫「必須涵蓋 conditions.ts 的 PHYSICAL_INDICATORS 所有 id」。
   * 缺一個，英文介面就會顯示中文病名。
   */
  it('CONDITION_NAME_EN 涵蓋 PHYSICAL_INDICATORS 的每一個 id', () => {
    const missing = PHYSICAL_INDICATORS.map((c) => c.id).filter(
      (id) => !Object.prototype.hasOwnProperty.call(CONDITION_NAME_EN, id)
    );
    expect(missing, `這些病症 id 沒有英文名稱：${missing.join(', ')}`).toEqual([]);
  });

  /**
   * ★ 2026-12-03（AC-8 收尾）：原本這支測試是「容忍缺漏」的版本。
   *
   *   當時 `PROFILE_NAME_EN` 沒有 `pregnant`，而 `LearnerProfileId` 有它、
   *   `getProfilesInDataOrder()` 也會回傳它 —— 於是英文介面在孕婦身分下
   *   會看到中文「孕婦」（`server/core.ts:1260`、`server/handlers.ts:421`
   *   都走這條路）。那時測試只能釘住「缺席時安全退回 fallback」。
   *
   *   `pregnant` 補上之後，容忍版本會退化成一隻**空的**測試：
   *   pregnant 再被刪掉也不會紅。所以改成要求 100% 覆蓋。
   */
  it('PROFILE_NAME_EN 涵蓋 getProfilesInDataOrder() 的每一個 id', () => {
    const profileIds = getProfilesInDataOrder().map((p) => p.id);
    expect(profileIds).toContain('pregnant'); // 防止來源端先少了它

    const missing = profileIds.filter(
      (id) => !Object.prototype.hasOwnProperty.call(PROFILE_NAME_EN, id)
    );
    expect(missing, `這些身分 id 沒有英文名稱：${missing.join(', ')}`).toEqual([]);

    for (const id of profileIds) {
      const out = profileName(id, '（fallback）', 'en');
      expect(out, `${id} 取到的英文名稱是空的`).not.toBe('（fallback）');
      expect(out.length).toBeGreaterThan(0);
      expect(CJK.test(out), `${id} 的英文名稱含中文字：${out}`).toBe(false);
    }
  });

  it('英文介面：孕婦身分不再顯示中文（2026-12-03 修正的缺口）', () => {
    // 這條路徑是使用者真正看得到的：身分卡片與提示詞都呼叫 profileName()。
    expect(profileName('pregnant', '孕婦', 'en')).toBe('Pregnant woman');
    expect(CJK.test(profileName('pregnant', '孕婦', 'en'))).toBe(false);
    // 中文介面不受影響
    expect(profileName('pregnant', '孕婦', 'zh-TW')).toBe('孕婦');
  });

  it('未收錄的未知 id 仍安全退回 fallback（不憑空捏造英文名）', () => {
    const out = profileName('__not_a_profile__', '未知身分', 'en');
    expect(out).toBe('未知身分');
    expect(typeof out).toBe('string');
    expect(out).not.toBe('undefined');
  });
});

/* ==========================================================================
 * 4. nutrientName()
 * ========================================================================== */

describe('nutrientName：已知名稱的雙語對照', () => {
  it('英文介面：canonical 中文名 → 英文名（含 2026-10-07 補上的咖啡因）', () => {
    expect(nutrientName('鈉', 'en')).toBe('Sodium');
    expect(nutrientName('鈣', 'en')).toBe('Calcium');
    expect(nutrientName('蛋白質', 'en')).toBe('Protein');
    expect(nutrientName('飽和脂肪', 'en')).toBe('Saturated fat');
    expect(nutrientName('添加糖', 'en')).toBe('Added sugar');
    expect(nutrientName('膳食纖維', 'en')).toBe('Dietary fiber');
    expect(nutrientName('咖啡因', 'en')).toBe('Caffeine');
  });

  /**
   * ⚠️ 中文介面**不是**原樣放行：
   *   `nutrientName()` 對中文會走「難字簡化」表（`bilingual.ts:262-268`，
   *   註解：「中文會走難字簡化對照；英文走 NUTRIENT_NAME_EN」）。
   *   只有**沒有**簡化說法的項目才是原樣回傳。
   */
  it('中文介面：有簡化說法的走簡化表', () => {
    expect(nutrientName('鈉', 'zh-TW')).toBe('鹽分');
    expect(nutrientName('膳食纖維', 'zh-TW')).toBe('纖維');
    expect(nutrientName('飽和脂肪', 'zh-TW')).toBe('動物油');
    expect(nutrientName('添加糖', 'zh-TW')).toBe('糖');
  });

  it('中文介面：沒有簡化說法的原樣回傳（不可變成英文、也不可變空）', () => {
    expect(nutrientName('鈣', 'zh-TW')).toBe('鈣');
    expect(nutrientName('蛋白質', 'zh-TW')).toBe('蛋白質');
    expect(nutrientName('咖啡因', 'zh-TW')).toBe('咖啡因');
  });

  /**
   * 使用者指定的例外：碳水化合物**刻意不簡化**（`bilingual.ts:149`）。
   */
  it('碳水化合物刻意不簡化（使用者指定）', () => {
    expect(nutrientName('碳水化合物', 'zh-TW')).toBe('碳水化合物');
    expect(nutrientName('碳水化合物', 'en')).toBe('碳水化合物');
    expect(Object.prototype.hasOwnProperty.call(NUTRIENT_NAME_SIMPLE, '碳水化合物')).toBe(false);
  });

  /**
   * ★ 先 canonical 再查表（`bilingual.ts:263-266`）。
   *   快取裡可能存著簡化後的舊名稱；不先還原就會查不到而露出中文。
   */
  it('查表前會先還原成 canonical（簡化名 → 英文也查得到）', () => {
    expect(nutrientName('鹽分', 'en')).toBe('Sodium');
    expect(nutrientName('纖維', 'en')).toBe('Dietary fiber');
    expect(nutrientName('動物油', 'en')).toBe('Saturated fat');
    expect(nutrientName('糖', 'en')).toBe('Added sugar');
  });

  it('英文名稱本身也能反查（含大小寫混寫）', () => {
    expect(nutrientName('Sodium', 'en')).toBe('Sodium');
    expect(nutrientName('sodium', 'en')).toBe('Sodium');
    expect(nutrientName('ADDED SUGAR', 'en')).toBe('Added sugar');
    // 中文介面若收到英文名，也應該還原成 canonical 後給中文
    expect(nutrientName('Sodium', 'zh-TW')).toBe('鹽分');
  });

  it('未知名稱：兩種語言都原樣退回，絕不回 undefined／空字串', () => {
    for (const lang of ['en', 'zh-TW'] as const) {
      const out = nutrientName('維生素 B12', lang);
      expect(out).toBe('維生素 B12');
      expect(out).not.toBe('undefined');
      expect(typeof out).toBe('string');
      expect(out.length).toBeGreaterThan(0);
    }
  });
});

/* ==========================================================================
 * 5. unitName()
 * ========================================================================== */

describe('unitName：單位名稱', () => {
  it('英文介面：四個慣用單位換成縮寫', () => {
    expect(unitName('毫克', 'en')).toBe('mg');
    expect(unitName('公克', 'en')).toBe('g');
    expect(unitName('大卡', 'en')).toBe('kcal');
    expect(unitName('度', 'en')).toBe('mmol/L');
  });

  it('中文介面原樣回傳', () => {
    expect(unitName('毫克', 'zh-TW')).toBe('毫克');
    expect(unitName('度', 'zh-TW')).toBe('度');
  });

  it('未知單位：兩種語言都原樣退回', () => {
    expect(unitName('茶匙', 'en')).toBe('茶匙');
    expect(unitName('茶匙', 'zh-TW')).toBe('茶匙');
    // 已經是英文縮寫的不可被改動
    expect(unitName('mg', 'en')).toBe('mg');
  });

  it('英文介面下，對照表命中的單位不含中文字', () => {
    for (const zh of Object.keys(UNIT_EN)) {
      expect(CJK.test(unitName(zh, 'en'))).toBe(false);
    }
  });
});

/* ==========================================================================
 * 6. profileName() / conditionName()
 * ========================================================================== */

describe('profileName：身分名稱', () => {
  it('英文介面：已知 id → 英文名稱', () => {
    expect(profileName('senior', '長者', 'en')).toBe('Older adult');
    expect(profileName('child', '兒童', 'en')).toBe('Child aged 6 to 12');
    expect(profileName('student', '學生', 'en')).toBe('Student on a limited budget');
  });

  it('中文介面：一律使用 fallback（不查英文表）', () => {
    expect(profileName('senior', '長者', 'zh-TW')).toBe('長者');
    expect(profileName('child', '兒童', 'zh-TW')).toBe('兒童');
  });

  it('未知 id：退回 fallback，不回 undefined', () => {
    const out = profileName('no_such_profile', '神祕身分', 'en');
    expect(out).toBe('神祕身分');
    expect(out).not.toBe('undefined');
  });
});

describe('conditionName：慢性病／過敏名稱', () => {
  it('英文介面：已知 id → 英文名稱', () => {
    expect(conditionName('hypertension', '高血壓', 'en')).toBe('Hypertension');
    expect(conditionName('diabetes', '糖尿病', 'en')).toBe('Diabetes');
    expect(conditionName('peanut_allergy', '花生過敏', 'en')).toBe('Peanut allergy');
    expect(conditionName('other', '其他', 'en')).toBe('Other');
  });

  it('中文介面：一律使用 fallback', () => {
    expect(conditionName('hypertension', '高血壓', 'zh-TW')).toBe('高血壓');
    expect(conditionName('gout', '痛風', 'zh-TW')).toBe('痛風');
  });

  it('未知 id：退回 fallback，不回 undefined', () => {
    // 使用者自填的「其他：<內容>」不會命中任何鍵 —— 原樣進提示詞是刻意的
    const userDefined = '其他：對芒果過敏';
    expect(conditionName(userDefined, userDefined, 'en')).toBe(userDefined);
    expect(conditionName('no_such_condition', '未知病症', 'en')).toBe('未知病症');
  });

  it('每個收錄的病症 id 都有非空白的英文名稱', () => {
    for (const id of Object.keys(CONDITION_NAME_EN)) {
      const out = conditionName(id, '（無）', 'en');
      expect(out.trim().length, `${id} 的英文名稱是空白的`).toBeGreaterThan(0);
      expect(out).not.toBe('（無）');
    }
  });
});

/* ==========================================================================
 * 7. canonicalNutrientName()
 * ========================================================================== */

describe('canonicalNutrientName：把各種說法還原成內部 canonical 名稱', () => {
  it('canonical → 原樣（不可被簡化表誤改）', () => {
    for (const canonical of Object.keys(NUTRIENT_NAME_EN)) {
      expect(canonicalNutrientName(canonical)).toBe(canonical);
    }
  });

  it('中文簡化名 → canonical', () => {
    expect(canonicalNutrientName('鹽分')).toBe('鈉');
    expect(canonicalNutrientName('纖維')).toBe('膳食纖維');
    expect(canonicalNutrientName('動物油')).toBe('飽和脂肪');
    expect(canonicalNutrientName('糖')).toBe('添加糖');
  });

  /**
   * ★ 英文 → canonical，且**不分大小寫**。
   *   模型可能回 `Sodium` 也可能回 `sodium`（`bilingual.ts:183`）。
   */
  it('英文名 → canonical（不分大小寫）', () => {
    expect(canonicalNutrientName('Sodium')).toBe('鈉');
    expect(canonicalNutrientName('sodium')).toBe('鈉');
    expect(canonicalNutrientName('SODIUM')).toBe('鈉');
    expect(canonicalNutrientName('Dietary fiber')).toBe('膳食纖維');
    expect(canonicalNutrientName('dietary FIBER')).toBe('膳食纖維');
    expect(canonicalNutrientName('Caffeine')).toBe('咖啡因');
  });

  it('未知名稱原樣回傳（不猜、不回空字串）', () => {
    expect(canonicalNutrientName('維生素C')).toBe('維生素C');
    expect(canonicalNutrientName('Trans fat')).toBe('Trans fat');
  });

  it('空字串原樣回傳（函式有 `!name` 的守衛）', () => {
    expect(canonicalNutrientName('')).toBe('');
  });

  it('還原兩次結果不變（idempotent）', () => {
    for (const input of ['鹽分', 'Sodium', '鈉', '維生素C', '']) {
      const once = canonicalNutrientName(input);
      expect(canonicalNutrientName(once)).toBe(once);
    }
  });
});

/* ==========================================================================
 * 8. simplifyNutrientWording()
 * ========================================================================== */

describe('simplifyNutrientWording：中文難字片語 → 白話', () => {
  it('把「鈉含量」換成「鹽分含量」', () => {
    expect(simplifyNutrientWording('本產品鈉含量偏高')).toBe('本產品鹽分含量偏高');
  });

  it('把「含鈉量」換成「含鹽量」（與「鈉含量」是不同片語）', () => {
    expect(simplifyNutrientWording('含鈉量很高')).toBe('含鹽量很高');
  });

  it('把「高鈉／低鈉／鈉攝取」換成鹽分說法', () => {
    expect(simplifyNutrientWording('這款是高鈉食品')).toBe('這款是高鹽分食品');
    expect(simplifyNutrientWording('建議選低鈉版本')).toBe('建議選低鹽分版本');
    expect(simplifyNutrientWording('鈉攝取要控制')).toBe('鹽分攝取要控制');
  });

  it('把「膳食纖維／飽和脂肪／添加糖」換成白話', () => {
    expect(simplifyNutrientWording('膳食纖維很豐富')).toBe('纖維很豐富');
    expect(simplifyNutrientWording('飽和脂肪偏高')).toBe('動物油偏高');
    expect(simplifyNutrientWording('添加糖太多')).toBe('糖太多');
  });

  /**
   * ★★ 這條是這個函式存在的理由（`bilingual.ts:204-216`）：
   *   只換**明確片語**，不碰單一個「鈉」字。
   *   「L-麩酸鈉」是味精、「苯甲酸鈉」是防腐劑 —— 換成「鹽分」就是錯的。
   *   寧可漏換，也不要錯換。
   */
  it('單一個「鈉」字不改（避免把味精／防腐劑寫成鹽分）', () => {
    expect(simplifyNutrientWording('L-麩酸鈉')).toBe('L-麩酸鈉');
    expect(simplifyNutrientWording('苯甲酸鈉')).toBe('苯甲酸鈉');
    expect(simplifyNutrientWording('鈉')).toBe('鈉');
  });

  it('英文輸出不受影響', () => {
    expect(simplifyNutrientWording('Sodium content is high')).toBe('Sodium content is high');
    expect(simplifyNutrientWording('Dietary fiber')).toBe('Dietary fiber');
  });

  it('沒有命中任何片語時原樣回傳', () => {
    expect(simplifyNutrientWording('這是一段普通文字')).toBe('這是一段普通文字');
  });

  it('同一段文字裡的多個片語都會換到', () => {
    expect(simplifyNutrientWording('高鈉、添加糖與飽和脂肪')).toBe('高鹽分、糖與動物油');
  });
});

/* ==========================================================================
 * 9. simplifyNutrientWordingInFields()
 * ========================================================================== */

describe('simplifyNutrientWordingInFields：只改指定欄位', () => {
  it('改字串欄位與字串陣列欄位', () => {
    const obj: Record<string, unknown> = {
      summary: '本產品高鈉',
      bullets: ['高鈉', '添加糖偏多', '普通'],
    };
    simplifyNutrientWordingInFields(obj, ['summary', 'bullets']);

    expect(obj.summary).toBe('本產品高鹽分');
    expect(obj.bullets).toEqual(['高鹽分', '糖偏多', '普通']);
  });

  /**
   * ⚠️ 這是刻意的設計（`bilingual.ts:238-239`）：
   *   **不遞迴走訪整個物件**，否則會改到使用者自己在食育學堂打的字。
   *   不在 `fields` 名單裡的欄位一個字都不能動。
   */
  it('不在名單裡的欄位不受影響（不遞迴改使用者的輸入）', () => {
    const obj: Record<string, unknown> = {
      summary: '高鈉',
      userInput: '高鈉',
      nested: { text: '高鈉' },
      other: '飽和脂肪',
    };
    simplifyNutrientWordingInFields(obj, ['summary']);

    expect(obj.summary).toBe('高鹽分');
    expect(obj.userInput).toBe('高鈉');
    expect(obj.other).toBe('飽和脂肪');
    // 巢狀物件完全不動
    expect(obj.nested).toEqual({ text: '高鈉' });
  });

  it('缺少欄位／undefined／null 都不拋錯（obj 可以是 null）', () => {
    const obj: Record<string, unknown> = {};
    expect(() => simplifyNutrientWordingInFields(obj, ['missing', 'alsoMissing'])).not.toThrow();
    expect(obj).toEqual({});

    expect(() => simplifyNutrientWordingInFields(null, ['summary'])).not.toThrow();
    expect(() => simplifyNutrientWordingInFields(undefined, ['summary'])).not.toThrow();
  });

  it('非字串／非陣列的欄位原樣保留', () => {
    const obj: Record<string, unknown> = { n: 42, flag: true, nothing: null };
    simplifyNutrientWordingInFields(obj, ['n', 'flag', 'nothing']);
    expect(obj.n).toBe(42);
    expect(obj.flag).toBe(true);
    expect(obj.nothing).toBeNull();
  });

  it('陣列裡的非字串元素原樣保留', () => {
    const obj: Record<string, unknown> = { mixed: ['高鈉', 7, null, { x: 1 }] };
    simplifyNutrientWordingInFields(obj, ['mixed']);
    expect(obj.mixed).toEqual(['高鹽分', 7, null, { x: 1 }]);
  });

  it('空的欄位名單 → 什麼都不改', () => {
    const obj: Record<string, unknown> = { summary: '高鈉' };
    simplifyNutrientWordingInFields(obj, []);
    expect(obj.summary).toBe('高鈉');
  });
});

/* ==========================================================================
 * 10. 健壯性：怪輸入不得拋錯
 * ========================================================================== */

describe('健壯性：任何字串輸入都不得拋錯，且一定回傳字串', () => {
  /** 涵蓋空字串、純空白、超長字串、CJK+ASCII 混合、emoji、換行。 */
  const WEIRD_INPUTS: readonly string[] = [
    '',
    ' ',
    '   \t\n  ',
    'A'.repeat(10000),
    '混CJK和ASCII text 123',
    '😀🍎',
    '\u0000\u200b\ufeff',
    // ⚠️ 這兩個是**字串**輸入，不是 JS 的 undefined。
    //    函式把它們原樣回傳是正確的（passthrough），所以下面
    //    「不得吐出 undefined」那條斷言要把它們排除 —— 詳見該處說明。
    'undefined',
    'null',
  ];

  /**
   * 上面那兩個哨兵字串：使用者真的可能送進來（例如把字串 "undefined"
   * 當成營養素名），原樣回傳才是正確行為。
   * 「不得吐出 undefined」測的是**查表失敗時憑空生出的** undefined，
   * 所以要用非哨兵的輸入去驗。
   */
  const REAL_LOOKUP_MISSES: readonly string[] = ['', ' ', '混CJK和ASCII text 123', '維生素 B12'];

  /**
   * 執行 `run` 並斷言它不拋錯，同時回傳結果。
   *
   * 寫成 helper 而不是先 `let out; expect(fn).not.toThrow()` 再讀 `out`：
   * 後者 TS 會正確地抱怨「變數可能在賦值前被使用」（`expect` 內的賦值
   * 對控制流分析不可見），而且拋錯時訊息也更清楚。
   */
  function expectNoThrow<T>(label: string, run: () => T): T {
    try {
      return run();
    } catch (e) {
      throw new Error(`${label} 拋錯了：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 回傳值必須是字串的函式（單一參數版本）。 */
  const STRING_FNS: ReadonlyArray<readonly [string, (s: string) => string]> = [
    ['canonicalNutrientName', (s) => canonicalNutrientName(s)],
    ['simplifyNutrientWording', (s) => simplifyNutrientWording(s)],
  ];

  for (const [fnName, fn] of STRING_FNS) {
    it(`${fnName}：怪輸入不拋錯，且回傳字串`, () => {
      for (const input of WEIRD_INPUTS) {
        const out = expectNoThrow(`${fnName}(${JSON.stringify(input.slice(0, 20))})`, () =>
          fn(input)
        );
        expect(typeof out).toBe('string');
      }
    });
  }

  /** 取名稱的函式：兩種語言都要安全，且永不回 "undefined"。 */
  const NAMED_FNS: ReadonlyArray<readonly [string, (s: string, lang: 'en' | 'zh-TW') => string]> = [
    ['nutrientName', (s, lang) => nutrientName(s, lang)],
    ['unitName', (s, lang) => unitName(s, lang)],
    ['profileName', (s, lang) => profileName(s, s, lang)],
    ['conditionName', (s, lang) => conditionName(s, s, lang)],
  ];

  for (const [fnName, fn] of NAMED_FNS) {
    it(`${fnName}：怪輸入不拋錯，且一定回傳字串`, () => {
      for (const lang of ['en', 'zh-TW'] as const) {
        for (const input of WEIRD_INPUTS) {
          const out = expectNoThrow(
            `${fnName}(${JSON.stringify(input.slice(0, 20))}, '${lang}')`,
            () => fn(input, lang)
          );
          expect(typeof out, `${fnName} 沒有回傳字串`).toBe('string');
        }
      }
    });

    /**
     * ★ 真正要釘住的契約：**查表失敗**時安全退回輸入值，
     *   而不是回傳 undefined 讓畫面出現空白或 `"undefined"`。
     *
     *   注意不能用字串 `'undefined'` 當輸入來測 —— 那是使用者送進來的
     *   合法字串，原樣回傳本來就正確（會讓這條斷言誤紅）。
     */
    it(`${fnName}：查表失敗時不會憑空生出 "undefined"`, () => {
      for (const lang of ['en', 'zh-TW'] as const) {
        for (const input of REAL_LOOKUP_MISSES) {
          const out = fn(input, lang);
          expect(out, `${fnName}(${JSON.stringify(input)}, '${lang}') 回了 "undefined"`).not.toBe(
            'undefined'
          );
          // 退回輸入值本身（不是空字串、不是別的語言）
          expect(out, `${fnName} 沒有原樣退回輸入值`).toBe(input);
        }
      }
    });

    it(`${fnName}：輸入字串 "undefined"／"null" 原樣回傳（那是使用者資料）`, () => {
      for (const lang of ['en', 'zh-TW'] as const) {
        expect(fn('undefined', lang)).toBe('undefined');
        expect(fn('null', lang)).toBe('null');
      }
    });
  }

  it('simplifyNutrientWordingInFields：怪輸入不拋錯', () => {
    for (const input of WEIRD_INPUTS) {
      const obj: Record<string, unknown> = { text: input, list: [input, input] };
      expect(() => simplifyNutrientWordingInFields(obj, ['text', 'list'])).not.toThrow();
      expect(typeof obj.text).toBe('string');
      expect(Array.isArray(obj.list)).toBe(true);
    }
  });
});
