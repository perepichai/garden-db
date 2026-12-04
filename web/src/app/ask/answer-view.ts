import { Component, computed, input, signal, viewChild } from '@angular/core';
import type { AskResponse, Claim, SourceRef } from '@ui-catalog/schemas';
import { AnswerContext } from './answer-context';
import { previewBlocks } from './answer-preview';
import { ClaimView } from './claim';
import { toSourceView } from './source-view';
import { SourcesSheet } from './sources-sheet';

/**
 * One validated answer: provides the AnswerContext (claims and sources by id) to its blocks and owns the single
 * «Звідки це» sheet. Blocks are still the simple preview cards; the block registry replaces them in PR 6.
 */
@Component({
  selector: 'gdb-answer-view',
  imports: [ClaimView, SourcesSheet],
  providers: [{ provide: AnswerContext, useExisting: AnswerView }],
  templateUrl: './answer-view.html',
})
export class AnswerView extends AnswerContext {
  readonly response = input.required<AskResponse>();

  private readonly claims = computed(() => new Map(this.response().claims.map((c) => [c.id, c])));
  private readonly sources = computed(() => new Map(this.response().sources.map((s) => [s.id, s])));
  protected readonly blocks = computed(() => previewBlocks(this.response()));

  private readonly sheet = viewChild.required(SourcesSheet);
  private trigger: HTMLElement | null = null;
  protected readonly sheetSources = signal<ReturnType<typeof toSourceView>[]>([]);

  claim(id: string): Claim | undefined {
    return this.claims().get(id);
  }

  sourcesOf(claim: Claim): SourceRef[] {
    const byId = this.sources();
    return claim.source_ids.flatMap((id) => byId.get(id) ?? []);
  }

  showSources(claim: Claim, trigger: HTMLElement): void {
    this.trigger = trigger;
    this.sheetSources.set(this.sourcesOf(claim).map(toSourceView));
    this.sheet().show();
  }

  /** Focus goes back to the chip that opened the sheet. */
  protected onSheetClosed(): void {
    this.trigger?.focus();
    this.trigger = null;
  }
}
