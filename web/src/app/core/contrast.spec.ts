import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** WCAG AA (4.5:1 for normal text) for every text/background pair of the design tokens, in light and dark mode. */
const css = readFileSync('src/styles.css', 'utf8');

const tokens = (block: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
};

const light = tokens(css.slice(0, css.indexOf('@media')));
const dark = { ...light, ...tokens(css.slice(css.indexOf('@media'), css.indexOf('@theme'))) };

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['accent', 'bg'],
  ['accent', 'surface'],
  ['accent-contrast', 'accent'],
  ['error-text', 'error-bg'],
  ['text', 'mark'],
  // Agentic UI
  ['ai-contrast', 'ai'],
  ['ai', 'bg'],
  ['ai', 'surface'],
  ['src', 'src-bg'],
  ['src', 'surface'],
  ['text', 'note'],
  ['muted', 'note'],
];

describe('design token contrast (WCAG AA 4.5:1)', () => {
  it('every light token has a dark value', () => {
    const names = (block: string) =>
      [...block.matchAll(/^\s*--([\w-]+):/gm)].map((m) => m[1]).sort();
    const lightNames = names(css.slice(0, css.indexOf('@media')));
    expect(lightNames.length).toBeGreaterThan(10);
    expect(names(css.slice(css.indexOf('@media'), css.indexOf('@theme')))).toEqual(lightNames);
  });

  for (const [mode, t] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    for (const [fg, bg] of PAIRS) {
      it(`${mode}: ${fg} on ${bg}`, () => {
        expect(t[fg], `token --${fg}`).toBeDefined();
        expect(t[bg], `token --${bg}`).toBeDefined();
        expect(ratio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
