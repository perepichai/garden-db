import { describe, expect, it } from 'vitest';
import { safeHttpsUrl, toSegments } from './highlight';

describe('toSegments', () => {
  it('splits highlighted parts', () => {
    expect(toSegments('a \uE000bb\uE001 c')).toEqual([
      { text: 'a ', mark: false },
      { text: 'bb', mark: true },
      { text: ' c', mark: false },
    ]);
  });

  it('drops stray and unmatched sentinels', () => {
    expect(toSegments('x\uE001y')).toEqual([
      { text: 'x', mark: false },
      { text: 'y', mark: false },
    ]);
    expect(toSegments('\uE000abc')).toEqual([{ text: 'abc', mark: true }]);
    expect(toSegments('')).toEqual([]);
  });

  it('keeps markup as plain text (rendered by interpolation, never as HTML)', () => {
    const segs = toSegments('<img src=x onerror=alert(1)> \uE000<b>x</b>\uE001');
    expect(segs.map((s) => s.text).join('')).toBe('<img src=x onerror=alert(1)> <b>x</b>');
  });
});

describe('safeHttpsUrl', () => {
  it('accepts https only', () => {
    expect(safeHttpsUrl('https://www.youtube.com/watch?v=abc&t=5s')).toBe(
      'https://www.youtube.com/watch?v=abc&t=5s',
    );
    expect(safeHttpsUrl('http://example.com')).toBeNull();
    expect(safeHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpsUrl('data:text/html,<script>1</script>')).toBeNull();
    expect(safeHttpsUrl('//evil.example')).toBeNull();
    expect(safeHttpsUrl('not a url')).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
  });
});
