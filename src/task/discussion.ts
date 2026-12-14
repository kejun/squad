import { codePointLength, savedPageCodePoints } from '../saved-page.js';
import { acceptanceCriteria } from '../delivery-acceptance.js';
import { localPhysicalPending } from '../local-operation.js';
import { compactMessage } from '../presentation.js';
import { savedAcquisitions, verifiedResourceAcquisition } from '../resource-acquisition.js';
import { type Decision, type Intent, type TaskContext, type TaskEvent } from '../types.js';
import { capabilities, discussionActive, fence } from './facts.js';
import { hierarchicalContext, settleHierarchicalLayer, summaryTop, validShortArtifact } from './hierarchical-summary.js';
import { mapClaimDeadline, recordMapResult } from './map-queue.js';
import { conversationInput, intent, message, release, saveReports } from './operations.js';
import { reviewsCollaborativePublication } from './publication-review.js';
import { workInCleanup } from './resilience.js';
import { beginResultAggregation, validGroupResult } from './result-aggregation.js';
import { partitionWebRecoveryReceipts } from './tool-recovery.js';

export function discussionIntent(c: TaskContext, e: TaskEvent, kind: Intent['kind'], target: string, payload?: Record<string, unknown>) {
  const hierarchical = !!c.discussion?.mapReduce?.summaryLayer;
  const work = intent(c, e.at, kind, target, payload ?? (hierarchical
    ? hierarchicalContext(c)
    : { goal: c.goal, board: c.board, artifacts: c.artifacts, ...conversationInput(c), roster: c.config.bots, capabilities: capabilities(c) }));
  work.discussionId = c.discussion!.id;
  if (kind === 'discussionSummary' && reviewsCollaborativePublication(c)) work.payload.acceptanceCriteria = acceptanceCriteria(c);
  return work;
}

function discussionSources(c: TaskContext): string {
  const round = c.discussion!;
  return [
    ...round.results.map(result => `${result.target}（${result.status}）：${result.answer}`),
    ...round.skipped.map(item => `${item.target}：未参与（${item.reason}）`),
    round.incomplete ?? '',
  ].filter(Boolean).join('\n\n');
}

function discussionReady(c: TaskContext, e: TaskEvent, text: string) {
  c.discussion!.summary = text; c.discussion!.status = 'ready';
  message(c, e, 'facilitator', `讨论已汇总，等待 ${c.owner} 当前工作结算后继续完善方案。`, 'notice', { recipient: c.owner });
}

export function summarizeDiscussion(c: TaskContext, e: TaskEvent) {
  const round = c.discussion!;
  if (round.mapReduce?.summaryLayer) {
    const outcome = settleHierarchicalLayer(c, e);
    if (outcome === 'handoff') discussionReady(c, e, summaryTop(c)!.content);
    else if (outcome === 'stop') {
      const failure = round.incomplete?.replaceAll('SUMMARY_PAGE_EXCEEDED', '摘要超过一页');
      stopHierarchicalSummary(c, e, failure ? `分层汇总无法继续。${failure}` : '顶层摘要超过一页，汇总已停止');
    }
    return;
  }
  if (round.mapReduce?.resultAggregation) {
    discussionReady(c, e, '各组已结算，保留组成果、原始来源及缺口。');
    return;
  }
  if (round.mapReduce?.queue && beginResultAggregation(c, e)) return;
  if (round.stage) {
    discussionReady(c, e, round.incomplete ?? '阶段分片已结算。');
    return;
  }
  round.status = 'summarizing';
  discussionIntent(c, e, 'discussionSummary', 'facilitator');
}

export function startDiscussion(c: TaskContext, e: Extract<TaskEvent, { type: 'USER_INPUT' }>) {
  if (discussionActive(c)) {
    message(c, e, 'facilitator', '已在组织本轮讨论，结果将汇总交给原负责人。', 'notice');
    return;
  }
  const requested = [...new Set(e.reviewTargets!)];
  const busy = new Set(c.intents.filter(i => i.kind !== 'cancel' && ['pending', 'inflight', 'uncertain'].includes(i.status) && !workInCleanup(c, i)).map(i => i.target));
  const skipped = requested.filter(target => busy.has(target)).map(target => ({ target, reason: '正在工作' }));
  c.discussion = { id: `discussion:${e.id}`, request: e.text, targets: requested.filter(target => !busy.has(target)),
    skipped, results: [], status: 'planning', ...fence(c) };
  const round = c.discussion;
  if (skipped.length) round.incomplete = '部分成员正在工作，本轮未参与讨论。';
  if (!round.targets.length || c.config.limits.ordinary - c.usage.ordinary < 4 || c.usage.assists >= c.config.limits.assists) {
    round.status = 'delivered';
    round.incomplete = !round.targets.length ? '暂无空闲成员参与讨论。' : '讨论额度不足，已保留原负责人续办额度。';
    if (round.targets.length) round.skipped.push(...round.targets.map(target => ({ target, reason: '讨论额度不足' })));
    message(c, e, 'facilitator', discussionSources(c), 'notice');
    return;
  }
  message(c, e, 'facilitator', `已收到讨论邀请，将组织空闲成员：${round.targets.join('、')}；结果汇总后交给 ${c.owner}。${skipped.length ? ` ${skipped.map(item => item.target).join('、')} 正在工作，本轮跳过。` : ''}`, 'notice');
  discussionIntent(c, e, 'facilitator', 'facilitator');
}

