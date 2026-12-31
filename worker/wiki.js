// 記事の読み書きと、承認の流れ。
//   だれでも（Discord でログインした人）編集を投稿できる → 承認待ち → 運営が承認すると公開。運営の編集はすぐ公開。
//   版はすべて残り、運営は前の版に戻せる。
import { CONTENT_MAX_BYTES, SUMMARY_MAX_CHARS, byteLength, checkTitle, findForbidden } from '../scripts/rules.mjs';
import { adminIds, currentUser, requireAdmin, requireUser } from './auth.js';
import { analyze, pageUrl, SITE_URL } from './content.js';
import { HttpError, checkWriteRequest, json, nowIso, oneLine, readJson } from './http.js';

// 1 人あたりの上限（運営は除く）
const MAX_PENDING_PER_USER = 10;
const MAX_SUBMITS_PER_DAY = 30;
// 特に注意して見てほしいページ（承認の画面で知らせる）
const PROTECTED_PAGES = new Set(['利用規約', 'ライセンス', '利用規約（かんたん版）', 'ライセンス（かんたん版）', '画像のルール', '画像のルール（かんたん版）']);
const INDEXNOW_KEY = 'cb18db89ddc9f8c50471bdf5725c8df8'; // 公開して使うキー（サイトの /<キー>.txt と同じ）
const FILE_REF = /\/files\/([0-9a-f]{32}\.(?:webp|png|jpg|gif|avif))/g;

const parseList = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/**
 * 本文の最初の画像（おすすめ記事の小さい絵に使う）。この Wiki の中の画像だけ（img/… と /files/…）。
 * 外部の画像は Wiki では表示しないので使わない。
 */
export function firstImage(body) {
  const re = /!\[[^\]\n]*\]\(\s*<?([^)\s>]+)/g;
  for (const m of String(body || '').matchAll(re)) {
    const src = m[1].replace(/^\.\//, '');
    if (/^\/?img\/[^?#:]+\.(?:avif|webp|png|jpe?g|gif)$/i.test(src)) return src.replace(/^\//, '');
    if (/^\/files\/[0-9a-f]{32}\.(?:webp|png|jpg|gif|avif)$/.test(src)) return src;
  }
  return null;
}

/** 本文の形をそろえる（改行は LF、最後に改行を 1 つ） */
export function normalizeBody(s) {
  const c = String(s == null ? '' : s).replace(/\r\n?/g, '\n');
  return c && !c.endsWith('\n') ? `${c}\n` : c;
}

function normalizeTitle(t) {
  return String(t == null ? '' : t).normalize('NFC').trim();
}

async function bumpVersion(env) {
  return env.DB.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'version'");
}

/**
 * 承認された版を記事に反映する（一覧・検索・クローラー向けのものもここで作る）。
 * rev: { id, title, body（削除は null）, author, user_id }
 */
async function publish(env, ctx, url, rev) {
  const now = nowIso();
  const stmts = [];
  if (rev.body == null) {
    stmts.push(env.DB.prepare('DELETE FROM pages WHERE title = ?').bind(rev.title));
  } else {
    const { results } = await env.DB.prepare('SELECT title FROM pages').all();
    const pageSet = new Set(results.map((r) => r.title));
    pageSet.add(rev.title);
    const a = analyze(rev.body, pageSet);
    stmts.push(env.DB.prepare(
      `INSERT INTO pages (title, body, rev_id, updated_at, author, author_id, excerpt, text, links, categories, html, faq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (title) DO UPDATE SET body = excluded.body, rev_id = excluded.rev_id, updated_at = excluded.updated_at,
         author = excluded.author, author_id = excluded.author_id, excerpt = excluded.excerpt, text = excluded.text,
         links = excluded.links, categories = excluded.categories, html = excluded.html, faq = excluded.faq`,
    ).bind(rev.title, rev.body, rev.id, now, rev.author, rev.user_id || null, a.excerpt, a.text,
      JSON.stringify(a.links), JSON.stringify(a.categories), a.html, JSON.stringify(a.faq)));
    // 本文で使っている承認待ちの画像も、いっしょに公開する
    const keys = [...new Set([...rev.body.matchAll(FILE_REF)].map((m) => m[1]))];
    for (const key of keys) {
      stmts.push(env.DB.prepare("UPDATE images SET status = 'approved' WHERE key = ? AND status = 'pending'").bind(key));
    }
  }
  stmts.push(await bumpVersion(env));
  await env.DB.batch(stmts);
  // 検索エンジンに知らせる（IndexNow）。本番だけ（手元で試すときの DEV_LOGIN がある間は送らない）
  if (url.origin === SITE_URL && !env.DEV_LOGIN && rev.body != null) {
    ctx.waitUntil(fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: url.host, key: INDEXNOW_KEY, keyLocation: `${SITE_URL}/${INDEXNOW_KEY}.txt`, urlList: [pageUrl(rev.title)] }),
    }).catch(() => {}));
  }
}

