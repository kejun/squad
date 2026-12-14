import { z } from 'zod';
import { validCriterionJudgments } from './delivery-acceptance.js';
import type { Artifact, ArtifactDraft, Candidate, Intent } from './types.js';

const edit = z.strictObject({ field: z.string(), before: z.string().min(1).optional(), after: z.string() });

// Match against the original, never against text produced by another edit.
function replacePassages(original: string, edits: z.infer<typeof edit>[]) {
  const changes = [];
  for (const { before, after } of edits) {
    if (before === undefined) return edits.length === 1 ? after : undefined;
    const start = original.indexOf(before);
    if (start < 0 || start !== original.lastIndexOf(before)) return;
    changes.push({ start, end: start + before.length, after });
  }
  let cursor = 0, result = '';
  for (const { start, end, after } of changes.sort((a, b) => a.start - b.start)) {
    if (start < cursor) return;
    result += original.slice(cursor, start) + after;
    cursor = end;
  }
  return result + original.slice(cursor);
}

/** A reviewer can narrow a revision to visible fields, never grant access to another artifact. */
export function publicationEdits(work: Intent) {
  const candidate = work.payload.candidate as Candidate | undefined;
  if (!candidate?.revision || work.payload.publicationRevision !== true || candidate.goalVersion !== work.goalVersion) return;
  const handoff = work.payload.publicationReviewHandoff as { candidateRevision?: string; criteriaResults?: unknown } | undefined;
  if (handoff?.candidateRevision !== candidate.revision || !validCriterionJudgments(handoff.criteriaResults)) return;
  const failed = handoff.criteriaResults.filter(item => item.status !== 'passed');
  if (!failed.length || failed.some(item => !item.affectedFields?.length)) return;
  const fields = [...new Set(failed.flatMap(item => item.affectedFields!))];
  const files = new Map<string, Artifact>();
  for (const field of fields) {
    if (field === 'text' || field === 'summary') continue;
    const file = (work.payload.artifacts as Artifact[] | undefined)?.find(a => a.id === field);
    if (!candidate.artifactIds.includes(field) || typeof file?.content !== 'string' || file.sourceItems?.length) return;
    files.set(field, file);
  }
  const schema = z.strictObject({
    type: z.literal('deliver'), candidateRevision: z.literal(candidate.revision),
    edits: z.array(edit.extend({ field: z.enum(fields) })).min(1), reviewNotes: z.string().regex(/\S/).optional(),
  });
  return {
    fields, schema: z.toJSONSchema(schema),
    apply(raw: unknown) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return;
      const { edits, reviewNotes } = parsed.data;
      let text = candidate.text, summary = candidate.summary;
      const artifacts: ArtifactDraft[] = [];
      for (const field of fields) {
        const original = field === 'text' ? text : field === 'summary' ? summary ?? '' : files.get(field)!.content;
        const changed = replacePassages(original, edits.filter(e => e.field === field));
        if (!changed?.trim() || changed === original) return;
        if (field === 'text') text = changed;
        else if (field === 'summary') summary = changed;
        else artifacts.push({ name: files.get(field)!.name, content: changed, replacesArtifactId: field });
      }
      return { type: 'deliver' as const, text, ...(summary !== undefined ? { summary } : {}),
        artifactIds: candidate.artifactIds.filter(id => !files.has(id)),
        ...(artifacts.length ? { artifacts } : {}), ...(reviewNotes ? { reviewNotes } : {}),
        ...(candidate.backgroundArtifactIds ? { backgroundArtifactIds: candidate.backgroundArtifactIds } : {}) };
    },
  };
}
