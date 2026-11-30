import { coveredDuration, type ExecutionObservation, type MeasurementRecord } from './measurement.js';

type Phase = ExecutionObservation['phase'];
type Interval = readonly [number, number];
const promptCacheTarget = 0.8;

const requestKey = (entry: MeasurementRecord) => 'requestId' in entry.observation
  ? JSON.stringify([entry.workId, entry.attempt, entry.observation.requestId]) : undefined;

function promptCacheUsage(entries: readonly MeasurementRecord[]) {
  type Counts = { workId: string; attempt: number; requestId: string; inputTokens: number | null; cachedTokens: number | null };
  const calls = new Map<string, Counts>();
  for (const entry of entries) {
    const event = entry.observation;
    if (!event.phase.startsWith('model.') || !('requestId' in event) || event.requestId === null) continue;
    const key = requestKey(entry)!;
    const call = calls.get(key) ?? { workId: entry.workId, attempt: entry.attempt, requestId: event.requestId, inputTokens: null, cachedTokens: null };
    if (event.phase === 'model.usage') {
      call.inputTokens = event.usage.input;
      call.cachedTokens = event.usage.cacheRead ?? null;
    }
    calls.set(key, call);
  }
  const requests = [...calls.values()].map(call => {
    const { inputTokens, cachedTokens } = call;
    const hitRate = inputTokens !== null && inputTokens > 0 && cachedTokens !== null && cachedTokens <= inputTokens
      ? cachedTokens / inputTokens : null;
    const status = hitRate === null ? 'unknown' : hitRate >= promptCacheTarget ? 'met' : 'below';
    return { ...call, hitRate, status };
  });
  return { target: promptCacheTarget, met: requests.filter(call => call.status === 'met').length,
    below: requests.filter(call => call.status === 'below').length, unknown: requests.filter(call => call.status === 'unknown').length, requests };
}

