import { Component, computed, input, output, signal, viewChild } from '@angular/core';
import type { AskResponse, Claim, SourceRef } from '@ui-catalog/schemas';
import { AnswerContext } from './answer-context';
import { BlockHost } from './blocks/block-host';
import { SourceView, toSourceView } from './source-view';
import { SourcesSheet } from './sources-sheet';

/**
 * One validated answer: provides the AnswerContext (claims and sources by id) to its blocks and owns the single
 * «Звідки це» sheet. Every block is rendered by its lazily loaded component from the block registry.
 */
@Component({
  selector: 'gdb-answer-view',
  imports: [BlockHost, SourcesSheet],
  providers: [{ provide: AnswerContext, useExisting: AnswerView }],
  templateUrl: './answer-view.html',
})
export class AnswerView extends AnswerContext {
  readonly response = input.required<AskResponse>();
  /** «Пошукати схожі матеріали» was pressed in the not_found block. */
  readonly similar = output();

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

  searchSimilar(): void {
    this.similar.emit();
  }

  /** Focus goes back to the chip that opened the sheet. */
  protected onSheetClosed(): void {
    this.trigger?.focus();
    this.trigger = null;
  }
}
