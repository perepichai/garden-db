#!/usr/bin/env node
// Guard for a PUBLIC repo: blocks raw data, secrets, caches, exports and big files.
// Zero dependencies. Used by the pre-commit hook (staged files) and by the GitHub Action (all tracked files).
//   node scripts/check-forbidden.mjs          -> files staged for commit
//   node scripts/check-forbidden.mjs --all    -> every tracked file (index content)
// Fails CLOSED: any error while listing or reading a file blocks the commit.
import { execFileSync } from 'node:child_process';

const gitBuf = (...a) => execFileSync('git', a, { maxBuffer: 512 * 1024 * 1024 });
const all = process.argv.includes('--all');
const problems = [];

let files;
try {
  // -z: NUL-separated, so unusual file names (spaces, quotes, non-ASCII) can never slip past a text parser
  const raw = all ? gitBuf('ls-files', '-z') : gitBuf('diff', '--cached', '-z', '--name-only', '--diff-filter=ACMR');
  files = raw.toString('utf8').split('\0').filter(Boolean);
} catch (e) {
  console.error('✖ cannot list files (guard fails closed): ' + e.message);
  process.exit(1);
}

const MAX_BYTES = 1024 * 1024; // bigger files are likely full texts / dumps

// matched case-insensitively on the normalized path
const forbiddenPath = [
  [/(^|\/)data\//i, 'raw data folder (data/)'],
  [/(^|\/)\.env(\..*)?$/i, '.env file'],
  [/\.(pem|key|p12|pfx|jks|keystore)$/i, 'key/certificate file'],
  [/(^|\/)(\.cache|cache|embeddings-cache|checkpoints|backups?)\//i, 'cache/checkpoint/backup folder'],
  [/embeddings?[-_.]?cache|\.embeddings\.json$/i, 'embeddings cache'],
  [/(^|\/)supabase\/(\.temp|\.branches)\//i, 'supabase local state'],
  [/(^|\/)(\.agents|\.claude\/skills)\//i, 'installed agent skills'],
  [/\.(csv|tsv|jsonl|ndjson|xlsx?|ods|parquet|sqlite3?|db|dump|bak|sql\.gz|zip|7z|rar|tar|tgz|gz)$/i, 'data export / dump / archive'],
  [/(^|\/)handbook\.md$/i, 'handbook (third-party full text)'],
  [/(^|\/)pii-(rules|oracle)/i, 'local PII rules / oracle'],
  [/(^|\/)(names-review|pii-review|pii-frequent|pii-leftovers|speaker-values|synonym-review)/i, 'local review list with names'],
  [/(^|\/)node_modules\//i, 'node_modules'],
];
// the ONLY exceptions (exact paths or patterns); keep this list tiny
const allowedPath = [/(^|\/)\.env\.example$/i];

const secretPatterns = [
  [/AIza[0-9A-Za-z_\-]{35}/, 'Google API key'],
  [/gsk_[0-9A-Za-z]{20,}/, 'Groq API key'],
  [/sb_secret_[0-9A-Za-z_\-]{10,}/, 'Supabase secret key'],
  [/\bsbp_[0-9a-f]{30,}/i, 'Supabase personal access token'],
  [/\bgh[pousr]_[0-9A-Za-z]{30,}/, 'GitHub token'],
  [/github_pat_[0-9A-Za-z_]{40,}/, 'GitHub fine-grained token'],
  [/sk-ant-[0-9A-Za-z_\-]{20,}/, 'Anthropic API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  // any bare JWT (anon and service_role keys are JWTs; the anon key belongs in GitHub secrets, not in files)
  [/\beyJ[0-9A-Za-z_\-]{15,}\.eyJ[0-9A-Za-z_\-]{15,}\.[0-9A-Za-z_\-]{10,}/, 'JWT (Supabase key?)'],
  // connection strings with credentials
  [/\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp):\/\/[^\s:@\/'"]+:[^\s@\/'"]{3,}@/i, 'connection string with password'],
  [/(SERVICE_ROLE_KEY|HMAC_SECRET|GEMINI_API_KEY|GROQ_API_KEY|DB_PASSWORD|DATABASE_URL)\s*[=:]\s*['"]?[^\s$<"'{(][^\s]{8,}/i, 'secret assigned in text'],
  [/Authorization:\s*Bearer\s+[A-Za-z0-9._\-]{30,}/i, 'bearer token'],
];

const isBinaryName = (f) => /\.(png|jpe?g|gif|webp|ico|woff2?|pdf)$/i.test(f);

for (const f of files) {
  const norm = f.replace(/\\/g, '/');
  if (!allowedPath.some((r) => r.test(norm))) {
    for (const [re, why] of forbiddenPath) if (re.test(norm)) problems.push(`${f}  ->  ${why}`);
  }
  let buf;
  try {
    buf = gitBuf('show', `:${f}`); // the staged / indexed content, never the working copy
  } catch (e) {
    problems.push(`${f}  ->  cannot be read (guard fails closed)`);
    continue;
  }
  if (buf.length > MAX_BYTES) problems.push(`${f}  ->  larger than 1 MB`);
  if (isBinaryName(f)) continue;
  const text = buf.toString('utf8');
  text.split('\n').forEach((line, i) => {
    for (const [re, why] of secretPatterns) if (re.test(line)) problems.push(`${f}:${i + 1}  ->  possible ${why}`);
  });
}

if (problems.length) {
  console.error('\n✖ Blocked (public repo protection):\n');
  [...new Set(problems)].forEach((p) => console.error('  ' + p));
  console.error('\nRemove/unstage these (git restore --staged <file>) or add to .gitignore. Never bypass with --no-verify.\n');
  process.exit(1);
}
console.log(`✔ guard: ${files.length} file(s) checked, no forbidden files or secrets found`);
