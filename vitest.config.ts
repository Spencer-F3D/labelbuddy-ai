/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 單元測試設定（vitest）— 2026-12-01
 * ============================================================================
 *
 * 【為什麼獨立成一個檔，而不是塞進 vite.config.ts】
 *   `vite.config.ts` 會載入 React 與 Tailwind 兩個 plugin，並且在載入時
 *   就執行 `computeBuildStamp()`（會呼叫 git 取得 commit）。
 *   測試不需要那些東西，而且我們要測的 `server/` 模組是純函式，
 *   完全不碰 DOM、不需要 JSX 轉譯。
 *   → 分開設定讓測試跑得快，也讓「測試失敗」不會混進建置流程的 plugin 錯誤。
 *
 * 【為什麼 `environment: 'node'`】
 *   目前納入測試的兩個模組（`server/labelParser.ts`、`server/inputLimits.ts`）
 *   都是**零依賴的純函式** —— 不碰 `fs`、不碰 `window`、不碰 `document`。
 *   用 node 環境跑是最快的選擇。
 *
 *   ⚠️ 若之後要測 `src/` 底下的 React 元件，請在**那個檔案的檔頭**加
 *      `// @vitest-environment jsdom`，而不是把全域改成 jsdom ——
 *      那會讓所有純函式測試多付一份 jsdom 初始化成本。
 *
 * 【為什麼 include 只收 `__tests__` 底下的 `*.test.ts`】
 *   本專案已有 34 支 `scripts/check-*` 與 `scripts/verify-*` 腳本，
 *   它們是**可執行的 CLI 檢查**，不是測試檔。用嚴格的 glob 避免
 *   vitest 誤把那些腳本當成測試收集進來（它們會在 import 時就執行，
 *   而且可能需要網路或特定環境）。
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/__tests__/**/*.test.ts'],
    // scripts/ 與 dist/ 不需要被掃描
    exclude: ['node_modules/**', 'dist/**', 'android/**'],
    /**
     * 不開啟 globals（`describe`/`it`/`expect` 直接可用）。
     * 每個測試檔明確 `import { describe, it, expect } from 'vitest'` ——
     * 這樣 `tsc --noEmit` 不需要額外的 `types` 設定就能通過型別檢查，
     * 也不會與現有的 `"types": ["vite/client"]` 衝突。
     */
    globals: false,
  },
});
