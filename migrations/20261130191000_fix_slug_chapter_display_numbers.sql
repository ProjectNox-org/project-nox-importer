-- Fix historical chapters where a URL slug was persisted into display_number
-- (e.g., chronicles-of-the-lazy-sovereign-chapter-59, natsume-to-natsume-minha-heroina).
-- 1) Recover real chapter numbers when present in chapters.title (e.g. "Chapter 59" -> 59).
-- 2) Set unnumbered titled chapters to 'S/N' while preserving chapters.title intact.
BEGIN;

WITH recoverable AS (
  SELECT id,
         (regexp_match(title, '(?i)(?:chapter|cap[ií]tulo|cap\.?|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)'))[1] AS num_str
  FROM public.chapters
  WHERE display_number ~ '^[a-z0-9]+(?:-[a-z0-9]+){2,}$'
    AND title ~ '(?i)(?:chapter|cap[ií]tulo|cap\.?|ch\.?)\s*[0-9]+(?:\.[0-9]+)?'
)
UPDATE public.chapters AS c
   SET display_number = r.num_str,
       number = COALESCE(c.number, r.num_str::numeric)
  FROM recoverable r
 WHERE c.id = r.id
   AND r.num_str IS NOT NULL;

UPDATE public.chapters
   SET display_number = 'S/N'
 WHERE display_number ~ '^[a-z0-9]+(?:-[a-z0-9]+){2,}$';

COMMIT;
