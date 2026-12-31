-- おすすめ記事（Wikipedia の「秀逸な記事」「今日の一項目」のようなもの）。
-- 運営が選んだ時刻。NULL ならおすすめではない。記事を編集しても消えない（削除すると消える）。
ALTER TABLE pages ADD COLUMN featured_at TEXT;
