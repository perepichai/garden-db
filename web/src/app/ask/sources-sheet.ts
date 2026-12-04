import { Component, ElementRef, input, output, viewChild } from '@angular/core';
import { SourceView } from './source-view';

let nextId = 0;

/**
 * «Звідки це»: ONE page-level sheet with the sources of the tapped claim. A native modal <dialog> (focus trap, Esc,
 * backdrop for free): a bottom sheet on mobile, a centered panel from md up. Text by interpolation only; links are
 * https-only (safeHttpsUrl) and open in a new tab.
 */
@Component({
  selector: 'gdb-sources-sheet',
  templateUrl: './sources-sheet.html',
})
export class SourcesSheet {
  readonly sources = input.required<SourceView[]>();
  readonly closed = output();

  /** Unique per sheet, so two answer views on one page (e.g. a later history) never share an id. */
  protected readonly titleId = `sources-title-${++nextId}`;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  show(): void {
    const d = this.dialog().nativeElement;
    if (!d.open) d.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  /** A click on the backdrop (the dialog element itself, outside its panel) closes the sheet. */
  protected onDialogClick(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.close();
  }
}
