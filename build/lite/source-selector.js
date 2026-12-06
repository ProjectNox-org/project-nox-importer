/**
 * Source preference is deliberately below identity, health and cooldown.
 * A rank is a tie breaker only; it can never turn a bad preferred source into
 * an exclusive source.
 */
export function selectChapterSource(routes, expected, now = new Date(), sourceSpeedRank) {
    const candidates = selectableChapterSources(routes, expected, now, sourceSpeedRank);
    if (candidates.routes.length)
        return { route: candidates.routes[0] };
    return { route: null, reason: candidates.reason };
}
/**
 * Ordered alternatives for one already-canonical chapter.  The executor uses
 * this list to fail over in the same claim after a source-only failure; task
 * priority is intentionally absent from this decision.
 */
export function selectableChapterSources(routes, expected, now = new Date(), sourceSpeedRank, failedSources) {
    const matching = routes.filter((route) => route.confirmed && route.hasChapter &&
        (!expected.language || !route.language || route.language === expected.language) &&
        (!expected.edition || !route.edition || route.edition === expected.edition));
    if (matching.length === 0)
        return { routes: [], reason: 'NO_CONFIRMED_ROUTE' };
    const eligible = matching.filter((route) => route.health !== 'BROKEN' && route.health !== 'DISABLED' &&
        (!route.cooldownUntil || route.cooldownUntil <= now));
    if (eligible.length === 0) {
        const anyCooldown = matching.some((route) => route.cooldownUntil && route.cooldownUntil > now);
        return { routes: [], reason: anyCooldown ? 'ALL_ROUTES_COOLDOWN' : 'ALL_ROUTES_UNHEALTHY' };
    }
    const failedSet = failedSources instanceof Set
        ? failedSources
        : new Set((failedSources ? [...failedSources] : []).map((s) => String(s || '').trim()).filter(Boolean));
    const healthRank = (health) => {
        switch (String(health || 'HEALTHY').toUpperCase()) {
            case 'HEALTHY': return 0;
            case 'RECOVERING': return 1;
            case 'RATE_LIMITED': return 2;
            case 'DEGRADED': return 3;
            default: return 4;
        }
    };
    eligible.sort((a, b) => ((failedSet.has(a.source) ? 1 : 0) - (failedSet.has(b.source) ? 1 : 0)) ||
        (healthRank(a.health) - healthRank(b.health)) ||
        (sourceSpeedRank ? sourceSpeedRank(a.source) - sourceSpeedRank(b.source) : 0) ||
        a.sourceRank - b.sourceRank ||
        a.source.localeCompare(b.source));
    return { routes: eligible };
}
export function nextSourceCooldown(routes, now = new Date()) {
    const dates = routes
        .map((route) => route.cooldownUntil)
        .filter((value) => Boolean(value && value > now))
        .sort((a, b) => a.getTime() - b.getTime());
    return dates[0] || null;
}
