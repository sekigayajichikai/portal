-- =====================================================
-- 公開前の号の記事を、記事の ID で1件だけ読める関数（確認用）
-- =====================================================
-- 「回覧板のお知らせ」を公開前にテストで送ったとき、カードの「記事を読む」の先が
-- 「この記事は見つかりませんでした」になっていた。公開前の号の記事は、ログインしていない人
-- （LINE の中のブラウザ）には読めない決まりにしてあるため。
--
-- そこで、記事の ID（36文字の全体）を引数に取って、その1件だけを返す関数を用意する。
-- 考え方は確認リンクの合言葉（2026-10-02-review-token-functions.sql）と同じで、
-- ID の全体を知っている人（＝テストで送った相手）だけが読める。
--   - 公開前（draft）の号の記事だけ。保管済み（archived）の号の記事は返さない
--   - 公開範囲が public / members-only の記事だけ（非公開の記事は返さない）
--   - 一覧は取れない（ID を1つ渡して、1件だけ）
-- 公開後は、今までどおりふつうに読める（この関数は使わない）。
--
-- 実行手順: Supabase ダッシュボード → SQL Editor → このファイル全体を貼り付けて Run
-- 元に戻すには: DROP FUNCTION get_draft_article_by_id(UUID);
-- =====================================================

CREATE OR REPLACE FUNCTION get_draft_article_by_id(p_id UUID)
RETURNS SETOF articles
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.* FROM articles a
  JOIN newsletters n ON n.id = a.newsletter_id
  WHERE a.id = p_id
    AND n.status = 'draft'
    AND a.visibility IN ('public', 'members-only')
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION get_draft_article_by_id(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_draft_article_by_id(UUID) TO anon, authenticated;

-- 確認（公開済みの号の記事の ID を渡しても、何も返らないこと。0 なら正しい）
SELECT count(*) AS 公開済みの記事が返る件数
FROM (SELECT a.id FROM articles a JOIN newsletters n ON n.id = a.newsletter_id WHERE n.status = 'published' LIMIT 1) x,
     LATERAL get_draft_article_by_id(x.id);
