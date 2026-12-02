/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 一致性驗證：GitHub ／ 線上 ／ 桌面 APK 必須是同一版（2026-10-04）
 * ============================================================================
 *
 * 【為什麼一定要有這支】
 *   使用者原話：「不管是你還是另一個 AI，做了改動便要保證線上／GitHub／APK
 *   三者要一致。」
 *
 *   實際踩過：APK 建好了，但裡面的 JS bundle 是**上一個版本**
 *   （`index-NGW5Huur.js`），而線上已經換成新的（`index-9t5DLi1e.js`）。
 *   這種事**不會有任何錯誤訊息** —— 只有向評審展示時才會發現。
 *
 * 【怎麼判斷「一致」】
 *   建置時（`vite.config.ts` 的 `buildStampPlugin`）會把一個指紋寫進
 *   `dist/index.html`：
 *     <meta name="x-build-id" content="d3e353a+9f2c1a4b7e30">
 *   `cap sync` 會把整個 `dist/` 複製進 Android 專案，所以 APK 也帶著它；
 *   線上網站同理。指紋的組成見 `scripts/build-stamp.mjs` 的檔頭。
 *
 *   這支腳本做四件事：
 *     ① GitHub：工作區乾淨（沒有未提交的變更）＋ 本機 `main` == `origin/main`
 *     ② 本機 `dist`：指紋 == 目前原始碼算出來的指紋；bundle 的 sha256
 *     ③ 線上：首頁的指紋一致，且下載回來的 bundle 的 sha256 與本機相同
 *     ④ APK：解開桌面最新的 APK，指紋一致，bundle 的 sha256 與本機相同
 *
 *   ★ 為什麼要比 **sha256** 而不只比檔名：
 *     檔名是建置工具算出來的內容雜湊，正常情況下會一致 ——
 *     但「檔名一樣、內容不同」是可能的（例如手動改過 dist 裡的檔案）。
 *     真正的一致性只有比內容才算數。
 *   ★ 為什麼**不靠時間**判斷新舊：
 *     時間只能證明「檔案被寫過」。複製、checkout、切分支都會改時間；
 *     本專案已經吃過一次「時間對了但內容是舊的」的虧。
 *
 * 【判準的輕重（2026-10-04 定案）】
 *   ❌ 失敗（真的不一致）：
 *     · 三個產物的**原始碼內容指紋**不同 → App 內容不一樣
 *     · bundle 的 sha256 不同 → 同上
 *     · 產物是用**未提交**的內容建置的（帶 `-dirty`）
 *   ⚠️ 警告（不算失敗）：
 *     · 只有建置指紋裡的 **commit 雜湊**不同。
 *       這個工作區**同時有兩個 AI 在提交** —— 對方提交一份文件，
 *       我方剛建好的產物立刻變成「上一個 commit」。
 *       若把這當成失敗，檢查會**永遠是紅的**，而紅的原因與 App 無關
 *       → 久了沒人看它，真正的保證反而死掉。
 *       內容指紋相同就代表三者是**同一份程式碼**（那段期間的 commit
 *       沒動到 App 內容，否則指紋就會不同）。
 *   → 要嚴格語意（每個 commit 都必須重新同步）：加 `--strict-commit`。
 *
 * 用法：npm run check:consistency
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { APP_VERSION_META_NAME, BUILD_ID_META_NAME, computeBuildStamp, readAppVersion } from './build-stamp.mjs';
import { readBuildIdFromHtml, readZipEntry } from './lib/zip.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP_URL = process.env.APP_URL || 'https://app.labelbuddy-ai.workers.dev';
const DESKTOP = path.join(homedir(), 'Desktop');

