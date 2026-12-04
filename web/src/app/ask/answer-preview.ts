import { blockClaimIds } from '@ui-catalog/schemas';
import type { Block } from '@ui-catalog/schemas';

/**
 * TEMPORARY (until PR 7): a SIMPLE view of a structured block (variety_card, comparison, value_list, disputes): a title
 * and the block's claims, each once, in order (rendered by `gdb-claim` with the source chip).
 */
export interface BlockPreview {
  view: Block['view'];
  title: string | null;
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

export const previewBlock = (b: Block): BlockPreview => ({
  view: b.view,
  title: title(b),
  claimIds: [...new Set(blockClaimIds(b))],
});
