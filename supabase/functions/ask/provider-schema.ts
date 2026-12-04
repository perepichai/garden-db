// The JSON Schema sent to the model, derived from the zod schema (the source of truth: the reply is validated with zod
// after parsing). Pure.
//
// What both providers' CURRENT docs support (checked 2026-12-04):
//   Groq strict mode: every property in `required`, `additionalProperties: false` on every object, `anyOf` unions and
//     `null` types; oneOf / const / pattern / length keywords are not documented;
//   Gemini: type, properties, required, additionalProperties, enum, items, minItems, maxItems, anyOf ($ref/$defs);
//     const / pattern are not listed, string length keywords are ignored.
// So: oneOf -> anyOf, const -> one-value enum, optional -> required and nullable, everything else dropped.
import { modelOutputJsonSchema } from '../_shared/ui-catalog/schemas.ts';

type Schema = Record<string, unknown>;

const KEPT = ['type', 'description', 'enum'] as const;

const convert = (s: Schema): Schema => {
  const union = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (union) return { anyOf: union.map(convert) };
  const out: Schema = {};
  for (const k of KEPT) if (s[k] !== undefined) out[k] = s[k];
  if (s.const !== undefined) {
    out.enum = [s.const];
    out.type ??= typeof s.const;
  }
  if (s.type === 'array') out.items = convert(s.items as Schema);
  if (s.type === 'object') {
    const required = new Set((s.required as string[] | undefined) ?? []);
    const props = Object.entries((s.properties ?? {}) as Record<string, Schema>);
    out.properties = Object.fromEntries(
      props.map(([k, v]) => [k, required.has(k) ? convert(v) : { anyOf: [convert(v), { type: 'null' }] }]),
    );
    out.required = props.map(([k]) => k);
    out.additionalProperties = false;
  }
  return out;
};

export const providerSchema = (): Schema => convert(modelOutputJsonSchema());

/** `null` stands for «absent» in the provider schema: remove it before zod validation. */
export const dropNulls = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.filter((x) => x !== null).map(dropNulls);
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)]));
};
