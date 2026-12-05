// Contradictions after the owner's review: which records a dispute links, and what its publication state may become.
// The review itself (decisions, match expressions, resolution lines) is source data: data/<source_id>/<file>, gitignored.

import { existsSync, readFileSync } from 'node:fs';

export type DisputeStatus = 'open' | 'resolved' | 'conditional';

export interface ReviewEntry {
  decision: 'publish' | 'drop';
  status: DisputeStatus;
  reason?: string;
  /** ALL must match a fragment of a referenced video (its text and summary line) for the fragment to be linked. */
  fragments?: string[];
  /** The public line of a resolved / conditional dispute, and the records that carry it. */
  resolution?: string;
  /** Replaces the default caption of that line («Уточнено автором:» / «Залежить від умов:»), at most 40 characters. */
  caption?: string;
  resolution_records?: { answers?: string[]; fragments?: string[] };
  /** ALL must match a claim (text, condition, card / table frame) for it to be about this settled dispute. */
  topic_match?: string[];
  /** Replaces the versions text taken from the source material. */
  version_override?: string;
}

/**
 * The owner's review file. `null` = the source config names none. A configured file that is missing or unreadable stops
 * the run: an empty review would silently drop the decisions, link narrowing and resolution lines.
 */
export const loadReview = (path: string | null): Record<string, ReviewEntry> => {
  if (path === null) return {};
  if (!existsSync(path)) {
    throw new Error(`dispute review file is configured (files.disputeReview) but missing: ${path} — restore it from the private backup`);
  }
  const disputes = (JSON.parse(readFileSync(path, 'utf8')) as { disputes?: unknown }).disputes;
  if (typeof disputes !== 'object' || disputes === null || Array.isArray(disputes)) {
    throw new Error(`dispute review file has no "disputes" object: ${path}`);
  }
  return disputes as Record<string, ReviewEntry>;
};

export interface FoundDispute {
  topic: string;
  crop: string;
  versions: { position: string }[];
  answer_nos: string[];
  video_nos: string[];
  video_ids: string[];
  section: string;
}

export interface PreparedDispute extends FoundDispute {
  status: DisputeStatus;
  /** `dropped` stays in the database (hidden, with the reason), so a re-import does not bring it back as new. */
  publication: 'draft' | 'dropped';
  /** The owner chose «publish»; publishing is a separate step (scripts/disputes-publish.ts). */
  approved: boolean;
  review_reason: string | null;
  resolution: string | null;
  caption: string | null;
  topic_match: string[];
  fragment_ids: string[]; // source_doc_id of the linked transcript fragments
  resolution_answer_nos: string[];
  resolution_fragment_ids: string[];
}

export interface FragmentRecord {
  source_doc_id: string;
  doc_type: string;
  media_ref: string | null;
  text_clean: string;
  key_facts: string | null;
  is_hidden: boolean;
}

export interface LinkReport {
  topic: string;
  decision: string;
  answers: number;
  fragmentsBefore: number; // every fragment of every referenced video
  fragmentsAfter: number;
}

/**
 * Applies the review. A video reference links ONLY the fragments matching the entry's expressions; without expressions
 * (or without a review) none, since a whole video is no evidence for one claim. Answer links stay.
 */
export const reviewDisputes = (
  found: readonly FoundDispute[],
  review: Record<string, ReviewEntry>,
  records: readonly FragmentRecord[],
): { disputes: PreparedDispute[]; links: LinkReport[]; problems: string[] } => {
  const problems: string[] = [];
  const links: LinkReport[] = [];
  const topics = new Set(found.map((d) => d.topic));
  for (const topic of Object.keys(review)) if (!topics.has(topic)) problems.push(`review for an unknown topic: "${topic}"`);

  const disputes = found.map((d): PreparedDispute => {
    const entry = review[d.topic];
    const inVideos = records.filter((r) => r.doc_type === 'transcript' && !r.is_hidden && !!r.media_ref && d.video_ids.includes(r.media_ref));
    const patterns = (entry?.fragments ?? []).map((p) => new RegExp(p, 'iu'));
    const matched = patterns.length
      ? inVideos.filter((r) => patterns.every((p) => p.test(`${r.text_clean} ${r.key_facts ?? ''}`)))
      : [];
    const approved = entry?.decision === 'publish';
    const status = entry?.status ?? 'open';
    const settled = approved && status !== 'open';
    const resolutionFragments = settled ? (entry!.resolution_records?.fragments ?? []) : [];
    const resolutionAnswers = settled ? (entry!.resolution_records?.answers ?? []) : [];
    if (!entry) problems.push(`not reviewed: "${d.topic}"`);
    // an empty or blank line is no line
    const resolution = settled ? entry!.resolution?.trim() || null : null;
    const caption = settled ? entry!.caption?.trim() || null : null;
    const topicMatch = settled ? (entry!.topic_match ?? []).filter((p) => p.trim() !== '') : [];
    for (const p of topicMatch) new RegExp(p, 'iu'); // an invalid expression stops the run
    if (settled && !resolution) problems.push(`${status} without a resolution line: "${d.topic}"`);
    if (settled && topicMatch.length === 0) problems.push(`${status} without topic_match: "${d.topic}"`);
    if (settled && resolutionFragments.length + resolutionAnswers.length === 0) problems.push(`resolution without records: "${d.topic}"`);
    if (entry?.caption && (!settled || entry.caption.length > 40)) problems.push(`caption must belong to a settled dispute and fit 40 characters: "${d.topic}"`);
    for (const id of resolutionFragments) {
      if (!records.some((r) => r.source_doc_id === id && !r.is_hidden)) problems.push(`"${d.topic}": resolution fragment ${id} not found`);
    }
    // a record that carries the resolution is linked even if it is outside the referenced videos
    const fragment_ids = [...new Set([...matched.map((r) => r.source_doc_id), ...resolutionFragments])];
    const answer_nos = [...new Set([...d.answer_nos, ...resolutionAnswers])];
    if (approved && answer_nos.length + fragment_ids.length === 0) problems.push(`approved without any linked record: "${d.topic}"`);
    links.push({ topic: d.topic, decision: entry?.decision ?? 'unreviewed', answers: answer_nos.length, fragmentsBefore: inVideos.length, fragmentsAfter: fragment_ids.length });
    return {
      ...d,
      answer_nos,
      versions: entry?.version_override ? [{ position: entry.version_override }] : d.versions,
      status,
      publication: entry?.decision === 'drop' ? 'dropped' : 'draft',
      approved,
      review_reason: entry?.reason || null,
      resolution,
      caption,
      topic_match: topicMatch,
      fragment_ids,
      resolution_answer_nos: resolutionAnswers,
      resolution_fragment_ids: resolutionFragments,
    };
  });
  return { disputes, links, problems };
};
