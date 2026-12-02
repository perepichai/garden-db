#!/usr/bin/env node
// Pre-commit guard for a PUBLIC repo: blocks raw data, secrets, caches and big files.
// Zero dependencies. Run manually: node scripts/check-forbidden.mjs [--all]
import { execFileSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const all = process.argv.includes('--all');
const files = (all ? git('ls-files') : git('diff', '--cached', '--name-only', '--diff-filter=ACMR'))
  .split('\n').map((s) => s.trim()).filter(Boolean);

const MAX_BYTES = 1024 * 1024; // 1 MB: bigger files are likely full texts / dumps

const forbiddenPath = [
  [/(^|\/)data\//, 'raw data folder (data/)'],
  [/(^|\/)\.env(\..*)?$/, '.env file'],
  [/\.(pem|key|p12|pfx)$/i, 'key/certificate file'],
  [/(^|\/)(\.cache|cache|embeddings-cache|checkpoints)\//, 'cache/checkpoint folder'],
  [/\.embeddings\.json$/i, 'embeddings cache'],
  [/(^|\/)supabase\/(\.temp|\.branches)\//, 'supabase local state'],
  [/(^|\/)(\.agents|\.claude\/skills)\//, 'installed agent skills'],
  [/(^|\/)(question_author|transcripts|answers)\.csv$/i, 'source CSV export'],
  [/(^|\/)node_modules\//, 'node_modules'],
];
const allowedPath = [/(^|\/)\.env\.example$/];

const secretPatterns = [
  [/AIza[0-9A-Za-z_\-]{35}/, 'Google API key'],
  [/gsk_[0-9A-Za-z]{20,}/, 'Groq API key'],
  [/sb_secret_[0-9A-Za-z_\-]{10,}/, 'Supabase secret key'],
  [/\bgh[pousr]_[0-9A-Za-z]{30,}/, 'GitHub token'],
  [/sk-ant-[0-9A-Za-z_\-]{20,}/, 'Anthropic API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/service_role['"]?\s*[:=]\s*['"]?eyJ[0-9A-Za-z_\-]{20,}/, 'service_role JWT'],
  [/(SERVICE_ROLE_KEY|HMAC_SECRET|GEMINI_API_KEY|GROQ_API_KEY)\s*=\s*[^\s$<"'][^\s]{8,}/, 'secret assigned in text'],
];

const problems = [];
for (const f of files) {
  if (!allowedPath.some((r) => r.test(f))) {
    for (const [re, why] of forbiddenPath) if (re.test(f)) problems.push(`${f}  ->  ${why}`);
  }
  let buf;
  try { buf = all ? git('show', `HEAD:${f}`) : git('show', `:${f}`); } catch { continue; }
  if (Buffer.byteLength(buf) > MAX_BYTES) problems.push(`${f}  ->  larger than 1 MB`);
  if (/\.(png|jpe?g|gif|webp|ico|woff2?|pdf)$/i.test(f)) continue;
  buf.split('\n').forEach((line, i) => {
    for (const [re, why] of secretPatterns) if (re.test(line)) problems.push(`${f}:${i + 1}  ->  possible ${why}`);
  });
}

if (problems.length) {
  console.error('\n✖ Commit blocked (public repo protection):\n');
  [...new Set(problems)].forEach((p) => console.error('  ' + p));
  console.error('\nRemove/unstage these (git restore --staged <file>) or add to .gitignore.\n');
  process.exit(1);
}
console.log('✔ pre-commit: no forbidden files or secrets found');
