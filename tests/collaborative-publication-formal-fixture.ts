import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Intent } from '../src/index.js';
import { deliveryHost, type DeliveryBackend } from './delivery-composition-fixture.js';

export async function createCollaborativePublication(root: string, backend: DeliveryBackend, directory: string) {
  const host = await deliveryHost(root, backend, directory, false, true);
  const { publicationIds } = await import(pathToFileURL(join(root, 'src/task/delivery.ts')).href) as typeof import('../src/task/delivery.js');
  const owner = host.claim('owner');
  assert(host.send({ type: 'HELP', workId: owner.id, fence: owner, caller: 'A', target: 'B', requestId: 'materials',
    question: 'Collect the supporting material', expected: 'Collected facts' }).ok);
  const helper = host.claim('assistance');
  assert(host.send({ type: 'HELP_RESULT', workId: helper.id, fence: helper, attempt: helper.attempt,
    requestId: 'materials', resultId: 'material-result', status: 'success', answer: 'Saved supporting material' }).ok);

  const submitted: string[] = [];
  let review: Intent | undefined;
  let lastCheck: ReturnType<typeof host.bodyFor> | undefined;
  const revisionNumber = (revision: string | undefined) => {
    if (!revision) return 0;
    const index = submitted.indexOf(revision);
    assert(index >= 0, 'CurrentReview: visible or approved revision was never submitted');
    return index + 1;
  };

  const observe = () => {
    const context = host.context();
    const publication = context.publishedDelivery;
    const approved = context.intents.find(work => work.payload.publicationApproved === true);
    const approvedCandidate = approved?.payload.candidate as { revision?: string } | undefined;
    const visible = !!publicationIds(context)?.length;
    assert.equal(visible, !!publication, 'PrivateUntilApproved: a draft became selectable without publication');
    if (publication) {
      const finals = context.messages.filter(item => item.kind === 'final');
      assert.equal(context.outcome, 'complete', 'CurrentReview: approved publication must be complete');
      assert.equal(finals.length, 1, 'CurrentReview: publication must append exactly one final');
      assert.deepEqual(finals[0]!.artifactIds, publication.artifactIds);
    }
    const revisionPending = context.intents.some(work => work.kind === 'owner' && work.status === 'pending'
      && work.payload.publicationRevision === true);
    const phase = context.outcome ? 3 : revisionPending ? 2 : submitted.length ? 1 : 0;
    const checked = context.intents.find(work => work.id === review?.id);
    const closeout = checked?.readProgress?.finalization?.reason === 'toolRequestRejected';
    const findings = checked?.criteriaResults?.filter(item => item.status !== 'passed');
    const gapOnly = closeout && !!findings?.length && findings.every(item => item.status === 'unverified');
    if (gapOnly) {
      assert(phase === 3 && !visible && !approved && !revisionPending, 'RetainUnverifiedDraft: a tool evidence gap must keep the unapproved draft without a revision');
      assert.equal(context.candidate?.revision, submitted.at(-1), 'RetainUnverifiedDraft: the candidate revision must survive');
    }
    return { phase, closeout, gapOnly, candidate: submitted.length, approval: revisionNumber(approvedCandidate?.revision),
      published: revisionNumber(publication?.revision), visible, staleAccepted: false };
  };

  const apply = (action: string) => {
    switch (action) {
      case 'Submit': {
        review = host.deliver();
        assert(review.payload.publicationReview === true, 'ReachablePrefix: expected the collaborative reviewer');
        assert(host.consume(review).ok);
        const revision = host.context().candidate?.revision;
        assert(revision && !submitted.includes(revision), 'CurrentReview: a submitted revision must be unique');
        submitted.push(revision);
        break;
      }
      case 'RejectTool': {
        assert(review);
        assert(host.engine.beginReadFinalization(host.room, host.task, review, 'toolRequestRejected').ok);
        assert(host.send({ type: 'CONSUME', intentId: review.id, fence: review, attempt: review.attempt, readFinalization: true }).ok);
        break;
      }
      case 'Pass': case 'Fail': case 'Unverified': {
        assert(review);
        const body = host.bodyFor(review);
        const criteriaResults = action === 'Pass' ? body.criteriaResults : body.criteriaResults.map(criterion =>
          criterion.criterionId.endsWith(':publication')
            ? { ...criterion, status: action === 'Fail' ? 'failed' : 'unverified',
              reason: action === 'Fail' ? 'Remove the internal handoff notes.' : 'The requested evidence was unavailable.' } : criterion);
        lastCheck = { ...body, criteriaResults };
        assert(host.send(lastCheck).ok);
        break;
      }
      case 'Stale': {
        assert(review);
        const result = host.send({ ...host.bodyFor(review), resultId: 'stale-result', candidateRevision: 'superseded' });
        assert(!result.ok, 'CurrentReview: a receipt for a superseded revision was accepted');
        break;
      }
      case 'LoseReview':
        assert(review && host.send({ type: 'WORK_FAILED', intentId: review.id, fence: review, transient: false, reason: 'Review unavailable' }).ok);
        break;
      case 'Stop': assert(host.send({ type: 'STOP' }).ok); break;
      case 'Duplicate':
        if (lastCheck) host.send(lastCheck);
        else host.send({ type: 'STOP' });
        break;
      default: throw new Error(`Unknown collaborative publication action: ${action}`);
    }
    return observe();
  };

  return { observe, apply, close: host.close };
}
