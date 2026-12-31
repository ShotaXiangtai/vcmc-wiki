// 画像のアップロードと配信（中身は R2 の vcmc-wiki-files、記録は D1 の images）。
//   POST /api/images        … 画像を上げる（ログインした人。ブラウザで縮めて WebP などにしてから送る）
//   GET  /files/<key>       … 画像を返す。承認待ちの画像は、上げた本人と運営にだけ見える
//   GET  /api/images        … 承認待ちの画像の一覧（運営）
//   POST /api/images/delete … 画像を消す（運営。承認待ちのものは上げた本人も）
// 画像は、その画像を使った編集が承認されると公開になる（wiki.js の publish）。運営が上げた画像はすぐ公開。
import { currentUser, requireAdmin, requireUser } from './auth.js';
import { HttpError, checkWriteRequest, json, nowIso, oneLine, readJson, sha256Hex } from './http.js';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_UPLOADS_PER_DAY = 30;

/** 中身の先頭から、画像の種類を見分ける（Content-Type は信じない） */
export function sniffImage(bytes) {
  const b = bytes;
  const ascii = (start, len) => String.fromCharCode(...b.subarray(start, start + len));
  if (b.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  if (b.length > 8 && b[0] === 0x89 && ascii(1, 3) === 'PNG') return { ext: 'png', type: 'image/png' };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (b.length > 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return { ext: 'gif', type: 'image/gif' };
  if (b.length > 12 && ascii(4, 4) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 4))) return { ext: 'avif', type: 'image/avif' };
  return null;
}

async function upload(request, env, url) {
  checkWriteRequest(request, url, { upload: true });
  const user = await requireUser(request, env);
  if (user.blocked) throw new HttpError(403, '投稿が禁止されているため、画像を上げられません。');
  if (Number(request.headers.get('Content-Length') || 0) > MAX_IMAGE_BYTES) throw new HttpError(413, `画像は ${MAX_IMAGE_BYTES / 1024 / 1024}MB までです。`);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, '画像が空です。');
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, `画像は ${MAX_IMAGE_BYTES / 1024 / 1024}MB までです。`);
  const kind = sniffImage(bytes);
  if (!kind) throw new HttpError(415, '使える画像は WebP・AVIF・PNG・JPEG・GIF です。');

  const key = `${(await sha256Hex(bytes)).slice(0, 32)}.${kind.ext}`;
  const existing = await env.DB.prepare('SELECT status FROM images WHERE key = ?').bind(key).first();
  if (existing && existing.status === 'deleted') throw new HttpError(403, 'この画像は運営が削除したため、使えません。');
  const mine = await env.DB.prepare('SELECT 1 AS x FROM image_uploads WHERE key = ? AND user_id = ?').bind(key, user.id).first();
  if (!mine && !user.admin) {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM image_uploads WHERE user_id = ? AND created_at > ?')
      .bind(user.id, new Date(Date.now() - 86400 * 1000).toISOString()).first();
    if (row && row.n >= MAX_UPLOADS_PER_DAY) throw new HttpError(429, `画像は 1 日 ${MAX_UPLOADS_PER_DAY} 枚までです。`);
  }
  const now = nowIso();
  if (!existing) {
    let name = '';
    try { name = oneLine(decodeURIComponent(request.headers.get('X-File-Name') || ''), 80); } catch { /* 名前は無くてよい */ }
    await env.FILES.put(key, bytes, { httpMetadata: { contentType: kind.type } });
    await env.DB.prepare('INSERT OR IGNORE INTO images (key, user_id, created_at, type, size, name, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(key, user.id, now, kind.type, bytes.length, name, user.admin ? 'approved' : 'pending').run();
  } else if (user.admin && existing.status === 'pending') {
    // 運営が上げた画像は、すぐ公開
    await env.DB.prepare("UPDATE images SET status = 'approved' WHERE key = ? AND status = 'pending'").bind(key).run();
  }
  // 同じ画像をほかの人が先に上げていても、この人にも承認前から見えるように、上げた人として記録する
  if (!mine) await env.DB.prepare('INSERT OR IGNORE INTO image_uploads (key, user_id, created_at) VALUES (?, ?, ?)').bind(key, user.id, now).run();
  const status = user.admin ? 'approved' : (existing ? existing.status : 'pending');
  return json({ key, url: `/files/${key}`, status });
}

