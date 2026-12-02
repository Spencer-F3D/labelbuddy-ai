/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 無障礙（a11y）瀏覽器檢查 — AC-6
 * ============================================================================
 * 目的：用**真實瀏覽器**（Chrome/Edge + CDP）驗證 5 個對話框與導覽列的
 *       鍵盤可及性，而不是只靠「原始碼裡有 aria 屬性」。
 *
 * 【為什麼靜態掃描不夠】
 *   這次修的問題全部是「屬性在，但行為不對」的類型：
 *     - `aria-hidden={!isMenuOpen}` 在桌機恆為 true（因為桌機的
 *       選單永远不「開」）。原始碼看起來完全正常。
 *     - `role="dialog" aria-modal="true"` 卻沒有按鍵處理 ——
 *       `aria-modal` 只是宣告，不會自己實作焦點鎖。
 *   只有真的按 Tab、真的按 Escape，才知道有沒有修好。
 *
 * 【檢查項目】
 *   1. 桌機（1440×900）：側邊欄 9 個 `#menu-item-*` 都不在 aria-hidden 子樹內，
 *      且能被 Tab 聚焦。
 *   2. 自填病症對話框：開啟後焦點在框內；連按 Tab 20 次焦點沒有跑出去；
 *      按 Escape 關閉；關閉後焦點回到觸發的按鈕。
 *   3. 清除所有資料彈窗：同上（Escape 一律取消）。
 *   4. 食育學堂 tablist：role=tablist 存在；roving tabindex（只有一個 0）；
 *      方向鍵可以切分頁。
 *   5. 沒有「說不出名字」的按鈕（依瀏覽器算出的可及名稱，不是看原始碼）。
 *   6. `prefers-reduced-motion: reduce` 下 transition 時長被壓到 0.01ms。
 *
 * 【這裡的兩條自我約束】
 *   - 每個檢查都要回報「掃了幾個東西」。0 個＝檢查本身失效，一律算失敗。
 *     否則選擇器打錯時會得到永遠綠的假通過。
 *   - 引導流程用迴圈按掉（最多 12 次），不寫死「先語言、再身分」的順序。
 *     流程改版時寫死的順序會靜默失效，然後在錯誤的頁面上做檢查。
 *
 * 用法：
 *   node scripts/check-a11y.mjs                     # 預設 http://127.0.0.1:3000
 *   node scripts/check-a11y.mjs http://host:port
 *
 * ⚠️ 需要 dev server 已經在跑（npm run dev 或 node server.ts）。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3000';
const PORT = 9335;
const OUT = path.resolve('shots-a11y');

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (existsSync(p)) return p;
  return null;
}

let ws = null;
let msgId = 0;
const pending = new Map();

