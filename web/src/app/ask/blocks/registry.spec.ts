import { reflectComponentType } from '@angular/core';
import { VIEWS, responseBlockSchemas } from '@ui-catalog/schemas';
import { describe, expect, it } from 'vitest';
import { blockRegistry } from './registry';

describe('blockRegistry', () => {
  it('has exactly one entry per catalog view (1:1 with the shared schemas)', () => {
    expect(Object.keys(blockRegistry).sort()).toEqual([...VIEWS].sort());
    expect(Object.keys(responseBlockSchemas).sort()).toEqual([...VIEWS].sort());
    for (const v of VIEWS) expect(blockRegistry[v].schema).toBe(responseBlockSchemas[v]);
  });

  it('loads a standalone component for every view, with the inputs it is given', async () => {
    for (const v of VIEWS) {
      const mirror = reflectComponentType(await blockRegistry[v].load());
      expect(mirror, v).not.toBeNull();
      const given = Object.keys(blockRegistry[v].inputs({ view: v, props: {} } as never));
      expect(mirror!.inputs.map((i) => i.templateName).sort(), v).toEqual(given.sort());
    }
  });
});
