import { TestBed } from '@angular/core/testing';
import { IconSparkle } from './icon-sparkle';

describe('IconSparkle', () => {
  it('renders a decorative inline SVG colored by the text', async () => {
    const fixture = TestBed.createComponent(IconSparkle);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const svg = host.querySelector('[data-testid="icon-sparkle"]');
    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('fill')).toBe('currentColor');
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(svg?.querySelectorAll('path').length).toBe(2);
  });
});
