// The web app consumes the SAME schemas as the Edge Function `ask` (supabase/functions/_shared/ui-catalog, mapped as
// `@ui-catalog/*` in tsconfig.json). This test proves the mapping resolves and the client parser accepts the fixtures.
import { fixtures } from '@ui-catalog/fixtures';
import { askResponseSchema } from '@ui-catalog/schemas';
import { parseAskResponse } from '@ui-catalog/validate';

describe('ui-catalog (shared with the ask function)', () => {
  it('parses every fixture unchanged', () => {
    for (const [name, f] of Object.entries(fixtures)) {
      expect(askResponseSchema.safeParse(f).success, name).toBe(true);
      expect(parseAskResponse(JSON.parse(JSON.stringify(f))), name).toEqual(f);
    }
  });

  it('drops a block that fails its schema and keeps the rest', () => {
    const raw = {
      ...fixtures.disputes,
      blocks: [...fixtures.disputes.blocks, { view: 'answer', props: { claim_ids: [] } }],
    };
    expect(parseAskResponse(raw)?.blocks).toEqual(fixtures.disputes.blocks);
  });

  it('rejects an unusable envelope', () => {
    expect(parseAskResponse({ status: 'ok' })).toBeNull();
  });
});
