export class WorkspaceReadingMode {
  given(): Promise<void>;
  act(): Promise<void>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
