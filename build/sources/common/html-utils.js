export function slugify(text) {
    return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}
export function decodeHtmlEntities(str) {
    if (!str)
        return '';
    return str
        .replace(/&#8211;/g, '–')
        .replace(/&#8212;/g, '—')
        .replace(/&#8216;/g, '‘')
        .replace(/&#8217;/g, '’')
        .replace(/&#8220;/g, '“')
        .replace(/&#8221;/g, '”')
        .replace(/&#8230;/g, '…')
        .replace(/&hellip;/g, '…')
        .replace(/\[&hellip;\]/g, '…')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&ndash;/g, '–')
        .replace(/&mdash;/g, '—')
        .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return !isNaN(code) && code > 0 && code < 65536 ? String.fromCharCode(code) : '';
    })
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return !isNaN(code) && code > 0 && code < 65536 ? String.fromCharCode(code) : '';
    })
        .trim();
}
export function stripHtml(str) {
    return decodeHtmlEntities(str
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
export function extractChapterNumber(str) {
    // Source chapter URLs commonly contain percent-encoded decorative glyphs
    // (for example `%e2%86%ab`). Parsing the raw URL made the fallback read the
    // `2` from that escape sequence, collapsing an entire work into chapter 2.
    let normalized = str;
    try {
        normalized = decodeURIComponent(str);
    }
    catch {
        // Keep the original value when an upstream URL contains malformed escapes.
    }
    const match = normalized.match(/(?:capitulo|cap[ií]tulo|cap\.?|epis[oó]dio|episode|ep\.?|chapter|ch\.?)[-_\s]*(\d+(?:[.,]\d+|-\d+)?)/i) ||
        normalized.match(/(\d+(?:[.,]\d+|-\d+)?)/);
    if (!match)
        return 0;
    const raw = match[1].replace('-', '.').replace(',', '.');
    const num = parseFloat(raw);
    return isNaN(num) ? 0 : Number(num.toFixed(4));
}
export function parseChapterDisplayAndNumber(rawNumber, rawTitle) {
    const explicitRaw = rawNumber !== undefined && rawNumber !== null
        ? String(rawNumber).trim().replace(',', '.')
        : '';
    const explicitNumeric = /^\d+(?:\.\d+)?$/.test(explicitRaw) ? explicitRaw : null;
    const titleStr = String(rawTitle || '').trim();
    const extracted = extractChapterNumber(titleStr);
    const hasExplicitZero = explicitNumeric !== null
        ? Number.parseFloat(explicitNumeric) === 0
        : /(?:capitulo|cap[ií]tulo|cap\.?|chapter|ch\.?)[-_\s]*0(?:\.0+)?(?:\D|$)|^0(?:\.0+)?$/i.test(titleStr);
    const validExtracted = Number.isFinite(extracted) && (extracted > 0 || (extracted === 0 && hasExplicitZero))
        ? Number(extracted.toFixed(4))
        : null;
    const number = explicitNumeric !== null
        ? Number(Number.parseFloat(explicitNumeric).toFixed(4))
        : (validExtracted ?? 0);
    const isTechnicalSlug = /^[a-z0-9]+(?:-[a-z0-9]+){2,}$/i.test(titleStr);
    const safeFallbackLabel = titleStr && !isTechnicalSlug && titleStr.length <= 24 ? titleStr : 'S/N';
    const displayNumber = explicitNumeric !== null
        ? explicitNumeric
        : validExtracted !== null
            ? String(validExtracted)
            : (titleStr ? safeFallbackLabel : '0');
    return { displayNumber, number };
}
export function extractLargestSrcsetUrl(srcset, baseUrl) {
    if (!srcset)
        return null;
    let bestUrl = null;
    let bestWidth = -1;
    for (const part of srcset.split(',')) {
        const tokens = part.trim().split(/\s+/);
        if (tokens.length < 1 || !tokens[0])
            continue;
        const width = tokens[1] && /^\d+w$/i.test(tokens[1]) ? parseInt(tokens[1], 10) : 0;
        if (width > bestWidth) {
            bestWidth = width;
            bestUrl = tokens[0];
        }
    }
    if (!bestUrl)
        return null;
    try {
        return new URL(decodeHtmlEntities(bestUrl), `${baseUrl.replace(/\/$/, '')}/`).toString();
    }
    catch {
        return null;
    }
}
export function normalizeWorkStatus(raw) {
    const s = String(raw || '').toLowerCase().trim();
    if (!s)
        return 'UNKNOWN';
    if (/ongoing|em\s*andamento|ativo|lan[çc]amento|publicando/.test(s))
        return 'ONGOING';
    if (/complet|finaliz|conclu|finished|encerrad/.test(s))
        return 'COMPLETED';
    if (/hiat|paus/.test(s))
        return 'HIATUS';
    if (/cancel|drop/.test(s))
        return 'CANCELLED';
    return 'UNKNOWN';
}
export function parseFlexibleDate(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return undefined;
    const parsed = Date.parse(s);
    if (!Number.isNaN(parsed))
        return new Date(parsed).toISOString();
    const brMatch = s.match(/^(\d{2})[\/.](\d{2})[\/.](\d{4})$/);
    if (brMatch) {
        const iso = `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}T00:00:00.000Z`;
        if (!Number.isNaN(Date.parse(iso)))
            return iso;
    }
    return undefined;
}