/**
 * `--strict-commit`：把「建置時的 commit 與目前 HEAD 不同」也視為失敗。
 * 預設是**警告**（見 `warnOnly` 的說明）—— 這個工作區同時有多個 AI 在提交，
 * 嚴格語意會讓檢查永遠是紅的。
 *
 * ⚠️⚠️ 但這個旗標**不能和 `--ci` 一起用**（2026-12-02 修）。
 *
 * 【為什麼】`--strict-commit` 的語意是「線上產物等於此刻的 HEAD」。那個語意只在
 *   **本機 ship 完的那一刻**成立 —— ship 是自己建置、自己部署、自己驗證的原子動作。
 *   放進 CI 就變成自相矛盾：任何一次「只改文件」的提交（README、AI_COLLAB、這個
 *   腳本自己的註解）都會讓「線上建置的 commit ≠ HEAD」，於是那條檢查永遠是紅的。
 *   實測就發生過：推 `.github/workflows/ci.yml` 時 consistency job 失敗，內容指紋
 *   `aa6ce0226537` 完全相同（同一份程式碼），只因為 commit 從 `04bb75a` 變成
 *   `3c15f2f` 就被判失敗 —— 那不是不一致，是判準放錯地方。
 *
 *   而「永遠紅的檢查」最後一定會被加 `|| true` 或直接刪掉，那就等於沒有檢查
 *   （跟原本那行 `const status = '';` 是同一種病）。所以這裡**強制**：兩個旗標
 *   同時出現就報錯結束，不讓它被誤加回 CI。
 */
/**
 * `--ci`：只在原始碼可觀測的範圍內判定（AC-4）。
 *
 * 【為什麼需要這個模式】
 *   GitHub Actions 的 runner 上沒有 `dist/`（建置產物不進版控）也沒有
 *   `桌面/營養放大鏡_*.apk`（APK 是在開發機上手動建的）。
 *   直接跑本腳本會得到 8 項「產物不存在」的失敗 —— 那不是「不一致」，
 *   是「這個環境看不到那些東西」。
 *
 *   ★ 兩者的差別很重要：一個在 CI 永遠紅的檢查，最後一定會被人加
 *     `|| true` 或直接刪掉。那就等於沒有檢查（和本腳本原本那個
 *     `const status = ''` 是同一種病）。
 *
 *   所以 `--ci` 只保留**在 runner 上真的能判斷**的項目：
 *     · 工作區乾淨、main 已推送（checkout 後必然成立，但仍要驗）
 *     · 線上 Worker 的建置指紋／版本 vs 目前 HEAD ← **真正有價值的部分**
 *   其餘（本機 dist、APK）明確標成「⏭️ 此環境不適用」，且**不算通過**。
 */
const CI_MODE = process.argv.includes('--ci');
const STRICT_COMMIT_REQUESTED = process.argv.includes('--strict-commit');

if (CI_MODE && STRICT_COMMIT_REQUESTED) {
  console.error(
    '\n  ❌ --ci 與 --strict-commit 不能同時使用。\n' +
      '     · --strict-commit 的語意是「線上等於此刻的 HEAD」，只在「本機 ship 完」時成立。\n' +
      '     · 在 CI 裡它會讓任何純文件提交都變成紅燈（內容指紋相同也一樣）—— 永遠紅的檢查等於沒有檢查。\n' +
      '     · CI 請只帶 --ci；嚴格語意留給 npm run ship 第 6 步。\n'
  );
  process.exit(2);
}

const STRICT_COMMIT = STRICT_COMMIT_REQUESTED;
/** APK 的命名模式（與 `build-apk.mjs` 的清理邏輯一致） */
const APK_PATTERNS = [/^營養放大鏡_.*\.apk$/i, /^LabelBuddyAI_.*\.apk$/i];