export function planDiscussion(c: TaskContext, e: Extract<TaskEvent, { type: 'DISCUSSION_PLAN' }>) {
  const round = c.discussion!;
  const decision = e.decision as Extract<Decision, { action: 'review' }>;
  release(c, e.workId);
  round.question = decision.question; round.expected = decision.expected; round.status = 'collecting';
  let capacity = Math.max(0, Math.min(c.config.limits.ordinary - c.usage.ordinary - 2, c.config.limits.assists - c.usage.assists));
  for (const target of round.targets) {
    const busy = c.intents.some(work => work.kind !== 'cancel' && work.target === target && ['pending', 'inflight', 'uncertain'].includes(work.status) && !workInCleanup(c, work));
    if (busy || capacity <= 0) {
      round.skipped.push({ target, reason: busy ? '正在工作' : '讨论额度不足' });
      round.incomplete = '部分成员未参与讨论，详见未参与原因。';
      continue;
    }
    capacity--; c.usage.assists++;
    const work = discussionIntent(c, e, 'assistance', target);
    work.payload.question = decision.question; work.payload.expected = decision.expected;
    work.payload.instructions = c.config.bots.find(bot => bot.id === target)!.instructions;
  }
  if (!c.intents.some(work => work.discussionId === round.id && work.kind === 'assistance' && work.status === 'pending')) summarizeDiscussion(c, e);
}

export function discussionFailed(c: TaskContext, e: TaskEvent, work: Intent, reason: string) {
  if (work.kind === 'assistance' && c.discussion?.mapReduce?.queue) {
    if (localPhysicalPending(work) || e.type === 'WORK_FAILED' && e.resultUncertain) {
      work.status = 'uncertain'; c.reason = `分片结果待核对：${reason}`; return;
    }
    const deadline = mapClaimDeadline(c, work);
    const readPrerequisiteExhausted = e.type === 'WORK_FAILED' && e.code === 'READ_PREREQUISITE_EXHAUSTED';
    const receipts = deadline === undefined || e.at >= deadline ? [] : readPrerequisiteExhausted
      ? savedAcquisitions(c, work.id).filter(receipt => receipt.epoch === c.epoch && receipt.goalVersion === c.goalVersion
        && receipt.at <= e.at && verifiedResourceAcquisition(receipt))
      : partitionWebRecoveryReceipts(c, e, work);
    release(c, work.id);
    if (receipts.length) {
      const gap = `${readPrerequisiteExhausted ? '读取前提未恢复' : '网页工具重选已用尽'}，其余资料尚未核实。原因：${compactMessage(reason)}`;
      const sources = receipts.slice(-3).map(({ resource, content, id }) => {
        const source = resource.kind === 'url' ? resource.url
          : resource.kind === 'document' ? `${resource.service}/${resource.namespace}/${resource.id}` : resource.path;
        return `来源 ${compactMessage(source)}（回执 ${id}）
> ${compactMessage(content).replace(/\s+/g, ' ')}`;
      });
      const answer = [gap, `已保存 ${receipts.length} 份可核对正文，以下为近期来源摘录。`, ...sources].join('\n\n');
      recordMapResult(c, e, work, { target: work.target, status: 'partial', answer, artifactIds: [], reason: gap });
      message(c, e, work.target, answer, 'answer', { workId: work.id });
      return;
    }
    const status = /deadline|超时/i.test(reason) ? 'timeout' as const : 'failed' as const;
    recordMapResult(c, e, work, { target: work.target, status, answer: '', artifactIds: [], reason },
      e.type === 'WORK_FAILED' && e.transient && work.replay !== 'unsafe');
    message(c, e, work.target, `分片${status === 'timeout' ? '超时' : '失败'}：${reason}`, 'answer');
    return;
  }
  release(c, work.id);
  const round = c.discussion!;
  if (work.kind === 'discussionSummary' && round.mapReduce?.summaryLayer) {
    summarizeDiscussion(c, e);
    return;
  }
  round.incomplete = `讨论未全部完成：${reason}`;
  if (work.kind === 'assistance') {
    const status = /deadline|超时/i.test(reason) ? 'timeout' as const : 'failed' as const;
    round.results.push({ target: work.target, status, answer: '', artifactIds: [], reason });
    message(c, e, work.target, `讨论${status === 'timeout' ? '超时' : '失败'}：${reason}`, 'answer');
    if (!c.intents.some(item => item.discussionId === round.id && item.kind === 'assistance' && ['pending', 'inflight'].includes(item.status))) summarizeDiscussion(c, e);
  } else discussionReady(c, e, discussionSources(c));
}

