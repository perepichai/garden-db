// Owner-approved corrections of single input cells. The file is PRIVATE (data/<source_id>/, never committed): it holds the
// new text and a hash of the old one. A correction applies only to exactly the text the owner saw; anything else fails.
import { existsSync, readFileSync } from 'node:fs';
import { sha256, type Row } from './common.ts';

export interface Correction {
  type: string; // record type of the adapter: answer | transcript
  no: string;
  field: string; // English field name of the source config
  old_sha256: string; // of the cell as read (trimmed, leading apostrophe stripped)
  new: string;
  why?: string;
}

/**
 * Reads and validates the file. A missing or malformed file stops the run: corrected text must never silently revert.
 * `allowed` = record type -> content fields. Fields that identify a record (numbers, links, times) are never correctable:
 * changing them would re-key records.
 */
export function loadCorrections(path: string, allowed: Readonly<Record<string, readonly string[]>>): Correction[] {
  if (!existsSync(path)) throw new Error(`corrections file is configured but missing: ${path}`);
  const list = (JSON.parse(readFileSync(path, 'utf8')) as { corrections?: Correction[] }).corrections;
  if (!Array.isArray(list)) throw new Error(`corrections file has no "corrections" array: ${path}`);
  const seen = new Set<string>();
  for (const [i, c] of list.entries()) {
    const at = `corrections entry ${i + 1} (${c.type} №${c.no} ${c.field})`;
    if (!Object.hasOwn(allowed, c.type) || !c.no || !c.field) throw new Error(`${at}: unknown type or missing no / field`);
    if (!allowed[c.type].includes(c.field)) throw new Error(`${at}: not a correctable content field`);
    if (!/^[0-9a-f]{64}$/.test(c.old_sha256 ?? '') || typeof c.new !== 'string' || !c.new.trim()) throw new Error(`${at}: needs old_sha256 and a non-blank new text`);
    const key = `${c.type}|${c.no}|${c.field}`;
    if (seen.has(key)) throw new Error(`${at}: duplicate`);
    seen.add(key);
  }
  return list;
}

export interface Applied extends Correction { old: string }

/** Applies all corrections of one record type to its rows, in place. Returns them with the replaced text. */
export function applyCorrections(corrections: readonly Correction[], type: string, rows: Row[]): Applied[] {
  const mine = corrections.filter((c) => c.type === type);
  return mine.map((c) => {
    const at = `correction ${c.type} №${c.no} ${c.field}`;
    const found = rows.filter((r) => r.no === c.no);
    if (found.length !== 1) throw new Error(`${at}: ${found.length ? 'several records have this number' : 'record not found'}`);
    const old = found[0][c.field];
    if (old === undefined) throw new Error(`${at}: no such field`);
    if (sha256(old) !== c.old_sha256) throw new Error(`${at}: the old text changed since it was approved; review it again`);
    found[0][c.field] = c.new;
    return { ...c, old };
  });
}
