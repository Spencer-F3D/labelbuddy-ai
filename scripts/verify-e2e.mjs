/**
 * ============================================================================
 * 端到端驗證（AC-4／BS-5）
 * ============================================================================
 *
 * 【為什麼要有這個聚合指令】
 *   專案裡有七支「開真的瀏覽器、點真的按鈕」的檢查：
 *     check:layout        版面（360×640 手機尺寸、元素不重疊、字不溢出）
 *     measure:onboarding  首次啟動流程能不能走完
 *     check:ui            中日韓字元有沒有被截斷或吃字
 *     check:conditions-ui 自訂慢性病輸入的互動
 *     check:pregnancy     孕期關鍵字（走真的 /api/analyze-label）
 *     check:a11y          無障礙（焦點鎖、Esc、aria-hidden、reduced motion）
 *     check:tts           語音朗讀的失敗模式
 *
 *   它們**都不在 `verify:all` 裡**，理由是對的：需要 Chrome／Edge 與 dev server，
 *   不該讓每次 `npm run verify:all` 都開六次瀏覽器。
 *   但代價是「有人記得跑」—— 於是它們實際上很少被跑，
 *   而它們測的正是**只有真的渲染出來才看得到**的問題（字被截斷、按鈕點不到、
 *   TTS 靜默失敗）。那類 bug 不會讓任何單元測試紅燈。
 *
 *   → 這支腳本把它們收成一個指令：`npm run verify:e2e`。
 *     仍然**不進** `verify:all`（保持它快速、無瀏覽器依賴），
 *     但至少「跑全部端到端」變成一句話，而不是翻文件拼六條命令。
 *
 * 【這支腳本負責什麼、不負責什麼】
 *   負責：起 dev server、依序跑七支、彙總結果、關掉 server。
 *   不負責：改變任何一支檢查的判定邏輯 —— 那七支各自印自己的結果與結束碼，
 *           這裡只如實轉述。**不重寫判定**（重寫＝第二個真相）。
 *
 * 用法：
 *   node scripts/verify-e2e.mjs                    # 全部跑
 *   node scripts/verify-e2e.mjs --only=layout,tts  # 只跑指定幾支
 *   node scripts/verify-e2e.mjs --keep-server      # 跑完不關 server（除錯用）
 * ============================================================================
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NODE = process.execPath;
const TSX = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

/** dev server 用的埠號。刻意不與日常開發的 3000 衝突（避免撞掉正在開的視窗）。 */
const PORT = 3311;
const BASE = `http://127.0.0.1:${PORT}`;

const args = process.argv.slice(2);
const KEEP_SERVER = args.includes('--keep-server');
const ONLY = (args.find((a) => a.startsWith('--only=')) || '')
  .split('=')
  .slice(1)
  .join('=')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * 七支端到端檢查。
 *
 * `needsServer: false` 的是 `check:tts` —— 它自己起一台（固定 3231），
 * 因為它要驗的正是「TTS 在真實的 dev 模式下會不會靜默失敗」，
 * 用自己的 server 才不會被這裡的環境變數影響。
 */
const SUITES = [
  { key: 'layout', label: '版面（360×640）', cmd: [NODE, ['scripts/check-layout-senior.mjs', BASE]], needsServer: true },
  { key: 'onboarding', label: '首次啟動流程', cmd: [NODE, ['scripts/measure-onboarding.mjs', BASE]], needsServer: true },
  { key: 'cjk', label: '中日韓字元截斷', cmd: [NODE, ['scripts/check-ui-cjk.mjs', BASE]], needsServer: true },
  { key: 'conditions', label: '自訂慢性病互動', cmd: [NODE, ['scripts/check-custom-condition.mjs', BASE]], needsServer: true },
  { key: 'pregnancy', label: '孕期關鍵字（真 /api）', cmd: [NODE, ['scripts/check-pregnancy.mjs', BASE]], needsServer: true },
  { key: 'a11y', label: '無障礙（鍵盤／焦點／aria）', cmd: [NODE, ['scripts/check-a11y.mjs', BASE]], needsServer: true },
  { key: 'tts', label: '語音朗讀失敗模式', cmd: [NODE, [TSX, 'scripts/check-tts-diagnostic.ts']], needsServer: false },
].filter((s) => (ONLY.length === 0 ? true : ONLY.includes(s.key)));