export function summarizeMeasurements(records: readonly MeasurementRecord[]) {
  const byRun = new Map<string, MeasurementRecord[]>();
  for (const record of records) {
    const key = JSON.stringify([record.roomId, record.taskId, record.run.runId]);
    const entries = byRun.get(key);
    if (entries) entries.push(record); else byRun.set(key, [record]);
  }
  return [...byRun.values()].map(entries => {
    const count = (phase: Phase) => entries.filter(entry => entry.observation.phase === phase).length;
    const localSession = (entry: MeasurementRecord) => 'sessionId' in entry.observation ? entry.observation.sessionId : undefined;
    const cliOperation = (entry: MeasurementRecord) => 'operationId' in entry.observation && entry.observation.action === 'runCli'
      ? entry.observation.operationId : undefined;
    const approvalKey = (entry: MeasurementRecord) => 'approvalId' in entry.observation ? entry.observation.approvalId : undefined;
    const retryKey = (entry: MeasurementRecord) => 'retryRequestId' in entry.observation ? entry.observation.retryRequestId : undefined;
    const workKey = (entry: MeasurementRecord) => JSON.stringify([entry.workId, entry.attempt]);
    const checkWorks = new Set(entries.filter(entry => entry.observation.phase === 'work.started' && entry.observation.kind === 'check').map(workKey));
    const checkKey = (entry: MeasurementRecord) => checkWorks.has(workKey(entry))
      || entry.observation.phase === 'work.result' && entry.observation.eventType === 'CHECK_RESULT' ? workKey(entry) : undefined;
    const observedIntervals: Interval[] = [];
    const duration = (start: Phase, ends: Phase[], key: (entry: MeasurementRecord) => string | undefined, detailed = true) => {
      const starts = new Map<string, number>();
      const ended = new Set<string>();
      const intervals: Interval[] = [];
      let missingStart = 0;
      for (const entry of entries) {
        if (entry.observation.phase !== start && !ends.includes(entry.observation.phase)) continue;
        const id = key(entry);
        if (id === undefined || ended.has(id)) continue;
        if (entry.observation.phase === start) {
          if (!starts.has(id)) starts.set(id, entry.monotonicMs);
        } else if (starts.has(id)) {
          intervals.push([starts.get(id)!, entry.monotonicMs]);
          starts.delete(id);
          ended.add(id);
        } else {
          missingStart++;
          ended.add(id);
        }
      }
      if (detailed) observedIntervals.push(...intervals);
      return { coveredMs: intervals.length ? coveredDuration(intervals) : null, complete: intervals.length, missingStart, missingEnd: starts.size };
    };
    const usageEntries = entries.filter(entry => entry.observation.phase === 'model.usage');
    const knownUsage = (field: 'input' | 'output' | 'total' | 'cacheRead' | 'cacheWrite') => {
      const values = usageEntries.flatMap(({ observation }) => {
        const value = observation.phase === 'model.usage' ? observation.usage[field] : undefined;
        return typeof value === 'number' ? [value] : [];
      });
      return { knownTokens: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
        knownResponses: values.length, unknownResponses: Math.max(0, count('model.response') - values.length) };
    };
    const durations = {
      modelTransport: duration('model.transport', ['model.responseBody', 'model.transportFailed', 'model.interrupted'], requestKey),
      cliPreparation: duration('local.prepareStarted', ['local.prepareFinished'], localSession),
      cliExecution: duration('local.processStarted', ['local.processFinished'], localSession),
      humanDecision: duration('local.approvalRequired', ['local.approvalDecision'], entry =>
        entry.observation.phase === 'local.approvalRequired' && entry.observation.sessionApproved ? undefined : approvalKey(entry)),
      commandQueueToFirstClaim: duration('local.saved', ['local.claimed'], cliOperation),
      retryRequestToFirstClaim: duration('local.retryQueued', ['local.claimed'], retryKey, false),
      createdToProcessStart: duration('local.saved', ['local.processStarted'], cliOperation, false),
      independentCheck: duration('work.started', ['work.result'], checkKey, false),
    };
    const observations = entries.map(entry => entry.observation);
    const deliveryGapKinds: Record<string, number> = {};
    for (const event of observations) if (event.phase === 'delivery.preflightRejected' || event.phase === 'delivery.checked') {
      for (const gap of event.gaps) deliveryGapKinds[gap.kind] = (deliveryGapKinds[gap.kind] ?? 0) + 1;
    }
    const observedIntervalUnionMs = observedIntervals.length ? coveredDuration(observedIntervals) : null;
    const monotonicTimes = entries.map(entry => entry.monotonicMs);
    const windowMs = monotonicTimes.length < 2 ? null
      : monotonicTimes.reduce((a, b) => Math.max(a, b)) - monotonicTimes.reduce((a, b) => Math.min(a, b));
    return {
      roomId: entries[0]!.roomId,
      taskId: entries[0]!.taskId,
      identity: entries[0]!.run,
      counts: {
        modelBudget: observations.filter(event => event.phase === 'budget.authorized' && event.category === 'model').length,
        otherBudget: observations.filter(event => event.phase === 'budget.authorized' && event.category !== 'model').length,
        transportStarted: count('model.transport'), responses: count('model.response'),
        interrupted: count('model.interrupted'), transportFailed: count('model.transportFailed'),
        protocolValid: observations.filter(event => event.phase === 'model.protocol' && event.valid).length,
        protocolInvalid: observations.filter(event => event.phase === 'model.protocol' && !event.valid).length,
        modelResultsAccepted: observations.filter(event => event.phase === 'work.result' && event.requestId !== null && event.accepted).length,
        modelResultsRejected: observations.filter(event => event.phase === 'work.result' && event.requestId !== null && !event.accepted).length,
        cliProcesses: count('local.processStarted'), savedReceiptReads: count('local.receiptRead'),
        evidencePagesRead: observations.filter(event => event.phase === 'local.receiptRead' && event.readKind === 'evidencePage').length,
        artifactPagesRead: observations.filter(event => event.phase === 'local.receiptRead' && event.readKind === 'artifactPage').length,
        receiptReplays: observations.filter(event => event.phase === 'local.receiptRead' && event.readKind === 'receiptReplay').length,
        retryRequestsAccepted: count('local.retryQueued'),
        retryProcesses: observations.filter(event => event.phase === 'local.processStarted' && event.retryRequestId !== undefined).length,
        candidatesSubmitted: count('delivery.submitted'), preflightRejections: count('delivery.preflightRejected'),
        deliveryChecks: count('delivery.checked'), deliveriesPublished: count('delivery.published'),
      },
      deliveryGapKinds,
      usage: { input: knownUsage('input'), output: knownUsage('output'), total: knownUsage('total'),
        cacheRead: knownUsage('cacheRead'), cacheWrite: knownUsage('cacheWrite'), promptCache: promptCacheUsage(entries) },
      durations,
      observedWindowMs: windowMs,
      observedIntervalUnionMs,
      unclassifiedInWindowMs: windowMs === null ? null : Math.max(0, windowMs - (observedIntervalUnionMs ?? 0)),
    };
  });
}
