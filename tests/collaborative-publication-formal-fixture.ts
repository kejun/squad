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
  let continued = false;
  let retiredReview: Intent | undefined;
  const revisionRequest = '请把本轮改动记录放入附录。';
  const reviewerOnly = 'Private note for the reviewer of publication ';
  let revisionInput: { id: string; text: string } | undefined;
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
    const visibleContents = [context.candidate?.text, context.candidate?.summary,
      ...context.messages.flatMap(message => [message.text, message.detailText]),
      ...context.artifacts.filter(file => context.candidate?.artifactIds.includes(file.id)).map(file => file.content)];
    assert(!visibleContents.some(value => value?.includes(reviewerOnly)),
      'PrivateReviewNotes: internal notes must stay out of public text, summary and files');
    if (publication) {
      const finals = context.messages.filter(item => item.kind === 'final');
      assert.equal(context.outcome, 'complete', 'CurrentReview: approved publication must be complete');
      assert.equal(finals.length, continued ? 2 : 1, 'CurrentReview: each closed cycle must append exactly one final');
      const publishedFinals = finals.filter(message => message.artifactIds?.length);
      assert.equal(publishedFinals.length, 1, 'CurrentReview: only one final may expose the approved files');
      assert.deepEqual(finals.at(-1)!.artifactIds, publication.artifactIds);
    }
    const pendingOwner = context.intents.find(work => work.kind === 'owner' && work.status === 'pending');
    const checked = context.intents.find(work => work.id === review?.id);
    const closeout = checked?.readProgress?.finalization?.reason === 'toolRequestRejected';
    const findings = checked?.criteriaResults?.filter(item => item.status !== 'passed');
    const gapOnly = closeout && !!findings?.length && findings.every(item => item.status === 'unverified');
    const manualOwner = pendingOwner?.payload.continued === true;
    let phase: number;
    if (context.outcome) {
      const technical = gapOnly || context.candidate?.deliveryIssue?.code === 'INVALID_TOOL_REQUEST';
      phase = context.outcome === 'partial' && !context.stopped && technical ? 4
        : context.outcome === 'partial' && !context.stopped && findings?.length ? 5 : 3;
    } else if (pendingOwner?.payload.publicationRevision === true || manualOwner) phase = manualOwner ? 6 : 2;
    else phase = !submitted.length ? 0 : retiredReview && retiredReview.epoch < review!.epoch
      && (retiredReview.payload.candidate as { revision?: string }).revision === context.candidate?.revision ? 7 : 1;
    if (gapOnly) {
      assert(phase === 4 && !visible && !approved && !pendingOwner, 'RetainUnverifiedDraft: a tool evidence gap must keep the unapproved draft without a revision');
      assert.equal(context.candidate?.revision, submitted.at(-1), 'RetainUnverifiedDraft: the candidate revision must survive');
    }
    const packet = pendingOwner?.payload.publicationReviewHandoff as
      { candidateRevision?: string; criteriaResults?: unknown; userInputs?: { id: string; text: string }[] } | undefined;
    if (phase === 2 || phase === 6) {
      assert.equal(packet?.candidateRevision, context.candidate?.revision, 'RevisionHandoff: the return must identify the checked version');
      assert.deepEqual(packet?.criteriaResults, checked?.criteriaResults, 'RevisionHandoff: the owner needs the recorded judgments');
      assert.deepEqual(pendingOwner?.payload.candidate, context.candidate, 'RevisionHandoff: the owner needs the current draft');
      if (manualOwner) assert.deepEqual(packet?.userInputs, [revisionInput], 'RevisionHandoff: preserve the authorized message ID and exact scope');
    }
    const bound = review?.payload.candidate as { revision?: string } | undefined;
    if (phase === 7) assert.equal(bound?.revision, context.candidate?.revision, 'SameDraftRecheck: the fresh check must bind the unchanged version');
    return { phase, closeout, gapOnly, candidate: submitted.length, approval: revisionNumber(approvedCandidate?.revision),
      reviewVersion: revisionNumber(bound?.revision), handoff: revisionNumber(packet?.candidateRevision),
      checks: context.usage.checks, continued, published: revisionNumber(publication?.revision), visible, staleAccepted: false };
  };

  const apply = (action: string) => {
    switch (action) {
      case 'Submit': {
        const previousRevision = submitted.at(-1);
        const notes = submitted.length < 2 ? reviewerOnly + (submitted.length + 1) : undefined;
        host.submitDraft(host.claim('owner'), undefined, notes);
        review = host.claim('check');
        assert(review.payload.publicationReview === true, 'ReachablePrefix: expected the collaborative reviewer');
        assert.deepEqual(review.payload.reviewHandoff, notes ? {
          candidateRevision: host.context().candidate!.revision, notes,
          ...(previousRevision ? { previousRevision, previousFindings: lastCheck!.criteriaResults.filter(item => item.status !== 'passed') } : {}),
        } : undefined, 'PrivateReviewNotes: handoff must bind this submission and only its own prior findings');
        if (revisionInput) {
          const inputs = review.payload.rawInputs as { id: string; text: string }[];
          assert(inputs.some(item => item.id === revisionInput!.id && item.text === revisionInput!.text),
            'RevisionHandoff: the resubmitted draft must retain the explicit user message as a review source');
        }
        assert(host.consume(review).ok);
        const revision = host.context().candidate?.revision;
        assert(revision && !submitted.includes(revision), 'CurrentReview: a submitted revision must be unique');
        submitted.push(revision);
        break;
      }
      case 'ExtraRequest':
        assert(review && host.consume(review).ok);
        break;
      case 'ContinueReview': {
        const before = host.context();
        const oldRevision = before.candidate!.revision, previous = review!;
        const reply = host.send({ type: 'CONTINUE' });
        if (before.usage.checks >= before.config.limits.checks) {
          assert(!reply.ok && reply.code === 'CHECK_BUDGET_EXHAUSTED', 'CheckBudget: an exhausted continuation must be refused');
          const after = host.context();
          assert.equal(after.outcome, 'partial', 'CheckBudget: preserve the partial');
          assert.deepEqual(after.candidate, before.candidate, 'CheckBudget: preserve the candidate');
          assert.deepEqual(after.intents, before.intents, 'CheckBudget: do not dispatch more work');
          break;
        }
        assert(reply.ok, 'SameDraftRecheck: funded user continuation must succeed');
        const pending = host.engine.pending(host.room, host.task);
        assert.equal(pending.filter(work => work.kind === 'check').length, 1, 'SameDraftRecheck: dispatch exactly one check');
        assert(!pending.some(work => work.kind === 'owner'), 'SameDraftRecheck: a technical failure must not request a rewrite');
        review = host.claim('check');
        assert.deepEqual(review.payload.reviewHandoff, previous.payload.reviewHandoff,
          'PrivateReviewNotes: a same-version technical recheck must retain the original handoff');
        assert(review.id !== previous.id && review.epoch > previous.epoch && review.payload.publicationReview === true,
          'SameDraftRecheck: the continuation must dispatch a fresh independent reviewer');
        assert.equal(host.context().candidate?.revision, oldRevision, 'SameDraftRecheck: candidate revision changed');
        assert.equal(host.context().usage.checks, before.usage.checks, 'CheckBudget: requeuing must not spend or grant a check');
        assert(host.consume(review).ok);
        retiredReview = previous;
        continued = true;
        break;
      }
      case 'ContinueOwner': {
        assert(host.send({ type: 'CONTINUE', text: revisionRequest }).ok);
        const source = host.context().messages.find(message => message.author === 'user' && message.text === revisionRequest);
        assert(source, 'RevisionHandoff: the scope must come from a saved user message');
        revisionInput = { id: source.id, text: source.text };
        continued = true;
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
        if (retiredReview) {
          const expired = host.send({ ...host.bodyFor(retiredReview), resultId: 'retired-review' });
          assert(!expired.ok, 'CurrentReview: an earlier review cannot authorize the fresh check');
        }
        break;
      }
      case 'LoseReview':
        assert(review && host.send({ type: 'WORK_FAILED', intentId: review.id, fence: review, transient: false, code: 'INVALID_TOOL_REQUEST', reason: 'Review unavailable' }).ok);
        break;
      case 'Stop': assert(host.send({ type: 'STOP' }).ok); break;
      case 'Duplicate':
        if (lastCheck) host.send(lastCheck);
        else if (review) host.send({ type: 'WORK_FAILED', intentId: review.id, fence: review, transient: false, code: 'INVALID_TOOL_REQUEST', reason: 'Review unavailable' });
        else host.send({ type: 'STOP' });
        break;
      default: throw new Error(`Unknown collaborative publication action: ${action}`);
    }
    return observe();
  };

  return { observe, apply, close: host.close };
}
