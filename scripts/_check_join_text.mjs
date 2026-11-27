import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

/**
 * 檢查「文字接合處」的實際渲染結果，判斷是否真的黏住。
 *
 * 三處：
 *   ① 掃描頁膠囊          scan.checking + <strong>      （已知已修）
 *   ② 飲食紀錄匯出提示卡   history.modalTip1 + <strong>  （疑似）
 *   ③ 食育課堂下一題按鈕   classroom.next + <ChevronRight/>（圖示，非文字 → 多半無害）
 *
 * 用法：node scripts/_check_join_text.mjs http://127.0.0.1:3000
 */

const BASE = process.argv[2] ?? 'http://127.0.0.1:3000';
const PORT = 9347;

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p));
if (!CHROME) throw new Error('找不到 Chrome/Edge');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 60000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`頁面執行錯誤: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r.result.value;
  }
}

/** 讀出某個元素的 innerText，並把行內空白正規化（保留「有無空格」這個事實） */
const READ_JOIN = (finder) => `
  (() => {
    const el = (${finder})();
    if (!el) return null;
    const raw = el.innerText;
    return {
      raw: raw,
      collapsed: raw.replace(/\\s+/g, ' '),
    };
  })()
`;

const userDataDir = mkdtempSync(path.join(tmpdir(), 'lb-join-'));
let chrome;
let cdp;

try {
  chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=430,820',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let target = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch {
      /* wait */
    }
  }
  if (!target) throw new Error('CDP 埠沒有回應');

  const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', rej);
  });
  cdp = new CDP(ws);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 430,
    height: 820,
    deviceScaleFactor: 2,
    mobile: true,
  });

  await cdp.send('Page.navigate', { url: BASE });
  await sleep(3500);

  // 已引導完成狀態（英文）
  await cdp.eval(`
    (() => {
      const s = localStorage;
      s.setItem('labelbuddy-language', 'en');
      s.setItem('labelbuddy_learner_profile_v1', 'student');
      s.setItem('labelbuddy_analysis_mode_v1', 'local_only');
      s.setItem('labelbuddy_selected_conditions', '[]');
      s.setItem('labelbuddy_onboarded_v1', 'true');
      s.setItem('labelbuddy_conditions_migrated_v1', 'true');
      s.removeItem('labelbuddy_cloud_consent_v1');
      return 'ok';
    })()
  `);
  await cdp.send('Page.navigate', { url: BASE });
  await sleep(4000);

  /* ── ① 掃描頁膠囊 ─────────────────────────────────────── */
  await cdp.eval(`
    (() => {
      const b = [...document.querySelectorAll('button')].find((x) => /photo a label/i.test(x.innerText || ''));
      if (b) b.click();
      'ok';
    })()
  `);
  await sleep(2000);
  const capsule = await cdp.eval(
    READ_JOIN(`() => document.getElementById('btn-change-conditions-quick')`)
  );
  console.log('\n① 掃描頁膠囊');
  console.log('   ', JSON.stringify(capsule));

  /* ── ② 飲食紀錄 → 匯出提示卡 ───────────────────────────── */
  // 先切到 History 分頁
  const tabSwitched = await cdp.eval(`
    (() => {
      const cands = [...document.querySelectorAll('button')];
      const b = cands.find((x) => /^history$/i.test((x.innerText || '').trim()))
             || cands.find((x) => /history|飲食紀錄/i.test((x.innerText || '').trim()));
      if (b) { b.click(); return (b.innerText || '').trim(); }
      return null;
    })()
  `);
  console.log('\n② History 分頁:', JSON.stringify(tabSwitched));
  await sleep(2000);

  const opened = await cdp.eval(`
    (() => {
      const b = document.getElementById('btn-open-export-summary');
      if (b) { b.click(); return true; }
      return false;
    })()
  `);
  console.log('   匯出視窗:', opened ? '已開啟' : '找不到按鈕（可能沒有紀錄）');
  await sleep(1500);

  const tipCard = await cdp.eval(`
    (() => {
      const p = [...document.querySelectorAll('p')].find((e) =>
        /big button below|press and hold the text box/i.test(e.innerText || '')
      );
      if (!p) return null;
      return { raw: p.innerText, collapsed: p.innerText.replace(/\\s+/g, ' ') };
    })()
  `);
  console.log('   提示卡實際文字:');
  if (tipCard) {
    console.log('     raw       =', JSON.stringify(tipCard.raw));
    console.log('     collapsed =', JSON.stringify(tipCard.collapsed));
  } else {
    console.log('     （找不到提示卡）');
  }

  /* ── ③ 食育課堂「下一題」按鈕 ──────────────────────────── */
  await cdp.eval(`
    (() => {
      const btns = [...document.querySelectorAll('button')];
      const close = btns.find((x) => /^(close|cancel)$/i.test((x.innerText || '').trim()));
      if (close) close.click();
      'ok';
    })()
  `);
  await sleep(800);
  const t3 = await cdp.eval(`
    (() => {
      const cands = [...document.querySelectorAll('button')];
      const b = cands.find((x) => /^learn$/i.test((x.innerText || '').trim()))
             || cands.find((x) => /learn|classroom/i.test((x.innerText || '').trim()));
      if (b) { b.click(); return (b.innerText || '').trim(); }
      return null;
    })()
  `);
  console.log('\n③ 課堂分頁:', JSON.stringify(t3));
  await sleep(2000);
  const nextBtn = await cdp.eval(`
    (() => {
      const b = [...document.querySelectorAll('button')].find((x) => /^next/i.test((x.innerText || '').trim()));
      if (!b) return null;
      return { raw: b.innerText, collapsed: b.innerText.replace(/\\s+/g, ' ') };
    })()
  `);
  console.log('   「下一題」按鈕:', JSON.stringify(nextBtn));
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { chrome?.kill(); } catch {}
}
