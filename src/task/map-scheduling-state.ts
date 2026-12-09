import type { TaskContext } from '../types.js';
import type { ReadPrerequisiteState } from './read-prerequisite.js';

export type PrerequisiteScope = { kind: 'path'; key: string } | { kind: 'environment'; hash: string; executable: string }
  | { kind: 'sandbox'; hash: string };

export interface MapPrerequisiteFailure {
  key: string; kind: string; origin: string; configuration: string; observedAt: number;
  scope?: PrerequisiteScope;
  partitionIds: string[]; sourceIds: string[];
}
export interface MapSchedulingState {
  blockedPrerequisites: MapPrerequisiteFailure[];
  methodEvaluations: { partitionId: string; methodId: string }[];
  readPrerequisites?: ReadPrerequisiteState[];
}
export function schedulingState(c: TaskContext): MapSchedulingState {
  const plan = c.discussion!.mapReduce!;
  return plan.scheduling ??= { blockedPrerequisites: [], methodEvaluations: [] };
}
