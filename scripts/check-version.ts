/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 版本號一致性檢查（App version check）— 2026-11-30
 * ============================================================================
 *
 * 【為什麼一定要有這支】
 *   這個專案的版本號原本散在三處，而且**三個數字都不一樣**：
 *     `package.json`             → "0.1.0"
 *     `android/app/build.gradle` → versionName "1.0"
 *     App 內的開發者面板         → 完全沒有版本可看
 *
 *   於是「我手機上裝的是哪一版？」只能靠 APK 檔名上的日期猜，
 *   而檔名日期是**建置日**、不是版本 —— 同一天重build兩次檔名一樣，
 *   不同天 build 同一個 commit 檔名不同。
 *
 *   2026-11-30 起改成單一來源 `version.properties`，其餘全部派生。
 *   這支腳本釘住「派生」這一步真的成立：只要有人手改 package.json
 *   或 gradle 的版本字串，這裡就會失敗。
 *
 * 【檢查什麼】
 *   1. `version.properties` 本身格式正確（x.y.z、code 正整數）
 *   2. `package.json` 的 version 與檔案一致
 *   3. `android/app/build.gradle` 真的是**從檔案讀**，而不是寫死數字
 *      （寫死 `versionCode 1` 這種檢查會失敗 —— 那正是這次要修的東西）
 *   4. `src/components/DeveloperPanel.tsx` 有讀 `x-app-version` meta
 *   5. `vite.config.ts` 註冊了 `appVersionPlugin`
 *
 * ⚠️ 這裡**只檢查原始碼**，不看已建置的產物。
 *    產物一致性由 `scripts/check-consistency.ts` 負責（要比對線上與 APK）。
 *
 * 用法：npx tsx scripts/check-version.ts
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readAppVersion } from './build-stamp.mjs';

const ROOT = process.cwd();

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

function read(rel: string): string {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) return '';
  return readFileSync(abs, 'utf8');
}

console.log('── 1. version.properties 本身 ──');

let version: { name: string; code: number } | null = null;
try {
  version = readAppVersion(ROOT);
  check('檔案存在且格式正確', true);
  console.log(`     → V${version.name}（versionCode ${version.code}）`);
} catch (err) {
  check('檔案存在且格式正確', false, `— ${(err as Error).message}`);
}

console.log('── 2. package.json 是否同步 ──');

const pkgRaw = read('package.json');
let pkgVersion = '';
try {
  pkgVersion = JSON.parse(pkgRaw).version ?? '';
} catch {
  pkgVersion = '';
}
check('package.json version 與 version.properties 一致', !!version && pkgVersion === version.name, `— package.json 是 "${pkgVersion || '讀不到'}"，version.properties 是 "${version?.name ?? '讀不到'}"`);
// 提醒：兩邊不同步時，`npm run ship` 建出來的 APK 會與 npm 顯示的版本不同，
// 而這件事**不會有任何錯誤訊息**。

console.log('── 3. Android 端是否真的從檔案讀（不是寫死）──');

const gradle = read('android/app/build.gradle');
check('gradle 有讀 version.properties', /version\.properties/.test(gradle));
check('versionName 取自變數（非寫死字串）', /versionName\s+appVersionName/.test(gradle) && !/versionName\s+"[\d.]+"/.test(gradle));
check('versionCode 取自變數（非寫死數字）', /versionCode\s+appVersionCode/.test(gradle) && !/^\s*versionCode\s+\d+\s*$/m.test(gradle));
// ⚠️ 這條刻意檢查「沒有寫死」：`versionCode 1` 這種寫法會讓每次改版都忘了加，
//    而 Android 用 versionCode 判斷新舊 —— 沒加就等於「不能覆蓋安裝」。

console.log('── 4. 前端是否顯示版本 ──');

const panel = read('src/components/DeveloperPanel.tsx');
check('開發者面板讀 x-app-version meta', /x-app-version/.test(panel));
check('面板有 dev.appVersion 那一列', /dev\.appVersion/.test(panel));

const vite = read('vite.config.ts');
check('vite 註冊 appVersionPlugin', /appVersionPlugin\(\)/.test(vite));
check(
  'appVersionPlugin 不是 build-only（開發模式也要有版本）',
  !/name:\s*'labelbuddy-app-version'[\s\S]{0,200}?apply:\s*'build'/.test(vite)
);

console.log('── 5. 翻譯鍵存在 ──');

const i18n = read('src/i18n/translations.ts');
const zhCount = (i18n.match(/'dev\.appVersion':/g) ?? []).length;
check('dev.appVersion 有中文與英文兩份', zhCount === 2, `— 找到 ${zhCount} 處`);

console.log(`\n結果：${pass} 通過 / ${fail} 失敗`);
process.exit(fail > 0 ? 1 : 0);
