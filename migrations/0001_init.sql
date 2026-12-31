-- Wiki のデータベース（Cloudflare D1「vcmc-wiki」）。記事・版の履歴・ログインした人・画像の記録。
-- 時刻は ISO 8601（UTC）の文字列。セッションの期限だけはミリ秒の数値。

-- Discord でログインした人
CREATE TABLE users (
  id TEXT PRIMARY KEY,                 -- Discord のユーザー ID
  name TEXT NOT NULL,                  -- 表示名（Discord の表示名。無ければユーザー名）。Wiki に出る
  username TEXT NOT NULL,              -- Discord のユーザー名（運営だけが見る）
  verified INTEGER NOT NULL DEFAULT 0, -- 認証バッジ（VoiceMC の Discord で認証済み＋Minecraft と連携済み）。ログインのたびに確かめる
  blocked INTEGER NOT NULL DEFAULT 0,  -- 投稿禁止
  blocked_reason TEXT,
  created_at TEXT NOT NULL,
  last_login TEXT NOT NULL
);

-- ログインの状態（クッキーの値そのものは持たず、SHA-256 だけを持つ）
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- 公開中の記事（最新の承認済みの版）。本文のほか、一覧・検索・クローラー向けに作ったものも持つ
CREATE TABLE pages (
  title TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  rev_id INTEGER NOT NULL,             -- 公開中の版（revisions.id）
  updated_at TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',     -- 最後に書いた人の表示名
  author_id TEXT,                      -- 最後に書いた人の Discord のユーザー ID（GitHub から移した版は NULL）
  excerpt TEXT NOT NULL,               -- 一覧・検索の短い文章
  text TEXT NOT NULL,                  -- 全文検索用の文章
  links TEXT NOT NULL,                 -- [[リンク]] 先（JSON の配列）
  categories TEXT NOT NULL,            -- カテゴリ（JSON の配列）
  html TEXT NOT NULL,                  -- クローラー向けの本文の HTML
  faq TEXT NOT NULL DEFAULT '[]'       -- よくある質問（JSON。構造化データ用）
);

-- 版の履歴と、承認待ちの投稿
CREATE TABLE revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT,                           -- 削除のときは NULL
  summary TEXT NOT NULL DEFAULT '',    -- 編集の要約
  user_id TEXT,                        -- 書いた人（GitHub から移した版は NULL）
  author TEXT NOT NULL,                -- 書いた人の表示名（そのときの名前）
  created_at TEXT NOT NULL,
  base_rev INTEGER,                    -- 書きはじめたときの公開中の版（新しいページは NULL）
  kind TEXT NOT NULL,                  -- edit | create | delete | revert | import
  status TEXT NOT NULL,                -- pending（承認待ち）| approved | rejected | withdrawn（取り下げ）
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT
);
CREATE INDEX revisions_title ON revisions (title, id);
CREATE INDEX revisions_status ON revisions (status, id);
CREATE INDEX revisions_user ON revisions (user_id, id);

-- アップロードされた画像（中身は R2 の vcmc-wiki-files）
CREATE TABLE images (
  key TEXT PRIMARY KEY,                -- 例: 3f2a9c…（32 文字）.webp。中身の SHA-256 から作る
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',       -- 元のファイル名
  status TEXT NOT NULL                 -- pending（承認待ち。本人と運営だけ見られる）| approved | deleted
);
CREATE INDEX images_user ON images (user_id, created_at);

-- だれがどの画像を上げたか（同じ画像を何人かが上げることがある。承認前の画像は、上げた人と運営だけが見られる）
CREATE TABLE image_uploads (
  key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (key, user_id)
);
CREATE INDEX image_uploads_user ON image_uploads (user_id, created_at);

-- 運営の操作の記録（承認・差し戻し・削除・投稿禁止など）
CREATE TABLE log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);

-- いろいろな値（version：記事が変わるたびに 1 増やす。一覧の ETag に使う）
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('version', '1');
