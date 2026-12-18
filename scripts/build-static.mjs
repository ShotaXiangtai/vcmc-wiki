// 検索エンジンと AI のためのファイルを作る（AI SEO）。
// この Wiki の本文は、ふだんはブラウザの JavaScript が描く。JavaScript を動かさないクローラー（ChatGPT・Claude・
// Perplexity などの AI の検索）にも本文が読めるように、公開する前に次のファイルを作っておく。
//   site/_prerender/<key>.json … 記事ごとの本文の HTML と <head> に足すもの。Worker（worker/index.js）が
//                                 /?p=ページ名 の index.html に差し込む（<key> は pageKey() を参照）
//   site/sitemap.xml          … ページの一覧と最終更新日（検索エンジン向け）
//   site/llms.txt             … AI 向けの案内。Wiki の説明と、記事の Markdown へのリンク
//   site/llms-full.txt        … AI 向けに、全部の記事の Markdown を 1 つにまとめたもの
// 使い方: node scripts/build-static.mjs [--root リポジトリのフォルダ]
// GitHub Actions（deploy.yml）が公開前に実行します。作ったファイルは Git に入れません（.gitignore）。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildIndex, makeExcerpt, makePlainText } from './build-index.mjs';
import { CATEGORY_PREFIXES, EMBED_PREFIXES, SKIN_PREFIXES, checkTitle, isMcid, parseEmbed } from './rules.mjs';

export const SITE_URL = 'https://wiki.vcmc.jp';
export const SITE_NAME = 'VoiceMC Wiki';
export const SITE_TAGLINE = 'みんなで作る攻略・ルール集';
export const MAIN_PAGE = 'メインページ';
const OFFICIAL_URL = 'https://www.vcmc.jp/';
const DISCORD_URL = 'https://discord.gg/UC7Zgvkps8';
const LICENSE = { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/deed.ja' };
// 検索に出さないページ（書き方を試すためのページ）
export const NOINDEX_PAGES = new Set(['テストページ']);
// llms.txt で、カテゴリを並べる順番。ここに無いカテゴリは「その他」、OPTIONAL は最後の「Optional」へ
const CATEGORY_ORDER = ['入門', 'ルール', '遊び方'];
const OPTIONAL_CATEGORIES = new Set(['Wikiの使い方', 'この Wiki について', 'かんたん版']);
const DESCRIPTION_CHARS = 120;
const FAQ_ANSWER_CHARS = 500;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 記事のファイルの名前（ページ名の SHA-256 の先頭 16 文字）。worker/index.js と同じ計算 */
export function pageKey(title) {
  return createHash('sha256').update(title.normalize('NFC'), 'utf8').digest('hex').slice(0, 16);
}

/** 記事の URL（メインページはサイトの一番上） */
export function pageUrl(title, hash) {
  const base = title === MAIN_PAGE ? `${SITE_URL}/` : `${SITE_URL}/?p=${encodeURIComponent(title)}`;
  return hash ? `${base}#${encodeURIComponent(hash)}` : base;
}

/** 記事の Markdown の URL（llms.txt から指す） */
export function markdownUrl(title) {
  return `${SITE_URL}/pages/${encodeURIComponent(title)}.md`;
}

/** ブラウザと同じ marked（site/js/vendor/marked.umd.js）を読み込む */
let markedModule = null;
function loadMarked() {
  if (!markedModule) {
    const code = readFileSync(new URL('../site/js/vendor/marked.umd.js', import.meta.url), 'utf8');
    const mod = { exports: {} };
    new Function('module', 'exports', code)(mod, mod.exports);
    markedModule = mod.exports;
  }
  return markedModule;
}

const prefixOf = (s, prefixes) => prefixes.find((p) => s.startsWith(p)) || null;

/** リンク先として出してよい URL か（javascript: などは出さない） */
function safeHref(href) {
  const s = String(href || '').trim();
  if (!s) return null;
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) return null;
  return s;
}

/**
 * 記事の Markdown を HTML にする（クローラー向け。見た目はブラウザの描画とちがってよい）。
 * 生の HTML は出さない（タグを取って文字だけ残す）ので、DOMPurify を使わなくても安全。
 * 返り値: { html, categories }
 */
