import type { AcceptanceCriterion } from '../delivery-acceptance.js';
import type { Candidate, DiscussionRound, Goal, InputAnalysis, Intent } from '../types.js';

/** Freeze only the standards selected in this planning response, in the order of the task's standards. */
export function bindPartitionCriteria(round: DiscussionRound, criteria: AcceptanceCriterion[], field: 'text' | 'id'): void {
  const plan = round.mapReduce!;
  const bindings = plan.partitions.flatMap(({ id, criterionRefs }) => {
    if (!criterionRefs?.length) return [];
    const refs = new Set(criterionRefs.map(ref => ref.trim()));
    return [[id, structuredClone(criteria.filter(criterion => refs.has(criterion[field])))] as const];
  });
  if (bindings.length) plan.partitionCriteria = Object.fromEntries(bindings);
}

export function partitionAcceptanceCriteria(round: DiscussionRound, partitionId: string): AcceptanceCriterion[] {
  const bindings = round.mapReduce?.partitionCriteria;
  return bindings && Object.hasOwn(bindings, partitionId) ? bindings[partitionId]! : [];
}

/** Keep the original request, source material and planning guidance. Only the assigned standards travel with the work. */
export function scopePartitionStandards(work: Intent): void {
  const payload = work.payload;
  payload.acceptanceCriteria ??= [];
  if (payload.goal) {
    const { constraints, criteria, ...goal } = payload.goal as Goal;
    payload.goal = goal;
  }
  if (payload.inputIntents) {
    payload.inputIntents = (payload.inputIntents as InputAnalysis[]).map(input => {
      if (!input.spec) return input;
      const { constraints, expectedOutputs, acceptanceCriteria, decomposition, ...spec } = input.spec;
      return { ...input, spec };
    });
  }
  if (payload.discussion) {
    const { id, request, mapReduce } = payload.discussion as DiscussionRound;
    payload.discussion = { id, request, ...(mapReduce ? { mapReduce: { sharedInputs: mapReduce.sharedInputs } } : {}) };
  }
  if (payload.partition) {
    const { criterionRefs, ...assignment } = payload.partition as Record<string, unknown>;
    payload.partition = assignment;
  }
  if (payload.candidate) {
    const { acceptance, ...candidate } = payload.candidate as Candidate;
    payload.candidate = candidate;
  }
}
