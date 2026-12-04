import type { Claim, SourceRef } from '@ui-catalog/schemas';

/**
 * What the blocks of ONE validated answer can look up: claims and their sources by id, and the page-level «Звідки це»
 * sheet. Provided by `gdb-answer-view` (DI), so a block component only knows claim ids and never the whole response.
 */
export abstract class AnswerContext {
  abstract claim(id: string): Claim | undefined;
  /** The claim's sources, in the claim's order; unknown ids are skipped (the validator already dropped them). */
  abstract sourcesOf(claim: Claim): SourceRef[];
  /** Opens «Звідки це» for the claim; focus goes back to `trigger` when it closes. */
  abstract showSources(claim: Claim, trigger: HTMLElement): void;
  /** «Пошукати схожі матеріали» (not_found): the page decides what that opens. */
  abstract searchSimilar(): void;
}
