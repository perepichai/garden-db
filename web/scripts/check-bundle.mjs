#!/usr/bin/env node
// Production bundle guard (web-ci, after `npm run build`): placeholder fixtures of the shared UI catalog
// (supabase/functions/_shared/ui-catalog/fixtures.ts) must never ship to users. ESLint already bans static imports of
// @ui-catalog/fixtures outside *.spec.ts / *.dev.ts; this check also catches a dynamic import() or a misconfigured
// fileReplacements, because it looks at what the build actually produced. Zero dependencies. Fails CLOSED.
//   node scripts/check-bundle.mjs [dist/web/browser]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'dist/web/browser';

// Strings that exist only in fixtures.ts: placeholder texts and its example.org links. Never use them in app code.
const markers = ['Заглушка', 'example.org/media/'];

const files = [];
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(m?js|html)$/.test(name)) files.push(p);
  }
};

try {
  walk(dir);
} catch (e) {
  console.error(
    `✖ cannot read the build output ${dir} (run the production build first): ${e.message}`,
  );
  process.exit(1);
}
if (!files.some((f) => f.endsWith('.js'))) {
  console.error(`✖ no JavaScript in ${dir}: nothing was checked (guard fails closed)`);
  process.exit(1);
}

// The minifier writes non-ASCII text in template literals with substitutions as \uXXXX escapes: decode them first.
const decode = (s) =>
  s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

const hits = files.flatMap((f) => {
  const text = decode(readFileSync(f, 'utf8'));
  return markers.filter((m) => text.includes(m)).map((m) => `${f}: "${m}"`);
});

if (hits.length) {
  console.error('✖ UI catalog fixtures found in the production bundle:\n  ' + hits.join('\n  '));
  process.exit(1);
}
console.log(`✔ no UI catalog fixtures in ${files.length} bundle files`);
