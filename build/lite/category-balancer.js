/**
 * Canonical classification rule shared between Importer V3 and the split Home / Adult feeds:
 * works with `content_rating = 'ADULT_18'` or `age_rating >= 18` are `ADULT_18`; all others are `NORMAL`.
 */
export function classifyPublicationCategory(input) {
    const rating = String(input.contentRating || '').trim().toUpperCase();
    const age = Number(input.ageRating ?? 0);
    if (rating === 'ADULT_18' || (Number.isFinite(age) && age >= 18)) {
        return 'ADULT_18';
    }
    return 'NORMAL';
}
/**
 * Work-conserving dual-category throughput balancer targeting >= 10 chapters/min
 * for NORMAL works and >= 10 chapters/min for ADULT_18 works (>= 20/min combined),
 * without artificial ceilings and without letting any worker sit idle when work exists.
 */
export class DualCategoryThroughputBalancer {
    targetPerCategoryPerMin;
    rollingWindowMs;
    retentionMs;
    normalTimestamps = [];
    adultTimestamps = [];
    activeNormal = 0;
    activeAdult = 0;
    constructor(options = {}) {
        this.targetPerCategoryPerMin = Math.max(1, Number(options.targetPerCategoryPerMin ?? 10));
        this.rollingWindowMs = Math.max(60_000, Number(options.rollingWindowMs ?? 300_000));
        this.retentionMs = Math.max(this.rollingWindowMs, Number(options.retentionMs ?? 3_600_000));
    }
    prune(nowMs) {
        const cutoff = nowMs - this.retentionMs;
        if (this.normalTimestamps.length > 0 && this.normalTimestamps[0] < cutoff) {
            this.normalTimestamps = this.normalTimestamps.filter((ts) => ts >= cutoff);
        }
        if (this.adultTimestamps.length > 0 && this.adultTimestamps[0] < cutoff) {
            this.adultTimestamps = this.adultTimestamps.filter((ts) => ts >= cutoff);
        }
    }
    recordPublished(category, nowMs = Date.now()) {
        if (category === 'ADULT_18') {
            this.adultTimestamps.push(nowMs);
        }
        else {
            this.normalTimestamps.push(nowMs);
        }
        this.prune(nowMs);
    }
    acquireActive(category) {
        if (category === 'ADULT_18') {
            this.activeAdult++;
        }
        else {
            this.activeNormal++;
        }
    }
    releaseActive(category) {
        if (category === 'ADULT_18') {
            this.activeAdult = Math.max(0, this.activeAdult - 1);
        }
        else {
            this.activeNormal = Math.max(0, this.activeNormal - 1);
        }
    }
    countInWindow(category, windowMs, nowMs = Date.now()) {
        this.prune(nowMs);
        const cutoff = nowMs - windowMs;
        const arr = category === 'ADULT_18' ? this.adultTimestamps : this.normalTimestamps;
        let count = 0;
        for (let i = arr.length - 1; i >= 0; i--) {
            if (arr[i] < cutoff)
                break;
            count++;
        }
        return count;
    }
    ratePerMin(category, windowMs = this.rollingWindowMs, nowMs = Date.now()) {
        const minutes = Math.max(1, windowMs / 60_000);
        return Math.round((this.countInWindow(category, windowMs, nowMs) / minutes) * 100) / 100;
    }
    /**
     * Selects which category the next available P1 worker should claim first.
     * Always returns an available category when at least one has backlog (zero artificial idle time).
     */
    choosePreferredCategory(availability, nowMs = Date.now()) {
        if (!availability.normal && !availability.adult)
            return null;
        if (availability.normal && !availability.adult)
            return 'NORMAL';
        if (!availability.normal && availability.adult)
            return 'ADULT_18';
        const target = this.targetPerCategoryPerMin;
        const nRate = this.ratePerMin('NORMAL', this.rollingWindowMs, nowMs);
        const aRate = this.ratePerMin('ADULT_18', this.rollingWindowMs, nowMs);
        const totalActive = this.activeNormal + this.activeAdult;
        const nShare = totalActive > 0 ? this.activeNormal / totalActive : 0.5;
        const aShare = totalActive > 0 ? this.activeAdult / totalActive : 0.5;
        // Catch-up mode when only one category is below the 10/min floor while protecting
        // the healthy category from dropping below its own floor.
        if (aRate < target && nRate >= target) {
            const maxCatchupShare = nRate >= target * 1.35 ? 0.85 : 0.67;
            if (totalActive === 0 || aShare < maxCatchupShare) {
                return 'ADULT_18';
            }
            return 'NORMAL';
        }
        if (nRate < target && aRate >= target) {
            const maxCatchupShare = aRate >= target * 1.35 ? 0.85 : 0.67;
            if (totalActive === 0 || nShare < maxCatchupShare) {
                return 'NORMAL';
            }
            return 'ADULT_18';
        }
        // Either both below target (e.g. warmup) or both healthy >= target:
        // balance 50/50 by active worker share + normalized deficit.
        const nScore = (Math.max(0, target - nRate) / target) * 2.0 + (0.5 - nShare) - nRate / (target * 20);
        const aScore = (Math.max(0, target - aRate) / target) * 2.0 + (0.5 - aShare) - aRate / (target * 20);
        return aScore > nScore ? 'ADULT_18' : 'NORMAL';
    }
    getSnapshot(nowMs = Date.now()) {
        const normalRate5m = this.ratePerMin('NORMAL', 300_000, nowMs);
        const adultRate5m = this.ratePerMin('ADULT_18', 300_000, nowMs);
        return {
            targetPerCategoryPerMin: this.targetPerCategoryPerMin,
            normalPublished1m: this.countInWindow('NORMAL', 60_000, nowMs),
            adultPublished1m: this.countInWindow('ADULT_18', 60_000, nowMs),
            normalPublished5m: this.countInWindow('NORMAL', 300_000, nowMs),
            adultPublished5m: this.countInWindow('ADULT_18', 300_000, nowMs),
            normalPublished30m: this.countInWindow('NORMAL', 1_800_000, nowMs),
            adultPublished30m: this.countInWindow('ADULT_18', 1_800_000, nowMs),
            normalPublished60m: this.countInWindow('NORMAL', 3_600_000, nowMs),
            adultPublished60m: this.countInWindow('ADULT_18', 3_600_000, nowMs),
            normalRate5mPerMin: normalRate5m,
            adultRate5mPerMin: adultRate5m,
            totalRate5mPerMin: Math.round((normalRate5m + adultRate5m) * 100) / 100,
            activeNormalWorkers: this.activeNormal,
            activeAdultWorkers: this.activeAdult,
        };
    }
}
