import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

/**
 * 重出提交用 App 截圖（860x1640 = 430x820 @DPR2，與原始附件同尺寸）
 *
 * 【為什麼要重出】
 *   原始 AppScan_EN.png 上的膠囊顯示「Checking for:No specific conditions」——
 *   冒號後少了空格（成因見 src/i18n/translations.ts 的 scan.checking 註解）。
 *   原始檔沒有任何腳本能重現，所以這裡用同一組狀態直接重拍：
 *     身分 = student、分析模式 = local_only（畫面右上角顯示 On-device）
 *   除了那個空格以外，其餘畫面內容刻意與原圖保持一致。
 *
 * 用法：node scripts/_capture-appshots.mjs http://127.0.0.1:3000
 */

const BASE = process.argv[2] ?? 'http://127.0.0.1:3000';
const OUT_DIR = process.argv[3] ?? 'shots-comp';
const PORT = 9346;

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

async function shoot(cdp, file) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}

const userDataDir = mkdtempSync(path.join(tmpdir(), 'lb-cap-'));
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

  let ready = false;
  for (let attempt = 1; attempt <= 8; attempt++) {
    await cdp.send('Page.navigate', { url: BASE });
    await sleep(2500);
    const ok = await cdp.eval(`
      (() => { try { const r = document.getElementById('root'); return !!(r && r.children.length > 0); } catch { return false; } })()
    `);
    if (ok) { ready = true; break; }
    await sleep(2000);
  }
  if (!ready) throw new Error('App 載入失敗');

  /* ── 直接把「已引導完成」的狀態寫進去，跳過整個引導頁 ──────────
   * 與引導頁按鈕走完的結果等價（見 App.tsx handleOnboardingComplete 的寫入清單），
   * 但可重跑、不會因為引導頁頁數變動而卡住。 */
  const seeded = await cdp.eval(`
    (() => {
      const s = localStorage;
      s.setItem('labelbuddy-language', 'en');
      s.setItem('labelbuddy_learner_profile_v1', 'student');
      s.setItem('labelbuddy_analysis_mode_v1', 'local_only');
      s.setItem('labelbuddy_selected_conditions', '[]');
      s.setItem('labelbuddy_onboarded_v1', 'true');
      s.setItem('labelbuddy_conditions_migrated_v1', 'true');
      s.removeItem('labelbuddy_cloud_consent_v1');
      return {
        lang: s.getItem('labelbuddy-language'),
        profile: s.getItem('labelbuddy_learner_profile_v1'),
        mode: s.getItem('labelbuddy_analysis_mode_v1'),
      };
    })()
  `);
  console.log('seeded:', JSON.stringify(seeded));

  await cdp.send('Page.navigate', { url: BASE });
  await sleep(4000);

  const leftOnboarding = await cdp.eval(
    `(() => !(document.getElementById('onboarding-language-gate') || document.getElementById('onboarding-flow')))()`
  );
  if (!leftOnboarding) throw new Error('仍卡在引導頁');

  /* ── 掃描頁 ─────────────────────────────────────────────── */
  const scanTab = await cdp.eval(`
    (() => {
      const b = [...document.querySelectorAll('button')].find((x) => /photo a label|scan/i.test((x.innerText || '')));
      if (b) { b.click(); return (b.innerText || '').trim(); }
      return null;
    })()
  `);
  console.log('scan tab:', JSON.stringify(scanTab));
  await sleep(2500);
  await cdp.eval(`window.scrollTo(0, 0); document.documentElement.scrollTop = 0; 'ok'`);
  await sleep(800);

  const capsule = await cdp.eval(`
    (() => {
      const el = document.getElementById('btn-change-conditions-quick');
      return el ? el.innerText.replace(/\\s+/g, ' ') : null;
    })()
  `);
  console.log('capsule text:', JSON.stringify(capsule));

  /* ── 把滑鼠移到「目前身分」卡片上 ────────────────────────────
   * App.tsx:2648 那張卡片有 hover:border-[#185FA5]，原始截圖就是
   * 在 hover 狀態拍的（邊框是 #185FA5 而不是 #cbd5e1）。
   * 不模擬 hover 重拍的話，邊框顏色會與原圖不同。 */
  const cardPos = await cdp.eval(`
    (() => {
      const t = [...document.querySelectorAll('span')].find((e) => (e.textContent || '').trim() === 'Current profile');
      if (!t) return null;
      const card = t.closest('button') || t.parentElement;
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()
  `);
  if (cardPos) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: cardPos.x,
      y: cardPos.y,
      button: 'none',
    });
    console.log('hover:', JSON.stringify(cardPos));
    await sleep(900);
  }

  console.log('saved:', await shoot(cdp, path.join(OUT_DIR, 'AppScan_EN.png')));

  /* ── 學習頁 ─────────────────────────────────────────────── */
  const learnTab = await cdp.eval(`
    (() => {
      const b = [...document.querySelectorAll('button')].find((x) => /food education|^learn/i.test((x.innerText || '')));
      if (b) { b.click(); return (b.innerText || '').trim(); }
      return null;
    })()
  `);
  console.log('learn tab:', JSON.stringify(learnTab));
  await sleep(2500);
  await cdp.eval(`window.scrollTo(0, 0); document.documentElement.scrollTop = 0; 'ok'`);
  await sleep(800);
  console.log('saved:', await shoot(cdp, path.join(OUT_DIR, 'AppLearn_EN.png')));
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { chrome?.kill(); } catch {}
}
