import { blockClaimIds } from '@ui-catalog/schemas';
import type { AskResponse, Block, Claim } from '@ui-catalog/schemas';

/**
 * A deliberately SIMPLE view of a validated answer for PR 4: every block becomes a card with a title and its claims
 * as plain paragraphs. The real block components (registry, source chips, «Звідки це») replace this in PR 5–7.
 */
export interface BlockPreview {
  view: Block['view'];
  title: string | null;
  claims: Claim[];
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
  const byId = new Map(r.claims.map((c) => [c.id, c]));
  return r.blocks
    .filter((b) => b.view !== 'not_found')
    .map((b) => ({
      view: b.view,
      title: title(b),
      claims: [...new Set(blockClaimIds(b))].flatMap((id) => byId.get(id) ?? []),
    }));
};