export function renderArticle(md, pageSet) {
  const { Marked } = loadMarked();
  const categories = [];
  const usedIds = new Set();
  const marked = new Marked({ gfm: true, breaks: true, async: false });
  marked.use({
    extensions: [{
      name: 'wikilink',
      level: 'inline',
      start(src) {
        const i = src.indexOf('[[');
        return i < 0 ? undefined : i;
      },
      tokenizer(src) {
        const m = /^\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/.exec(src);
        return m ? { type: 'wikilink', raw: m[0], target: m[1], label: m[2] } : undefined;
      },
      renderer(token) {
        const raw = token.target.trim();
        const cp = prefixOf(raw, CATEGORY_PREFIXES);
        if (cp) {
          const cat = raw.slice(cp.length).trim().normalize('NFC');
          if (!checkTitle(cat) && !categories.includes(cat)) categories.push(cat);
          return '';
        }
        const ep = prefixOf(raw, EMBED_PREFIXES);
        if (ep) {
          const e = parseEmbed(raw.slice(ep.length));
          if (!e) return escapeHtml(token.raw);
          return `<a href="${escapeHtml(e.url)}">${escapeHtml(e.type === 'x' ? `@${e.user} の X のポスト` : 'YouTube の動画')}</a>`;
        }
        const sp = prefixOf(raw, SKIN_PREFIXES);
        if (sp) {
          const name = raw.slice(sp.length).trim();
          return escapeHtml(isMcid(name) ? name : token.raw);
        }
        let target = raw;
        let hash = '';
        const hi = target.indexOf('#');
        if (hi >= 0) {
          hash = target.slice(hi + 1).trim().replace(/\s+/g, '_');
          target = target.slice(0, hi);
        }
        const title = target.trim().normalize('NFC');
        const label = escapeHtml(token.label != null ? token.label.trim() : raw);
        if (!title && hash) return `<a href="#${escapeHtml(encodeURIComponent(hash))}">${label}</a>`;
        if (checkTitle(title)) return escapeHtml(token.raw);
        // 無いページへのリンク（赤リンク）は、クローラーには文字だけ見せる
        if (pageSet && !pageSet.has(title)) return label;
        return `<a href="${escapeHtml(pageUrl(title, hash))}">${label}</a>`;
      },
    }],
    renderer: {
      // 生の HTML はタグを取って文字だけにする
      html({ text }) {
        return escapeHtml(String(text).replace(/<[^>]*>/g, ' '));
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        const safe = safeHref(href);
        if (!safe) return text;
        return `<a href="${escapeHtml(safe)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${text}</a>`;
      },
      // 画像はこのサイトのものだけ（外部の画像は検証で弾いているが、念のため）
      image({ href, text }) {
        const safe = safeHref(href);
        if (!safe || /^(https?:|mailto:)/i.test(safe)) return escapeHtml(text || '');
        return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(text || '')}" loading="lazy">`;
      },
      // 見出しに、ブラウザと同じ形の id を付ける（[[ページ#節]] のリンク先）
      heading({ tokens, depth, text }) {
        const base = (makePlainText(text) || '節').replace(/\s+/g, '_');
        let id = base;
        for (let n = 2; usedIds.has(id); n++) id = `${base}_${n}`;
        usedIds.add(id);
        return `<h${depth} id="${escapeHtml(id)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
    },
  });
  return { html: marked.parse(String(md)), categories };
}

/**
 * 「**Q. 質問**」の段落と、そのあとの「A. 答え」の段落から、よくある質問を取り出す（FAQPage の構造化データ用）。
 * 見出しが来たら、その質問の答えは終わり。
 */
export function extractFaq(md) {
  const blocks = String(md).replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  const faq = [];
  let current = null;
  for (const block of blocks) {
    const text = block.trim();
    const q = /^\*\*Q\.\s*([\s\S]+?)\*\*$/.exec(text);
    if (q) {
      current = { question: makePlainText(q[1]), answer: [] };
      faq.push(current);
    } else if (/^#{1,6}\s/.test(text)) {
      current = null;
    } else if (current && text) {
      current.answer.push(text);
    }
  }
  return faq
    .filter((f) => f.question && f.answer.length)
    .map((f) => {
      const chars = [...makePlainText(f.answer.join('\n\n')).replace(/^A\.\s*/, '')];
      return { question: f.question, answer: chars.length > FAQ_ANSWER_CHARS ? `${chars.slice(0, FAQ_ANSWER_CHARS).join('')}…` : chars.join('') };
    });
}

/** 2026-12-16T16:43:16+09:00 → 2026年12月16日（日本時間） */
export function formatDate(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

/** 構造化データ（JSON-LD）。</script> で閉じられないように < をエスケープする */
function jsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/** 1 つの記事の、<head> に足すものと本文（Worker が差し込む） */
export function buildPage(page, md, pages, pageSet) {
  const { title, updated } = page;
  const isMain = title === MAIN_PAGE;
  const url = pageUrl(title);
  const docTitle = isMain ? `${SITE_NAME} - ${SITE_TAGLINE}` : `${title} - ${SITE_NAME}`;
  const description = makeExcerpt(md, DESCRIPTION_CHARS);
  const noindex = NOINDEX_PAGES.has(title);
  const { html, categories } = renderArticle(md, pageSet);

  const graph = [
    { '@type': 'WebSite', '@id': `${SITE_URL}/#website`, url: `${SITE_URL}/`, name: SITE_NAME, description: SITE_TAGLINE, inLanguage: 'ja', publisher: { '@id': `${OFFICIAL_URL}#organization` } },
    { '@type': 'Organization', '@id': `${OFFICIAL_URL}#organization`, name: 'VoiceMC', url: OFFICIAL_URL, logo: `${SITE_URL}/img/logo.png` },
    {
      '@type': isMain ? 'WebPage' : 'Article',
      '@id': `${url}#page`,
      url,
      ...(isMain ? { name: docTitle } : { headline: title }),
      description,
      inLanguage: 'ja',
      dateModified: updated,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      publisher: { '@id': `${OFFICIAL_URL}#organization` },
      ...(isMain ? {} : { author: { '@type': 'Organization', name: `${SITE_NAME} の編集者`, url: `${SITE_URL}/` } }),
      license: LICENSE.url,
    },
  ];
  if (!isMain) {
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
        { '@type': 'ListItem', position: 2, name: title, item: url },
      ],
    });
  }
  const faq = extractFaq(md);
  if (faq.length) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    });
  }

  const head = [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    noindex ? '<meta name="robots" content="noindex">' : '',
    `<meta property="og:type" content="${isMain ? 'website' : 'article'}">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:title" content="${escapeHtml(docTitle)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    '<meta property="og:locale" content="ja_JP">',
    `<meta property="og:image" content="${SITE_URL}/img/logo.png">`,
    '<meta name="twitter:card" content="summary">',
    `<script type="application/ld+json">${jsonLd({ '@context': 'https://schema.org', '@graph': graph })}</script>`,
  ].filter(Boolean).join('\n');

  const catHtml = categories.length
    ? `<p>カテゴリ: ${categories.map((c) => `<a href="${SITE_URL}/?category=${escapeHtml(encodeURIComponent(c))}">${escapeHtml(c)}</a>`).join('・')}</p>\n`
    : '';
  const nav = pages
    .filter((p) => !NOINDEX_PAGES.has(p.title))
    .map((p) => `<li><a href="${escapeHtml(pageUrl(p.title))}">${escapeHtml(p.title)}</a></li>`)
    .join('');
  const body = [
    '<div class="wiki-prerender">',
    `<p><a href="${SITE_URL}/">${SITE_NAME}</a>（Minecraft サーバー VoiceMC の${SITE_TAGLINE}）</p>`,
    '<main><article>',
    `<h1>${escapeHtml(title)}</h1>`,
    html,
    catHtml,
    `<p>最終更新: ${escapeHtml(formatDate(updated))}。文章は <a href="${LICENSE.url}">${LICENSE.name}</a> で利用できます。</p>`,
    '</article></main>',
    `<nav aria-label="ページ一覧"><h2>ページ一覧</h2><ul>${nav}</ul></nav>`,
    `<footer><p><a href="${OFFICIAL_URL}">VoiceMC 公式サイト</a>・<a href="${DISCORD_URL}">公式 Discord</a></p></footer>`,
    '</div>',
  ].join('\n');

  return { title: docTitle, head, body, noindex };
}

/** sitemap.xml */
export function buildSitemap(pages) {
  const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
  const urls = pages
    .filter((p) => !NOINDEX_PAGES.has(p.title))
    .map((p) => `  <url>\n    <loc>${xml(pageUrl(p.title))}</loc>\n    <lastmod>${xml(p.updated)}</lastmod>\n  </url>`);
  urls.push(`  <url>\n    <loc>${SITE_URL}/privacy-policy</loc>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

const LLMS_INTRO = `# ${SITE_NAME}

> Minecraft（Java 版）のサーバー「VoiceMC」の、プレイヤーみんなで作る攻略・ルール集です。VoiceMC は、近接ボイスチャット（Simple Voice Chat）で話しながら遊べるサバイバルサーバーで、サーバーアドレスは vcmc.jp です。配信者もリスナーも、だれでも参加できます。

- 公式サイト: ${OFFICIAL_URL}（公式サイトの AI 向けの案内: ${OFFICIAL_URL}llms.txt）
- 公式 Discord: ${DISCORD_URL}
- Web マップ: https://map.vcmc.jp/
- 記事の文章のライセンス: ${LICENSE.name}（${LICENSE.url}）
- 下のリンクは、各記事の Markdown です。人が読むページは ${SITE_URL}/?p=ページ名 です。全部の記事をまとめたものは ${SITE_URL}/llms-full.txt にあります。
`;

/** llms.txt（記事をカテゴリごとに並べる） */
export function buildLlmsTxt(pages) {
  const groups = new Map();
  const add = (name, page) => {
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(page);
  };
  for (const p of pages) {
    if (NOINDEX_PAGES.has(p.title) || p.title === MAIN_PAGE) continue;
    const main = CATEGORY_ORDER.find((c) => p.categories.includes(c));
    if (main) add(main, p);
    else if (p.categories.length && p.categories.every((c) => OPTIONAL_CATEGORIES.has(c))) add('Optional', p);
    else add('その他', p);
  }
  const line = (p) => `- [${p.title}](${markdownUrl(p.title)}): ${p.excerpt}`;
  const sections = [`## ${MAIN_PAGE}\n\n- [${MAIN_PAGE}](${markdownUrl(MAIN_PAGE)}): この Wiki の入口`];
  for (const name of [...CATEGORY_ORDER, 'その他', 'Optional']) {
    const list = groups.get(name);
    if (list && list.length) sections.push(`## ${name}\n\n${list.map(line).join('\n')}`);
  }
  return `${LLMS_INTRO}\n${sections.join('\n\n')}\n`;
}

/** llms-full.txt（全部の記事の Markdown） */
export function buildLlmsFull(pages, sources) {
  const parts = pages
    .filter((p) => !NOINDEX_PAGES.has(p.title))
    .map((p) => `---\n\n# ${p.title}\n\nURL: ${pageUrl(p.title)}\n最終更新: ${formatDate(p.updated)}\n\n${sources.get(p.title).trim()}\n`);
  return `${LLMS_INTRO}\n${parts.join('\n')}`;
}

/** 全部のファイルを作る */
export function buildStatic(root) {
  const { pages } = buildIndex(root);
  const pageSet = new Set(pages.map((p) => p.title));
  const sources = new Map(pages.map((p) => [p.title, readFileSync(join(root, 'site', 'pages', `${p.title}.md`), 'utf8')]));
  const outDir = join(root, 'site', '_prerender');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const page of pages) {
    const built = buildPage(page, sources.get(page.title), pages, pageSet);
    writeFileSync(join(outDir, `${pageKey(page.title)}.json`), JSON.stringify(built));
  }
  writeFileSync(join(root, 'site', 'sitemap.xml'), buildSitemap(pages));
  writeFileSync(join(root, 'site', 'llms.txt'), buildLlmsTxt(pages));
  writeFileSync(join(root, 'site', 'llms-full.txt'), buildLlmsFull(pages, sources));
  return pages.length;
}

function main() {
  const args = process.argv.slice(2);
  const rootArg = args.indexOf('--root');
  const root = rootArg >= 0 ? resolve(args[rootArg + 1]) : join(dirname(fileURLToPath(import.meta.url)), '..');
  const count = buildStatic(root);
  console.log(`${count} ページの本文（site/_prerender）と sitemap.xml・llms.txt・llms-full.txt を書き出しました。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
