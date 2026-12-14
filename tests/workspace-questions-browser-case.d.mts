export class WorkspaceQuestions {
  constructor(scenario: 'BT_U26' | 'BT_U27' | 'BT_U39');
  given(): Promise<void>;
  act(): Promise<void>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
