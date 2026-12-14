import { judgmentsDiagnostic } from '../delivery-acceptance.js';
import { isPublicationRevision, publicationRepairExhausted } from '../task/publication-repair.js';
import { reviewsCollaborativePublication } from '../task/publication-review.js';
import type { Candidate, Outcome, Phase, TaskContext } from '../types.js';
import type { WebPartition, WebPublicationReview, WebTask } from './contracts.js';

function partitions(c: TaskContext): WebPartition[] | undefined {
  const round = c.discussion;
  const plan = round?.mapReduce;
  if (!round || !plan?.queue?.length || round.goalVersion !== c.goalVersion || round.stage
    || plan.summaryLayer || plan.resultAggregation) return;
  const definitions = new Map(plan.partitions.map(part => [part.id, part.objective]));
  const retired = round.status === 'cancelled' || c.outcome !== null || round.epoch !== c.epoch;
  return plan.queue.map(part => ({
    id: part.partitionId,
    objective: definitions.get(part.partitionId) ?? part.partitionId,
    status: retired && (part.status === 'running' || part.status === 'queued') ? 'cancelled' : part.status,
    ...(part.target ? { target: part.target } : {}),
    ...(part.workId ? { workId: part.workId } : {}),
    ...(part.reusedSource ? { reused: true } : {}),
  }));
}

function publicationReview(c: TaskContext, phase: Phase): WebPublicationReview | undefined {
  const candidate = c.candidate;
  if (!candidate?.revision || candidate.goalVersion !== c.goalVersion || !reviewsCollaborativePublication(c)) return;
  const revision = candidate.revision;
  const works = c.intents.filter(work => work.goalVersion === c.goalVersion).reverse();
  const handoff = (work: typeof works[number]) =>
    (work.payload.publicationReviewHandoff as { candidateRevision?: string } | undefined)?.candidateRevision;
  const reviser = works.find(work => work.epoch === c.epoch && handoff(work) === revision && isPublicationRevision(work));
  const author = works.find(work => work.id === candidate.workId && isPublicationRevision(work));
  const repair = (reviser ?? author)?.outputRepair?.publication;
  const checkFor = (id: string) => works.find(work => work.kind === 'check' && work.payload.publicationReview === true
    && work.status === 'done' && work.criteriaResults?.length && (work.payload.candidate as Candidate | undefined)?.revision === id);
  // Never attach a finding from an unrelated check just because it was the last to finish.
  const prior = author && handoff(author);
  const check = checkFor(revision) ?? (prior ? checkFor(prior) : undefined);
  const reviewed = check?.payload.candidate as Candidate | undefined;
  const criteria = reviewed?.acceptance?.criteria;
  const results = check?.criteriaResults;
  const valid = reviewed?.revision && reviewed.goalVersion === c.goalVersion && criteria?.length
    && results?.length === criteria.length && !judgmentsDiagnostic(criteria, results, []);
  const approved = valid && reviewed.revision === revision && check?.payload.publicationApproved === true
    && results.every(item => item.status === 'passed') && c.outcome === 'complete'
    && c.publishedDelivery?.goalVersion === c.goalVersion && c.publishedDelivery.revision === revision;
  const status = approved ? 'approved' : c.outcome !== null
    ? candidate.deliveryIssue?.code === 'PUBLICATION_REPAIR_EXHAUSTED' && publicationRepairExhausted(repair) ? 'stopped' : 'incomplete'
    : phase === 'checking' ? 'checking' : reviser ? 'revising' : 'incomplete';
  const files = new Map(c.artifacts.filter(file => reviewed?.artifactIds.includes(file.id)).map(file => [file.id, file.name]));
  return {
    candidateRevision: revision, status,
    ...(valid ? { reviewedRevision: reviewed.revision, total: criteria.length, passed: results.filter(item => item.status === 'passed').length } : {}),
    findings: valid ? results.flatMap(item => item.status === 'passed' ? [] : [{
      criterionId: item.criterionId, reason: item.reason,
      fields: (item.affectedFields ?? []).flatMap(field => field === 'text' || field === 'summary' ? [field] : files.get(field) ?? []),
    }]) : [],
    consecutiveFailures: repair?.consecutiveFailures ?? 0,
    totalFailures: repair?.totalFailures ?? 0,
    invalidFields: repair?.invalidFields ?? [],
  };
}

function finalOutcomes(c: TaskContext): Record<string, Outcome> | undefined {
  const finals = c.messages.filter(message => message.kind === 'final');
  if (!finals.length) return;
  const outcomes: Record<string, Outcome> = {};
  const frozen = [...(c.resilience?.frozenHistory ?? []), ...(c.resilience?.frozen ? [c.resilience.frozen] : [])];
  for (const message of finals) {
    // Unpublished drafts send only a notice. Bind it only if that timestamp is unambiguous.
    if (message.author !== 'facilitator') continue;
    if (!message.artifactIds?.length && finals.some(other => other.id !== message.id && other.at === message.at
      && other.author === 'facilitator' && !other.artifactIds?.length)) continue;
    const matches = frozen.filter(item => item.at === message.at
      && (!message.artifactIds?.length || message.artifactIds.includes(item.reportArtifactId)));
    if (matches.length === 1) outcomes[message.id] = matches[0]!.outcome;
  }
  const last = finals.at(-1)!;
  const published = c.publishedDelivery;
  if (published && published.at === last.at && last.author === c.owner && published.goalVersion === c.goalVersion
    && (c.outcome === 'complete' || c.outcome === 'partial') && !c.resilience?.frozen
    && published.artifactIds.length === (last.artifactIds?.length ?? 0)
    && published.artifactIds.every(id => last.artifactIds?.includes(id))) outcomes[last.id] = c.outcome;
  return Object.keys(outcomes).length ? outcomes : undefined;
}

export function taskPresentation(c: TaskContext, phase: Phase): Pick<WebTask, 'partitions' | 'publicationReview' | 'finalOutcomes'> {
  const plan = partitions(c);
  const review = publicationReview(c, phase);
  const outcomes = finalOutcomes(c);
  return {
    ...(plan ? { partitions: plan } : {}),
    ...(review ? { publicationReview: review } : {}),
    ...(outcomes ? { finalOutcomes: outcomes } : {}),
  };
}
