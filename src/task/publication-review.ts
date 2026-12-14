import type { Artifact, Candidate, Intent, TaskContext } from '../types.js';
import type { CheckMaterials, CriterionJudgment } from '../delivery-acceptance.js';

export const publicationCriterion = '发布正文、摘要和附件保留面向读者的成稿、必要来源和使用限制。仅在用户明确要求时纳入指定的审计证据，其余执行日志、工具回执细节、成员分工与合稿过程留在后台。';

export function reviewsCollaborativePublication(c: TaskContext): boolean {
  if (!c.config.reviewCollaborativeDelivery) return false;
  return !!c.discussion?.mapReduce && c.discussion.goalVersion === c.goalVersion
    || c.assists.some(assist => !assist.reviewId && assist.goalVersion === c.goalVersion);
}

export function submittedPublicationReview(c: TaskContext, authorId?: string) {
  const author = c.intents.find(work => work.id === authorId && work.kind === 'owner' && work.goalVersion === c.goalVersion);
  const review = author?.payload.publicationReviewHandoff as { candidateRevision: string; criteriaResults: CriterionJudgment[] } | undefined;
  if (review && review.candidateRevision === c.candidate?.revision) return review;
}

/** Compare the two host snapshots. A private editorial note alone cannot establish what changed. */
export function summaryChangedFrom(check: Intent | undefined, candidate: Candidate, rawInputs: CheckMaterials['rawInputs'], artifacts: Artifact[]) {
  const prior = check?.payload.candidate as Candidate | undefined;
  if (check?.status !== 'done' || check.payload.publicationReview !== true || !prior?.revision || !prior.acceptance
    || prior.goalVersion !== candidate.goalVersion || prior.revision === candidate.revision
    || prior.summary === candidate.summary || prior.text !== candidate.text) return;
  const priorFiles = check.payload.artifacts as Artifact[] | undefined;
  if (JSON.stringify(prior.artifactIds) !== JSON.stringify(candidate.artifactIds)
    || JSON.stringify(prior.acceptance.criteria) !== JSON.stringify(candidate.acceptance?.criteria)
    || JSON.stringify(check.payload.rawInputs) !== JSON.stringify(rawInputs) || priorFiles?.length !== artifacts.length) return;
  const unchangedFiles = artifacts.every((file, index) => {
    const saved = priorFiles[index]!;
    return saved.id === file.id && saved.revision === file.revision && saved.name === file.name && saved.content === file.content
      && JSON.stringify(saved.sourceItems) === JSON.stringify(file.sourceItems);
  });
  return unchangedFiles ? prior.revision : undefined;
}

export function awaitsPublicationReview(c: TaskContext): boolean {
  if (!reviewsCollaborativePublication(c)) return false;
  const revision = c.candidate?.revision;
  if (revision && c.publishedDelivery?.revision === revision && c.publishedDelivery.goalVersion === c.goalVersion) return false;
  return !revision || !c.intents.some(work => work.kind === 'check' && work.payload.publicationReview === true
    && work.payload.publicationApproved === true && work.goalVersion === c.goalVersion && work.status === 'done'
    && (work.payload.candidate as Candidate | undefined)?.revision === revision
    && work.criteriaResults?.length && work.criteriaResults.every(result => result.status === 'passed'));
}

export function collaborationArtifacts(c: TaskContext): Set<string> {
  const workIds = new Set(c.intents.filter(work => work.goalVersion === c.goalVersion
    && (work.kind === 'assistance' || work.kind === 'discussionSummary')).map(work => work.id));
  const assigned = c.discussion?.goalVersion === c.goalVersion ? c.discussion.results.flatMap(result => result.artifactIds) : [];
  return new Set([...assigned, ...c.artifacts.filter(a => a.workId && workIds.has(a.workId)).map(a => a.id)]);
}

export function unpublishedCollaborationNotice(c: TaskContext, reason?: string): string {
  const issue = c.candidate?.deliveryIssue;
  if (c.candidate?.goalVersion === c.goalVersion && issue?.code === 'PUBLICATION_REPAIR_EXHAUSTED' && reason && reason === issue.detail)
    return '修订稿多次校验失败，已停止自动纠错。协作稿尚未通过发布核检，候选和执行记录已保存在任务详情。';
  return c.candidate?.goalVersion === c.goalVersion
    ? '协作稿尚未通过发布核检，候选和执行记录已保存在任务详情。'
    : '协作尚未形成成稿，执行记录已保存在任务详情。';
}