let pass = 0;
let fail = 0;
let warn = 0;
/** `--ci` 下「此環境不適用」的項目數（不算通過，也不算失敗） */
let skipped = 0;
function check(name: string, cond: boolean, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}
/**
 * 警告（不算失敗）。
 *
 * ★ 為什麼需要「警告」這個等級（2026-10-04，與另一個 AI 同時提交時發現）：
 *   建置指紋含 commit 雜湊，所以「任何 commit 都要重新同步」。
 *   但這個工作區**同時有兩個 AI 在提交** —— 對方提交一份文件時，
 *   我方剛建好的產物就立刻變成「上一個 commit」。
 *   若把「commit 不同」當成失敗，這個檢查會**永遠是紅的**，
 *   而紅的原因卻與 App 內容無關 → 久了就沒人看它，真正的保證反而死掉。
 *
 *   → 判準改成：
 *     · **原始碼內容指紋**不同 → ❌ 失敗（這是真的不一致：App 內容不一樣）
 *     · bundle 的 sha256 不同   → ❌ 失敗（同上）
 *     · 只有 commit 雜湊不同    → ⚠️ 警告（三個產物是**同一份程式碼**，
 *        只是建置時的 commit 較早；那段期間的 commit 沒動到 App 內容，
 *        否則指紋就會不同）
 *   ★ 想要嚴格語意（每個 commit 都必須重新同步）→ 加 `--strict-commit`。
 */
