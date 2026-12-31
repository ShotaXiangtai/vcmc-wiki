// GitHub の時代の記事（migration/pages/*.md と、その Git の履歴）を、D1 に入れる SQL にする（移行のときに 1 回だけ使う）。
// 使い方:
//   node scripts/import-pages.mjs > migration/seed.sql
//   npx wrangler@4.169.0 d1 execute vcmc-wiki --local  --file migration/seed.sql   … 手元で試す
//   npx wrangler@4.169.0 d1 execute vcmc-wiki --remote --file migration/seed.sql   … 本番
// --force を付けたときだけ、先に記事と版を全部消す（本番では使わない。投稿された記事が消える）。
// 付けないときに記事が既にあれば、同じ番号の版を入れようとして失敗するので、二重には入らない。
// 版は Git のコミットごとに 1 つ（中身が同じものは飛ばす）。書いた人は Git の名前、要約はコミットの件名。
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../worker/content.js';
import { checkTitle } from './rules.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sql = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const normalize = (s) => {
  const c = String(s).replace(/\r\n?/g, '\n');
  return c && !c.endsWith('\n') ? `${c}\n` : c;
};

const dir = join(root, 'migration', 'pages');
const revisions = [];
const finals = new Map();
for (const file of readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
  const title = file.slice(0, -3).normalize('NFC');
  if (checkTitle(title)) throw new Error(`ページ名が正しくありません: ${file}`);
  const paths = [`site/pages/${file}`, `migration/pages/${file}`];
  const log = git('log', '--reverse', '--format=%H%x1f%cI%x1f%an%x1f%s', '--', ...paths).trim();
  let last = null;
  for (const line of log ? log.split('\n') : []) {
    const [hash, date, author, subject] = line.split('\x1f');
    let body = null;
    for (const p of paths) {
      try { body = normalize(git('show', `${hash}:${p}`)); break; } catch { /* このコミットでは、もう片方の場所 */ }
    }
    if (body == null || body === last) continue; // 消したコミット・中身が同じ（移動だけ）
    revisions.push({ title, body, author, summary: [...subject].slice(0, 100).join(''), at: new Date(date).toISOString() });
    last = body;
  }
  const now = normalize(readFileSync(join(dir, file), 'utf8'));
  if (now !== last) {
    revisions.push({ title, body: now, author: '翔太(Shota)', summary: 'Cloudflare への移行', at: new Date().toISOString() });
  }
  finals.set(title, now);
}

revisions.sort((a, b) => a.at.localeCompare(b.at) || a.title.localeCompare(b.title, 'ja'));
revisions.forEach((r, i) => { r.id = i + 1; });
const pageSet = new Set(finals.keys());

const out = [];
out.push('-- scripts/import-pages.mjs が作った、GitHub の時代の記事と版の履歴');
if (force) out.push('DELETE FROM pages;', 'DELETE FROM revisions;', "DELETE FROM sqlite_sequence WHERE name = 'revisions';");
const seen = new Set();
for (const r of revisions) {
  const kind = seen.has(r.title) ? 'import' : 'create';
  seen.add(r.title);
  out.push(`INSERT INTO revisions (id, title, body, summary, user_id, author, created_at, base_rev, kind, status, reviewed_by, reviewed_at) VALUES (${r.id}, ${sql(r.title)}, ${sql(r.body)}, ${sql(r.summary)}, NULL, ${sql(r.author)}, ${sql(r.at)}, NULL, ${sql(kind)}, 'approved', NULL, ${sql(r.at)});`);
}
for (const [title, body] of finals) {
  const latest = revisions.filter((r) => r.title === title).at(-1);
  const a = analyze(body, pageSet);
  out.push(`INSERT INTO pages (title, body, rev_id, updated_at, author, author_id, excerpt, text, links, categories, html, faq) VALUES (${sql(title)}, ${sql(body)}, ${latest.id}, ${sql(latest.at)}, ${sql(latest.author)}, NULL, ${sql(a.excerpt)}, ${sql(a.text)}, ${sql(JSON.stringify(a.links))}, ${sql(JSON.stringify(a.categories))}, ${sql(a.html)}, ${sql(JSON.stringify(a.faq))});`);
}
out.push("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'version';");
process.stdout.write(`${out.join('\n')}\n`);
console.error(`${finals.size} ページ・${revisions.length} 版`);
