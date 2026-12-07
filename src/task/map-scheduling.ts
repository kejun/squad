import type { Intent, MapPartitionRun, TaskContext } from '../types.js';
import { localEnabled, localPhysicalPending } from '../local-operation.js';
import { classifyCliFailure, type CliFailureCategory } from '../cli-failure.js';
import type { LocalOperation } from '../local-operation.js';
import { acquisitionForOperation, resourceIdentity, sameResourceIdentity, savedAcquisitions, savedResourceAcquisitions, type HostAcquisition, type ResourceIdentity } from '../resource-acquisition.js';
import { partitionReadPaths, readPrerequisiteFailure, validReadPrerequisiteObservation } from './read-prerequisite.js';

export interface MapPrerequisiteFailure {
  key: string; kind: string; origin: string; configuration: string; observedAt: number;
  scope?: PrerequisiteScope;
  partitionIds: string[]; sourceIds: string[];
}
export interface MapSchedulingState {
  blockedPrerequisites: MapPrerequisiteFailure[];
  methodEvaluations: { partitionId: string; methodId: string }[];
  readPrerequisites?: import('./read-prerequisite.js').ReadPrerequisiteState[];
}
export interface VerifiedReadMethod {
  id: string; sourceWorkId: string; sourceOperationId: string; sourceMember: string;
  configuration: string; resource: ResourceIdentity; acquisition: HostAcquisition;
  pathKey?: string;
  scope: { kind: 'resource'; resource: ResourceIdentity } | { kind: 'url_origin'; origin: string; catalogVersion: string; catalogOperationId: string };
  action: Extract<NonNullable<Intent['localOperations']>[number]['action'], { type: 'runCli' }> | { type: 'web_fetch'; url: string };
}

export const mapConfigurationKey = (c: TaskContext) => JSON.stringify([c.config.version, c.config.toolVersion]);

