// Worker の中の、データベースを使わない部品のテスト（npm test）
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze, buildLlmsFull, buildLlmsTxt, buildPage, buildSitemap, extractFaq, extractLinks, formatDate,
  makeExcerpt, makePlainText, pageUrl, renderArticle,
} from '../../worker/content.js';
import { route } from '../../worker/index.js';
import { hasBadge, safeReturn, adminIds, isAdmin } from '../../worker/auth.js';
import { sniffImage } from '../../worker/files.js';
import { firstImage, normalizeBody } from '../../worker/wiki.js';
import { checkWriteRequest, cookie, oneLine } from '../../worker/http.js';

describe('content.js（記事の文字・リンク・HTML）', () => {
  test('extractLinks：コードの中は数えない。不正なカテゴリ名は無視', () => {
    const r = extractLinks(['[[X]]', '```', '[[Y]]', '```', '[[カテゴリ:よい]]', '[[カテゴリ:だ/め]]', '[[スキン:Notch]]'].join('\n'));
    assert.deepEqual(r.links, ['X']);
    assert.deepEqual(r.categories, ['よい']);
    assert.equal(makePlainText('a [[カテゴリ:攻略]] b'), 'a b');
  });

  test('makeExcerpt：リンク・画像・表を文字だけにし、長い文は省略する', () => {
    assert.equal(makeExcerpt('[公式](https://example.com) ![画像](x.png) 文'), '公式 文');
    assert.equal(makeExcerpt('| a | b |\n|---|---|\n| 1 | 2 |'), 'a b 1 2');
    const long = makeExcerpt('あ'.repeat(500));
    assert.equal([...long].length, 151);
    assert.ok(long.endsWith('…'));
  });

  test('pageUrl：メインページはサイトの一番上、ほかは ?p=', () => {
    assert.equal(pageUrl('メインページ'), 'https://wiki.vcmc.jp/');
    assert.equal(pageUrl('はじめかた'), 'https://wiki.vcmc.jp/?p=%E3%81%AF%E3%81%98%E3%82%81%E3%81%8B%E3%81%9F');
    assert.equal(pageUrl('a', '節 1'), 'https://wiki.vcmc.jp/?p=a#%E7%AF%80%201');
  });

  test('renderArticle：ある記事へのリンクだけリンクにし、カテゴリを集め、生の HTML と危ないリンクは出さない', () => {
    const md = [
      '# 見出し',
      '[[はじめかた]]・[[無いページ]]・[[はじめかた|入り方]]',
      '<script>alert(1)</script>',
      '[危ない](javascript:alert(1)) [外](https://example.com/)',
      '[[カテゴリ:入門]]',
    ].join('\n\n');
    const { html, categories } = renderArticle(md, new Set(['はじめかた']));
    assert.deepEqual(categories, ['入門']);
    assert.ok(html.includes('<h1 id="見出し">見出し</h1>'));
    assert.ok(html.includes(`<a href="${pageUrl('はじめかた')}">はじめかた</a>`));
    assert.ok(html.includes(`<a href="${pageUrl('はじめかた')}">入り方</a>`));
    assert.ok(html.includes('無いページ') && !html.includes(encodeURIComponent('無いページ')));
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('<a href="https://example.com/">外</a>'));
  });

  test('extractFaq：「**Q. 〜**」と次の「A. 〜」を組にする。見出しで区切る', () => {
    const md = '## 参加\n\n**Q. アドレスは？**\n\nA. `vcmc.jp` です。\n\n続きの段落。\n\n## 別の話\n\nQ ではない段落\n\n**Q. 答えが無い**\n';
    assert.deepEqual(extractFaq(md), [{ question: 'アドレスは？', answer: 'vcmc.jp です。 続きの段落。' }]);
  });

  test('formatDate：日本時間の日付にする', () => {
    assert.equal(formatDate('2026-12-16T16:00:00Z'), '2026年12月17日');
    assert.equal(formatDate('だめ'), '');
  });

  test('analyze：承認のときに保存する要約・本文の文字・リンク・カテゴリ・HTML・FAQ をまとめて作る', () => {
    const a = analyze('はじめに。[[はじめかた]]\n\n**Q. 何？**\n\nA. これ。\n\n[[カテゴリ:入門]]', new Set(['はじめかた']));
    assert.equal(a.excerpt, 'はじめに。はじめかた Q. 何？ A. これ。');
    assert.deepEqual(a.links, ['はじめかた']);
    assert.deepEqual(a.categories, ['入門']);
    assert.ok(a.html.includes(`<a href="${pageUrl('はじめかた')}">`));
    assert.deepEqual(a.faq, [{ question: '何？', answer: 'これ。' }]);
  });

  test('buildPage：タイトル・説明・canonical・構造化データ。テストページは noindex', () => {
    const pages = [{ title: 'メインページ' }, { title: 'よくある質問' }, { title: 'テストページ' }];
    const set = new Set(pages.map((p) => p.title));
    const page = (title, md) => ({ title, updated: '2026-12-02T00:00:00Z', ...analyze(md, set) });
    const faq = buildPage(page('よくある質問', 'よく聞かれること。\n\n**Q. 質問？**\n\nA. 答え。'), pages);
    assert.equal(faq.title, 'よくある質問 - VoiceMC Wiki');
    assert.ok(faq.head.includes(`<link rel="canonical" href="${pageUrl('よくある質問')}">`));
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(faq.head)[1]);
    assert.deepEqual(ld['@graph'].map((n) => n['@type']), ['WebSite', 'Organization', 'Article', 'BreadcrumbList', 'FAQPage']);
    assert.ok(faq.body.includes('<h1>よくある質問</h1>'));
    assert.ok(!faq.body.includes('テストページ'), 'ページ一覧にテストページを出さない');
    assert.equal(faq.noindex, false);

    const main = buildPage(page('メインページ', '# ようこそ'), pages);
    assert.equal(main.title, 'VoiceMC Wiki - みんなで作る攻略・ルール集');
    assert.ok(main.head.includes('<link rel="canonical" href="https://wiki.vcmc.jp/">'));

    const t = buildPage(page('テストページ', 'ためし'), pages);
    assert.ok(t.head.includes('<meta name="robots" content="noindex">'));
    assert.equal(t.noindex, true);

    // </script> で構造化データが閉じられない
    const evil = buildPage(page('よくある質問', '**Q. </script><b>**\n\nA. x'), pages);
    assert.equal((evil.head.match(/<\/script>/g) || []).length, 1);
  });

  test('buildSitemap・buildLlmsTxt・buildLlmsFull：テストページを入れない', () => {
    const pages = [
      { title: 'メインページ', updated: '2026-12-01T00:00:00Z', categories: [], excerpt: '入口', body: '# 入口' },
      { title: 'はじめかた', updated: '2026-12-02T00:00:00Z', categories: ['入門'], excerpt: '入り方', body: '入り方です。' },
      { title: 'テストページ', updated: '2026-12-03T00:00:00Z', categories: [], excerpt: 'ためし', body: 'ためし' },
    ];
    const sitemap = buildSitemap(pages);
    assert.ok(sitemap.includes('<loc>https://wiki.vcmc.jp/</loc>'));
    assert.ok(sitemap.includes('<lastmod>2026-12-02T00:00:00Z</lastmod>'));
    assert.ok(!sitemap.includes(encodeURIComponent('テストページ')));
    const llms = buildLlmsTxt(pages);
    assert.ok(llms.startsWith('# VoiceMC Wiki\n'));
    assert.ok(llms.includes('## 入門\n\n- [はじめかた](https://wiki.vcmc.jp/pages/%E3%81%AF%E3%81%98%E3%82%81%E3%81%8B%E3%81%9F.md): 入り方'));
    assert.ok(!llms.includes('テストページ'));
    const full = buildLlmsFull(pages);
    assert.ok(full.includes('入り方です。'));
    assert.ok(!full.includes('ためし'));
  });
});