/** 承認前の画像を、この人が見てよいか（上げた人と運営だけ） */
async function canSeePending(env, user, key) {
  if (!user) return false;
  if (user.admin) return true;
  return !!(await env.DB.prepare('SELECT 1 AS x FROM image_uploads WHERE key = ? AND user_id = ?').bind(key, user.id).first());
}

async function serve(request, env, key) {
  if (!/^[0-9a-f]{32}\.(webp|png|jpg|gif|avif)$/.test(key)) return new Response('Not Found', { status: 404 });
  const row = await env.DB.prepare('SELECT user_id, type, status FROM images WHERE key = ?').bind(key).first();
  if (!row || row.status === 'deleted') return new Response('Not Found', { status: 404 });
  let cache = 'public, max-age=86400';
  if (row.status !== 'approved') {
    if (!(await canSeePending(env, await currentUser(request, env), key))) return new Response('Not Found', { status: 404 });
    cache = 'private, no-store';
  }
  const obj = await env.FILES.get(key);
  if (!obj) return new Response('Not Found', { status: 404 });
  return new Response(request.method === 'HEAD' ? null : obj.body, {
    headers: {
      'Content-Type': row.type, 'Cache-Control': cache, ETag: `"${key}"`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Content-Disposition': 'inline',
    },
  });
}

async function list(request, env) {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    "SELECT i.key, i.created_at, i.size, i.name, i.status, u.name AS uploader, i.user_id FROM images i LEFT JOIN users u ON u.id = i.user_id WHERE i.status = 'pending' ORDER BY i.created_at DESC LIMIT 200",
  ).all();
  return json({ images: results });
}

async function remove(request, env, url) {
  checkWriteRequest(request, url);
  const user = await requireUser(request, env);
  const data = await readJson(request);
  const key = String(data.key || '');
  const row = await env.DB.prepare('SELECT status FROM images WHERE key = ?').bind(key).first();
  if (!row || row.status === 'deleted') throw new HttpError(404, 'その画像はありません。');
  if (user.admin) {
    // 運営が消した画像は、同じものを上げ直せないように「削除」として残す
    await env.FILES.delete(key);
    await env.DB.batch([
      env.DB.prepare("UPDATE images SET status = 'deleted' WHERE key = ?").bind(key),
      env.DB.prepare('DELETE FROM image_uploads WHERE key = ?').bind(key),
    ]);
  } else {
    // 本人は、承認前の自分の画像だけ取り消せる。ほかにも上げた人がいれば、画像そのものは残す
    if (row.status !== 'pending' || !(await canSeePending(env, user, key))) throw new HttpError(403, 'この画像は消せません。');
    await env.DB.prepare('DELETE FROM image_uploads WHERE key = ? AND user_id = ?').bind(key, user.id).run();
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM image_uploads WHERE key = ?').bind(key).first();
    if (!left || !left.n) {
      await env.FILES.delete(key);
      await env.DB.prepare('DELETE FROM images WHERE key = ?').bind(key).run();
    }
  }
  return json({ ok: true });
}

export async function handleFiles(request, env, url) {
  const p = url.pathname;
  const get = request.method === 'GET' || request.method === 'HEAD';
  if (get && p.startsWith('/files/')) return serve(request, env, p.slice('/files/'.length));
  if (request.method === 'POST' && p === '/api/images') return upload(request, env, url);
  if (get && p === '/api/images') return list(request, env);
  if (request.method === 'POST' && p === '/api/images/delete') return remove(request, env, url);
  return null;
}
