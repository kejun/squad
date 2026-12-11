import type { WorkOutput } from './runner.js';
import { renderSourceItems } from './source-items.js';
import type { Artifact, Candidate, Goal, InputAnalysis, Intent } from './types.js';

type Delivery = Extract<WorkOutput, { type: 'deliver' }>;

export function publicationUserInputs(work: Intent): string[] {
  const analyses = (work.payload.inputIntents ?? []) as InputAnalysis[];
  const original = analyses.filter(input => input.goalVersion === work.goalVersion && input.status === 'resolved')
    .map(input => input.rawText);
  const goal = work.payload.goal as Goal | undefined;
  if (!original.length && goal?.text) original.push(goal.text);
  const handoff = work.payload.publicationReviewHandoff as { userInputs?: { text: string }[]; userRequest?: string | { text: string } } | undefined;
  const legacy = typeof handoff?.userRequest === 'string' ? handoff.userRequest : handoff?.userRequest?.text;
  const revisions = handoff?.userInputs?.map(input => input.text) ?? (legacy ? [legacy] : []);
  return [...new Set([...original, ...revisions])];
}

// A fast path for recognizable replies to the checker. The independent review decides relevance and requested placement.
const reviewReply = /已(?:按(?:照)?|根据)(?:发布)?核检意见|已(?:删除|删去|去掉)[^\n。；]{0,24}合稿过程|内部执行记录已从(?:正文|摘要|正文和摘要)中删除/;
const changeRecord = /(?:修订|变更|修改|更新)(?:记录|说明|清单|对照)|(?:列出|说明|列明|列举).{0,12}(?:改动|修改|变更)|改了什么|change\s*(?:log|notes?|list)|what (?:has )?changed/i;

export function needsPublicationRewrite(field: 'text' | 'summary', value: string, userInputs: string[]): boolean {
  const location = field === 'summary' ? /摘要|概要|summary/i : /正文|主文|\b(?:body|main text)\b/i;
  // Leave instructions about change records in this field to the independent reviewer, who also sees later scope changes.
  return reviewReply.test(value) && !userInputs.some(input => input.includes(value)
    || input.split(/[。！？；;.!?\n]/u).some(sentence => location.test(sentence) && changeRecord.test(sentence)));
}

export function publicationSummaryContext(work: Intent, draft: Delivery, userInputs: string[]) {
  const candidate = work.payload.candidate as Candidate | undefined;
  const supplied = (work.payload.artifacts ?? []) as (Pick<Artifact, 'id' | 'name'> & { content?: string })[];
  const artifacts: { name: string; content: string }[] = [];
  for (const id of draft.artifactIds) {
    const file = supplied.find(item => item.id === id);
    // Aggregation may supply only an index, and the host can reclassify member files as background.
    if (!candidate?.artifactIds.includes(id) || typeof file?.content !== 'string') return;
    artifacts.push({ name: file.name, content: file.content });
  }
  for (const file of draft.artifacts ?? []) {
    artifacts.push({ name: file.name, content: renderSourceItems(file.content, file.sourceItems) });
  }
  return { userInputs, draft: { text: draft.text, artifacts } };
}
