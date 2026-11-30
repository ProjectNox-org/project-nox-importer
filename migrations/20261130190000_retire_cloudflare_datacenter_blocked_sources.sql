-- Disable sources with confirmed CLOUDFLARE_DATACENTER_BLOCK against Discloud egress
-- (maidscan, hentaitokyo). Preserves all published works, chapters, pages, and mappings.
BEGIN;

WITH retired(id, reason) AS (
  VALUES
    ('maidscan', 'AUDIT_2026_11_CLOUDFLARE_DATACENTER_BLOCK'),
    ('hentaitokyo', 'AUDIT_2026_11_CLOUDFLARE_DATACENTER_BLOCK')
)
UPDATE public.importer_sources AS source
   SET enabled = false,
       status = 'DISABLED',
       chapter_ingestion_enabled = false,
       catalog_discovery_enabled = false,
       cooldown_until = NULL,
       blocked_reason = 'Retired after production source audit: ' || retired.reason,
       blocked_details = jsonb_build_object(
         'sourceRetirement', '2026-11-30',
         'reason', retired.reason,
         'audit', 'mission-v3-12h-cloudflare-audit'
       ),
       config = COALESCE(source.config, '{}'::jsonb) || jsonb_build_object(
         'sourceRetirement', '2026-11-30',
         'sourceRetirementReason', retired.reason
       ),
       updated_at = now()
  FROM retired
 WHERE source.id = retired.id;

COMMIT;
