export class WorkspaceQuestions {
  constructor(scenario: 'BT_U26' | 'BT_U27');
  given(): Promise<void>;
  act(): Promise<void>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
