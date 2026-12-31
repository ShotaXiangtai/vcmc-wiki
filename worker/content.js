// 記事の Markdown から、一覧・検索・クローラー向けのものを作る（Worker と、移行の道具 scripts/import-pages.mjs で使う）。
// Node の機能は使わない（Cloudflare Workers でも動くように）。
//   analyze(md, pageSet) … 記事を承認したときに 1 回だけ作るもの（短い文章・全文・リンク・カテゴリ・HTML・よくある質問）
//   buildPage(page, pages) … /?p=ページ名 の index.html に差し込む <head> と本文
//   buildSitemap / buildLlmsTxt / buildLlmsFull … sitemap.xml・llms.txt・llms-full.txt
import { Marked } from 'marked';
import { CATEGORY_PREFIXES, EMBED_PREFIXES, SKIN_PREFIXES, checkTitle, isMcid, maskCode, parseEmbed } from '../scripts/rules.mjs';

export const EXCERPT_CHARS = 150;

/** Markdown から、記号を取りのぞいた文章を作る（検索用） */
export function makePlainText(md) {
  let s = String(md).replace(/\r\n?/g, '\n');
  s = s.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(\n\1[^\n]*|(?![\s\S]))/gm, ' '); // コードブロック（閉じていなければ最後まで）
  s = s.replace(/<!--[\s\S]*?-->/g, ' '); // コメント
  s = s.replace(/<[^>]*>/g, ' '); // HTML タグ
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' '); // 画像
  s = s.replace(/\[\[(?:埋め込み|embed|カテゴリ|category):[^[\]\n]*\]\]/gi, ' '); // [[埋め込み:URL]] / [[カテゴリ:名前]]
  s = s.replace(/\[\[(?:スキン|skin):([^[\]|\n]+?)(?:\|[^[\]\n]*)?\]\]/gi, '$1'); // [[スキン:MCID]] → MCID
  s = s.replace(/\[\[([^[\]|\n]+?)\|([^[\]\n]+?)\]\]/g, '$2'); // [[ページ|表示名]]
  s = s.replace(/\[\[([^[\]|\n]+?)\]\]/g, '$1'); // [[ページ]]
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'); // [文字](URL)
  s = s.replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, ' '); // 表の区切り行
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, ''); // 見出し
  s = s.replace(/^\s{0,3}>\s?/gm, ''); // 引用
  s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, ''); // リスト
  s = s.replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' '); // 水平線
  s = s.replace(/(\*\*|__|~~|`+)/g, ''); // 強調・コード
  s = s.replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,、。]|$)/g, '$1$2');
  s = s.replace(/\|/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** 検索・一覧用の短い文章 */
export function makeExcerpt(md, max = EXCERPT_CHARS) {
  const chars = [...makePlainText(md)];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

/** 記事の中のリンク先（[[ページ]]）とカテゴリ（[[カテゴリ:名前]]）を取り出す。コードの中は除く */
export function extractLinks(md) {
  const links = new Set();
  const categories = new Set();
  const re = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;
  const text = maskCode(String(md).replace(/\r\n?/g, '\n'));
  let m;
  while ((m = re.exec(text))) {
    const target = m[1].trim();
    const cat = CATEGORY_PREFIXES.find((p) => target.startsWith(p));
    if (cat) {
      const name = target.slice(cat.length).trim().normalize('NFC');
      if (!checkTitle(name)) categories.add(name);
      continue;
    }
    if (EMBED_PREFIXES.some((p) => target.startsWith(p)) || SKIN_PREFIXES.some((p) => target.startsWith(p))) continue;
    const title = target.split('#')[0].trim().normalize('NFC');
    if (title && !checkTitle(title)) links.add(title);
  }
  return { links: [...links], categories: [...categories] };
}

export const SITE_URL = 'https://wiki.vcmc.jp';
export const SITE_NAME = 'VoiceMC Wiki';
export const SITE_TAGLINE = 'みんなで作る攻略・ルール集';
export const MAIN_PAGE = 'メインページ';
const OFFICIAL_URL = 'https://www.vcmc.jp/';
const DISCORD_URL = 'https://discord.vcmc.jp';
const LICENSE = { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/deed.ja' };
// 検索に出さないページ（書き方を試すためのページ）
export const NOINDEX_PAGES = new Set(['テストページ']);
// llms.txt で、カテゴリを並べる順番。ここに無いカテゴリは「その他」、OPTIONAL は最後の「Optional」へ
const CATEGORY_ORDER = ['入門', 'ルール', '遊び方'];
const OPTIONAL_CATEGORIES = new Set(['Wikiの使い方', 'この Wiki について', 'かんたん版']);
const DESCRIPTION_CHARS = 120;
const FAQ_ANSWER_CHARS = 500;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 記事の URL（メインページはサイトの一番上） */
export function pageUrl(title, hash) {
  const base = title === MAIN_PAGE ? `${SITE_URL}/` : `${SITE_URL}/?p=${encodeURIComponent(title)}`;
  return hash ? `${base}#${encodeURIComponent(hash)}` : base;
}

/** 記事の Markdown の URL（llms.txt から指す） */
export function markdownUrl(title) {
  return `${SITE_URL}/pages/${encodeURIComponent(title)}.md`;
}

/**
 * 記事を承認したときに作って、データベースに入れておくもの。
 * pageSet：今ある記事の名前の Set（無い記事へのリンクは、クローラーには文字だけ見せる）
 */
export function analyze(md, pageSet) {
  const { links, categories } = extractLinks(md);
  const { html } = renderArticle(md, pageSet);
  return {
    excerpt: makeExcerpt(md),
    text: makePlainText(md),
    links,
    categories,
    html,
    faq: extractFaq(md),
  };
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

/**
 * 1 つの記事の、<head> に足すものと本文（Worker が index.html に差し込む）。
 * page: { title, updated, html, categories, excerpt, faq }（html などは analyze() で前もって作ったもの）、pages: 全部の記事 [{ title }]
 */
export function buildPage(page, pages) {
  const { title, updated, html, categories, excerpt, faq } = page;
  const isMain = title === MAIN_PAGE;
  const url = pageUrl(title);
  const docTitle = isMain ? `${SITE_NAME} - ${SITE_TAGLINE}` : `${title} - ${SITE_NAME}`;
  const description = excerpt.length > DESCRIPTION_CHARS + 1 ? `${[...excerpt].slice(0, DESCRIPTION_CHARS).join('')}…` : excerpt;
  const noindex = NOINDEX_PAGES.has(title);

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
  if (faq && faq.length) {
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

/** llms-full.txt（全部の記事の Markdown。pages: [{ title, updated, body }]） */
export function buildLlmsFull(pages) {
  const parts = pages
    .filter((p) => !NOINDEX_PAGES.has(p.title))
    .map((p) => `---\n\n# ${p.title}\n\nURL: ${pageUrl(p.title)}\n最終更新: ${formatDate(p.updated)}\n\n${String(p.body).trim()}\n`);
  return `${LLMS_INTRO}\n${parts.join('\n')}`;
}
