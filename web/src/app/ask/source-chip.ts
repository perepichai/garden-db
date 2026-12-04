import { Component, computed, input, output } from '@angular/core';
import { sourcesLabel } from './ask-copy';

/**
 * The small violet chip after a claim: document icon + «джерело» / «2 джерела». A button that opens «Звідки це».
 * The icon is an own inline SVG, decorative (the label is the text).
 */
@Component({
  selector: 'gdb-source-chip',
  template: `<button
    type="button"
    class="src-chip"
    aria-haspopup="dialog"
    data-testid="source-chip"
    #btn
    (click)="open.emit(btn)"
  >
    <svg
      viewBox="0 0 24 24"
      width="0.9em"
      height="0.9em"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 2h8l4 4v16H6z" />
      <path d="M14 2v4h4M9 12h6M9 16h6" />
    </svg>
    {{ label() }}
  </button>`,
})
export class SourceChip {
  readonly count = input.required<number>();
  /** Emits the button, so the sheet can return focus to it. */
  readonly open = output<HTMLElement>();

  protected readonly label = computed(() => sourcesLabel(this.count()));
}