function warnOnly(name: string, extra = '') {
  if (STRICT_COMMIT) {
    fail++;
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}（--strict-commit）`);
    return;
  }
  warn++;
  console.log(`  ⚠️  ${name}${extra ? ` — ${extra}` : ''}`);
}
/**
 * `--ci` 下標記「此環境不適用」。
 * ⚠️ 刻意**不**計入 pass —— 看不到不等於通過。
 */
function skipSection(name: string, why: string) {
  skipped++;
  console.log(`  ⏭️  ${name} — ${why}`);
}
function section(title: string) {
  console.log(`\n── ${title} ──`);
}

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

/**
 * 把建置指紋拆成「commit」與「原始碼內容雜湊」。
 * 格式：`<commit>[-dirty]+<內容雜湊>`（見 `scripts/build-stamp.mjs`）
 */
function parseBuildId(
  id: string | null
): { commit: string; fingerprint: string; dirty: boolean } | null {
  if (!id) return null;
  const m = id.match(/^([0-9a-zA-Z]+)(-dirty)?\+(.+)$/);
  if (!m) return null;
  return { commit: m[1], fingerprint: m[3], dirty: !!m[2] };
}

/**
 * 從 HTML 取出建置指紋。
 * ⚠️ 實作已抽到 `scripts/lib/zip.mjs`（與 `build-apk.mjs` 共用），
 *    這裡只做參數綁定 —— 避免兩處各有一份解析邏輯而分歧。
 */
function readBuildId(html: string): string | null {
  return readBuildIdFromHtml(html, BUILD_ID_META_NAME);
}

/**
 * ★ 版本號（`x-app-version`）—— 2026-11-30 新增。
 *
 * 【為什麼要在「一致性檢查」裡另外比這個】
 *   建置指紋（`x-build-id`）回答的是「三個產物是不是同一份程式碼」，
 *   但它**含 commit**，所以每提交一次文件就變 → 判準刻意放寬成「內容指紋相同即可」。
 *
 *   版本號（`V1.0.0`）回答的是**使用者問的那個問題**：「我手上這個是哪一版」。
 *   它只隨 `version.properties` 變動，所以可以、也應該嚴格比對：
 *   三個產物的版本號**必須一字不差**，沒有「內容相同所以算過」這種彈性。
 *
 *   實際會踩到的情況：改完 `version.properties` 只 rebuild 了 dist，
 *   忘了重新部署線上或重打 APK → 使用者下載到的仍是舊版本號，
 *   而建置指紋檢查**不會**發現（內容指紋只納入 FINGERPRINT_PATHS 的原始碼）。
 */
function readAppVersionMeta(html: string): string | null {
  return readBuildIdFromHtml(html, APP_VERSION_META_NAME);
}

/**
 * 比對單一產物的版本號。
 *
 * @param expected 期望的字串（含 `V` 前綴，例如 `V1.0.0`）
 * @returns 該產物的版本字串（供最後彙總）
 */
function compareAppVersion(label: string, raw: string | null, expected: string): string | null {
  if (!raw) {
    check(`${label} 有版本號標記`, false, '沒有 x-app-version → 這是加版本號之前的舊產物，要重新建置');
    return null;
  }
  check(
    `${label} 的版本號是 ${expected}`,
    raw === expected,
    `是 ${raw} → version.properties 改了但這個產物沒重建／沒部署`
  );
  return raw;
}

/**
 * 比對一個產物的建置指紋。
 *
 * @returns 該產物的 commit（供最後彙總警告用；null = 沒有指紋）
 */
function compareStamp(
  label: string,
  rawId: string | null,
  expected: { commit: string; fingerprint: string }
): string | null {
  if (!rawId) {
    check(`${label} 有建置指紋`, false, '沒有指紋 → 這是加了指紋之前的舊版，要重新建置');
    return null;
  }
  const art = parseBuildId(rawId);
  if (!art) {
    check(`${label} 的建置指紋格式正確`, false, `看不懂：${rawId}`);
    return null;
  }

  // ① 內容指紋 —— 硬性判準
  check(
    `${label} 的原始碼指紋等於目前原始碼（${expected.fingerprint}）`,
    art.fingerprint === expected.fingerprint,
    `是 ${art.fingerprint} → App 內容不同，要重新建置／部署`
  );
  // ② 用髒的工作區建置出來的產物 —— 對應不到任何 commit
  check(`${label} 不是用未提交的內容建置的（沒有 -dirty）`, !art.dirty, '是 -dirty → 請重新建置');

  // ③ commit 只差在建置時間 —— 軟性
  if (art.commit !== expected.commit) {
    warnOnly(
      `${label} 建置於 commit ${art.commit}，目前是 ${expected.commit}`,
      art.fingerprint === expected.fingerprint
        ? '內容指紋相同 → 三個產物仍是同一份程式碼，只是有人在那之後又提交了（若動到 App 內容，指紋就會不同）'
        : '（內容指紋也不同，見上面的 ❌）'
    );
  }
  return art.commit;
}

/** 從 HTML 取出主要 JS bundle 的檔名（例如 `assets/index-9t5DLi1e.js`） */
function readBundlePath(html: string): string | null {
  const m = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
  return m ? m[0] : null;
}

/**
 * 從 ZIP（APK 就是 ZIP）取出單一檔案的內容。
 *
 * ⚠️ 實作已抽到 `scripts/lib/zip.mjs`（與 `build-apk.mjs` 共用）。
 *    **不要在這裡重新實作** —— 見 `scripts/lib/zip.mjs` 檔頭的說明。
 */

/** 找出桌面最新的 APK */
function findNewestApk(): string | null {
  let entries: string[];
  try {
    entries = readdirSync(DESKTOP);
  } catch {
    return null;
  }
  const apks = entries
    .filter((n) => APK_PATTERNS.some((re) => re.test(n)))
    .map((n) => path.join(DESKTOP, n))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return apks[0] ?? null;
}

/**
 * ★★ 讀取 git 的輸出 —— **一定要用檔案重導，不能接管 stdout**。
 *
 * 【為什麼】（2026-10-04 由另一個 AI 實測後回報）
 *   原本寫法是 `execFileSync('git', args, { encoding:'utf8', stdio:['ignore','pipe','pipe'] })`
 *   ＝把 stdout 接管成 pipe。在這個沙箱環境裡那會**直接失敗**：
 *     `EBUSY spawnSync …`
 *   而且不只 git —— `cmd.exe`／`python.exe`／`node.exe` **任何執行檔都一樣**。
 *   不是程式的問題，是「接管 stdio」這件事本身被擋。
 *   （`build-apk.mjs` 一直用 `stdio:'inherit'` 所以從來沒踩到。）
 *
 * 【為什麼這個 bug 很陰險】
 *   失敗時下面 `try/catch` 會接住 → `pushed` 恆為 false →
 *   驗證報告永遠說「本機 main 沒推上 GitHub」。
 *   實際 `git status -sb` 顯示 `## main...origin/main`（完全同步）——
 *   也就是**驗證工具自己在說謊**。
 *
 * → 改用 `stdio:'inherit'` ＋ `> 檔案` 重導，再讀檔。
 *   這樣在這台機器上可讀，在其他環境也一樣可讀。
 */
/**
 * ★★ 讀取 git 狀態 —— **直接讀 `.git` 裡的 ref 檔，不 spawn 任何程序**。
 *
 * 【為什麼不走 `git rev-parse`】（2026-10-04 實測，兩層坑）
 *   ① 這個沙箱環境**擋掉「接管子程序 stdio」**：
 *      `execFileSync(…, { stdio:['ignore','pipe','pipe'] })` 直接回 `EBUSY`，
 *      任何執行檔都一樣（git／cmd／python／node）。
 *      失敗後被 try/catch 接住 → `pushed` 恆為 false →
 *      報告永遠說「本機 main 沒推上 GitHub」，
 *      但 `git status -sb` 明明顯示 `## main...origin/main`。
 *      ★ **驗證工具自己在說謊**，比不驗證更糟。
 *   ② 改用 `stdio:'inherit'` ＋ `> 檔案` 重導之後，換成
 *      `cmd.exe /d /s /c … > "C://…"` 這條路徑本身的引號／反斜線出問題。
 *
 *   → 兩個都不要了。直接讀檔，**零子程序**，在任何環境都成立：
 *      HEAD 是 `ref: refs/heads/main` 這種符號引用，要再追一層；
 *      分支可能被 pack 進 `packed-refs`，所以要有後備。
 */
/**
 * ★★ 讀取工作區狀態（有沒有未提交的變更）。
 *
 * 【為什麼一定要真的去問 git】（AC-4，2026-12-01）
 *   原本這裡是 `const status = '';` —— 一個**寫死的空字串**，
 *   於是「工作區乾淨」永遠成立、永遠印 ✅。
 *   那不是「檢查通過」，是**沒有檢查**。
 *   而這個假綠燈的代價很高：`ship-all.mjs` 步驟 0 才是真的在擋，
 *   所以「先跑 check:consistency 看起來沒問題，再跑 ship 才被擋」——
 *   驗證工具給了一個與事實相反的結論。
 *
 * 【為什麼用 execFileSync 而不是讀檔】
 *   ref 可以讀檔（readGitRef），但 status 是 git 算出來的（比對 index／工作區／
 *   ignore 規則），沒有等價的檔案可讀。所以只能呼叫 git。
 *   2026-12-01 實測 `stdio:['ignore','pipe','pipe']` 在這個環境可用；
 *   若哪天又被擋，catch 會讓它變成「無法判斷」而不是「乾淨」。
 *
 * 【失敗時為什麼是警告不是失敗】
 *   非 git 目錄（例如從 tarball 解開）無法判斷，那不是「不一致」。
 *   但**只回傳 null 讓呼叫端自己決定**，不在這裡吞掉。
 */
function readWorktreeStatus(): string | null {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim();
  } catch {
    return null;
  }
}

