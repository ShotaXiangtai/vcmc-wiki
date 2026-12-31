// サイトの画面テスト（npm run test:e2e）
// 手元の Worker（npm run dev。.dev.vars に DEV_LOGIN=1 と ADMIN_IDS=dev-admin）と、記事を入れた手元のデータベース（npm run db:local）が要る。
// テストは手元のデータベースに投稿を書き込む（本番には触らない）。
// ブラウザは Playwright の Chromium（npx playwright install chromium）か、
// インストール済みの Edge / Chrome を使う（環境変数 PW_CHANNEL=msedge または chrome）。
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  outputDir: 'test-results/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:8787',
    channel: process.env.PW_CHANNEL || undefined,
    locale: 'ja-JP',
    viewport: { width: 1280, height: 900 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:8787/',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