/** Only explicit resource identities are used; prose does not invent document or file identities. */
export function partitionResources(c: TaskContext, partitionId: string): ResourceIdentity[] {
  if (c.goal.partitionResources) {
    const mapped = c.goal.partitionResources[partitionId] ?? [];
    return mapped.flatMap(resource => resourceIdentity(resource) ?? []);
  }
  const part = c.discussion?.mapReduce?.partitions.find(item => item.id === partitionId);
  if (part?.sourceIndices) return (c.discussion?.mapReduce?.sourceRequirements?.[partitionId] ?? []).map(item => item.resource);
  const urls = `${part?.objective ?? ''}\n${part?.expectedOutput ?? ''}`.match(/https?:\/\/[^\s<>"'`，。；、）)]+/g) ?? [];
  return [...new Set(urls)].flatMap(url => {
    try { return [{ kind: 'url' as const, url: new URL(url).href }]; } catch { return []; }
  });
}

function resourceDomain(resource: ResourceIdentity): string {
  if (resource.kind === 'url') return new URL(resource.url).origin;
  if (resource.kind === 'document') return JSON.stringify(['document', resource.service, resource.namespace]);
  return JSON.stringify(['file', resource.workspaceId]);
}

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

function verifiedMethodScope(c: TaskContext, resource: ResourceIdentity, action: VerifiedReadMethod['action'], at = Infinity): VerifiedReadMethod['scope'] {
  if (resource.kind !== 'url' || action.type !== 'runCli') return { kind: 'resource', resource };
  const source = new URL(resource.url);
  const catalogOperations = c.intents.filter(item => item.epoch === c.epoch && item.goalVersion === c.goalVersion)
    .flatMap(work => work.localOperations ?? []).filter(operation => operation.action.type === 'discoverHost'
      && operation.status === 'succeeded' && operation.result?.ok && (operation.finishedAt ?? Infinity) <= at)
    .sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
  for (const operation of catalogOperations) {
    const catalog = asRecord(asRecord(operation.result!.data.cli).catalog);
    if (typeof catalog.catalogVersion !== 'string' || !Array.isArray(catalog.entries)) continue;
    const entry = catalog.entries.map(asRecord).find(item => item.command === action.executable
      && (item.execution ?? 'sandbox') === (action.execution ?? 'sandbox')
      && Array.isArray(item.domains) && item.domains.includes(source.hostname));
    if (entry) return { kind: 'url_origin', origin: source.origin, catalogVersion: catalog.catalogVersion, catalogOperationId: operation.id };
  }
  return { kind: 'resource', resource };
}

function methodIdentity(c: TaskContext, acquisition: HostAcquisition, action: VerifiedReadMethod['action'], scope: VerifiedReadMethod['scope']): string {
  const resourceText = acquisition.resource.kind === 'url' ? acquisition.resource.url : '';
  const invocation = action.type === 'runCli'
    ? [action.executable, action.args.map(arg => resourceText ? arg.split(resourceText).join('<resource>') : arg),
      action.cwd ?? '.', action.execution ?? 'sandbox', action.skillId ?? null]
    : ['web_fetch'];
  const applicable = scope.kind === 'url_origin' ? [scope.kind, scope.origin, scope.catalogVersion] : [scope.kind, scope.resource];
  return JSON.stringify([mapConfigurationKey(c), acquisition.verifier, invocation, applicable]);
}

type CliAction = Extract<LocalOperation['action'], { type: 'runCli' }>;
type FailureRoute = { kind: 'cli'; action: CliAction; operation: LocalOperation }
  | { kind: 'web'; tool: 'web_fetch' | 'web_search' };
type PrerequisiteScope = { kind: 'path'; key: string } | { kind: 'environment'; hash: string; executable: string }
  | { kind: 'sandbox'; hash: string };
type FailureFact = Pick<MapPrerequisiteFailure, 'key' | 'origin' | 'configuration' | 'scope'> & {
  kind: CliFailureCategory | 'web_configuration' | 'web_authentication';
  resource: ResourceIdentity; sourceId: string; at: number; route: FailureRoute;
};

function patternBinding(operation: LocalOperation | undefined): unknown {
  return asRecord(operation?.result?.data.readingPattern).binding;
}

function cliScope(operation: LocalOperation | undefined) {
  const scope = asRecord(operation?.result?.data.cliExecutionScope);
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
  return { environment: hash(scope.environment), backend: hash(scope.backend) };
}

function observedReadPaths(acquisition: HostAcquisition, operation: LocalOperation | undefined): string[] {
  if (operation) {
    const observation = operation.result?.data.readPrerequisite;
    return validReadPrerequisiteObservation(observation) && observation.kind === 'ready' ? [observation.key] : [];
  }
  if (acquisition.source !== 'webFetch') return [];
  try {
    const paths: unknown = JSON.parse(acquisition.sourceSnapshot)?.webReadPaths;
    return Array.isArray(paths) ? paths.filter((key): key is string => typeof key === 'string' && /^web_(?:fetch|egress):[a-f0-9]{64}$/.test(key)) : [];
  } catch { return []; }
}

function plannedFailurePath(c: TaskContext, partitionId: string | undefined, resource: ResourceIdentity, route: FailureRoute): string | undefined {
  if (!partitionId) return;
  const matched = partitionReadPaths(c, partitionId).filter(path => (resource.kind === 'url' ? !!path.urlPrefix && resource.url.startsWith(path.urlPrefix)
    : resource.kind === 'document' && resource.service === path.service)).filter(path => route.kind === 'cli' ? path.kind === 'cli'
    && path.execution === (route.action.execution ?? 'sandbox') && path.executable === route.action.executable
    && (!path.cliScope || (route.operation.result?.code === 'CLI_SANDBOX_UNAVAILABLE'
      ? path.cliScope.backend === cliScope(route.operation).backend : path.cliScope.environment === cliScope(route.operation).environment))
    : path.kind === 'web' && route.tool === 'web_fetch');
  const binding = route.kind === 'cli' ? patternBinding(route.operation) : undefined;
  if (typeof binding === 'string') return matched.find(path => path.key === binding || path.key === `cli:${binding}`)?.key;
  return matched.length === 1 ? matched[0]!.key : undefined;
}

function readerInvocation(action: CliAction, resource: ResourceIdentity): string {
  const url = resource.kind === 'url' ? resource.url : undefined;
  const args = action.args.map(arg => arg === url ? '<source>' : arg);
  return JSON.stringify([action.executable, action.execution ?? 'sandbox', action.cwd ?? '.', action.skillId ?? null, args, action.stdin?.path]);
}

function methodAffected(failure: FailureFact, acquisition: HostAcquisition, action: VerifiedReadMethod['action'],
  scope: VerifiedReadMethod['scope'], operation?: LocalOperation): boolean {
  if (failure.route.kind === 'web') {
    return action.type === 'web_fetch' && failure.route.tool === 'web_fetch'
      && sameResourceIdentity(failure.resource, acquisition.requestedResource);
  }
  if (action.type !== 'runCli') return false;
  const failed = failure.route.action;
  if ((failed.execution ?? 'sandbox') !== (action.execution ?? 'sandbox')) return false;
  const failedScope = cliScope(failure.route.operation), methodScope = cliScope(operation);
  // Backend availability and executable lookup are scoped before any document is opened.
  if (failure.kind === 'sandbox_unavailable') return action.execution !== 'host' && failedScope.backend === methodScope.backend;
  if (failed.executable !== action.executable) return false;
  if (failedScope.environment !== methodScope.environment) return false;
  if (failure.kind === 'command_missing') return true;
  const failedBinding = patternBinding(failure.route.operation);
  const binding = acquisition.readingPattern?.binding ?? patternBinding(operation);
  if (failedBinding !== undefined || binding !== undefined) return failedBinding !== undefined && failedBinding === binding;
  const failedEnvironment = asRecord(failure.route.operation.result?.data.invocation).environmentHash;
  const environment = asRecord(operation?.result?.data.invocation).environmentHash;
  return failedEnvironment === environment && (scope.kind === 'url_origin' ? scope.origin === failure.origin
    : sameResourceIdentity(failure.resource, acquisition.requestedResource))
    && readerInvocation(failed, failure.resource) === readerInvocation(action, acquisition.requestedResource);
}

/** The successful source is checked against its immutable host receipt on every projection. */
export function verifiedReadMethods(c: TaskContext): VerifiedReadMethod[] {
  if (c.stopped || c.outcome !== null) return [];
  const methods = savedResourceAcquisitions(c).flatMap(acquisition => {
    const work = c.intents.find(item => item.id === acquisition.workId);
    if (!work || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion || !acquisition.verifier
      || acquisition.configuration?.id !== 'task-protocol' || acquisition.configuration.version !== mapConfigurationKey(c)
      || acquisition.configuration.authentication !== 'satisfied') return [];
    const operation = work.localOperations?.find(item => item.id === acquisition.operationId);
    const action = operation?.action.type === 'runCli' ? structuredClone(operation.action)
      : acquisition.source === 'webFetch' && acquisition.resource.kind === 'url'
        ? { type: 'web_fetch' as const, url: acquisition.resource.url } : undefined;
    if (!action) return [];
    const scope = verifiedMethodScope(c, acquisition.resource, action, acquisition.at);
    const keys = observedReadPaths(acquisition, operation);
    const partitionId = (work.payload.partition as { id?: string } | undefined)?.id;
    const configured = partitionId ? partitionReadPaths(c, partitionId) : [];
    const matchedKey = configured.find(path => keys.includes(path.key))?.key;
    if (action.type === 'runCli' && keys.length && !matchedKey
      && configured.some(path => path.kind === 'cli' && path.executable === action.executable)) return [];
    const route: FailureRoute = action.type === 'runCli' && operation
      ? { kind: 'cli', action, operation } : { kind: 'web', tool: 'web_fetch' };
    const pathKey = matchedKey ?? plannedFailurePath(c, partitionId, acquisition.requestedResource, route);
    const outage = keys.flatMap(key => {
      const failure = readPrerequisiteFailure(c, key);
      return failure ? [{ at: failure.at, sourceId: failure.operationId ?? `${key}:${failure.at}` }] : [];
    }).sort((a, b) => b.at - a.at)[0];
    const fault = c.intents.filter(item => item.epoch === c.epoch && item.goalVersion === c.goalVersion)
      .flatMap(source => workFailureFacts(c, source)).filter(failure => methodAffected(failure, acquisition, action, scope, operation))
      .sort((left, right) => right.at - left.at)[0];
    const contrary = fault && (!outage || fault.at > outage.at) ? fault : outage;
    if (contrary && contrary.at >= acquisition.at) return [];
    const currentScope = verifiedMethodScope(c, acquisition.resource, action);
    if (scope.kind === 'url_origin' && (currentScope.kind !== 'url_origin' || currentScope.catalogVersion !== scope.catalogVersion)) return [];
    return [{ id: `${methodIdentity(c, acquisition, action, scope)}:generation:${contrary?.sourceId ?? 'initial'}`,
      sourceWorkId: work.id, sourceOperationId: acquisition.operationId, sourceMember: work.target,
      configuration: acquisition.configuration.version, resource: acquisition.resource, acquisition, action, scope,
      ...(pathKey ? { pathKey } : {}) }];
  });
  return [...new Map(methods.sort((left, right) => left.acquisition.at - right.acquisition.at).map(method => [method.id, method])).values()];
}

export function methodAppliesToPartition(c: TaskContext, method: VerifiedReadMethod, partitionId: string): boolean {
  const paths = partitionReadPaths(c, partitionId);
  return method.configuration === mapConfigurationKey(c)
    && (!method.pathKey || !paths.length || paths.some(path => path.key === method.pathKey))
    && partitionResources(c, partitionId).some(resource => method.scope.kind === 'resource'
      ? sameResourceIdentity(resource, method.scope.resource) : resource.kind === 'url' && new URL(resource.url).origin === method.scope.origin);
}

function workFailureFacts(c: TaskContext, work: Intent): FailureFact[] {
  const partitionId = (work.payload.partition as { id?: string } | undefined)?.id;
  const assigned = partitionId ? partitionResources(c, partitionId) : [];
  const configuration = mapConfigurationKey(c);
  const fact = (route: FailureRoute, resource: ResourceIdentity, kind: FailureFact['kind'], sourceId: string, at: number): FailureFact => {
    const origin = resourceDomain(resource);
    const pathKey = plannedFailurePath(c, partitionId, resource, route);
    let scope: PrerequisiteScope | undefined = pathKey ? { kind: 'path', key: pathKey } : undefined;
    if (route.kind === 'cli') {
      const { backend, environment } = cliScope(route.operation);
      if (kind === 'sandbox_unavailable' && route.action.execution !== 'host' && backend) scope = { kind: 'sandbox', hash: backend };
      if (kind === 'command_missing' && environment) scope = { kind: 'environment', hash: environment, executable: route.action.executable };
    }
    return { route, resource, sourceId, at, kind, origin, configuration, ...(scope ? { scope } : {}),
      key: JSON.stringify([kind, scope, configuration]) };
  };
  const local = (work.localOperations ?? []).flatMap(operation => {
    const observed = acquisitionForOperation(c, work, operation);
    const kind = observed?.status === 'authentication_required' ? 'authentication' : classifyCliFailure(operation);
    if (kind !== 'authentication' && kind !== 'command_missing' && kind !== 'sandbox_unavailable' || operation.action.type !== 'runCli') return [];
    const action = operation.action;
    const explicit = action.args.flatMap(arg => resourceIdentity({ kind: 'url', url: arg }) ?? []);
    const resources = observed ? [observed.requestedResource] : explicit.length ? explicit : assigned;
    return resources.map(resource => fact({ kind: 'cli', action, operation }, resource, kind, operation.id,
      observed?.at ?? operation.finishedAt ?? operation.createdAt));
  });
  const web = (work.toolRecovery?.failures ?? []).filter(failure => failure.code === 'WEB_TOOL_CONFIGURATION_UNAVAILABLE')
    .flatMap(failure => assigned.map(resource => fact({ kind: 'web', tool: failure.tool }, resource, 'web_configuration', failure.requestId,
      failure.at ?? 0)));
  const webAuthentication = savedAcquisitions(c).filter(receipt => receipt.source === 'webFetch' && receipt.workId === work.id
    && receipt.epoch === c.epoch && receipt.goalVersion === c.goalVersion && receipt.status === 'authentication_required'
    && receipt.verifier && receipt.requestedResource.kind === 'url' && receipt.configuration?.id === 'task-protocol'
    && receipt.configuration.version === configuration).map(receipt => fact({ kind: 'web', tool: 'web_fetch' },
    receipt.requestedResource, 'web_authentication', receipt.operationId, receipt.at));
  return [...local, ...web, ...webAuthentication];
}

function failureFacts(c: TaskContext) {
  return (c.discussion?.results ?? []).filter(result => result.partitionId && result.workId && ['failed', 'partial', 'timeout'].includes(result.status))
    .flatMap(result => {
      const work = c.intents.find(item => item.id === result.workId);
      if (!work || work.epoch !== c.epoch || work.goalVersion !== c.goalVersion || localPhysicalPending(work)) return [];
      return workFailureFacts(c, work).map(fact => ({ ...fact, partitionId: result.partitionId! }));
    });
}

/** Common means separate partitions with matching trusted diagnostics, never matching model prose. */
export function sharedPrerequisiteFailures(c: TaskContext): MapPrerequisiteFailure[] {
  const facts = failureFacts(c).filter(fact => fact.scope), keys = [...new Set(facts.map(fact => fact.key))];
  return keys.flatMap(key => {
    const group = facts.filter(fact => fact.key === key), partitionIds = [...new Set(group.map(fact => fact.partitionId))];
    if (partitionIds.length < 2) return [];
    const first = group[0]!;
    return [{ key, kind: first.kind, origin: first.origin, configuration: first.configuration, observedAt: Math.max(...group.map(fact => fact.at)),
      ...(first.scope ? { scope: first.scope } : {}),
      partitionIds, sourceIds: [...new Set(group.map(fact => fact.sourceId))] }];
  });
}

export function partitionPrerequisiteBlocked(c: TaskContext, part: MapPartitionRun): boolean {
  const paths = partitionReadPaths(c, part.partitionId);
  if (!paths.length) return false;
  const failures = sharedPrerequisiteFailures(c);
  return paths.every(path => failures.some(({ scope }) => {
    if (scope?.kind === 'path') return scope.key === path.key;
    if (scope?.kind === 'environment') return path.available !== true && path.executable === scope.executable && path.cliScope?.environment === scope.hash;
    return scope?.kind === 'sandbox' && path.execution === 'sandbox' && path.available !== true && path.cliScope?.backend === scope.hash;
  }));
}

export function newPartitionMethod(c: TaskContext, part: MapPartitionRun, target?: string): VerifiedReadMethod | undefined {
  const used = c.discussion?.mapReduce?.scheduling?.methodEvaluations ?? [];
  return verifiedReadMethods(c).find(method => methodAppliesToPartition(c, method, part.partitionId)
    && (method.action.type === 'runCli' ? c.config.localTools?.enabled !== false && (!target || localEnabled(c.config, target)) : c.config.webTools?.enabled !== false)
    && !used.some(evaluation => evaluation.partitionId === part.partitionId && evaluation.methodId === method.id));
}

export function partitionMayDispatch(c: TaskContext, part: MapPartitionRun, target?: string): boolean {
  const requiresMethod = partitionPrerequisiteBlocked(c, part) || part.reason === 'VERIFIED_METHOD_AVAILABLE';
  return !requiresMethod || !!newPartitionMethod(c, part, target);
}

export function schedulingState(c: TaskContext): MapSchedulingState {
  const plan = c.discussion!.mapReduce!;
  return plan.scheduling ??= { blockedPrerequisites: [], methodEvaluations: [] };
}

export function consumePartitionMethod(c: TaskContext, part: MapPartitionRun, target?: string): VerifiedReadMethod | undefined {
  const method = newPartitionMethod(c, part, target);
  if (method) schedulingState(c).methodEvaluations.push({ partitionId: part.partitionId, methodId: method.id });
  return method;
}
