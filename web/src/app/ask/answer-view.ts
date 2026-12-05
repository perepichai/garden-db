import { Component, computed, input, signal, viewChild } from '@angular/core';
import type { AskResponse, Claim, Clarification, SourceRef } from '@ui-catalog/schemas';
import { AnswerContext } from './answer-context';
import { CLARIFIED } from './ask-copy';
import { BlockHost } from './blocks/block-host';
import { SourceChip } from './source-chip';
import { SourceView, toSourceView } from './source-view';
import { SourcesSheet } from './sources-sheet';

/**
 * One validated answer: provides the AnswerContext (claims and sources by id) to its blocks and owns the single
 * «Звідки це» sheet. Every block is rendered by its lazily loaded component from the block registry.
 */
@Component({
  selector: 'gdb-answer-view',
  imports: [BlockHost, SourceChip, SourcesSheet],
  providers: [{ provide: AnswerContext, useExisting: AnswerView }],
  templateUrl: './answer-view.html',
})
export class AnswerView extends AnswerContext {
  readonly response = input.required<AskResponse>();

  private readonly claims = computed(() => new Map(this.response().claims.map((c) => [c.id, c])));
  private readonly sources = computed(() => new Map(this.response().sources.map((s) => [s.id, s])));

  private readonly sheet = viewChild.required(SourcesSheet);
  private trigger: HTMLElement | null = null;
  protected readonly sheetSources = signal<SourceView[]>([]);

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

  protected readonly clarified = CLARIFIED;

  /** The sheet lists the records of the clarification line, like a claim's. */
  protected showClarification(x: Clarification, trigger: HTMLElement): void {
    this.showSources(
      { id: `clarification-${x.dispute_id}`, text: x.text, source_ids: x.source_ids },
      trigger,
    );
  }

  /** Focus goes back to the chip that opened the sheet. */
  protected onSheetClosed(): void {
    this.trigger?.focus();
    this.trigger = null;
  }
}