function readGitRef(refPath: string): string {
  const loose = path.join(ROOT, '.git', refPath);
  if (existsSync(loose)) {
    const v = readFileSync(loose, 'utf8').trim();
    // HEAD 是「ref: refs/heads/main」→ 再追一層
    if (v.startsWith('ref: ')) return readGitRef(v.slice(5).trim());
    return v;
  }
  const packed = path.join(ROOT, '.git', 'packed-refs');
  if (existsSync(packed)) {
    for (const line of readFileSync(packed, 'utf8').split('\n')) {
      if (line.startsWith('#') || !line.trim()) continue;
      const [sha, name] = line.trim().split(' ');
      if (name === refPath) return sha;
    }
  }
  return '';
}

/* ═══════════════════════════════════════════════════════════════════════ */

/**
 * lockfile 版本比對（2026-12-01，AC-3）。
 *
 * 【為什麼要放在這支而不是只放 check-version】
 *   `check-version` 管的是**原始碼**，`check-consistency` 管的是**三管道產物**。
 *   但 lockfile 是「產物會被重現」的前提：`npm ci` 完全照 lockfile 裝，
 *   lockfile 說 1.0.0 而 version.properties 說 1.0.1 時，
 *   CI 的安裝紀錄與實際版本就對不上 —— 而這不會有任何錯誤訊息。
 *
 *   兩個地方都檢查是刻意的重複：`ship-all` 的第 1 步只跑 check-version，
 *   第 6 步才跑本支；中間的建置與部署若出問題，這裡是最後一道。
 */
