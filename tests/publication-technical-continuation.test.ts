import { describe, expect, it } from 'vitest';
import { publicationIds } from '../src/task/delivery.js';
import type { Candidate } from '../src/types.js';
import { fixtureCheck } from './delivery-protocol-fixture.js';
import { createPublicationContinuationHost } from './publication-technical-continuation-fixture.js';

describe('协作发布核检的人工继续', () => {
  it('相同的继续请求只启动一次复核，收尾仍未核实则保持已保存的稿件', async () => {
    let release!: () => void;
    const currentReviewer = new Promise<void>(resolve => { release = resolve; });
    const h = await createPublicationContinuationHost(6, ['toolFailure', 'unverified', 'passed'],
      async review => { if (review === 'passed') await currentReviewer; });
    try {
      const draft = h.before.candidate!;
      const previousCheck = h.before.intents.at(-1)!;
      const replies = await Promise.all([h.continueTask(), h.continueTask()]);
      expect(replies.map(reply => reply.status)).toEqual([200, 200]);
      expect(replies.filter(reply => reply.data.duplicate)).toHaveLength(1);
      await expect.poll(() => h.calls.filter(work => work.kind === 'check').length).toBe(2);
      const partial = await h.waitForOutcome('partial');
      const retry = partial.intents.at(-1)!;
      expect(retry.kind).toBe('check');
      expect(retry.id).not.toBe(previousCheck.id);
      expect(retry.readProgress?.finalization?.reason).toBe('toolRequestRejected');
      expect(retry.criteriaResults?.some(result => result.status === 'unverified')).toBe(true);
      expect(partial.intents.find(work => work.id === previousCheck.id)).toEqual(previousCheck);
      expect(partial.candidate).toMatchObject({ revision: draft.revision, text: draft.text, artifactIds: draft.artifactIds });
      expect(partial.artifacts.filter(file => draft.artifactIds.includes(file.id)))
        .toEqual(h.before.artifacts.filter(file => draft.artifactIds.includes(file.id)));
      expect(publicationIds(partial)).toEqual([]);
      expect(h.service.engine.pending(h.room, h.task)).toEqual([]);
      expect(partial.config.limits).toEqual(h.before.config.limits);
      expect(partial.usage.ordinary).toBe(h.before.usage.ordinary);
      expect(partial.usage.checks - h.before.usage.checks).toBe(2); // One review request and one evidence-only closeout.

      expect((await h.continueTask('try-again')).status).toBe(200);
      await expect.poll(() => h.calls.filter(work => work.kind === 'check').length).toBe(3);
      expect(h.view().phase).toBe('checking');
      const stale = h.service.engine.send(h.room, h.task, { type: 'CHECK_RESULT', id: 'late', at: Date.now(),
        resultId: 'late', workId: previousCheck.id, fence: previousCheck, attempt: previousCheck.attempt,
        candidateRevision: draft.revision!, criteriaResults: fixtureCheck(draft).criteriaResults });
      expect(stale.ok).toBe(false);
      expect(h.view().phase).toBe('checking');
      expect(publicationIds(h.state())).toEqual([]);
      release();
      const complete = await h.waitForOutcome('complete');
      expect(h.calls.map(work => work.kind)).toEqual(['owner', 'assistance', 'owner', 'check', 'check', 'check']);
      expect(complete.publishedDelivery?.revision).toBe(draft.revision);
      expect(publicationIds(complete)).toEqual(draft.artifactIds);
    } finally { release(); await h.close(); }
  });

  it.each(['failed', 'revoked'] as const)('不能用继续按钮绕过已确认的稿件缺陷或证据撤销 (%s)', async reason => {
    const h = await createPublicationContinuationHost(6, reason === 'failed' ? ['failed', 'failed'] : ['revoked']);
    try {
      const priorChecks = h.calls.filter(work => work.kind === 'check');
      expect(h.before.candidate?.deliveryIssue?.code).toBe(reason === 'failed' ? 'PUBLICATION_REVIEW_NOT_PASSED' : 'CHECK_EVIDENCE_REVOKED');
      const reply = await h.continueTask();
      expect(reply.status).toBe(200);
      await expect.poll(() => h.calls.at(-1)?.kind).toBe('owner');
      const current = h.state();
      expect(current.usage.checks).toBe(h.before.usage.checks);
      expect(h.calls.filter(work => work.kind === 'check')).toEqual(priorChecks);
      expect(current.publishedDelivery).toBeFalsy();
      if (reason === 'failed') {
        const revision = h.calls.at(-1)!;
        expect((revision.payload.candidate as Candidate).revision).toBe(h.before.candidate?.revision);
        expect(JSON.stringify(revision.payload)).toContain('成稿缺少已查得的日期');
      }
    } finally { await h.close(); }
  });

  it('拒绝其他来源的继续请求，且不会挤占同一房间的另一活动任务', async () => {
    const h = await createPublicationContinuationHost(3);
    try {
      const payload = { id: 'rejected-origin', intent: 'continue', replyToTaskId: h.task, text: '继续执行当前任务' };
      expect((await h.submit(payload, 'https://different-site.example')).status).toBe(403);
      expect(h.service.engine.submit(h.room, { id: 'next', intent: 'new', text: '另一个任务' }).ok).toBe(true);
      const reply = await h.continueTask();
      expect([reply.status, reply.data.code]).toEqual([409, 'ROOM_BUSY']);
      const current = h.state();
      expect(current.intents).toEqual(h.before.intents);
      expect(current.candidate).toEqual(h.before.candidate);
      expect(current.usage).toEqual(h.before.usage);
      expect(current.outcome).toBe('partial');
    } finally { await h.close(); }
  });
});