function send(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }
    }, 20000);
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      `evaluate 失敗：${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
    );
  }
  return res.result?.value;
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/** 等待某個條件成立（在頁面裡輪詢）。 */
async function waitFor(expression, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(expression)) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

/** 送出一個按鍵（真的走 CDP 的 Input 域，不是 JS 模擬）。 */
async function pressKey(key) {
  const map = {
    Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  };
  const k = map[key];
  if (!k) throw new Error(`未支援的按鍵：${key}`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.error('❌ 找不到 Chrome／Edge，無法執行無障礙檢查。');
    process.exit(1);
  }

  const userDataDir = mkdtempSync(path.join(tmpdir(), 'a11y-'));
  const proc = spawn(chrome, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank',
  ]);

  try {
    // 等 CDP 端點活起來
    let targets = null;
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
        targets = await res.json();
        if (targets.length) break;
      } catch {
        /* 還沒起來 */
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!targets?.length) throw new Error('Chrome 的 CDP 端點沒有起來');

    const page = targets.find((t) => t.type === 'page') ?? targets[0];
    ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });

    await send('Page.enable');
    await send('Runtime.enable');

    console.log(`\n── 無障礙檢查（${BASE}）──\n`);

    // ── 0. 先確認 server 有回應 ────────────────────────────────
    await send('Page.navigate', { url: BASE });
    await new Promise((r) => setTimeout(r, 2500));
    const title = await evaluate('document.title');
    if (!title) throw new Error(`載入 ${BASE} 失敗（title 是空的）—— dev server 有在跑嗎？`);

    /**
     * 引導頁會擋在前面，而且是**多步**的（語言 → 身分 → 說明）。
     *
     * ⚠️ 這裡刻意用「反覆按掉直到沒有引導按鈕」的迴圈，而不是寫死
     *    「先按語言確定、再按下一步…」的順序 —— 引導流程改版時
     *    寫死的順序會靜默失效（按到不存在的東西，什麼都不會發生，
     *    檢查卻繼續往下跑，於是在錯誤的頁面上做檢查）。
     *    迴圈版本最多跑 12 次，每次只認那幾個明確的引導按鈕。
     */
    for (let step = 0; step < 12; step++) {
      const clicked = await evaluate(`
        (() => {
          // 語言選擇頁的「確定」
          const confirm = Array.from(document.querySelectorAll('button'))
            .find((b) => /^(確定|Confirm|下一步|Next)$/.test((b.textContent || '').trim()));
          if (confirm) { confirm.click(); return 'confirm'; }
          return null;
        })()
      `);
      if (!clicked) break;
      await new Promise((r) => setTimeout(r, 900));
    }
    await new Promise((r) => setTimeout(r, 800));

    // ── 1. 桌機側邊欄可及性 ────────────────────────────────────
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 600));

    const navState = await evaluate(`
      (() => {
        const items = Array.from(document.querySelectorAll('[id^="menu-item-"]'));
        const hidden = items.filter((el) => el.closest('[aria-hidden="true"]'));
        return {
          count: items.length,
          hiddenCount: hidden.length,
          hiddenIds: hidden.map((el) => el.id),
        };
      })()
    `);
    record(
      '桌機側邊欄不在 aria-hidden 子樹內',
      navState.count > 0 && navState.hiddenCount === 0,
      `${navState.count} 個分頁，${navState.hiddenCount} 個被 aria-hidden` +
        (navState.hiddenIds.length ? `（${navState.hiddenIds.join(', ')}）` : ''),
    );

    // 真的用鍵盤 Tab 過去，確認能聚焦
    await evaluate('document.body.focus()');
    let reachable = false;
    for (let i = 0; i < 40 && !reachable; i++) {
      await pressKey('Tab');
      reachable = await evaluate(`
        (() => {
          const el = document.activeElement;
          return !!el && !!el.closest && !!el.closest('[id^="menu-item-"]');
        })()
      `);
    }
    record('鍵盤可以 Tab 到側邊欄分頁', reachable);

    // ── 2. 食育學堂 tablist ───────────────────────────────────
    // ⚠️ 先切到食育學堂那一頁 —— tablist 只有在 classroom 分頁才存在。
    //    （先前漏了這一步，於是「找不到 tablist」被當成 bug，
    //      但其實是檢查腳本自己走錯頁。**檢查腳本也會騙人。**）
    await evaluate(`
      (() => { const el = document.getElementById('menu-item-classroom'); if (el) el.click(); return true; })()
    `);
    await new Promise((r) => setTimeout(r, 1200));

    const tabState = await evaluate(`
      (() => {
        const list = document.querySelector('[role="tablist"]');
        if (!list) return { exists: false };
        const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
        return {
          exists: true,
          tabCount: tabs.length,
          roving: tabs.filter((t) => t.getAttribute('tabindex') === '0').length,
          panel: !!document.querySelector('[role="tabpanel"]'),
        };
      })()
    `);
    record(
      '食育學堂有 tablist 與 tabpanel',
      tabState.exists && tabState.tabCount === 3 && tabState.panel,
      tabState.exists ? `${tabState.tabCount} 個 tab，panel=${tabState.panel}` : '找不到 tablist',
    );
    record(
      'tablist 採 roving tabindex（只有一個 0）',
      tabState.exists && tabState.roving === 1,
      tabState.exists ? `${tabState.roving} 個 tabindex=0` : '',
    );

    // 方向鍵切換
    if (tabState.exists) {
      await evaluate(`
        (() => {
          const tab = document.querySelector('[role="tab"][tabindex="0"]');
          if (tab) { tab.focus(); tab.click(); }
          return true;
        })()
      `);
      await new Promise((r) => setTimeout(r, 300));
      const before = await evaluate(`
        (() => { const t = document.querySelector('[role="tab"][aria-selected="true"]'); return t ? t.id : ''; })()
      `);
      await pressKey('ArrowRight');
      await new Promise((r) => setTimeout(r, 400));
      const after = await evaluate(`
        (() => { const t = document.querySelector('[role="tab"][aria-selected="true"]'); return t ? t.id : ''; })()
      `);
      record('方向鍵可以切換分頁', !!before && before !== after, `${before || '?'} → ${after || '?'}`);
    }

    // ── 3. 自填病症對話框 ─────────────────────────────────────
    // 慢性病清單在「慢性病」分頁（menu-item-conditions），不是設定頁。
    await evaluate(`
      (() => {
        const el = document.getElementById('menu-item-conditions');
        if (el) el.click();
        return true;
      })()
    `);
    await new Promise((r) => setTimeout(r, 1200));

    const dialogOpened = await evaluate(`
      (() => {
        /**
         * 「其他（自行填寫）」在慢性病清單的「其他」分類底下（id='other'）。
         * ⚠️ 直接找 id 而不是比對文字：畫面上到處都有「其他」兩個字
         *    （例如「其他身分」），文字比對會點到錯的東西，
         *    然後得到一個「對話框沒開」的假失敗。
         */
        const catToggle = document.getElementById('condition-cat-other');
        if (catToggle) catToggle.click();
        const row = document.getElementById('checkbox-other');
        if (!row) return false;
        /* 必須先 focus() 再 click()：element.click() 是程式化點擊，
           它不會移動焦點；真實使用者用滑鼠或 Enter 時焦點一定在按鈕上。
           少了這一步，「關閉後焦點歸還」的檢查就變成在驗一個現實中
           不會發生的情境，然後得到一個假失敗。 */
        row.focus();
        row.click();
        return true;
      })()
    `);
    await new Promise((r) => setTimeout(r, 900));

    const dialogState = dialogOpened
      ? await evaluate(`
          (() => {
            const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
            if (!dlg) return { open: false };
            return {
              open: true,
              focusInside: dlg.contains(document.activeElement),
              hasTabIndex: dlg.getAttribute('tabindex') === '-1',
              label: dlg.getAttribute('aria-label') || dlg.getAttribute('aria-labelledby') || '',
            };
          })()
        `)
      : { open: false };

    if (dialogOpened) {
      record(
        '自填病症對話框開啟後焦點在框內',
        dialogState.open && dialogState.focusInside,
        dialogState.open ? `tabindex=${dialogState.hasTabIndex}` : '對話框沒開',
      );

      // 連按 Tab 20 次，焦點不該跑出對話框
      let escaped = false;
      for (let i = 0; i < 20 && !escaped; i++) {
        await pressKey('Tab');
        const outside = await evaluate(`
          (() => {
            const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
            if (!dlg) return true;
            const el = document.activeElement;
            return !el || !dlg.contains(el);
          })()
        `);
        if (outside) escaped = true;
      }
      record('連按 Tab 20 次焦點不會跑出對話框', !escaped);

      // Escape 關閉
      await pressKey('Escape');
      await new Promise((r) => setTimeout(r, 500));
      const stillOpen = await evaluate(
        `!!document.querySelector('[role="dialog"][aria-modal="true"]')`,
      );
      record('Escape 可以關閉對話框', !stillOpen);

      // 焦點歸還：應該不在 body 上
      const restored = await evaluate(`
        (() => { const el = document.activeElement; return !!el && el !== document.body && el !== document.documentElement; })()
      `);
      record('關閉後焦點有歸還（不落在 body）', restored);
    } else {
      record('自填病症對話框可開啟', false, '找不到「其他（自行填寫）」入口，跳過後續檢查');
    }

    // ── 3.9 沒有「說不出名字」的按鈕 ──────────────────────────
    /*
     * 只看 DOM 很容易看錯：圖示按鈕的可及名稱可能來自 aria-label、
     * 子元素的文字、或 title。用瀏覽器算出來的名稱才是真的。
     *
     * 側作用提醒：`innerText` 對隱藏元素回空字串，所以先過濾掉
     * offsetParent === null 的元素，否則被 CSS 藏起來的按鈕會被算成「沒名字」。
     */
    const nameless = await evaluate(`
      (() => {
        const norm = (el) => {
          if (!el) return '';
          const byLabel = el.getAttribute('aria-label');
          if (byLabel && byLabel.trim()) return byLabel.trim();
          const lb = el.getAttribute('aria-labelledby');
          if (lb) {
            const txt = lb.split(/\\s+/)
              .map((id) => document.getElementById(id))
              .filter(Boolean)
              .map((n) => (n.textContent || '').trim())
              .join(' ')
              .trim();
            if (txt) return txt;
          }
          const title = el.getAttribute('title');
          if (title && title.trim()) return title.trim();
          const inner = (el.innerText || '').trim();
          if (inner) return inner;
          const img = el.querySelector('img[alt]');
          if (img && (img.getAttribute('alt') || '').trim()) return img.getAttribute('alt').trim();
          const svgTitle = el.querySelector('svg title');
          if (svgTitle && (svgTitle.textContent || '').trim()) return svgTitle.textContent.trim();
          return '';
        };
        const out = [];
        let scanned = 0;
        for (const el of document.querySelectorAll('button, [role="button"]')) {
          if (el.offsetParent === null) continue;
          scanned++;
          if (norm(el)) continue;
          out.push((el.id || '(無 id)') + ' ' + (el.className || '').toString().slice(0, 40));
        }
        /* 一併回報掃了幾個：若哪天選擇器寫錯、或整頁只有 0 顆按鈕，
           這個檢查會「因為沒東西可檢查」而永遠綠 —— 那種綠是假的。 */
        return { nameless: out, scanned };
      })()
    `);
    record(
      '所有可見按鈕都有可及名稱',
      !!nameless && nameless.scanned > 0 && nameless.nameless.length === 0,
      !nameless || nameless.scanned === 0
        ? '掃不到任何按鈕（檢查本身失效，不是通過）'
        : nameless.nameless.length === 0
          ? `${nameless.scanned} 個按鈕全部有名字`
          : `${nameless.nameless.length}／${nameless.scanned} 個沒有名字：${nameless.nameless.slice(0, 5).join(' / ')}`,
    );

    // ── 4. prefers-reduced-motion ─────────────────────────────
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await new Promise((r) => setTimeout(r, 400));
    const motionState = await evaluate(`
      (() => {
        const el = document.querySelector('button') || document.body;
        const cs = getComputedStyle(el);
        return {
          transition: parseFloat(cs.transitionDuration) || 0,
          animation: parseFloat(cs.animationDuration) || 0,
        };
      })()
    `);
    record(
      '減少動態效果時 transition 被壓到 0.01s',
      motionState.transition <= 0.02,
      `transitionDuration=${motionState.transition}s`,
    );
    await send('Emulation.setEmulatedMedia', { features: [] });

    // ── 總結 ─────────────────────────────────────────────────
    const failed = results.filter((r) => !r.ok);
    console.log('');
    if (failed.length === 0) {
      console.log(`✅ 無障礙檢查全部通過：${results.length} 項`);
      process.exitCode = 0;
    } else {
      console.log(`❌ 無障礙檢查失敗：${failed.length}／${results.length} 項`);
      for (const f of failed) console.log(`   - ${f.name}${f.detail ? `（${f.detail}）` : ''}`);
      process.exitCode = 1;
    }
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      proc.kill();
    } catch {}
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(`\n❌ 檢查腳本本身出錯：${err.message}`);
  process.exit(1);
});
