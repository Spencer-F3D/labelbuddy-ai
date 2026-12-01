/**
 * 數值輸入的正規化與驗證。
 *
 * 【為什麼需要這個檔案】
 *
 * 先前的寫法是 `!Number.isFinite(Number(indicators[f]))` —— 看起來很嚴謹，
 * 但 `Number()` 的轉型規則裡有三個洞，剛好都是使用者「什麼都沒填」的樣子：
 *
 *   Number(null)      === 0     ← ⚠️
 *   Number('')        === 0     ← ⚠️
 *   Number('   ')     === 0     ← ⚠️（全空白）
 *   Number(undefined) === NaN   ← 這個才會被擋下來
 *
 * 也就是說，前端把欄位清空後送出 `null`，後端會**當成 0 收下**：
 *
 *   - `analyze-indicators`：收縮壓 0／舒張壓 0 會被規則引擎判成
 *     「血壓正常偏低」甚至是危急值，然後用很肯定的語氣告訴使用者。
 *   - `analyze-label` 的 vitals：血糖 0 會被寫進提示詞，模型只能照著 0 解釋。
 *
 * 「把空值當成 0」是這一類 bug 的共同結構：**沒有錯誤訊息、結果看起來很合理**。
 * 使用者不會知道系統拿 0 去算了，只會覺得「這個 App 說我血壓 0 很低」。
 *
 * 【這裡的規則】
 *   1. `null` / `undefined` / 空字串 / 全空白 → 一律視為「沒有值」
 *      （呼叫端再決定是「必填，報 400」還是「選填，忽略」）。
 *   2. 字串必須長得像數字才會被轉型：允許前後空白、正負號、小數點，
 *      不接受 `12abc`／`1,200`／`NaN`／`Infinity`／`0x10` 這種 `Number()` 會
 *      偷偷接受或部分接受的寫法。
 *   3. 布林值、物件、陣列 → 沒有值（`Number(true) === 1` 同樣是陷阱）。
 *   4. 種類上的錯誤（字串但不像數字）與「沒有值」都回傳 `null`，
 *      呼叫端不需要區分兩者 —— 對使用者來說要做的事完全一樣（重填）。
 *
 * 【為什麼不直接改 `Number()` 的呼叫處】
 *   同一個錯誤模式在 handler 裡出現 4 次（三個必填、一個選填）。
 *   一個地方修、三個地方漏，正是這種 bug 反覆出現的原因，
 *   所以抽成單一函式並加上單元測試。
 */

/** 允許的字串形式：可選正負號 + 整數或小數。刻意不接受千分位逗號與十六進位。 */
const NUMERIC_STRING_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * 把使用者輸入轉成有限數值。
 *
 * @returns 有效數字，或 `null` 代表「沒有值／不是數字」。
 */
export function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    // NaN / Infinity 都不是可用的身體指標數值。
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') {
    // null、undefined、boolean、object、array —— 全部視為沒有值。
    // 特別注意 boolean：Number(true) === 1，那會讓 `systolicBp: true`
    // 變成血壓 1，比 0 更莫名其妙。
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!NUMERIC_STRING_RE.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * 會被納入快取鍵的量測數值欄位。
 *
 * 為什麼是這四個：它們會**改變結論**（血壓 158 與 118 對同一包泡麵的建議
 * 完全不同），所以必須進入快取鍵；`symptoms`／`ageGroup` 那些字串欄位
 * 不進鍵，是因為它們本來就不會傳進 `analyze-label`（設定頁已移除）。
 */
export const VITALS_FINGERPRINT_FIELDS = ['systolicBp', 'diastolicBp', 'heartRate', 'bloodSugar'] as const;

/**
 * 找出 `vitals` 裡「有帶但讀不成數字」的欄位。
 *
 * 只回報「明確帶了、卻不是有效數字」的欄位；沒帶的欄位不算錯
 * （`analyze-label` 的 vitals 是選填的）。
 */
export function invalidVitalsFields(vitals: Record<string, unknown>): string[] {
  return VITALS_FINGERPRINT_FIELDS.filter(
    (f) => vitals[f] !== undefined && parseFiniteNumber(vitals[f]) === null
  ).map((f) => `vitals.${f}`);
}

/**
 * 量測數值的快取指紋。
 *
 * 【為什麼需要】
 *   原本的快取鍵只有 ocrText + conditions + profile + mode + lang。
 *   同一個人用**不同血壓**掃同一包餅乾，第二次直接吃到第一次的快取，
 *   回傳「以你當時的血壓來說…」的舊結論，而且 `cached: true` 看起來正常。
 *
 * 【為什麼要正規化】
 *   `"158"` 與 `158` 是同一件事，指紋必須相同，否則同一份資料會產生兩個鍵，
 *   快取命中率莫名其妙地掉一半 —— 這種「快取好像變慢但沒壞」最難查。
 *
 * 【沒帶 vitals 時回傳 'none'】
 *   固定字串讓「本來就不帶 vitals 的請求」鍵值保持穩定，
 *   不會因為這次改動讓既有快取全部失效一次。
 */
export function vitalsCacheFingerprint(vitals: unknown): string {
  if (!vitals || typeof vitals !== 'object' || Array.isArray(vitals)) return 'none';
  const v = vitals as Record<string, unknown>;
  return [
    ...VITALS_FINGERPRINT_FIELDS.map((f) => `${f}:${parseFiniteNumber(v[f]) ?? '-'}`),
    `unit:${v.bloodSugarUnit === 'mg/dL' ? 'mg/dL' : 'mmol/L'}`,
    `timing:${v.bloodSugarTiming === 'post_meal' ? 'post_meal' : 'fasting'}`,
  ].join('|');
}
