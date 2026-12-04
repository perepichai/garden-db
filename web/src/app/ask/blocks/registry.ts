import type { Type } from '@angular/core';
import { responseBlockSchemas } from '@ui-catalog/schemas';
import type { Block, View } from '@ui-catalog/schemas';

/**
 * The closed block catalog on the client: view → { schema, lazily loaded component, its inputs }. A test asserts the
 * views here and in the shared schemas match 1:1, so a new view cannot be added on one side only.
 * Every component gets `{ props }` (already validated by parseAskResponse with the same schema).
 */
export interface BlockEntry {
  schema: (typeof responseBlockSchemas)[View];
  load: () => Promise<Type<unknown>>;
  inputs: (b: Block) => Record<string, unknown>;
}

const props = (b: Block) => ({ props: b.props });

export const blockRegistry: Record<View, BlockEntry> = {
  answer: {
    schema: responseBlockSchemas.answer,
    load: () => import('./answer-block').then((m) => m.AnswerBlock),
    inputs: props,
  },
  variety_card: {
    schema: responseBlockSchemas.variety_card,
    load: () => import('./variety-card-block').then((m) => m.VarietyCardBlock),
    inputs: props,
  },
  comparison: {
    schema: responseBlockSchemas.comparison,
    load: () => import('./comparison-block').then((m) => m.ComparisonBlock),
    inputs: props,
  },
  value_list: {
    schema: responseBlockSchemas.value_list,
    load: () => import('./value-list-block').then((m) => m.ValueListBlock),
    inputs: props,
  },
  disputes: {
    schema: responseBlockSchemas.disputes,
    load: () => import('./disputes-block').then((m) => m.DisputesBlock),
    inputs: props,
  },
  not_found: {
    schema: responseBlockSchemas.not_found,
    load: () => import('./not-found-block').then((m) => m.NotFoundBlock),
    inputs: props,
  },
};