/** 找一台可用的 Chrome／Edge。與 check-tts-diagnostic.ts 的候選清單一致。 */
function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  });
}

function run(cmd, cmdArgs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit', shell: false });
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

async function waitForServer(url, timeoutMs = 40000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url, { method: 'GET' });
      if (res.ok) return true;
    } catch {
      // 還沒起來，繼續等
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// ── 前置檢查 ────────────────────────────────────────────────
console.log('\n' + '='.repeat(66));
console.log('  端到端驗證（驗真的渲染結果，不驗程式碼）');
console.log('='.repeat(66));

const browser = findBrowser();
if (!browser) {
  console.error('\n❌ 找不到 Chrome／Edge。');
  console.error('   這六項檢查都要開真的瀏覽器 —— 沒有瀏覽器等於沒驗證，');
  console.error('   所以這裡直接失敗，不做「跳過就算過」那種事。');
  console.error('   可用環境變數 CHROME_PATH 指定執行檔路徑。');
  process.exit(1);
}
console.log(`\n  瀏覽器：${browser}`);
console.log(`  檢查項目：${SUITES.map((s) => s.key).join(', ')}`);

if (!existsSync(TSX)) {
  console.error(`\n❌ 找不到 tsx（${TSX}）—— 先 npm ci`);
  process.exit(1);
}

// ── 起 dev server ───────────────────────────────────────────
const needsServer = SUITES.some((s) => s.needsServer);
let server = null;

if (needsServer) {
  console.log(`\n${'─'.repeat(66)}`);
  console.log(`[0] 啟動 dev server（${BASE}）`);
  console.log('─'.repeat(66));
  server = spawn(NODE, [TSX, 'server.ts'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
  });
  // 只轉述錯誤訊息，不要把 express 的啟動雜訊全印出來（會蓋掉檢查結果）
  server.stderr?.on('data', (b) => {
    const line = String(b).trim();
    if (line) console.error(`     [server] ${line}`);
  });

  const up = await waitForServer(`${BASE}/`);
  if (!up) {
    console.error(`\n❌ dev server 在 40 秒內沒有起來（${BASE}）`);
    console.error('   常見原因：埠號被佔用、.env 缺少金鑰、或 server.ts 本身編譯錯誤。');
    try {
      server.kill();
    } catch {
      /* 已經死了 */
    }
    process.exit(1);
  }
  console.log(`  ✅ dev server 就緒`);
}

// ── 逐支執行 ────────────────────────────────────────────────
const results = [];
for (const suite of SUITES) {
  console.log(`\n${'─'.repeat(66)}`);
  console.log(`▸ ${suite.label}（${suite.key}）`);
  console.log('─'.repeat(66));
  // 需要 server 的那幾支，若 server 沒起來就是設定錯誤；直接記失敗
  if (suite.needsServer && !server) {
    console.log('  ❌ 需要 dev server，但 server 未啟動');
    results.push({ ...suite, ok: false });
    continue;
  }
  const code = await run(suite.cmd[0], suite.cmd[1]);
  results.push({ ...suite, ok: code === 0 });
}

// ── 收尾 ────────────────────────────────────────────────────
if (server && !KEEP_SERVER) {
  server.kill();
  console.log('\n  （dev server 已關閉）');
} else if (server && KEEP_SERVER) {
  console.log(`\n  （--keep-server：dev server 仍在 ${BASE}，請自行關閉）`);
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;

console.log('\n' + '='.repeat(66));
if (failed === 0) {
  console.log(`  ✅ 端到端全部通過：${passed}／${results.length} 項`);
} else {
  console.log(`  ❌ 端到端失敗：${failed} 項（通過 ${passed}／${results.length}）`);
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`     · ${r.label}（${r.key}）`);
  }
  console.log('');
  console.log('  ⚠️ 這幾支檢查測的是「渲染後才看得到」的問題（字被截斷、按鈕點不到、');
  console.log('     TTS 靜默失敗）。單元測試不會替你抓到這一類 —— 修好再往下走。');
}
console.log('='.repeat(66));

process.exit(failed === 0 ? 0 : 1);
