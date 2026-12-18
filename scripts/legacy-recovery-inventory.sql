-- P0 historical recovery inventory: strictly read-only; returns aggregate counts only.
-- Run on the preserved historical database, never on a new Prisma database.
-- A missing legacy table/column fails the query, which is an explicit NO-GO.
WITH post_checks AS (
  SELECT
    count(*) AS total,
    count(*) FILTER (WHERE p.status = 'posted') AS posted,
    count(*) FILTER (WHERE p.status = 'posted' AND NULLIF(btrim(p."linkedinPostId"), '') IS NOT NULL) AS posted_with_external_id,
    count(*) FILTER (WHERE p.status = 'posted' AND NULLIF(btrim(p."linkedinPostId"), '') IS NULL) AS posted_without_external_id,
    count(*) FILTER (WHERE p.status = 'approved') AS approved_to_review,
    count(*) FILTER (WHERE p.status = 'failed') AS failed_to_review,
    count(*) FILTER (WHERE p.status = 'draft') AS drafts,
    count(*) FILTER (WHERE p.status IS NULL OR p.status NOT IN ('posted','approved','failed','draft')) AS other_status,
    count(*) FILTER (WHERE NULLIF(btrim(p."finalContent"), '') IS NULL) AS missing_content,
    count(*) FILTER (WHERE u.id IS NULL) AS orphan_author,
    count(*) FILTER (WHERE p."linkedinAccountId" IS NOT NULL AND a.id IS NULL) AS orphan_linkedin,
    count(*) FILTER (WHERE a.id IS NOT NULL AND a."userId" <> p."authorId") AS cross_owner_linkedin_to_review
  FROM public."Post" p
  LEFT JOIN public."User" u ON u.id=p."authorId"
  LEFT JOIN public."LinkedInAccount" a ON a.id=p."linkedinAccountId"
),
duplicates AS (
  SELECT count(*) AS duplicate_external_id_groups FROM (
    SELECT "linkedinPostId" FROM public."Post"
    WHERE NULLIF(btrim("linkedinPostId"), '') IS NOT NULL
    GROUP BY "linkedinPostId" HAVING count(*) > 1
  ) ids
)
SELECT jsonb_build_object(
  'mode','READ_ONLY_LEGACY_INVENTORY',
  'production_ready',false,
  'legacy_tables',(SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'),
  'users',(SELECT count(*) FROM public."User"),
  'linkedin_accounts',(SELECT count(*) FROM public."LinkedInAccount"),
  'workspaces',(SELECT count(*) FROM public."Workspace"),
  'workspace_members',(SELECT count(*) FROM public."WorkspaceMember"),
  'notifications',(SELECT count(*) FROM public."Notification"),
  'publication_logs',(SELECT count(*) FROM public."PublicationLog"),
  'content_ideas',(SELECT count(*) FROM public."ContentIdea"),
  'settings',(SELECT count(*) FROM public."Settings"),
  'orphan_linkedin_users',(SELECT count(*) FROM public."LinkedInAccount" a LEFT JOIN public."User" u ON u.id=a."userId" WHERE u.id IS NULL),
  'orphan_memberships',(SELECT count(*) FROM public."WorkspaceMember" m LEFT JOIN public."Workspace" w ON w.id=m."workspaceId" LEFT JOIN public."User" u ON u.id=m."userId" WHERE w.id IS NULL OR u.id IS NULL),
  'posts',to_jsonb(post_checks),
  'duplicate_external_id_groups',duplicates.duplicate_external_id_groups
) AS recovery_inventory
FROM post_checks CROSS JOIN duplicates;
