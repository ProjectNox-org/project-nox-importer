export declare function slugify(text: string): string;
export declare function decodeHtmlEntities(str: string): string;
export declare function stripHtml(str: string): string;
export declare function extractChapterNumber(str: string): number;
export declare function parseChapterDisplayAndNumber(rawNumber?: string | number | null, rawTitle?: string | null): {
    displayNumber: string;
    number: number;
};
export declare function extractLargestSrcsetUrl(srcset: string | null | undefined, baseUrl: string): string | null;
export declare function normalizeWorkStatus(raw: string | null | undefined): 'ONGOING' | 'COMPLETED' | 'HIATUS' | 'CANCELLED' | 'UNKNOWN';
export declare function parseFlexibleDate(raw: string | null | undefined): string | undefined;
