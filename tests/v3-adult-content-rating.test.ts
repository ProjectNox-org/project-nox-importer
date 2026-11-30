import { afterEach, describe, expect, it } from 'vitest';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import {
  ADULT_ONLY_SOURCES,
  classifyWorkContentRating,
  isExplicitAdultCategory,
  reconcileContentRating,
} from '../src/core/content-rating.js';
import { NexusAdapter } from '../src/sources/nexus/nexus-adapter.js';
import { WpGalleryAdapter } from '../src/sources/common/wpgallery-adapter.js';
import { MediocreToonsAdapter } from '../src/sources/mediocretoons/mediocretoons-adapter.js';
import { sanitizeDiagnosticPayload } from '../src/sources/mediocretoons/mediocretoons-diagnostic.js';

const ORIGINAL_TOKEN = process.env.TOKEN_MEDIOCRE;

afterEach(() => {
  if (ORIGINAL_TOKEN === undefined) delete process.env.TOKEN_MEDIOCRE;
  else process.env.TOKEN_MEDIOCRE = ORIGINAL_TOKEN;
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('V3 +18 Content Rating Guard (P0/P1/P2 & 65 Sources)', () => {
  it('1. flags all 20 strictly adult-only sources as CONFIRMED_ADULT_18 (age 18)', () => {
    expect(ADULT_ONLY_SOURCES.size).toBe(20);
    for (const source of ADULT_ONLY_SOURCES) {
      const cls = classifyWorkContentRating({ source });
      expect(cls.decision).toBe('CONFIRMED_ADULT_18');
      expect(cls.contentRating).toBe('ADULT_18');
      expect(cls.ageRating).toBeGreaterThanOrEqual(18);
      expect(cls.status).toBe('CONFIRMED');
      expect(cls.evidenceType).toBe('ADULT_ONLY_SOURCE');
    }
  });

  it('2. does NOT blanket-flag Yaoi, Yuri, Seinen, Ecchi, Romance, or Violence on general/mixed sources', () => {
    const nonExplicitCombos = [
      { source: 'cafecomyaoi', genres: ['Yaoi', 'Romance', 'Drama'] },
      { source: 'mangotoons', genres: ['Shounen Ai', 'Josei', 'Romance'] },
      { source: 'nexus', genres: ['Seinen', 'Violence', 'Action'] },
      { source: 'mediocretoons', genres: ['Ecchi', 'Comédia', 'Yuri'] },
      { source: 'hotcabaretscan', genres: ['Romance', 'Shoujo Ai'] },
    ];

    for (const entry of nonExplicitCombos) {
      for (const genre of entry.genres) {
        expect(isExplicitAdultCategory(genre)).toBe(false);
      }
      const cls = classifyWorkContentRating({
        source: entry.source,
        genres: entry.genres,
      });
      expect(cls.decision).toBe('CONFIRMED_GENERAL');
      expect(cls.contentRating).toBe('GENERAL');
      expect(cls.ageRating).toBe(12);
      expect(cls.status).toBe('CONFIRMED');
    }
  });

  it('3. detects explicit adult categories, boolean NSFW flags, and numeric/string 18+ ratings', () => {
    const explicitGenres = ['Hentai', 'Pornhwa', 'Smut', 'Erótica', 'Pornographic', '+18', '18+', 'R-18', 'NSFW'];
    for (const genre of explicitGenres) {
      expect(isExplicitAdultCategory(genre)).toBe(true);
      const cls = classifyWorkContentRating({ source: 'nexus', genres: [genre] });
      expect(cls.decision).toBe('CONFIRMED_ADULT_18');
      expect(cls.contentRating).toBe('ADULT_18');
      expect(cls.ageRating).toBe(18);
    }

    const nsfwFlagged = classifyWorkContentRating({
      source: 'mediocretoons',
      rawMetadata: { is_nsfw: true },
      genres: ['Romance'],
    });
    expect(nsfwFlagged.decision).toBe('CONFIRMED_ADULT_18');
    expect(nsfwFlagged.evidenceType).toBe('NSFW_FLAG');

    const numericAge18 = classifyWorkContentRating({
      source: 'mediocretoons',
      rawMetadata: { obr_idade: 18 },
      genres: ['Drama'],
    });
    expect(numericAge18.decision).toBe('CONFIRMED_ADULT_18');
    expect(numericAge18.ageRating).toBe(18);

    const pornographicEnum = classifyWorkContentRating({
      source: 'nexus',
      contentRating: 'PORNOGRAPHIC',
    });
    expect(pornographicEnum.decision).toBe('CONFIRMED_ADULT_18');
    expect(pornographicEnum.ageRating).toBe(18);
  });

  it('4. holds unknown new works on mixed/general sources in PENDING_VERIFICATION without auto-publishing SAFE', () => {
    const unknownCls = classifyWorkContentRating({
      source: 'mangotoons',
      genres: [],
      rawMetadata: { title: 'Obra Sem Taxonomia' },
    });
    expect(unknownCls.decision).toBe('UNKNOWN');
    expect(unknownCls.status).toBe('PENDING_VERIFICATION');
    expect(unknownCls.evidenceType).toBe('INSUFFICIENT_EVIDENCE');

    const reconciledNew = reconcileContentRating(
      { contentRating: 'GENERAL', ageRating: 12, published: false, metadataProvenance: {} },
      { source: 'mangotoons', classification: unknownCls, verifiedAt: '2026-11-28T20:00:00.000Z' },
    );
    expect(reconciledNew.reconciliationOutcome).toBe('PENDING_VERIFICATION_HELD');
    expect(reconciledNew.holdPublication).toBe(false);

    const reconciledHeld = reconcileContentRating(
      {
        contentRating: 'GENERAL',
        ageRating: 12,
        published: false,
        metadataProvenance: { content_rating: { status: 'PENDING_VERIFICATION' } },
      },
      { source: 'mangotoons', classification: unknownCls, verifiedAt: '2026-11-28T20:00:00.000Z' },
    );
    expect(reconciledHeld.holdPublication).toBe(true);
  });

  it('5. enforces monotonic GENERAL -> ADULT_18 upgrades, preserves verified ADULT_18, and logs multi-source/manual conflicts', () => {
    // Case A: Existing Third-AI GENERAL work matched with an adult-only source in P0/P1 -> upgrade monotonically
    const adultUpgradeCls = classifyWorkContentRating({ source: 'brasilhentai' });
    const upgraded = reconcileContentRating(
      {
        workId: 'w-1',
        contentRating: 'GENERAL',
        ageRating: 12,
        published: true,
        metadataProvenance: {
          content_rating: { source: 'factual_metadata_v2', campaign_id: 'prod_catalog_recovery_v2', status: 'CONFIRMED' },
        },
      },
      { source: 'brasilhentai', sourceWorkId: '991', classification: adultUpgradeCls, verifiedAt: '2026-11-28T20:00:00.000Z' },
    );
    expect(upgraded.nextContentRating).toBe('ADULT_18');
    expect(upgraded.nextAgeRating).toBe(18);
    expect(upgraded.shouldUpdate).toBe(true);
    expect(upgraded.reconciliationOutcome).toBe('UPGRADED_TO_ADULT_18');
    expect(upgraded.conflict).toBe(false);
    expect(upgraded.provenancePatch.content_rating.evidence_type).toBe('ADULT_ONLY_SOURCE');

    // Case B: Existing ADULT_18 work seen on a SAFE general source -> never downgrade, log conflict
    const explicitSafeCls = classifyWorkContentRating({
      source: 'nexus',
      contentRating: 'SAFE',
      genres: ['Action', 'Drama'],
    });
    const conflictSafe = reconcileContentRating(
      {
        workId: 'w-2',
        contentRating: 'ADULT_18',
        ageRating: 18,
        published: true,
        metadataProvenance: { content_rating: { source: 'factual_metadata_v2', status: 'CONFIRMED' } },
      },
      { source: 'nexus', sourceWorkId: '44', classification: explicitSafeCls, verifiedAt: '2026-11-28T20:00:00.000Z' },
    );
    expect(conflictSafe.nextContentRating).toBe('ADULT_18');
    expect(conflictSafe.nextAgeRating).toBe(18);
    expect(conflictSafe.reconciliationOutcome).toBe('CONFLICT_ADULT_VS_SAFE_PRESERVED_ADULT');
    expect(conflictSafe.conflict).toBe(true);
    expect(conflictSafe.provenancePatch.content_rating_conflict.resolution).toBe('PRESERVED_ADULT_18_FOR_SAFETY');

    // Case C: Existing manual lock -> preserve manual lock while logging conflict
    const manualLocked = reconcileContentRating(
      {
        workId: 'w-3',
        contentRating: 'GENERAL',
        ageRating: 12,
        published: true,
        metadataProvenance: {
          content_rating: { source: 'manual', locked: true, status: 'CONFIRMED' },
        },
      },
      { source: 'nhentaibr', sourceWorkId: '777', classification: adultUpgradeCls, verifiedAt: '2026-11-28T20:00:00.000Z' },
    );
    expect(manualLocked.nextContentRating).toBe('GENERAL');
    expect(manualLocked.reconciliationOutcome).toBe('CONFLICT_MANUAL_LOCK_PRESERVED');
    expect(manualLocked.conflict).toBe(true);
    expect(manualLocked.provenancePatch.content_rating_conflict.resolution).toBe('MANUAL_LOCK_PRESERVED_FOR_REVIEW');
  });

  it('6. normalizes adapter-level metadata cleanly across Nexus, WpGallery, and MediocreToons', async () => {
    const limiter = new HostRateLimiter(50);

    const nexus = new NexusAdapter(limiter, async () =>
      jsonResponse([
        {
          id: '00000000-0000-4000-8000-000000000018',
          title: 'Obra Adulta Nexus',
          slug: 'obra-adulta-nexus',
          content_rating: 'PORNOGRAPHIC',
          work_genres: [{ genre: { name: 'Romance' } }, { genre: { name: 'Hentai' } }],
        },
      ]),
    );
    const nxDetails = await nexus.fetchWorkDetails('00000000-0000-4000-8000-000000000018');
    expect(nxDetails.contentRating).toBe('ADULT_18');
    expect(nxDetails.ageRating).toBe(18);

    const wpAdult = new WpGalleryAdapter(
      { id: 'hipercool', name: 'Hipercool', baseUrl: 'https://hiper.cool' },
      limiter,
      async () =>
        jsonResponse({
          id: 501,
          slug: 'obra-hipercool',
          title: { rendered: 'Obra Hipercool' },
          excerpt: { rendered: '<p>Sinopse</p>' },
          _embedded: {
            'wp:term': [[{ name: 'Romance' }, { name: 'Drama' }]],
          },
        }),
    );
    const wpAdultDetails = await wpAdult.fetchWorkDetails('501');
    expect(wpAdultDetails.contentRating).toBe('ADULT_18');
    expect(wpAdultDetails.ageRating).toBe(18);

    process.env.TOKEN_MEDIOCRE = 'secret_mediocre_rating_test_token';
    const mediocre = new MediocreToonsAdapter(limiter, async () =>
      jsonResponse({
        obr_id: 99,
        obr_nome: 'Obra Mediocre Adulta',
        obr_idade: 18,
        generos: [{ gen_nome: 'Drama' }, { gen_nome: 'Romance' }],
      }),
    );
    const mediocreDetails = await mediocre.fetchWorkDetails('99');
    expect(mediocreDetails.ageRating).toBe(18);
    expect(mediocreDetails.contentRating).toBe('ADULT_18');

    const sanitized = sanitizeDiagnosticPayload({
      tokenPresent: true,
      egress: { ip: '1.2.3.4', loc: 'BR', trace: 'Bearer secret_mediocre_rating_test_token' },
      hostProbes: [{ host: 'api.laranjatoons.com', detail: 'secret_mediocre_rating_test_token' }],
    });
    expect(JSON.stringify(sanitized)).not.toContain('secret_mediocre_rating_test_token');
  });
});
