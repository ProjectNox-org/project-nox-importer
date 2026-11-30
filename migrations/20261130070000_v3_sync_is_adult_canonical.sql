-- Segment 01/24 Remediation (Attempt 2 -> 3d):
-- Sync public.importer_lite_compute_work_is_adult(uuid) 100% verbatim with
-- category-balancer.ts (ADULT_TAG_SLUGS / ADULT_TAG_EXACT_NAMES) and
-- mission-v3-collector.py WORK_IS_ADULT_SQL:
--   - EXCLUDE ambiguous editorial tag 'ecchi' (must stay NORMAL)
--   - INCLUDE explicit +18 tags ('adulto-18', 'pornhwa', 'creampie', etc.) and exact names
-- Ensures PG18 ready_works.is_adult and runtime balancer/SQL pass 2 never invert NORMAL <-> ADULT_18.

CREATE OR REPLACE FUNCTION public.importer_lite_compute_work_is_adult(p_work_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN p_work_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.works w
      WHERE w.id = p_work_id
        AND (
          UPPER(BTRIM(COALESCE(w.content_rating, ''))) IN (
            'ADULT_18','ADULT','+18','18+','NSFW','HENTAI','EXPLICIT','R18','MATURE_18','EROTIC','PORN','XXX'
          )
          OR COALESCE(w.age_rating, 0) >= 18
          OR EXISTS (
            SELECT 1
            FROM public.work_tags wt
            JOIN public.tags tg ON tg.id = wt.tag_id
            WHERE wt.work_id = w.id
              AND (
                lower(btrim(tg.slug)) IN (
                  'adulto','adulto-18','18','plus-18','18-plus','mais-18','adult','hentai',
                  'manga-hentai','comics-hentai','pornhwa','nsfw','smut','erotica','erotico',
                  'erotic','futanari','incesto','incest','creampie','gozar-dentro-creampie',
                  'ahegao','bdsm','netorare','sex-toys','violencia-sexual','sem-censura',
                  'com-censura','orgia','orgy','gangbang','mindbreak','loli','lolicon',
                  'shotacon','shota','pedofilia','doujinshi-18','conteudo-adulto',
                  'sexo-explicito','pornografia','pornografico','porno','explicit','explicito'
                )
                OR lower(tg.slug) LIKE '%-hentai'
                OR tg.name ILIKE '%+18%'
                OR tg.name ILIKE '%18+%'
                OR tg.name ILIKE '%hentai%'
                OR tg.name ILIKE '%nsfw%'
                OR lower(btrim(tg.name)) IN (
                  'adulto','adulto (+18)','adult','pornhwa','manga hentai','comics hentai',
                  'ahegao','netorare','bdsm','futanari','gozar dentro (creampie)','creampie',
                  'incesto','incest','sex toys','violência sexual','violencia sexual',
                  'sem censura','com censura','smut','erotica','erótico','erotico',
                  'pornográfico','pornografico','conteúdo adulto','conteudo adulto',
                  'sexo explícito','sexo explicito'
                )
              )
          )
          OR EXISTS (
            SELECT 1
            FROM public.importer_work_mappings iwm
            WHERE iwm.work_id = w.id
              AND lower(iwm.source) IN (
                'brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome',
                'hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai',
                'hqdesexo','instahentai','lapkzone','megahentai','mundohentai',
                'nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq'
              )
          )
        )
    )
  END;
$function$;

UPDATE public.importer_lite_ready_works rw
SET is_adult = public.importer_lite_compute_work_is_adult(NULLIF(substring(rw.work_key from 6), '')::uuid)
WHERE rw.work_key LIKE 'work:%'
  AND rw.is_adult IS DISTINCT FROM public.importer_lite_compute_work_is_adult(NULLIF(substring(rw.work_key from 6), '')::uuid);

ANALYZE public.importer_lite_ready_works;