function checkLockfileVersion(name: string, expectedName: string) {
  const lockPath = path.join(ROOT, 'package-lock.json');
  if (!existsSync(lockPath)) {
    check(name, false, '找不到 package-lock.json');
    return;
  }
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    const top = lock.version ?? '';
    const root = lock.packages?.['']?.version ?? '';
    const ok = top === expectedName && root === expectedName;
    check(name, ok, ok ? '' : `根 "${top || '讀不到'}" / packages[""] "${root || '讀不到'}"，應為 "${expectedName}"`);
  } catch (e) {
    check(name, false, `package-lock.json 解析失敗：${String((e as Error)?.message ?? e).split('\n')[0]}`);
  }
}

console.log('='.repeat(66));
console.log('  一致性驗證：GitHub ／ 線上 ／ 桌面 APK');
console.log('='.repeat(66));

// ── 0. 基準：目前原始碼應該是什麼指紋 ─────────────────────────────────
const expected = computeBuildStamp(ROOT);
console.log(`\n  目前原始碼指紋：${expected.id}`);

// 版本號（與指紋不同：這個不含 commit，所以可以嚴格比對，見 readAppVersionMeta 的說明）
const appVersion = readAppVersion(ROOT);
const expectedVersion = `V${appVersion.name}`;
console.log(`  目前版本號：${expectedVersion}（versionCode ${appVersion.code}）`);
checkLockfileVersion('package-lock.json 根版本與 version.properties 一致', appVersion.name);

/* ── 1. GitHub ───────────────────────────────────────────────────────── */
section('1. GitHub（原始碼）');

let worktreeClean = false;
let pushed = false;
try {
  const status = readWorktreeStatus();
  if (status === null) {
    // 讀不到 ≠ 乾淨。這裡刻意留下「無法判斷」的痕跡，且不讓 worktreeClean 變 true
    // （下面的「本機 main 已推上 GitHub」仍會單獨判斷）。
    console.log('  ⚠️  無法讀取工作區狀態（不是 git repo 或 git 不可用）—— 此項無法判斷');
  } else {
    worktreeClean = status.length === 0;
    check(
      '工作區乾淨（沒有未提交的變更）',
      worktreeClean,
      worktreeClean
        ? ''
        : `有 ${status.split('\n').length} 個未提交的變更 → 先 commit 再同步（${status.split('\n').slice(0, 3).join(' / ')}${status.split('\n').length > 3 ? ' …' : ''}）`
    );
  }

  const head = readGitRef('HEAD');
  const remote = readGitRef('refs/remotes/origin/main');
  pushed = head === remote;
  check(
    '本機 main 已推上 GitHub（origin/main）',
    pushed,
    pushed ? '' : '有未推送的 commit → git push origin main'
  );
} catch (e: any) {
  check('可以讀取 git 狀態', false, String(e?.message ?? e).split('\n')[0]);
}

/* ── 2. 本機 dist ────────────────────────────────────────────────────── */
// ⚠️ 這三個要宣告在 `if (CI_MODE)` 之外 —— 第 3 節（線上）在 `--ci` 下
//    也需要 distBundlePath / distBundleHash（只是值為空，走另一條分支）。
//    宣告在 else 區塊內會變成 block scope，TS 在 CI 分支看不到（實測 tsc 報 TS2304）。
const distIndex = path.join(ROOT, 'dist', 'index.html');
let distHtml = '';
let distBundlePath: string | null = null;
let distBundleHash = '';

