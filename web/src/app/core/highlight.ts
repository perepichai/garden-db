export interface Segment {
  text: string;
  mark: boolean;
}

const START = '\uE000';
const STOP = '\uE001';

/**
 * Turns a snippet with the server's private-use highlight sentinels into plain text segments.
 * The result is rendered with Angular interpolation (auto-escaped), never as HTML, so snippet text cannot inject markup.
 * Unmatched or stray sentinels are dropped.
 */
export const toSegments = (snippet: string): Segment[] => {
  const out: Segment[] = [];
  let mark = false;
  let buf = '';
  const flush = () => {
    if (buf) out.push({ text: buf, mark });
    buf = '';
  };
  for (const ch of snippet) {
    if (ch === START) {
      flush();
      mark = true;
    } else if (ch === STOP) {
      flush();
      mark = false;
    } else {
      buf += ch;
    }
  }
  flush();
  return out;
};

/** Only https links are ever followed. */
export const safeHttpsUrl = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};