describe('index.js', () => {
  const r = (q) => route(new URL(`https://wiki.vcmc.jp/${q}`), 'メインページ');

  test('route：?p= の記事、何も無ければメインページ、検索・カテゴリ・特別ページは special', () => {
    assert.deepEqual(r(''), { page: 'メインページ' });
    assert.deepEqual(r(`?p=${encodeURIComponent(' はじめかた ')}`), { page: 'はじめかた' });
    assert.deepEqual(r('?p=%E3%81%8B%E3%82%99'), { page: 'が' });
    assert.deepEqual(r('?search=abc'), { special: true });
    assert.deepEqual(r('?category=x'), { special: true });
    assert.deepEqual(r('?special=backlinks&p=a'), { special: true });
    assert.deepEqual(r('?special=history&p=a'), { special: true });
  });
});

describe('ログインと書き込みの守り', () => {
  test('safeReturn：ログインのあとに戻る先は、このサイトの中だけ', () => {
    assert.equal(safeReturn('/edit.html?p=a'), '/edit.html?p=a');
    for (const bad of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)', '/a\nb', '', null, '/' + 'a'.repeat(600)]) {
      assert.equal(safeReturn(bad), '/', String(bad));
    }
  });

  test('hasBadge：認証の役職と連携の役職の両方を持っている人だけ', () => {
    const env = { VERIFY_ROLE_ID: '1', LINKED_ROLE_ID: '2' };
    assert.equal(hasBadge(env, ['1', '2', '3']), true);
    assert.equal(hasBadge(env, ['1']), false);
    assert.equal(hasBadge(env, []), false);
    assert.equal(hasBadge(env, undefined), false);
    assert.equal(hasBadge({}, ['1', '2']), false, '役職が設定されていなければ、だれにも付けない');
  });

  test('adminIds・isAdmin：設定の ADMIN_IDS（カンマか空白区切り）', () => {
    const env = { ADMIN_IDS: '111, 222 333' };
    assert.deepEqual([...adminIds(env)].sort(), ['111', '222', '333']);
    assert.equal(isAdmin(env, { id: '222' }), true);
    assert.equal(isAdmin(env, { id: '444' }), false);
    assert.equal(isAdmin({}, { id: '111' }), false);
    assert.equal(isAdmin(env, null), false);
  });

  test('checkWriteRequest：ほかのサイトからの書き込みと、JSON でない送り方を断る', () => {
    const url = new URL('https://wiki.vcmc.jp/api/edits');
    const req = (headers) => new Request(url, { method: 'POST', headers });
    assert.doesNotThrow(() => checkWriteRequest(req({ Origin: 'https://wiki.vcmc.jp', 'Content-Type': 'application/json' }), url));
    assert.throws(() => checkWriteRequest(req({ 'Content-Type': 'application/json' }), url), /画面から/);
    assert.throws(() => checkWriteRequest(req({ Origin: 'https://evil.example', 'Content-Type': 'application/json' }), url), /画面から/);
    assert.throws(() => checkWriteRequest(req({ Origin: 'https://wiki.vcmc.jp', 'Content-Type': 'text/plain' }), url));
    assert.doesNotThrow(() => checkWriteRequest(req({ Origin: 'https://wiki.vcmc.jp', 'X-Wiki-Upload': '1' }), url, { upload: true }));
    assert.throws(() => checkWriteRequest(req({ Origin: 'https://wiki.vcmc.jp' }), url, { upload: true }));
  });

  test('cookie：ログインのクッキーは HttpOnly・Secure・SameSite=Lax', () => {
    const c = cookie('__Host-wiki_session', 'x', { maxAge: 60 });
    for (const part of ['__Host-wiki_session=x', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=60']) assert.ok(c.includes(part), part);
    assert.ok(!cookie('wiki_login', '1', { httpOnly: false }).includes('HttpOnly'));
  });

  test('oneLine：改行・見えない文字・向きを変える文字を消して、長さをそろえる', () => {
    assert.equal(oneLine('a\nb\u202Ec\u200Bd', 100), 'a b c d');
    assert.equal(oneLine('あいうえお', 3), 'あいう');
    assert.equal(oneLine(null, 3), '');
  });

  test('normalizeBody：改行を LF にそろえ、最後に改行を 1 つ付ける', () => {
    assert.equal(normalizeBody('a\r\nb'), 'a\nb\n');
    assert.equal(normalizeBody('a\n'), 'a\n');
    assert.equal(normalizeBody(''), '');
  });
});

describe('画像', () => {
  const bytes = (...parts) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
  test('sniffImage：中身の先頭で種類を決める（名前や Content-Type は信じない）', () => {
    assert.equal(sniffImage(bytes([0x89], 'PNG', [13, 10, 26, 10, 0, 0])).type, 'image/png');
    assert.equal(sniffImage(bytes([0xff, 0xd8, 0xff, 0xe0])).type, 'image/jpeg');
    assert.equal(sniffImage(bytes('GIF89a', [0, 0])).type, 'image/gif');
    assert.equal(sniffImage(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ')).type, 'image/webp');
    assert.equal(sniffImage(bytes([0, 0, 0, 28], 'ftypavif', [0, 0, 0, 0])).type, 'image/avif');
    assert.equal(sniffImage(bytes('<svg xmlns="http://www.w3.org/2000/svg">')), null);
    assert.equal(sniffImage(bytes('<html>')), null);
    assert.equal(sniffImage(new Uint8Array(0)), null);
  });
});

describe('firstImage（おすすめ記事の小さい絵）', () => {
  test('この Wiki の中の画像だけを、最初の 1 つ選ぶ', () => {
    assert.equal(firstImage('前置き\n![手順](img/guide/login.avif)\n![2](img/guide/submit.avif)'), 'img/guide/login.avif');
    assert.equal(firstImage('![a](./img/x/y.png)'), 'img/x/y.png');
    assert.equal(firstImage('![a](/img/x/y.webp)'), 'img/x/y.webp');
    assert.equal(firstImage('![a](/files/0123456789abcdef0123456789abcdef.webp)'), '/files/0123456789abcdef0123456789abcdef.webp');
  });
  test('外部の画像・おかしな URL・画像でないものは使わない', () => {
    assert.equal(firstImage('![a](https://example.com/a.png) ![b](javascript:alert(1)) ![c](img/a.svg)'), null);
    assert.equal(firstImage('![a](https://example.com/a.png) ![ok](img/ok.png)'), 'img/ok.png');
    assert.equal(firstImage('[リンク](img/a.png)'), null);
    assert.equal(firstImage(''), null);
    assert.equal(firstImage(null), null);
  });
});
