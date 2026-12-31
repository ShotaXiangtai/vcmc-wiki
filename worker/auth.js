// Discord でのログイン（OAuth2）とログインの状態（セッション）。
//   /auth/login?return=/?p=… → Discord の認可の画面 → /auth/callback → もとの画面に戻る
//   /auth/logout（POST）     → ログアウト
// Discord には「identify（名前と ID）」と「guilds.members.read（VoiceMC の Discord での役職）」だけを頼む。
// 受け取ったアクセストークンは、役職を確かめたらすぐ取り消し、どこにも保存しない。
import { HttpError, checkWriteRequest, cookie, getCookie, json, nowIso, randomToken, sha256Hex } from './http.js';

export const SESSION_COOKIE = '__Host-wiki_session';
export const LOGIN_HINT_COOKIE = 'wiki_login'; // ブラウザの JavaScript が「ログインしているかも」と知るためだけの印（中身は 1）
const STATE_COOKIE = '__Host-wiki_oauth';
const SESSION_DAYS = 30;
const DISCORD_API = 'https://discord.com/api/v10';

/** 運営の Discord のユーザー ID（wrangler.jsonc の vars.ADMIN_IDS。カンマ区切り） */
export function adminIds(env) {
  return new Set(String(env.ADMIN_IDS || '').split(/[\s,]+/).filter(Boolean));
}

export const isAdmin = (env, user) => !!user && adminIds(env).has(user.id);

/** ログインしている人（いなければ null） */
export async function currentUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    'SELECT u.id, u.name, u.username, u.verified, u.blocked, u.blocked_reason FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?',
  ).bind(await sha256Hex(token), Date.now()).first();
  if (!row) return null;
  return { ...row, verified: !!row.verified, blocked: !!row.blocked, admin: isAdmin(env, row) };
}

export async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) throw new HttpError(401, 'ログインしてください。');
  return user;
}

export async function requireAdmin(request, env) {
  const user = await requireUser(request, env);
  if (!user.admin) throw new HttpError(403, '運営だけができる操作です。');
  return user;
}

/** 戻り先は、このサイトの中のパスだけ（ほかのサイトへ飛ばさない） */
export function safeReturn(path) {
  const s = String(path || '/');
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || /[\u0000-\u001f]/.test(s) || s.length > 500) return '/';
  return s;
}

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

/** ログインの状態を作って、クッキーを返す */
async function startSession(env, userId) {
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, now, now + SESSION_DAYS * 86400 * 1000),
  ]);
  const maxAge = SESSION_DAYS * 86400;
  return [cookie(SESSION_COOKIE, token, { maxAge }), cookie(LOGIN_HINT_COOKIE, '1', { maxAge, httpOnly: false })];
}

