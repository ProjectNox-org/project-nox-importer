-- Rollback for 20261130001000_v3_register_21_ptbr_sources.sql
-- Disables the 21 sources cleanly without deleting historical works/chapters/mappings.
BEGIN;

UPDATE public.importer_sources
   SET enabled = false,
       status = 'DISABLED',
       chapter_ingestion_enabled = false,
       catalog_discovery_enabled = false,
       blocked_reason = 'Rolled back 20261130001000_v3_register_21_ptbr_sources',
       updated_at = now()
 WHERE id IN (
   'animy', 'neotoons', 'hipertoon', 'egotoons', 'zinnes', 'cerisescans',
   'dropescan', 'toonbr', 'sukimangas', 'hqnow', 'reinomanga', 'gomangas',
   'lermangaonline', 'fenixproject', 'jondomingues', 'traducoesdolipe',
   'quadrinhosdesexo', 'lapkzone', 'hentaidatia', 'hqdesexo', 'horahentai'
 );

COMMIT;
