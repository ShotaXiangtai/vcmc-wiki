// 「投稿のしかた」の画像（site/img/guide/login.avif・submit.avif）を、実際の画面から撮り直す。
// 使い方:
//   1. 手元で Wiki を動かす（npm run dev。.dev.vars に DEV_LOGIN=1 が要る）
//   2. node scripts/capture-guide.mjs   （Edge を使うなら PW_CHANNEL=msedge。サーバーが別の場所なら WIKI_URL=http://localhost:8787）
// 撮った PNG は、Python の Pillow（AVIF 対応）で AVIF にする。Python は PYTHON で指定できる。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.env.WIKI_URL || 'http://localhost:8787';
const out = join(root, 'site', 'img', 'guide');
const work = mkdtempSync(join(tmpdir(), 'wiki-guide-'));

const mark = (page, selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  el.style.outline = '3px solid #e5534b';
  el.style.outlineOffset = '3px';
}, selector);

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
try {
  // 1 枚目：ログインしていないときの右上
  const anon = await browser.newContext({ viewport: { width: 1100, height: 700 }, locale: 'ja-JP', colorScheme: 'light' });
  const p1 = await anon.newPage();
  await p1.goto(`${base}/?p=${encodeURIComponent('はじめかた')}`);
  await p1.locator('#pt-login a').waitFor();
  await mark(p1, '#pt-login a');
  await p1.screenshot({ path: join(work, 'login.png'), clip: { x: 560, y: 0, width: 540, height: 110 } });

  // 2 枚目：ログインして、要約と同意を入れたところ
  const user = await browser.newContext({ viewport: { width: 900, height: 900 }, locale: 'ja-JP', colorScheme: 'light' });
  const p2 = await user.newPage();
  await p2.goto(`${base}/auth/dev-login?id=guide&name=${encodeURIComponent('あなたの名前')}&return=${encodeURIComponent('/edit.html?p=はじめかた')}`);
  await p2.locator('.login-as').waitFor();
  await p2.locator('#wpTextbox1').fill('（書き換えた本文）\n');
  await p2.locator('#wpSummary').fill('村人の交易の表を足した');
  await p2.locator('#wpAgree').check();
  await mark(p2, '#submit-button');
  await p2.locator('#submit-steps').screenshot({ path: join(work, 'submit.png') });

  const python = process.env.PYTHON || 'python';
  for (const name of ['login', 'submit']) {
    execFileSync(python, ['-I', '-c',
      'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], quality=70)',
      join(work, name + '.png'), join(out, name + '.avif')]);
    console.log(`site/img/guide/${name}.avif を撮り直しました。`);
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
