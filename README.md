# VoiceMC Wiki

> [!NOTE]
> **このリポジトリは 2026年12月31日にアーカイブしました。** Wiki の記事は、いまは Wiki の中（Cloudflare D1）にあります。編集は <https://wiki.vcmc.jp/> で Discord でログインして行ってください（プルリクエストは受け付けていません）。

Minecraft サーバー「VoiceMC」のプレイヤー向け攻略・ルール集 Wiki です。見た目は Wikipedia（Vector の旧デザイン）風です。

- 公開先：<https://wiki.vcmc.jp/>
- **Cloudflare だけで動きます**：Workers（画面と API）・D1（記事と版の履歴・利用者）・R2（アップロードされた画像）。無料枠で収まる規模を想定しています
- **Discord のアカウントでログインすれば、だれでも編集して投稿できます**。VoiceMC の Discord で認証し、Minecraft のアカウントとも連携している人には「✔ 認証済み」のバッジが付きます
- **運営が承認すると公開**されます（運営の投稿はすぐ公開）。版はすべて残り、運営はいつでも前の版に戻せます

主な機能：記事の閲覧・検索（ページ名と本文の全文）・目次・赤リンク／編集画面（書式ボタン・プレビュー・ひな形・下書きの自動保存・画像のアップロード）／承認待ちの一覧と承認・差し戻し（差分つき）／変更履歴と差分・前の版に戻す・ページの削除／投稿の記録と投稿禁止／最近の更新／カテゴリ（`[[カテゴリ:名前]]`）／リンク元／X・YouTube の埋め込みとスキンの顔／ダークモード／かんたん版のページ／404 ページのかくしミニゲーム

```
投稿する人 ─ Discord でログイン ─▶ 書いてプレビュー ─▶ 投稿する ─▶ 承認待ち ─▶ 運営が差分を見て承認 ─▶ 公開
```

2026年12月31日に、GitHub のプルリクエストで投稿する形から、今の形に移しました（それまでの記事の履歴は、版の履歴として取り込んであります）。

## 目次

