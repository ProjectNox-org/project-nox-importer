-- Safe, idempotent registration of the 21 validated PT-BR sources integrated in feat/new-ptbr-sources.
-- Preserves all existing sources/works/chapters/mappings and leaves retired sources + protected Aurora extensions untouched.
BEGIN;

INSERT INTO public.importer_sources (
  id, name, base_url, enabled, status, rate_limit_per_second,
  sync_interval_minutes, chapter_ingestion_enabled,
  catalog_discovery_enabled, config
) VALUES
  ('animy', 'Animy', 'https://animy.net', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('neotoons', 'NeoToons', 'https://neotoons.com.br', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('hipertoon', 'Hipertoon', 'https://hipertoon.com', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('egotoons', 'Ego Toons', 'https://egotoons.com', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('zinnes', 'Zinnes', 'https://www.zinnes.com.br', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('cerisescans', 'Cerise Scan (LoversToon)', 'https://loverstoon.net', true, 'ACTIVE', 2.50, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('dropescan', 'Drope Scan', 'https://beta.dropescan.com', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('toonbr', 'ToonBr', 'https://beta.toonbr.com', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('sukimangas', 'SukiMangas', 'https://www.sukimangas.com', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('hqnow', 'HQ Now!', 'https://www.hq-now.com', true, 'ACTIVE', 2.00, 30, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('reinomanga', 'Reino Mangá', 'https://reinomanga.com.br', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('gomangas', 'GoMangas', 'https://gomangas.com', true, 'ACTIVE', 2.50, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('lermangaonline', 'Ler Mangá Online', 'https://lermangaonline.com.br', true, 'ACTIVE', 3.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('fenixproject', 'Fenix Project', 'https://fenixproject.website', true, 'ACTIVE', 2.00, 30, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('jondomingues', 'Jon Domingues', 'https://jondomingues.com', true, 'ACTIVE', 2.00, 30, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('traducoesdolipe', 'Traduções do Lipe', 'https://traducoesdolipe.blogspot.com', true, 'ACTIVE', 2.00, 30, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('quadrinhosdesexo', 'Quadrinhos de Sexo', 'https://www.quadrinhosdesexo.com', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('lapkzone', 'Lapkzone', 'https://lapkzone.com', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('hentaidatia', 'Hentai da Tia', 'https://hentaidatia.com', true, 'ACTIVE', 2.50, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('hqdesexo', 'HQ de Sexo', 'https://www.hqdesexo.com', true, 'ACTIVE', 2.00, 30, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30')),
  ('horahentai', 'Hora Hentai', 'https://horahentai.com', true, 'ACTIVE', 2.00, 15, true, true, jsonb_build_object('ptbr21ExpansionRelease', '2026-11-30'))
ON CONFLICT (id) DO UPDATE
   SET name = EXCLUDED.name,
       base_url = EXCLUDED.base_url,
       enabled = true,
       status = 'ACTIVE',
       rate_limit_per_second = EXCLUDED.rate_limit_per_second,
       sync_interval_minutes = EXCLUDED.sync_interval_minutes,
       chapter_ingestion_enabled = true,
       catalog_discovery_enabled = true,
       cooldown_until = NULL,
       blocked_reason = NULL,
       blocked_details = '{}'::jsonb,
       config = COALESCE(public.importer_sources.config, '{}'::jsonb) || EXCLUDED.config,
       updated_at = now()
 WHERE COALESCE(public.importer_sources.config, '{}'::jsonb)->>'ptbr21ExpansionRelease' IS DISTINCT FROM '2026-11-30';

COMMIT;