async function writeLog(env, actor, action, target, detail) {
  await env.DB.prepare('INSERT INTO log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(nowIso(), actor, action, target, detail == null ? null : String(detail)).run();
}

/** Discord の Markdown として効いてしまう記号を無効にする（通知の文に使う） */
const escapeDiscord = (s) => String(s).replace(/[\\*_~`|>#@[\]()<:-]/g, (c) => `\\${c}`);

/** 承認待ちが来たことを Discord に知らせる（Secret の REVIEW_WEBHOOK_URL があるときだけ） */
function notifyReview(env, ctx, url, rev, user) {
  if (!env.REVIEW_WEBHOOK_URL) return;
  const kind = rev.kind === 'create' ? '新しいページ' : '編集';
  const lines = [
    '📝 **Wiki に承認待ちの投稿があります**',
    `「${escapeDiscord(rev.title)}」の${kind}・${escapeDiscord(user.name)}${user.verified ? '（✔ 認証済み）' : ''}`,
    rev.summary ? `要約：${escapeDiscord(rev.summary)}` : '',
    `${url.origin}/?special=review&id=${rev.id}`,
  ].filter(Boolean);
  ctx.waitUntil(fetch(env.REVIEW_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: lines.join('\n'), allowed_mentions: { parse: [] } }),
  }).catch(() => {}));
}

// ---------------------------------------------------------------------------
// 読むだけのもの（だれでも）
// ---------------------------------------------------------------------------

async function etagOf(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'version'").first();
  return `"v${row ? row.value : 0}"`;
}

/** /pages/index.json：記事の一覧（一覧・最近の更新・カテゴリ・リンク元） */
async function pagesIndex(request, env) {
  const etag = await etagOf(env);
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
  const { results } = await env.DB.prepare(
    `SELECT p.title, p.excerpt, p.updated_at, p.author, p.categories, p.links, p.featured_at,
       CASE WHEN p.featured_at IS NOT NULL THEN p.body END AS featured_body, u.verified
     FROM pages p LEFT JOIN users u ON u.id = p.author_id ORDER BY p.title`,
  ).all();
  const list = results.map((r) => {
    const item = {
      title: r.title, excerpt: r.excerpt, updated: r.updated_at, author: r.author, verified: !!r.verified,
      categories: parseList(r.categories), links: parseList(r.links),
    };
    // おすすめ記事だけ、選ばれた時刻と最初の画像を付ける
    if (r.featured_at) {
      item.featured = r.featured_at;
      const image = firstImage(r.featured_body);
      if (image) item.image = image;
    }
    return item;
  });
  return new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag } });
}

/** /pages/search.json：全文検索のデータ */
async function pagesSearch(request, env) {
  const etag = await etagOf(env);
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
  const { results } = await env.DB.prepare('SELECT title, text FROM pages ORDER BY title').all();
  return new Response(JSON.stringify(results), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag } });
}

/** /pages/<ページ名>.md：記事の Markdown（AI もそのまま読めるように公開。検索には出さない） */
async function pageMarkdown(request, env, name) {
  let title;
  try { title = normalizeTitle(decodeURIComponent(name)); } catch { return new Response('Not Found', { status: 404 }); }
  if (checkTitle(title)) return new Response('Not Found', { status: 404 });
  const row = await env.DB.prepare('SELECT body, rev_id FROM pages WHERE title = ?').bind(title).first();
  if (!row) return new Response('Not Found', { status: 404, headers: { 'X-Robots-Tag': 'noindex' } });
  const etag = `"r${row.rev_id}"`;
  const headers = {
    'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag,
    'X-Robots-Tag': 'noindex', 'X-Wiki-Rev': String(row.rev_id),
  };
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : row.body, { headers });
}

export async function handlePages(request, env, url) {
  const rest = url.pathname.slice('/pages/'.length);
  if (rest === 'index.json') return pagesIndex(request, env);
  if (rest === 'search.json') return pagesSearch(request, env);
  if (rest.endsWith('.md')) return pageMarkdown(request, env, rest.slice(0, -3));
  return new Response('Not Found', { status: 404 });
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/** 版の一覧の 1 行（本文なし） */
function revRow(r, env) {
  return {
    id: r.id, title: r.title, summary: r.summary, author: r.author, userId: r.user_id,
    verified: !!r.verified, admin: !!r.user_id && adminIds(env).has(r.user_id),
    createdAt: r.created_at, reviewedAt: r.reviewed_at, kind: r.kind, status: r.status, note: r.review_note,
  };
}

const REV_COLUMNS = 'r.id, r.title, r.summary, r.author, r.user_id, r.created_at, r.reviewed_at, r.kind, r.status, r.review_note, u.verified';

/** GET /api/me：ログインしている人と、自分の投稿の状態 */
async function me(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ user: null });
  const { results } = await env.DB.prepare(
    `SELECT ${REV_COLUMNS} FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 20`,
  ).bind(user.id).all();
  let pendingCount = null;
  if (user.admin) {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM revisions WHERE status = 'pending'").first();
    pendingCount = row ? row.n : 0;
  }
  return json({
    user: { id: user.id, name: user.name, verified: user.verified, admin: user.admin, blocked: user.blocked, blockedReason: user.blocked ? user.blocked_reason || '' : null },
    mine: results.map((r) => revRow(r, env)),
    pendingCount,
  });
}

/** POST /api/edits：編集を投稿する（運営はすぐ公開、ほかの人は承認待ち） */
async function submitEdit(request, env, ctx, url) {
  checkWriteRequest(request, url);
  const user = await requireUser(request, env);
  if (user.blocked) throw new HttpError(403, `投稿が禁止されています。${user.blocked_reason ? `（理由：${user.blocked_reason}）` : ''}`);
  const data = await readJson(request, CONTENT_MAX_BYTES * 3);
  if (data.agree !== true) throw new HttpError(400, '利用規約とライセンスへの同意にチェックを入れてください。');
  const title = normalizeTitle(data.title);
  const titleError = checkTitle(title);
  if (titleError) throw new HttpError(400, titleError);
  const body = normalizeBody(data.body);
  if (!body.trim()) throw new HttpError(400, '本文が空です。');
  if (byteLength(body) > CONTENT_MAX_BYTES) throw new HttpError(400, `本文が長すぎます（${CONTENT_MAX_BYTES.toLocaleString('ja-JP')} バイトまで）。ページを分けてください。`);
  const bad = findForbidden(body);
  if (bad.length) throw new HttpError(400, `使えない記述が含まれています：${bad.map((b) => `${b.label}（${b.line}行目）`).join('、')}`);
  const summary = oneLine(data.summary, SUMMARY_MAX_CHARS);
  const baseRev = Number.isInteger(data.baseRev) ? data.baseRev : null;

  const current = await env.DB.prepare('SELECT rev_id, body FROM pages WHERE title = ?').bind(title).first();
  if (data.newPage === true && current) throw new HttpError(409, `「${title}」は既にあります。既存のページを編集してください。`);
  if (current && current.body === body) throw new HttpError(400, '内容が変更されていません。');
  const kind = current ? 'edit' : 'create';
  const now = nowIso();

  if (user.admin) {
    const res = await env.DB.prepare(
      `INSERT INTO revisions (title, body, summary, user_id, author, created_at, base_rev, kind, status, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`,
    ).bind(title, body, summary, user.id, user.name, now, current ? current.rev_id : null, kind, user.id, now).run();
    const id = res.meta.last_row_id;
    await publish(env, ctx, url, { id, title, body, author: user.name, user_id: user.id });
    return json({ status: 'approved', id });
  }

  // 同じページへの自分の承認待ちがあれば、新しい内容で置き換える（承認待ちを増やさない）
  const mine = await env.DB.prepare("SELECT id FROM revisions WHERE user_id = ? AND title = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").bind(user.id, title).first();
  const counts = await env.DB.prepare(
    "SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS today FROM revisions WHERE user_id = ?",
  ).bind(new Date(Date.now() - 86400 * 1000).toISOString(), user.id).first();
  if ((counts.today || 0) >= MAX_SUBMITS_PER_DAY) throw new HttpError(429, `投稿は 1 日 ${MAX_SUBMITS_PER_DAY} 回までです。明日また投稿してください。`);
  if (mine) {
    await env.DB.prepare('UPDATE revisions SET body = ?, summary = ?, base_rev = ?, created_at = ?, kind = ? WHERE id = ?')
      .bind(body, summary, current ? current.rev_id : baseRev, now, kind, mine.id).run();
    return json({ status: 'pending', id: mine.id, replaced: true });
  }
  if ((counts.pending || 0) >= MAX_PENDING_PER_USER) throw new HttpError(429, `承認待ちの投稿は ${MAX_PENDING_PER_USER} 件までです。承認されるまでお待ちください。`);
  const res = await env.DB.prepare(
    "INSERT INTO revisions (title, body, summary, user_id, author, created_at, base_rev, kind, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
  ).bind(title, body, summary, user.id, user.name, now, current ? current.rev_id : null, kind).run();
  const id = res.meta.last_row_id;
  notifyReview(env, ctx, url, { id, title, kind, summary }, user);
  return json({ status: 'pending', id });
}

/** GET /api/pending：承認待ちの一覧（中身は出さない） */
async function pendingList(env) {
  const { results } = await env.DB.prepare(
    `SELECT ${REV_COLUMNS} FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.id LIMIT 200`,
  ).all();
  return json({ pending: results.map((r) => revRow(r, env)) });
}

/** GET /api/history?title=：公開された版の一覧（新しい順） */
async function history(env, url) {
  const title = normalizeTitle(url.searchParams.get('title'));
  if (checkTitle(title)) throw new HttpError(400, 'ページ名が正しくありません。');
  const { results } = await env.DB.prepare(
    `SELECT ${REV_COLUMNS} FROM revisions r LEFT JOIN users u ON u.id = r.user_id
     WHERE r.title = ? AND r.status = 'approved' ORDER BY COALESCE(r.reviewed_at, r.created_at) DESC, r.id DESC LIMIT 200`,
  ).bind(title).all();
  const page = await env.DB.prepare('SELECT rev_id FROM pages WHERE title = ?').bind(title).first();
  return json({ title, current: page ? page.rev_id : null, revisions: results.map((r) => revRow(r, env)) });
}

/** GET /api/recent：最近の変更（公開されたもの。新しい順） */
async function recent(env) {
  const { results } = await env.DB.prepare(
    `SELECT ${REV_COLUMNS} FROM revisions r LEFT JOIN users u ON u.id = r.user_id
     WHERE r.status = 'approved' ORDER BY COALESCE(r.reviewed_at, r.created_at) DESC, r.id DESC LIMIT 100`,
  ).all();
  return json({ revisions: results.map((r) => revRow(r, env)) });
}

/**
 * GET /api/revision?id=：1 つの版の中身と、比べる相手。
 * 公開された版はだれでも、承認待ち・差し戻し・取り下げは、書いた本人と運営だけ見られる。
 */
async function revision(request, env, url) {
  const id = Number(url.searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, '版の番号が正しくありません。');
  const r = await env.DB.prepare(`SELECT ${REV_COLUMNS}, r.body, r.base_rev FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.id = ?`).bind(id).first();
  if (!r) throw new HttpError(404, 'その版はありません。');
  const user = await currentUser(request, env);
  if (r.status !== 'approved' && !(user && (user.admin || user.id === r.user_id))) throw new HttpError(404, 'その版はありません。');

  const page = await env.DB.prepare('SELECT rev_id, body FROM pages WHERE title = ?').bind(r.title).first();
  let compare = null; // 比べる相手 { id, body, label }
  if (r.status === 'approved') {
    const prev = await env.DB.prepare(
      `SELECT id, body FROM revisions WHERE title = ? AND status = 'approved' AND id != ?
       AND COALESCE(reviewed_at, created_at) <= ? ORDER BY COALESCE(reviewed_at, created_at) DESC, id DESC LIMIT 1`,
    ).bind(r.title, r.id, r.reviewed_at || r.created_at).first();
    if (prev) compare = { id: prev.id, body: prev.body, label: 'ひとつ前の版' };
  } else if (page) {
    compare = { id: page.rev_id, body: page.body, label: '公開中の版' };
  }
  return json({
    revision: { ...revRow(r, env), body: r.body, baseRev: r.base_rev },
    compare,
    current: page ? page.rev_id : null,
    outdated: r.status === 'pending' && !!page && r.base_rev != null && r.base_rev !== page.rev_id,
    protectedPage: PROTECTED_PAGES.has(r.title),
    canReview: !!(user && user.admin),
  });
}

/** GET /api/contributions?user=：その人の投稿（公開されたもの。本人と運営には全部） */
async function contributions(request, env, url) {
  const id = String(url.searchParams.get('user') || '');
  if (!/^[\w-]{1,40}$/.test(id)) throw new HttpError(400, '人の指定が正しくありません。');
  const viewer = await currentUser(request, env);
  const all = !!(viewer && (viewer.admin || viewer.id === id));
  const u = await env.DB.prepare('SELECT id, name, username, verified, blocked, blocked_reason, created_at FROM users WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(404, 'その人は見つかりません。');
  const { results } = await env.DB.prepare(
    `SELECT ${REV_COLUMNS} FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.user_id = ? ${all ? '' : "AND r.status = 'approved'"} ORDER BY r.id DESC LIMIT 200`,
  ).bind(id).all();
  const isStaff = !!(viewer && viewer.admin);
  return json({
    user: {
      id: u.id, name: u.name, verified: !!u.verified, admin: adminIds(env).has(u.id),
      ...(isStaff ? { username: u.username, blocked: !!u.blocked, blockedReason: u.blocked_reason, since: u.created_at } : {}),
    },
    revisions: results.map((r) => revRow(r, env)),
    canModerate: isStaff && !adminIds(env).has(u.id),
  });
}

/** POST /api/review：承認か差し戻し（運営） */
async function review(request, env, ctx, url) {
  checkWriteRequest(request, url);
  const admin = await requireAdmin(request, env);
  const data = await readJson(request);
  const id = Number(data.id);
  const action = data.action;
  const note = oneLine(data.note, 200);
  if (action !== 'approve' && action !== 'reject') throw new HttpError(400, '操作が正しくありません。');
  const rev = await env.DB.prepare("SELECT * FROM revisions WHERE id = ? AND status = 'pending'").bind(id).first();
  if (!rev) throw new HttpError(409, 'その投稿は、もう承認待ちではありません（ほかの運営が対応したか、取り下げられました）。');
  const now = nowIso();
  if (action === 'reject') {
    await env.DB.prepare("UPDATE revisions SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'")
      .bind(admin.id, now, note || null, id).run();
    await writeLog(env, admin.id, 'reject', rev.title, `rev ${id}${note ? `：${note}` : ''}`);
    return json({ ok: true, status: 'rejected' });
  }
  const upd = await env.DB.prepare("UPDATE revisions SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'")
    .bind(admin.id, now, note || null, id).run();
  if (!upd.meta.changes) throw new HttpError(409, 'その投稿は、もう承認待ちではありません。');
  await publish(env, ctx, url, rev);
  await writeLog(env, admin.id, 'approve', rev.title, `rev ${id}`);
  return json({ ok: true, status: 'approved' });
}

/** POST /api/withdraw：自分の承認待ちを取り下げる */
async function withdraw(request, env, url) {
  checkWriteRequest(request, url);
  const user = await requireUser(request, env);
  const data = await readJson(request);
  const res = await env.DB.prepare("UPDATE revisions SET status = 'withdrawn', reviewed_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'")
    .bind(nowIso(), Number(data.id), user.id).run();
  if (!res.meta.changes) throw new HttpError(409, 'その投稿は取り下げられません（もう承認待ちではありません）。');
  return json({ ok: true });
}

/** POST /api/revert：前の版に戻す（運営） */
async function revert(request, env, ctx, url) {
  checkWriteRequest(request, url);
  const admin = await requireAdmin(request, env);
  const data = await readJson(request);
  const old = await env.DB.prepare("SELECT id, title, body FROM revisions WHERE id = ? AND status = 'approved'").bind(Number(data.id)).first();
  if (!old || old.body == null) throw new HttpError(404, 'その版には戻せません。');
  const current = await env.DB.prepare('SELECT rev_id, body FROM pages WHERE title = ?').bind(old.title).first();
  if (current && current.body === old.body) throw new HttpError(400, 'いまの版と同じ内容です。');
  const note = oneLine(data.note, 80);
  const summary = oneLine(`版 ${old.id} に戻す${note ? `：${note}` : ''}`, SUMMARY_MAX_CHARS);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO revisions (title, body, summary, user_id, author, created_at, base_rev, kind, status, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'revert', 'approved', ?, ?)`,
  ).bind(old.title, old.body, summary, admin.id, admin.name, now, current ? current.rev_id : null, admin.id, now).run();
  await publish(env, ctx, url, { id: res.meta.last_row_id, title: old.title, body: old.body, author: admin.name, user_id: admin.id });
  await writeLog(env, admin.id, 'revert', old.title, `to rev ${old.id}`);
  return json({ ok: true, id: res.meta.last_row_id });
}

/** POST /api/delete：ページを消す（運営。版の履歴は残るので、あとから戻せる） */
async function deletePage(request, env, ctx, url) {
  checkWriteRequest(request, url);
  const admin = await requireAdmin(request, env);
  const data = await readJson(request);
  const title = normalizeTitle(data.title);
  const current = await env.DB.prepare('SELECT rev_id FROM pages WHERE title = ?').bind(title).first();
  if (!current) throw new HttpError(404, 'そのページはありません。');
  const note = oneLine(data.note, 80);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO revisions (title, body, summary, user_id, author, created_at, base_rev, kind, status, reviewed_by, reviewed_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, 'delete', 'approved', ?, ?)`,
  ).bind(title, oneLine(`ページを削除${note ? `：${note}` : ''}`, SUMMARY_MAX_CHARS), admin.id, admin.name, now, current.rev_id, admin.id, now).run();
  await publish(env, ctx, url, { id: res.meta.last_row_id, title, body: null, author: admin.name, user_id: admin.id });
  await writeLog(env, admin.id, 'delete', title, note);
  return json({ ok: true });
}

/** POST /api/feature：おすすめ記事にする・外す（運営） */
async function feature(request, env, url) {
  checkWriteRequest(request, url);
  const admin = await requireAdmin(request, env);
  const data = await readJson(request);
  const title = normalizeTitle(data.title);
  const on = data.featured === true;
  if (on && title === (env.MAIN_PAGE || 'メインページ')) throw new HttpError(400, 'メインページはおすすめ記事にできません。');
  const page = await env.DB.prepare('SELECT featured_at FROM pages WHERE title = ?').bind(title).first();
  if (!page) throw new HttpError(404, 'そのページはありません。');
  if (!!page.featured_at === on) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE pages SET featured_at = ? WHERE title = ?').bind(on ? nowIso() : null, title),
    await bumpVersion(env),
  ]);
  await writeLog(env, admin.id, on ? 'feature' : 'unfeature', title, null);
  return json({ ok: true });
}

/** POST /api/block：投稿の禁止と解除（運営。禁止すると、その人の承認待ちは差し戻す） */
async function block(request, env, url) {
  checkWriteRequest(request, url);
  const admin = await requireAdmin(request, env);
  const data = await readJson(request);
  const id = String(data.userId || '');
  if (adminIds(env).has(id)) throw new HttpError(400, '運営は投稿禁止にできません。');
  const u = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(404, 'その人は見つかりません。');
  const blocked = data.blocked === true;
  const reason = oneLine(data.reason, 100);
  const stmts = [env.DB.prepare('UPDATE users SET blocked = ?, blocked_reason = ? WHERE id = ?').bind(blocked ? 1 : 0, blocked ? reason || null : null, id)];
  if (blocked) {
    stmts.push(env.DB.prepare("UPDATE revisions SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = '投稿禁止' WHERE user_id = ? AND status = 'pending'")
      .bind(admin.id, nowIso(), id));
  }
  await env.DB.batch(stmts);
  await writeLog(env, admin.id, blocked ? 'block' : 'unblock', id, reason);
  return json({ ok: true });
}

/** GET /api/log：運営の操作の記録（運営） */
async function log(request, env) {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    'SELECT l.id, l.at, l.action, l.target, l.detail, u.name AS actor FROM log l LEFT JOIN users u ON u.id = l.actor ORDER BY l.id DESC LIMIT 200',
  ).all();
  return json({ log: results });
}

export async function handleWikiApi(request, env, ctx, url) {
  const p = url.pathname;
  const get = request.method === 'GET' || request.method === 'HEAD';
  const post = request.method === 'POST';
  if (get && p === '/api/me') return me(request, env);
  if (get && p === '/api/pending') return pendingList(env);
  if (get && p === '/api/history') return history(env, url);
  if (get && p === '/api/recent') return recent(env);
  if (get && p === '/api/revision') return revision(request, env, url);
  if (get && p === '/api/contributions') return contributions(request, env, url);
  if (get && p === '/api/log') return log(request, env);
  if (post && p === '/api/edits') return submitEdit(request, env, ctx, url);
  if (post && p === '/api/review') return review(request, env, ctx, url);
  if (post && p === '/api/withdraw') return withdraw(request, env, url);
  if (post && p === '/api/revert') return revert(request, env, ctx, url);
  if (post && p === '/api/delete') return deletePage(request, env, ctx, url);
  if (post && p === '/api/block') return block(request, env, url);
  if (post && p === '/api/feature') return feature(request, env, url);
  return null;
}
