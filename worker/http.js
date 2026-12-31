// 返事の形・クッキー・ちょっとした道具（Worker のほかのファイルから使う）

/** 利用者に見せる失敗（status と日本語のメッセージ） */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** JSON で返す（API の返事はキャッシュしない） */
export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export function errorResponse(err) {
  if (err instanceof HttpError) return json({ error: err.message }, err.status);
  console.error('思わぬ失敗', err && err.stack ? err.stack : err);
  return json({ error: 'サーバーで問題が起きました。時間をおいて、もう一度試してください。' }, 500);
}

/** いまの時刻（ISO 8601、UTC） */
export const nowIso = () => new Date().toISOString();

/** クッキーを読む */
export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** Set-Cookie の値を作る。maxAge が 0 なら消す */
export function cookie(name, value, { maxAge, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'Secure', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (maxAge != null) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

/**
 * 書きこみの API の確認（ほかのサイトから送らせる攻撃を防ぐ）：
 * 同じサイトからの送信（Origin）で、JSON か、画像のアップロードの印が付いていること
 */
export function checkWriteRequest(request, url, { upload = false } = {}) {
  if (request.headers.get('Origin') !== url.origin) throw new HttpError(403, 'このサイトの画面から送ってください。');
  if (upload) {
    if (request.headers.get('X-Wiki-Upload') !== '1') throw new HttpError(400, '送り方が正しくありません。');
  } else if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) {
    throw new HttpError(415, '送り方が正しくありません。');
  }
}

/** JSON の本文を読む（大きすぎるものは断る） */
export async function readJson(request, maxBytes = 200 * 1024) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > maxBytes) throw new HttpError(413, '送った内容が大きすぎます。');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, '送った内容が大きすぎます。');
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch {
    throw new HttpError(400, '送った内容を読み取れませんでした。');
  }
}

/** バイト列を 16 進の文字列に */
export const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

/** 推測できない文字列（URL に使える Base64） */
export function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 改行やまぎらわしい文字を取って、1 行の短い文字列にする */
export function oneLine(s, maxChars) {
  const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...t];
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : t;
}
