export class WorkspaceRevision {
  given(): Promise<void>;
  act(): Promise<void>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