/** Discord から受け取った人を記録する（名前とバッジはログインのたびに新しくする） */
async function upsertUser(env, { id, name, username, verified }) {
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO users (id, name, username, verified, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, username = excluded.username, verified = excluded.verified, last_login = excluded.last_login`,
  ).bind(id, name, username, verified ? 1 : 0, now, now).run();
}

/** 認証バッジ：VoiceMC の Discord で認証済み（verify の役職）で、Minecraft と連携済み（連携の役職）か */
export function hasBadge(env, roles) {
  const need = [env.VERIFY_ROLE_ID, env.LINKED_ROLE_ID].filter(Boolean);
  return need.length > 0 && Array.isArray(roles) && need.every((r) => roles.includes(r));
}

export async function handleAuth(request, env, ctx, url) {
  const path = url.pathname;

  if (path === '/auth/login') {
    if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) {
      return new Response('ログインは準備中です（運営が Discord の設定を終えると使えるようになります）。', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const state = randomToken(24);
    const back = safeReturn(url.searchParams.get('return'));
    const auth = new URL('https://discord.com/oauth2/authorize');
    auth.searchParams.set('client_id', env.DISCORD_CLIENT_ID);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
    auth.searchParams.set('scope', 'identify guilds.members.read');
    auth.searchParams.set('state', state);
    auth.searchParams.set('prompt', 'none'); // 2 回目からは、許可の画面を出さずに戻ってくる
    return redirect(auth.toString(), [cookie(STATE_COOKIE, `${state}.${encodeURIComponent(back)}`, { maxAge: 600 })]);
  }

  if (path === '/auth/callback') {
    const saved = getCookie(request, STATE_COOKIE) || '';
    const dot = saved.indexOf('.');
    const savedState = dot > 0 ? saved.slice(0, dot) : '';
    const back = safeReturn(dot > 0 ? decodeURIComponent(saved.slice(dot + 1)) : '/');
    const clearState = cookie(STATE_COOKIE, '', { maxAge: 0 });
    const code = url.searchParams.get('code');
    if (!savedState || url.searchParams.get('state') !== savedState) {
      return redirect(withNotice(back, 'login-failed'), [clearState]);
    }
    if (!code) return redirect(back, [clearState]); // Discord の画面で「キャンセル」を押した
    try {
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: `${url.origin}/auth/callback`,
          client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET,
        }),
      });
      if (!tokenRes.ok) throw new Error(`token ${tokenRes.status}`);
      const { access_token: accessToken } = await tokenRes.json();
      const auth = { Authorization: `Bearer ${accessToken}` };
      const [meRes, memberRes] = await Promise.all([
        fetch(`${DISCORD_API}/users/@me`, { headers: auth }),
        env.GUILD_ID ? fetch(`${DISCORD_API}/users/@me/guilds/${env.GUILD_ID}/member`, { headers: auth }) : null,
      ]);
      if (!meRes.ok) throw new Error(`me ${meRes.status}`);
      const me = await meRes.json();
      const member = memberRes && memberRes.ok ? await memberRes.json() : null; // VoiceMC の Discord にいなければ 404
      // 役職を確かめたら、アクセストークンはすぐ取り消す（保存しない）
      ctx.waitUntil(fetch('https://discord.com/api/oauth2/token/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: accessToken, token_type_hint: 'access_token', client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET }),
      }).catch(() => {}));
      if (!/^\d{5,25}$/.test(String(me.id))) throw new Error('bad id');
      await upsertUser(env, {
        id: String(me.id),
        name: displayName(me),
        username: String(me.username || '').slice(0, 40),
        verified: hasBadge(env, member && member.roles),
      });
      return redirect(back, [clearState, ...(await startSession(env, String(me.id)))]);
    } catch (e) {
      console.error('ログインに失敗', e && e.message);
      return redirect(withNotice(back, 'login-failed'), [clearState]);
    }
  }

  if (path === '/auth/logout') {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    checkWriteRequest(request, url);
    const token = getCookie(request, SESSION_COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(token)).run();
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    headers.append('Set-Cookie', cookie(SESSION_COOKIE, '', { maxAge: 0 }));
    headers.append('Set-Cookie', cookie(LOGIN_HINT_COOKIE, '', { maxAge: 0, httpOnly: false }));
    return new Response('{"ok":true}', { headers });
  }

  // 手元で試すときだけのログイン（.dev.vars の DEV_LOGIN=1、かつ localhost のときだけ。本番では動かない）
  if (path === '/auth/dev-login' && env.DEV_LOGIN === '1' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    const id = url.searchParams.get('id') || 'dev-user';
    await upsertUser(env, { id, name: url.searchParams.get('name') || id, username: id, verified: url.searchParams.get('verified') === '1' });
    return redirect(safeReturn(url.searchParams.get('return')), await startSession(env, id));
  }

  return json({ error: 'Not Found' }, 404);
}

/** 表示名（Discord の表示名。無ければユーザー名）。まぎらわしい文字は取る */
function displayName(me) {
  const raw = String(me.global_name || me.username || '名無し');
  const clean = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return [...(clean || '名無し')].slice(0, 32).join('');
}

/** 戻り先に、画面で出すお知らせの印を付ける（?p=… を壊さないように） */
function withNotice(path, notice) {
  const u = new URL(path, 'https://x.invalid');
  u.searchParams.set('notice', notice);
  return u.pathname + u.search + u.hash;
}