0. [フォルダの中身](#0-フォルダの中身)
1. [はじめての設定と公開](#1-はじめての設定と公開)
2. [手元で動かす・テストする](#2-手元で動かすテストする)
3. [運営の作業](#3-運営の作業)
4. [無料枠とバックアップ](#4-無料枠とバックアップ)
5. [セキュリティについて](#5-セキュリティについて)
6. [ライセンス](#6-ライセンス)

---

## 0. フォルダの中身

```
worker/                      Cloudflare Worker（wrangler.jsonc の main）
  index.js                   入口。/?p=ページ名 の index.html に記事の本文を差し込む（検索エンジンと AI 向け）・sitemap.xml・llms.txt
  auth.js                    Discord でのログイン・ログアウト・ログインの状態（クッキー）・運営かどうか
  wiki.js                    記事と版の API（投稿・承認・差し戻し・履歴・差分・前の版に戻す・削除・投稿禁止・記録）
  files.js                   画像のアップロードと配信（R2）
  content.js                 Markdown から、要約・本文の文字・リンク・カテゴリ・クローラー向けの HTML・FAQ を作る
  http.js                    小さな道具（JSON・クッキー・書き込みの守り）
migrations/                  D1 のテーブル（wrangler d1 migrations apply で入れる）
migration/pages/*.md         移したときの記事（ファイル名がページ名）。今の記事は D1 の中にある
scripts/
  import-pages.mjs           migration/pages と Git の履歴から、記事と版を D1 に入れる SQL を作る（最初の 1 回だけ）
  rules.mjs                  ページ名・本文のルール（Worker が投稿を受け付けるときに使う）
  capture-guide.mjs          「投稿のしかた」の画像（site/img/guide/）を撮り直す
  copy-vendor.mjs            marked / DOMPurify を site/js/vendor にコピー
site/                        静的なファイル（Worker の静的アセット）
  index.html / edit.html     閲覧 / 編集（どちらも画面は JavaScript が作る）
  404.html                   見つからない URL のページ（かくしミニゲームの入口）
  privacy-policy.html        プライバシーポリシー
  js/common.js               画面の枠・Markdown の描画（marked + DOMPurify）・ログインの表示・差分
  js/view.js / edit.js       閲覧と特別ページ（履歴・差分・承認・投稿の記録など） / 編集画面
  js/rules.js                ページ名などのルール（scripts/rules.mjs と同じ内容）
  js/config.js               公開してよい設定（サイト名・ライセンスなど）
  img/guide/                 「投稿のしかた」の画像（AVIF）
  cb18db89….txt              IndexNow のキー（公開して使うもの）
test/                        テスト（unit: Worker の部品 / e2e: 画面）
wrangler.jsonc               Worker・D1・R2・独自ドメイン・公開してよい設定値
```

---

## 1. はじめての設定と公開

コマンドは、このフォルダで、Cloudflare にログイン済み（`npx wrangler@4.169.0 login`）の状態で実行します。

### 1-1. D1 と R2（作成済み）

| もの | 名前 | 備考 |
| --- | --- | --- |
| D1 | `vcmc-wiki` | 場所は APAC。ID は `wrangler.jsonc` に書いてある |
| R2 | `vcmc-wiki-files` | 場所は APAC。画像は Worker を通してだけ配る（バケットは公開しない） |

### 1-2. Discord のアプリ

[Discord Developer Portal](https://discord.com/developers/applications) のアプリの OAuth2 で：

1. **Redirects** に `https://wiki.vcmc.jp/auth/callback` を足す
2. **Client ID** を `wrangler.jsonc` の `vars.DISCORD_CLIENT_ID` に書く（公開してよい値）
3. **Client Secret** は Cloudflare の Secret に入れる（チャットやファイルには書かない）：

```bash
npx wrangler@4.169.0 secret put DISCORD_CLIENT_SECRET
```

ログインで使う権限（スコープ）は `identify`（ユーザー名と ID）と `guilds.members.read`（VoiceMC の Discord で持っている役職。バッジに使う）だけです。Discord のアクセストークンは、使い終わったらすぐ取り消し、保存しません。

### 1-3. 設定値（`wrangler.jsonc` の `vars`）

| 名前 | 内容 |
| --- | --- |
| `DISCORD_CLIENT_ID` | Discord のアプリの Client ID。空のあいだは「ログインは準備中です」になる |
| `GUILD_ID` | VoiceMC の Discord サーバーの ID |
| `VERIFY_ROLE_ID` / `LINKED_ROLE_ID` | 認証の役職 / Minecraft と連携した人の役職。**両方**を持っている人に「✔ 認証済み」が付く（ログインしたときに確かめる） |
| `ADMIN_IDS` | 運営の Discord のユーザー ID（カンマ区切り）。承認・差し戻し・前の版に戻す・削除・投稿禁止ができ、自分の投稿はすぐ公開される |

運営を足すときは、その人に一度ログインしてもらい、D1 から ID を調べて `ADMIN_IDS` に足し、公開し直します：

```bash
npx wrangler@4.169.0 d1 execute vcmc-wiki --remote --command "SELECT id, name, username FROM users ORDER BY last_login DESC LIMIT 10"
```

任意：承認待ちが来たら Discord のチャンネルに知らせるには、Webhook の URL を Secret に入れます（入れなければ知らせない）。

```bash
npx wrangler@4.169.0 secret put REVIEW_WEBHOOK_URL
```

### 1-4. テーブルと記事を入れて公開する（最初の 1 回）

```bash
npx wrangler@4.169.0 d1 migrations apply vcmc-wiki --remote
node scripts/import-pages.mjs > migration/seed.sql
npx wrangler@4.169.0 d1 execute vcmc-wiki --remote --file migration/seed.sql
npm run deploy
```

- `import-pages.mjs` には `--force`（先に記事と版を全部消す）を付けないでください。付けるのは手元のデータベースだけです
- 独自ドメイン `wiki.vcmc.jp` は `wrangler.jsonc` の `routes`（custom_domain）で付きます。DNS レコードは手で作りません
- 2 回目からは、プログラムを変えたら `npm run deploy` だけです（記事は D1 の中にあるので、公開し直しても消えません）

---

## 2. 手元で動かす・テストする

`.dev.vars`（Git に入れない）に手元だけの設定を書きます：

```
DEV_LOGIN=1
ADMIN_IDS=dev-admin
```

`DEV_LOGIN=1` のときだけ、`localhost` で `/auth/dev-login?id=111&name=テスト&verified=1&return=/` が使え、Discord なしでログインできます（本番では動きません）。`id=dev-admin` なら運営です。

```bash
npm install
npm run db:local      # 手元の D1 にテーブルと記事を入れる（何度でもやり直せる）
npm run dev           # http://localhost:8787/
```

> Windows で、フォルダの場所に日本語が入っていると `wrangler dev` と `wrangler deploy` が何も出さずに止まります（d1 や secret のコマンドは動く）。そのときは `C:\tmp\wikiapp` のような英数字だけの場所にコピーして（`robocopy <このフォルダ> C:\tmp\wikiapp /MIR /XD .git test-results .wrangler`）、そこで動かしてください。

### テスト

```bash
npm test                          # Worker の部品のテスト（Node だけで動く）
PW_CHANNEL=msedge npm run test:e2e # 画面のテスト（npm run dev で動かしている Worker に対して。手元のデータベースに投稿を書き込む）
```

画面のテストは、ログインしていない人・投稿する人・運営の 3 人で、投稿 → 承認待ち → 差分を見て承認 → 公開、差し戻し、画像のアップロード、投稿の前の確認などを確かめます。

---

## 3. 運営の作業

ログインすると、右上（スマホはメニューの「アカウント」）に「承認待ち（件数）」が出ます。

| すること | 場所 |
| --- | --- |
| 承認・差し戻し | 承認待ちの一覧 → 「中身を見る・承認する」。いま公開中の版との差分と、描画した見た目を確かめる。差し戻すときのメモは、投稿した人に見える |
| 前の版に戻す | 記事の「履歴」 → 戻したい版の「差分」 → 「この版に戻す」 |
| ページの削除 | 記事の「履歴」 → いまの版の「差分」 → 「このページを削除する」（版は残るので、あとから戻せる） |
| 投稿禁止 | 投稿した人の名前 → 「投稿禁止にする」（承認待ちの投稿は、すべて差し戻しになる） |
| 画像 | 承認待ちの一覧 → 「承認待ちの画像」。その画像を使った投稿を承認すると、画像も公開される。ルールに合わない画像は削除（同じ画像は二度と上げられない） |
| おすすめ記事 | 記事を開いて、左の「ツール」 → 「おすすめ記事にする」「おすすめ記事から外す」。選んだ記事は記事の右上に ★ が付き、メインページの「今日のおすすめ記事」に日本時間の 1 日ごとに順番に出る（選んだ順。一覧は左のメニューの「おすすめ記事」）。小さい絵は本文の最初の画像 |
| 記録 | 承認待ちの一覧 → 「運営の記録」（承認・差し戻し・戻す・削除・投稿禁止・おすすめ記事） |

- 投稿を書きはじめたあとに記事が更新されていると、承認の画面に注意が出ます（承認すると、そのあいだの変更が消えることがあるため）
- 利用規約・ライセンス・画像のルールのページへの投稿にも、注意が出ます
- 1 人あたり：承認待ちは 10 件まで、投稿は 1 日 30 回まで、画像は 1 日 30 枚・1 枚 4MB まで

---

## 4. 無料枠とバックアップ

| サービス | 無料枠（1 日・1 か月） | この Wiki での使い方 |
| --- | --- | --- |
| Workers | 1 日 10 万リクエスト、1 回 10ms の CPU | 記事を開くたびに数回 |
| D1 | 1 日 500 万行の読み取り・10 万行の書き込み、データベース 1 つ 500MB | 記事の一覧は版の番号（ETag）でキャッシュする |
| R2 | 10GB、書き込み 月 100 万回・読み取り 月 1,000 万回、転送は無料 | 画像はブラウザに 1 日キャッシュさせる |

D1 の中身を手元に書き出せます（記事・版・利用者。秘密の値は入っていませんが、Discord の ID が入るので公開しないでください）：

```bash
npx wrangler@4.169.0 d1 export vcmc-wiki --remote --output backup.sql
```

---

## 5. セキュリティについて

- **投稿内容は信頼しない**：ブラウザで表示するときは必ず DOMPurify で無害化します。クローラー向けの HTML（Worker が作る）は生の HTML を出さず、危ないリンク（`javascript:` など）も出しません。投稿を受け付けるときにも `<script` `<iframe` `onxxx=` `javascript:` 外部の画像などをはじきます（`scripts/rules.mjs`）
- **ログイン**：クッキーは `__Host-` 付き・HttpOnly・Secure・SameSite=Lax で、D1 にはトークンのハッシュだけを保存します。ログインの戻り先は、このサイトの中だけです
- **書き込みの守り**：書き込みの API は、Origin がこのサイトで、JSON（画像は専用のヘッダー付き）のときだけ受け付けます（ほかのサイトからの書き込みを防ぐ）
- **画像**：種類は中身の先頭のバイトで決めます（SVG・HTML は受け付けない）。`Content-Security-Policy: default-src 'none'` と `nosniff` を付けて配ります。承認前の画像は、上げた人と運営にしか見えません
- **ページの CSP**：自分のサイトと X の埋め込み用のスクリプト以外は動かないようにしています
- **秘密の値**：`DISCORD_CLIENT_SECRET` と `REVIEW_WEBHOOK_URL` は Cloudflare の Secret だけに入れます。このリポジトリには入れません

---

## 6. ライセンス

| 対象 | ライセンス |
| --- | --- |
| サイトのプログラム | [MIT](LICENSE)（Copyright (c) 2026 ShotaXiangtai） |
| 記事の文章 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.ja) |
| アップロードされた画像 | 対象外（それぞれの持ち主のもの。Wiki の「ライセンス」のページを見てください） |
| VoiceMC のロゴ・アイコン（`site/img/logo.png`、`apple-touch-icon.png`） | 対象外（運営の許可なく使えません） |
| 埋め込んだ X のポスト・YouTube の動画、スキンの顔 | 対象外（それぞれの持ち主のもの） |
| `site/js/vendor/` のライブラリ | [marked](https://github.com/markedjs/marked)（MIT）、[DOMPurify](https://github.com/cure53/DOMPurify)（Apache-2.0 / MPL-2.0）。ライセンス文は同じフォルダにあります |

投稿のルールは Wiki の「利用規約」「ライセンス」「画像のルール」のページにあります。Minecraft は Mojang Synergies AB の商標です。この Wiki は Mojang Studios・Microsoft の公式のものではなく、両社とは関係ありません。
