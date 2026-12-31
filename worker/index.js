// wiki.vcmc.jp の Worker。記事・版の履歴・ログインした人は D1（vcmc-wiki）、画像は R2（vcmc-wiki-files）に置く。
// Worker を通るのは wrangler.jsonc の assets.run_worker_first に書いたパスだけで、ほかのファイル（CSS・JS・画像）は
// Worker を通らずにそのまま返る。
//   /                    … index.html。記事の本文を差し込んで返す（JavaScript を動かさない検索エンジンや AI のクローラー向け）
//   /pages/*             … 記事の Markdown・一覧・検索のデータ（wiki.js）
//   /api/*               … 編集の投稿・承認・履歴など（wiki.js）と画像（files.js）
//   /auth/*              … Discord でのログイン（auth.js）
//   /files/*             … アップロードされた画像（files.js）
//   /sitemap.xml・/llms.txt・/llms-full.txt … 検索エンジンと AI 向け（content.js）
import { handleAuth } from './auth.js';
import { buildLlmsFull, buildLlmsTxt, buildPage, buildSitemap } from './content.js';
import { handleFiles } from './files.js';
import { errorResponse, json } from './http.js';
import { handlePages, handleWikiApi } from './wiki.js';

/**
 * URL から、何を表示する画面かを決める（site/js/view.js と同じ順番）。
 * { page: ページ名 } か { special: true }（検索・カテゴリ・特別ページ。検索に出さない）
 */
export function route(url, mainPage) {
  const params = url.searchParams;
  if (params.has('search') || params.has('category') || params.get('special')) return { special: true };
  const p = params.get('p');
  return { page: p ? p.normalize('NFC').trim() : mainPage };
}

const NOINDEX = '<meta name="robots" content="noindex, follow">';
const parseList = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** サイトの一番上：index.html に記事の本文を差し込む。失敗したら、差し込まずにそのまま返す */
async function indexPage(request, env, url) {
  const index = await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET' }));
  if (!index.ok) return index;
  const r = route(url, env.MAIN_PAGE || 'メインページ');
  let built = null;
  let status = 200;
  if (r.page) {
    try {
      const row = await env.DB.prepare('SELECT title, updated_at, html, categories, excerpt, faq FROM pages WHERE title = ?').bind(r.page).first();
      if (row) {
        const { results } = await env.DB.prepare('SELECT title FROM pages ORDER BY title').all();
        built = buildPage({
          title: row.title, updated: row.updated_at, html: row.html, excerpt: row.excerpt,
          categories: parseList(row.categories), faq: parseList(row.faq),
        }, results);
      } else {
        status = 404; // 無いページ（画面は view.js が「このページはありません」と出す）
      }
    } catch (e) {
      console.error('本文を差し込めませんでした', r.page, e && e.message);
    }
  }
  const headers = new Headers(index.headers);
  headers.delete('ETag');
  headers.delete('Content-Length');
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  if (r.special || status === 404) headers.set('X-Robots-Tag', 'noindex, follow');
  let rewriter = new HTMLRewriter();
  if (built) {
    rewriter = rewriter
      .on('title', { element(e) { e.setInnerContent(built.title); } })
      // index.html の説明文（サイト全体のもの）は、記事の説明文と重ならないように消す
      .on('meta[name="description"]', { element(e) { e.remove(); } })
      .on('head', { element(e) { e.append(built.head, { html: true }); } })
      .on('p.loading', { element(e) { e.after(built.body, { html: true }); } });
  } else if (r.special || status === 404) {
    rewriter = rewriter.on('head', { element(e) { e.append(NOINDEX, { html: true }); } });
  }
  const out = rewriter.transform(new Response(index.body, { status, headers }));
  return request.method === 'HEAD' ? new Response(null, { status, headers: out.headers }) : out;
}

/** sitemap.xml・llms.txt・llms-full.txt（記事が変わったらすぐ反映。毎回データベースから作る） */
async function seoFile(env, name) {
  if (name === 'sitemap.xml') {
    const { results } = await env.DB.prepare('SELECT title, updated_at FROM pages ORDER BY title').all();
    return new Response(buildSitemap(results.map((r) => ({ title: r.title, updated: r.updated_at }))), {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
    });
  }
  if (name === 'llms.txt') {
    const { results } = await env.DB.prepare('SELECT title, excerpt, categories FROM pages ORDER BY title').all();
    return new Response(buildLlmsTxt(results.map((r) => ({ title: r.title, excerpt: r.excerpt, categories: parseList(r.categories) }))), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
    });
  }
  const { results } = await env.DB.prepare('SELECT title, updated_at, body FROM pages ORDER BY title').all();
  return new Response(buildLlmsFull(results.map((r) => ({ title: r.title, updated: r.updated_at, body: r.body }))), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p === '/' && (request.method === 'GET' || request.method === 'HEAD')) return await indexPage(request, env, url);
      if (p === '/sitemap.xml' || p === '/llms.txt' || p === '/llms-full.txt') return await seoFile(env, p.slice(1));
      if (p.startsWith('/pages/')) return await handlePages(request, env, url);
      if (p.startsWith('/auth/')) return await handleAuth(request, env, ctx, url);
      if (p.startsWith('/files/') || p.startsWith('/api/')) {
        const res = (await handleFiles(request, env, url)) || (await handleWikiApi(request, env, ctx, url));
        return res || json({ error: 'Not Found' }, 404);
      }
      return env.ASSETS.fetch(request);
    } catch (e) {
      return errorResponse(e);
    }
  },
};
