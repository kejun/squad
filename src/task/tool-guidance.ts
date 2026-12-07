import { classifyCliFailure, repeatedCliFailures, type CliFailureCategory } from '../cli-failure.js';
import { localParentProblem, localPhysicalPending, localRecoveryBlocked } from '../local-operation.js';
import { localEnabled, type Intent, type TaskContext, type TeamConfig } from '../types.js';

export function toolGuidanceAllowed(c: TaskContext, work: Intent, at: number): boolean {
  return c.outcome === null && ['owner', 'assistance', 'facilitator'].includes(work.kind)
    && work.replay !== 'unsafe' && !localParentProblem(c, work, at) && !localPhysicalPending(work);
}

/** Interpretation can observe skills usable by the owner, without becoming a local-tool caller. */
export function canObserveSkillCatalog(c: TaskContext, work: Intent, at: number, liveConfig: TeamConfig): boolean {
  if (work.payload.resultAggregation === 'group' || work.replay === 'unsafe' || c.outcome !== null || localPhysicalPending(work)
    || !localEnabled(liveConfig, work.target)) return false;
  if (work.kind === 'interpretation') return localEnabled(c.config, c.owner) && localEnabled(liveConfig, c.owner)
    && localEnabled(c.config, work.target) && !c.stopped && !localRecoveryBlocked(c) && work.status === 'inflight'
    && work.epoch === c.epoch && work.goalVersion === c.goalVersion && (work.deadline === null || at < work.deadline);
  return !localParentProblem(c, work, at);
}

const nextSteps: Record<CliFailureCategory, string> = {
  command_missing: 'Rediscover an installed command or applicable skill with discoverHost/listSkills; do not install automatically.',
  arguments: 'Read the registered helpArgs through runCli in the documented environment, then correct arguments using the actual help receipt.',
  sandbox_unavailable: 'Report the sandbox capability gap; request host execution only if the task requires it and through normal approval.',
  execution_boundary: 'Inspect the original receipt and any effects; request host execution only if the task needs host access and through normal approval.',
  authentication: 'Report the authentication requirement or request the documented host access; never read secrets or log in automatically.',
  device_authorization_pending: 'Report the device authorization prerequisite. Follow the host retry decision or use a different authorized reading path.',
  unknown: 'Inspect the original receipt and business failure; do not infer that different flags or elevated permissions will fix it.',
};

export function cliFailureGuidance(work: Intent) {
  return (work.localOperations ?? []).flatMap(operation => {
    const category = classifyCliFailure(operation);
    if (!category || operation.action.type !== 'runCli') return [];
    return [{ operationId: operation.id, action: operation.action, category }];
  }).slice(-5).map(({ operationId, action, category }) => ({ operationId, category, nextStep: nextSteps[category],
    ...(category === 'device_authorization_pending' ? {} : { failureCount: repeatedCliFailures(work, action) }) }));
}
