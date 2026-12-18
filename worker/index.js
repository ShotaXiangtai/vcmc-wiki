// wiki.vcmc.jp の入口の Worker。サイトの一番上（/ と /?p=ページ名 など）だけがここを通る
// （wrangler.jsonc の assets.run_worker_first）。ほかのファイルは、Worker を通らずにそのまま返る。
//
// 記事の本文は、ふだんはブラウザの JavaScript（site/js/view.js）が描く。JavaScript を動かさない検索エンジンや
// AI のクローラーにも本文が読めるように、公開する前に作っておいた本文（scripts/build-static.mjs が作る
// site/_prerender/<key>.json）を index.html に差し込んで返す。
// ブラウザでは、差し込んだ本文は CSS で隠れていて（site/css/wiki.css の .wiki-prerender）、view.js が描き直す。
// 何かで失敗したときは、差し込まずに index.html をそのまま返す（ふだんの表示は変わらない）。

/** 記事のファイルの名前（ページ名の SHA-256 の先頭 16 文字）。scripts/build-static.mjs の pageKey と同じ計算 */
export async function pageKey(title) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(title.normalize('NFC')));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // 差し込み用のファイルは、外から直接は見せない（中身は記事と同じ）
    if (url.pathname.startsWith('/_prerender/')) return new Response('Not Found', { status: 404 });
    if (url.pathname !== '/' || (request.method !== 'GET' && request.method !== 'HEAD')) return env.ASSETS.fetch(request);

    // index.html を取る。前の版（ETag）と比べる条件付きのリクエストにはしない（中身が記事ごとに変わるため）
    const index = await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET' }));
    if (!index.ok) return index;
    const r = route(url, env.MAIN_PAGE || 'メインページ');

    let data = null;
    let status = 200;
    if (r.page) {
      try {
        const res = await env.ASSETS.fetch(new Request(new URL(`/_prerender/${await pageKey(r.page)}.json`, url)));
        if (res.ok) data = await res.json();
        else if (res.status === 404) status = 404; // 無いページ（画面は view.js が「このページはありません」と出す）
      } catch (e) {
        console.error('本文を差し込めませんでした', r.page, e);
      }
    }

    const headers = new Headers(index.headers);
    headers.delete('ETag');
    headers.delete('Content-Length');
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    if (r.special || status === 404) headers.set('X-Robots-Tag', 'noindex, follow');

    let rewriter = new HTMLRewriter();
    if (data) {
      rewriter = rewriter
        .on('title', { element(e) { e.setInnerContent(data.title); } })
        // index.html の説明文（サイト全体のもの）は、記事の説明文と重ならないように消す
        .on('meta[name="description"]', { element(e) { e.remove(); } })
        .on('head', { element(e) { e.append(data.head, { html: true }); } })
        .on('p.loading', { element(e) { e.after(data.body, { html: true }); } });
    } else if (r.special || status === 404) {
      rewriter = rewriter.on('head', { element(e) { e.append(NOINDEX, { html: true }); } });
    }
    const out = rewriter.transform(new Response(index.body, { status, headers }));
    return request.method === 'HEAD' ? new Response(null, { status, headers: out.headers }) : out;
  },
};