if (CI_MODE) {
  skipSection(
    '2. 本機 dist（建置產物）',
    'CI runner 上沒有 dist/（建置產物不進版控）；本項請在本機跑 npm run ship 驗證'
  );
} else {
section('2. 本機 dist（建置產物）');

if (!existsSync(distIndex)) {
  check('dist/index.html 存在', false, '先跑 vite build（或 npm run ship）');
} else {
  check('dist/index.html 存在', true);
  distHtml = readFileSync(distIndex, 'utf8');
  compareStamp('dist', readBuildId(distHtml), expected);
  compareAppVersion('dist', readAppVersionMeta(distHtml), expectedVersion);

  distBundlePath = readBundlePath(distHtml);
  if (distBundlePath) {
    const abs = path.join(ROOT, 'dist', distBundlePath);
    if (existsSync(abs)) {
      distBundleHash = sha256(readFileSync(abs));
      check(`dist 的 bundle 存在（${distBundlePath}）`, true);
    } else {
      check(`dist 的 bundle 存在（${distBundlePath}）`, false, 'index.html 指向的檔案不存在');
    }
  } else {
    check('dist/index.html 有引用 JS bundle', false);
  }
}

}

/* ── 3. 線上 ─────────────────────────────────────────────────────────── */
section(`3. 線上 ${APP_URL}`);

let liveBundlePath: string | null = null;
try {
  const res = await fetch(`${APP_URL}/`, { headers: { 'cache-control': 'no-cache' } });
  const html = await res.text();
  compareStamp('線上', readBuildId(html), expected);
  compareAppVersion('線上', readAppVersionMeta(html), expectedVersion);

  liveBundlePath = readBundlePath(html);
  if (CI_MODE) {
    // 這裡沒有 dist/ 可以比對檔名，但「線上抓得到 bundle」本身仍可驗證
    check('線上讀得到引用的 JS bundle', !!liveBundlePath, `線上 ${liveBundlePath ?? '(無)'}`);
  } else {
    check(
      '線上引用的 bundle 與本機 dist 相同',
      !!liveBundlePath && liveBundlePath === distBundlePath,
      `線上 ${liveBundlePath ?? '(無)'} vs 本機 ${distBundlePath ?? '(無)'}`
    );
  }

  // 內容比對：檔名一樣不代表內容一樣
  if (CI_MODE) {
    // 沒有 dist 的 sha256 可比 —— 但可以確認線上 bundle 抓得到、非空
    if (liveBundlePath) {
      const jsRes = await fetch(`${APP_URL}/${liveBundlePath}`);
      const buf = Buffer.from(await jsRes.arrayBuffer());
      check(
        '線上 bundle 抓得到且非空',
        jsRes.ok && buf.length > 1000,
        `HTTP ${jsRes.status}，${buf.length} bytes`
      );
    }
  } else if (liveBundlePath && distBundleHash) {
    const jsRes = await fetch(`${APP_URL}/${liveBundlePath}`);
    const liveHash = sha256(Buffer.from(await jsRes.arrayBuffer()));
    check(
      '線上 bundle 的內容（sha256）與本機 dist 相同',
      liveHash === distBundleHash,
      `線上 ${liveHash.slice(0, 12)}… vs 本機 ${distBundleHash.slice(0, 12)}…`
    );
  }
} catch (e: any) {
  check('可以連上線上網站', false, String(e?.message ?? e).split('\n')[0]);
}

