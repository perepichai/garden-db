import { Component } from '@angular/core';

/**
 * AI sparkle icon: an own inline SVG (no icon package). Decorative only: the control next to it carries the label
 * («Запитати»), so the icon is hidden from assistive technology. Sized to the text (1em) and colored by currentColor.
 */
@Component({
  selector: 'gdb-icon-sparkle',
  host: { class: 'inline-flex shrink-0', 'aria-hidden': 'true' },
  template: `<svg
    viewBox="0 0 24 24"
    width="1em"
    height="1em"
    fill="currentColor"
    focusable="false"
    data-testid="icon-sparkle"
  >
    <path d="M10 3Q11 10 18 11Q11 12 10 19Q9 12 2 11Q9 10 10 3Z" />
    <path d="M19 1Q19.4 3.6 22 4Q19.4 4.4 19 7Q18.6 4.4 16 4Q18.6 3.6 19 1Z" />
  </svg>`,
})
export class IconSparkle {}