function stopHierarchicalSummary(c: TaskContext, e: TaskEvent, reason: string) {
  if (c.discussion && c.discussion.status !== 'cancelled') {
    c.discussion.status = 'cancelled';
    c.discussion.incomplete = reason;
  }
  c.reason = reason;
  message(c, e, 'facilitator', reason, 'notice');
}

export function acceptDiscussion(c: TaskContext, e: Extract<TaskEvent, { type: 'DISCUSSION_RESULT' }>) {
  const work = c.intents.find(item => item.id === e.workId)!;
  const background = c.config.reviewCollaborativeDelivery && c.discussion?.mapReduce;
  if (work.payload.resultAggregation === 'group') {
    release(c, work.id);
    const accepted = e.status !== 'failed' && validGroupResult(e.text);
    const artifactIds = accepted ? saveReports(c, e, '', work.target, [{ name: 'group-result.md', content: e.text }]) : [];
    const reason = accepted && e.status === 'success' ? undefined
      : accepted ? '本组仅部分完成' : e.status === 'failed' ? e.summary ?? compactMessage(e.text) : '组成果为空或超出交接预算';
    recordMapResult(c, e, work, { target: work.target, status: accepted ? e.status : 'failed', answer: '', artifactIds,
      ...(reason ? { reason } : {}) });
    if (!background) message(c, e, work.target, reason || '已保存组内归并成果', accepted ? 'answer' : 'notice', { artifactIds });
    return;
  }
  const sourceIds = work.payload.sourceIds as string[] | undefined;
  if (sourceIds && c.discussion?.mapReduce?.summaryLayer && work.kind === 'assistance') {
    release(c, work.id);
    const fits = e.status === 'success' && validShortArtifact(e.text, sourceIds);
    const ids = fits ? saveReports(c, e, e.text, work.target, [{ name: 'summary.md', content: e.text }]) : [];
    const reason = fits ? undefined : codePointLength(e.text) > savedPageCodePoints ? 'SUMMARY_PAGE_EXCEEDED' : e.text || '短产物未保留直接来源与要点';
    const result = { target: work.target, status: fits ? 'success' as const : 'failed' as const, answer: '', artifactIds: ids, ...(reason ? { reason } : {}) };
    if (!background) message(c, e, work.target, fits ? '本批已收成一条短产物' : `分片失败：${reason}`, fits ? 'answer' : 'notice', { artifactIds: ids });
    recordMapResult(c, e, work, result);
    return;
  }
  if (work.kind === 'discussionSummary' && c.discussion?.mapReduce?.summaryLayer) {
    release(c, work.id);
    summarizeDiscussion(c, e);
    return;
  }
  release(c, work.id);
  const failed = e.status === 'failed';
  const text = failed ? '' : e.text;
  const ids = failed ? [] : saveReports(c, e, text, work.target, e.artifacts);
  const reason = failed ? e.text || e.summary || '子 Agent 报告执行失败' : undefined;
  const result = { target: work.target, status: e.status, answer: text, artifactIds: ids, ...(reason ? { reason } : {}) };
  if (e.status !== 'success') c.discussion!.incomplete = '部分讨论工作未完整完成，详见执行状态。';
  if (!background) message(c, e, work.target, failed ? `子 Agent 执行失败：${reason}` : text,
    work.kind === 'discussionSummary' || failed ? 'notice' : 'answer', { artifactIds: ids }, failed ? undefined : e.summary);
  if (work.kind === 'discussionSummary') discussionReady(c, e, text);
  else if (c.discussion!.mapReduce?.queue) {
    recordMapResult(c, e, work, result);
  }
  else {
    c.discussion!.results.push(result);
    if (!c.intents.some(item => item.discussionId === c.discussion!.id && item.kind === 'assistance' && ['pending', 'inflight'].includes(item.status))) summarizeDiscussion(c, e);
  }
}