/* ── 4. 桌面 APK ─────────────────────────────────────────────────────── */
if (CI_MODE) {
  skipSection('4. 桌面 APK', 'CI runner 上沒有 APK；本項請在本機跑 npm run ship 驗證');
} else {
section('4. 桌面 APK');

const apkPath = findNewestApk();
if (!apkPath) {
  check('桌面有 APK（營養放大鏡_*.apk）', false, '先跑 npm run apk（或 npm run ship）');
} else {
  check(`找到 APK：${path.basename(apkPath)}`, true);

  const apkIndexHtml = readZipEntry(apkPath, 'assets/public/index.html');
  if (!apkIndexHtml) {
    check('APK 內有網頁資產（assets/public/index.html）', false, 'APK 可能沒跑過 cap sync');
  } else {
    const apkHtml = apkIndexHtml.toString('utf8');
    compareStamp('APK', readBuildId(apkHtml), expected);
    compareAppVersion('APK', readAppVersionMeta(apkHtml), expectedVersion);

    const apkBundlePath = readBundlePath(apkHtml);
    check(
      'APK 內引用的 bundle 與本機 dist 相同',
      !!apkBundlePath && apkBundlePath === distBundlePath,
      `APK ${apkBundlePath ?? '(無)'} vs 本機 ${distBundlePath ?? '(無)'}`
    );

    // 內容比對：把 APK 裡的 JS 解出來算 sha256
    if (apkBundlePath && distBundleHash) {
      const apkJs = readZipEntry(apkPath, `assets/public/${apkBundlePath}`);
      if (!apkJs) {
        check('可以從 APK 取出 JS bundle', false, `找不到 assets/public/${apkBundlePath}`);
      } else {
        const apkHash = sha256(apkJs);
        check(
          'APK bundle 的內容（sha256）與本機 dist 相同',
          apkHash === distBundleHash,
          `APK ${apkHash.slice(0, 12)}… vs 本機 ${distBundleHash.slice(0, 12)}…`
        );
      }
    }
  }
}

}

/* ── 結論 ────────────────────────────────────────────────────────────── */
console.log('\n' + '='.repeat(66));
if (fail === 0) {
  console.log(
    `  ${CI_MODE ? '✅ 可觀測項目一致' : '✅ 三個產物一致'}：${pass} 項全部通過` +
      (warn ? `（另有 ${warn} 項警告）` : '') +
      (skipped ? `（${skipped} 項此環境不適用）` : '')
  );
  console.log('');
  console.log(`  ${'建置指紋'}：${expected.id}`);
  if (warn > 0) {
    console.log('');
    console.log('  ⚠️ 上面的警告是「建置時的 commit 與目前 HEAD 不同」，');
    console.log('     但**內容指紋相同** —— 也就是三個產物是同一份程式碼，');
    console.log('     只是有人在那之後又提交了（沒動到 App 內容，否則指紋會不同）。');
    console.log('     要讓 commit 也一致：再跑一次 npm run ship。');
    console.log('     要讓「commit 不同」直接算失敗：加 --strict-commit。');
  }
  console.log('='.repeat(66));
} else {
  console.log(
    `  ❌ 不一致：${fail} 項失敗（通過 ${pass} 項${warn ? `，警告 ${warn} 項` : ''}${skipped ? `，${skipped} 項不適用` : ''}）`
  );
  console.log('');
  if (CI_MODE) {
    console.log('  修正方式（CI 可見範圍）：');
    console.log('    · GitHub 落後   → 先在本機 commit 再 git push origin main');
    console.log('    · 線上落後      → 在本機 vite build && wrangler deploy（或 npm run ship）');
    console.log('    · 本機 dist／APK → CI 看不到，請在本機 npm run ship 驗證');
  } else {
    console.log('  修正方式（缺哪一個就跑哪一個）：');
    console.log('    · GitHub 落後   → git push origin main');
    console.log('    · dist 落後     → vite build');
    console.log('    · 線上落後      → vite build && wrangler deploy');
    console.log('    · APK 落後      → npm run apk');
    console.log('    · 全部一次做完  → npm run ship');
  }
  console.log('='.repeat(66));
}
process.exit(fail === 0 ? 0 : 1);
