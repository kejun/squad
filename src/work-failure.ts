import type { CheckDiagnostic } from './delivery-acceptance.js';

export class WorkFailure extends Error {
  constructor(message: string, readonly transient = false, readonly resultUncertain = false,
    readonly checkDiagnostic?: CheckDiagnostic, readonly code?: string) { super(message); }
}
