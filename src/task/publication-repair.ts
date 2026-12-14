import { validCriterionJudgments } from '../delivery-acceptance.js';
import type { Candidate, Intent, PublicationRepair, TaskEvent } from '../types.js';

export const publicationRepairLimits = { consecutive: 3, total: 5 } as const;

export function publicationRepairExhausted(repair: Pick<PublicationRepair, 'consecutiveFailures' | 'totalFailures'> | undefined) {
  return !!repair && (repair.consecutiveFailures >= publicationRepairLimits.consecutive || repair.totalFailures >= publicationRepairLimits.total);
}

export function isPublicationRevision(work: Intent) {
  if (work.kind !== 'owner') return false;
  if (work.payload.publicationRevision === true) return true;
  const handoff = work.payload.publicationReviewHandoff as { candidateRevision?: string; criteriaResults?: unknown } | undefined;
  return typeof handoff?.candidateRevision === 'string' && handoff.candidateRevision === (work.payload.candidate as Candidate | undefined)?.revision
    && validCriterionJudgments(handoff.criteriaResults) && handoff.criteriaResults.some(item => item.status !== 'passed');
}

// Persist only known protocol fields. Tool diagnostics have a separate retry policy.
const repairFields = new Set(['response', 'type', 'additionalProperties', 'target', 'question', 'expected', 'refs', 'reason',
  'text', 'summary', 'artifacts', 'reviewNotes', 'artifactIds', 'backgroundArtifactIds', 'edits', 'status']);

export function nextPublicationRepair(work: Intent, event: Extract<TaskEvent, { type: 'REGENERATE_MODEL_OUTPUT' }>): PublicationRepair | undefined {
  if (!isPublicationRevision(work)) return;
  const prior = work.outputRepair?.publication;
  if (event.issue === 'invalid_tool_request') return prior;
  const { issue, diagnostic } = event;
  const rule = diagnostic?.rule === 'publication_review_reply' ? diagnostic.rule : issue;
  const fields = Array.isArray(diagnostic?.invalidFields) ? diagnostic.invalidFields : [];
  const invalidFields = [...new Set(fields.filter(field => repairFields.has(field)))].sort();
  const same = prior?.issue === issue && prior.rule === rule && prior.invalidFields.join() === invalidFields.join();
  return { issue, rule, invalidFields, consecutiveFailures: same ? prior.consecutiveFailures + 1 : 1,
    totalFailures: (prior?.totalFailures ?? 0) + 1 };
}
