import type { TaskSnapshot } from '../src/task.machine.js';
export class WorkspaceRevision {
  constructor(scenario?: 'BT_U25' | 'BT_U40');
  givenStopped(snapshot: TaskSnapshot): Promise<void>;
  openRevision(): Promise<void>;
  verifyPending(issue: string): Promise<void>;
  given(): Promise<void>;
  act(): Promise<void>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
