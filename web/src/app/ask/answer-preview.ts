import { blockClaimIds } from '@ui-catalog/schemas';
import type { AskResponse, Block } from '@ui-catalog/schemas';

/**
 * A deliberately SIMPLE view of a validated answer: every block becomes a card with a title and its claims (rendered
 * by `gdb-claim` with the source chip). The block components (registry, PR 6–7) replace this.
 */
export interface BlockPreview {
  view: Block['view'];
  title: string | null;
  /** The block's claims that exist in the answer, each once, in order. */
  claimIds: string[];
}

const title = (b: Block): string | null => {
  switch (b.view) {
    case 'variety_card':
      return b.props.variety;
    case 'comparison':
      return b.props.subjects.join(' / ');
    case 'value_list':
      return b.props.label;
    case 'disputes':
      return `Джерела кажуть різне: ${b.props.topic}`;
    default:
      return null;
  }
};

export const previewBlocks = (r: AskResponse): BlockPreview[] => {
  const known = new Set(r.claims.map((c) => c.id));
  return r.blocks
    .filter((b) => b.view !== 'not_found')
    .map((b) => ({
      view: b.view,
      title: title(b),
      claimIds: [...new Set(blockClaimIds(b))].filter((id) => known.has(id)),
    }));
};
