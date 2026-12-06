import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('Onda 5B Importer guard: skip already published chapters & ignore z-keys in max_pub_order_key', () => {
  it('routes() checks canonical_chapter_key, 3-part positional order key, and exact chapter number against published chapters with pages', () => {
    const execSrc = readFileSync('src/lite/executor.ts', 'utf8');
    expect(execSrc).toContain("split_part(cc.chapter_order_key,'|',1)=split_part(s.order_key,'|',1)");
    expect(execSrc).toContain("cc.chapter_kind='chapter'");
    expect(execSrc).toContain('EXISTS (SELECT 1 FROM pages pg_chk WHERE pg_chk.chapter_id=cc.id)');
  });

  it('pub_stats max_pub_order_key excludes z|... specials/legacy keys', () => {
    const repoSrc = readFileSync('src/lite/repository.ts', 'utf8');
    expect(repoSrc).toContain("max(ch.chapter_order_key) FILTER (WHERE ch.chapter_order_key LIKE 'n|%') AS max_pub_order_key");
  });
});
