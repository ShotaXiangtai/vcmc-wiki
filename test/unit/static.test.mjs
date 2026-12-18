// scripts/build-static.mjs（検索エンジンと AI 向けのファイル）と worker/index.js のテスト
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPage, buildSitemap, buildLlmsTxt, buildStatic, extractFaq, formatDate, pageKey, pageUrl, renderArticle,
} from '../../scripts/build-static.mjs';
import { pageKey as workerPageKey, route } from '../../worker/index.js';

describe('build-static.mjs', () => {
  test('pageKey：Worker（WebCrypto）と同じ名前になる。Unicode の正規化もそろえる', async () => {
    for (const title of ['メインページ', 'よくある質問', 'Wikiの書き方（かんたん版）', 'A b']) {
      assert.equal(pageKey(title), await workerPageKey(title));
    }
    // 「が」を 1 文字で書いても、「か」＋濁点で書いても同じ
    assert.equal(pageKey('が'), pageKey('が'));
    assert.match(pageKey('x'), /^[0-9a-f]{16}$/);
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

  test('buildPage：タイトル・説明・canonical・構造化データ。テストページは noindex', () => {
    const pages = [
      { title: 'メインページ', updated: '2026-12-01T00:00:00Z', categories: [], excerpt: '' },
      { title: 'よくある質問', updated: '2026-12-02T00:00:00Z', categories: [], excerpt: '' },
      { title: 'テストページ', updated: '2026-12-03T00:00:00Z', categories: [], excerpt: '' },
    ];
    const set = new Set(pages.map((p) => p.title));
    const faq = buildPage(pages[1], 'よく聞かれること。\n\n**Q. 質問？**\n\nA. 答え。', pages, set);
    assert.equal(faq.title, 'よくある質問 - VoiceMC Wiki');
    assert.ok(faq.head.includes(`<link rel="canonical" href="${pageUrl('よくある質問')}">`));
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(faq.head)[1]);
    assert.deepEqual(ld['@graph'].map((n) => n['@type']), ['WebSite', 'Organization', 'Article', 'BreadcrumbList', 'FAQPage']);
    assert.ok(faq.body.includes('<h1>よくある質問</h1>'));
    assert.ok(!faq.body.includes('テストページ'), 'ページ一覧にテストページを出さない');
    assert.equal(faq.noindex, false);

    const main = buildPage(pages[0], '# ようこそ', pages, set);
    assert.equal(main.title, 'VoiceMC Wiki - みんなで作る攻略・ルール集');
    assert.ok(main.head.includes('<link rel="canonical" href="https://wiki.vcmc.jp/">'));

    const t = buildPage(pages[2], 'ためし', pages, set);
    assert.ok(t.head.includes('<meta name="robots" content="noindex">'));
    assert.equal(t.noindex, true);

    // </script> で構造化データが閉じられない
    const evil = buildPage({ ...pages[1], title: 'よくある質問' }, '**Q. </script><b>**\n\nA. x', pages, set);
    assert.equal((evil.head.match(/<\/script>/g) || []).length, 1);
  });

  test('buildSitemap と buildLlmsTxt：テストページを入れない', () => {
    const pages = [
      { title: 'メインページ', updated: '2026-12-01T00:00:00Z', categories: [], excerpt: '入口' },
      { title: 'はじめかた', updated: '2026-12-02T00:00:00Z', categories: ['入門'], excerpt: '入り方' },
      { title: 'テストページ', updated: '2026-12-03T00:00:00Z', categories: [], excerpt: 'ためし' },
    ];
    const sitemap = buildSitemap(pages);
    assert.ok(sitemap.includes('<loc>https://wiki.vcmc.jp/</loc>'));
    assert.ok(sitemap.includes('<lastmod>2026-12-02T00:00:00Z</lastmod>'));
    assert.ok(!sitemap.includes(encodeURIComponent('テストページ')));
    const llms = buildLlmsTxt(pages);
    assert.ok(llms.startsWith('# VoiceMC Wiki\n'));
    assert.ok(llms.includes('## 入門\n\n- [はじめかた](https://wiki.vcmc.jp/pages/%E3%81%AF%E3%81%98%E3%82%81%E3%81%8B%E3%81%9F.md): 入り方'));
    assert.ok(!llms.includes('テストページ'));
  });

  test('buildStatic：一時フォルダの記事から、本文・sitemap.xml・llms.txt・llms-full.txt を書き出す', () => {
    const root = mkdtempSync(join(tmpdir(), 'wiki-static-'));
    try {
      mkdirSync(join(root, 'site', 'pages'), { recursive: true });
      writeFileSync(join(root, 'site', 'pages', 'メインページ.md'), '# ようこそ\n\n[[はじめかた]]へ');
      writeFileSync(join(root, 'site', 'pages', 'はじめかた.md'), '入り方です。\n\n[[カテゴリ:入門]]');
      assert.equal(buildStatic(root), 2);
      const files = readdirSync(join(root, 'site', '_prerender')).sort();
      assert.deepEqual(files, [`${pageKey('はじめかた')}.json`, `${pageKey('メインページ')}.json`].sort());
      const data = JSON.parse(readFileSync(join(root, 'site', '_prerender', `${pageKey('メインページ')}.json`), 'utf8'));
      assert.ok(data.body.includes(`<a href="${pageUrl('はじめかた')}">はじめかた</a>`));
      assert.ok(readFileSync(join(root, 'site', 'llms-full.txt'), 'utf8').includes('入り方です。'));
      assert.ok(readFileSync(join(root, 'site', 'sitemap.xml'), 'utf8').includes('<urlset'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('worker/index.js', () => {
  const r = (q) => route(new URL(`https://wiki.vcmc.jp/${q}`), 'メインページ');

  test('route：?p= の記事、何も無ければメインページ、検索・カテゴリ・特別ページは special', () => {
    assert.deepEqual(r(''), { page: 'メインページ' });
    assert.deepEqual(r(`?p=${encodeURIComponent(' はじめかた ')}`), { page: 'はじめかた' });
    assert.deepEqual(r('?p=%E3%81%8B%E3%82%99'), { page: 'が' });
    assert.deepEqual(r('?search=abc'), { special: true });
    assert.deepEqual(r('?category=x'), { special: true });
    assert.deepEqual(r('?special=backlinks&p=a'), { special: true });
  });
});
