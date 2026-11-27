/**
 * 一次性工具：把整支影片的字幕帶（畫面底部）逐秒 OCR，建立完整字幕清單。
 *
 * 目的：影片字幕是「燒錄」在畫面上的（ffprobe 確認沒有字幕軌），
 *      要確認全片還有沒有其他品牌名寫錯（已發現 263s 寫成 LabourBuddy）。
 *
 * 用法：node scripts/_ocr-subtitles.mjs <video> <outJson>
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWorker } from 'tesseract.js';

const VIDEO = process.argv[2];
const OUT_JSON = process.argv[3] || '.subs.json';
if (!VIDEO) {
  console.error('用法：node scripts/_ocr-subtitles.mjs <video> <outJson>');
  process.exit(2);
}

const ROOT = process.cwd();
const TESSDATA = path.join(ROOT, 'public', 'tessdata');
const FRAMES = path.join(os.tmpdir(), 'lb-subs-' + Date.now());
fs.mkdirSync(FRAMES, { recursive: true });

// 字幕帶：y=900 起、高 180（1080p）。fps=1 每秒一格，檔名 f0000.png = 第 0 秒。
console.log('抽幀中…');
execFileSync(
  'ffmpeg',
  [
    '-v', 'error', '-y', '-i', VIDEO,
    '-vf', 'fps=1,crop=iw:180:0:900',
    '-start_number', '0',
    path.join(FRAMES, 'f%04d.png'),
  ],
  { stdio: 'inherit' }
);

const frames = fs
  .readdirSync(FRAMES)
  .filter((f) => f.endsWith('.png'))
  .sort();
console.log(`共 ${frames.length} 幀`);

const worker = await createWorker('eng', 1, {
  langPath: TESSDATA,
  gzip: false,
  cacheMethod: 'none',
  cachePath: path.join(os.tmpdir(), 'labelbuddy-tesseract'),
  logger: () => {},
});

const rows = [];
for (let i = 0; i < frames.length; i++) {
  const file = path.join(FRAMES, frames[i]);
  const { data } = await worker.recognize(fs.readFileSync(file));
  const text = String(data.text || '')
    .replace(/\s+/g, ' ')
    .trim();
  rows.push({ t: i, text });
  if (i % 25 === 0) console.log(`  ${i}/${frames.length} …`);
}

await worker.terminate();

fs.writeFileSync(OUT_JSON, JSON.stringify(rows, null, 1), 'utf8');

// 連續重複的行合併成一段，並列出所有出現 "buddy"/"label"/"labour" 的行
const merged = [];
for (const r of rows) {
  const last = merged[merged.length - 1];
  if (last && last.text === r.text) last.end = r.t;
  else merged.push({ start: r.t, end: r.t, text: r.text });
}

console.log('\n===== 字幕段落 =====');
for (const m of merged) {
  if (!m.text) continue;
  console.log(`[${m.start}-${m.end}s] ${m.text}`);
}

console.log('\n===== 含品牌字樣的行 =====');
for (const r of rows) {
  if (/buddy|labour|labor|label\s*buddy/i.test(r.text)) {
    console.log(`  ${r.t}s: ${r.text}`);
  }
}

fs.rmSync(FRAMES, { recursive: true, force: true });
console.log('\n完成，JSON 已寫入 ' + OUT_JSON);
