import type { WebService } from '../src/web/service.js';

export function piBrowser(world: object): PiReentryBrowser;
export class PiReentryBrowser {
  readonly host: { service: WebService; database: string };
  open(): Promise<void>;
  running(): Promise<void>;
  reenter(): Promise<void>;
  verifyExecution(): Promise<void>;
  verifySnapshot(): Promise<void>;
  verifyNoResubmit(): Promise<void>;
  close(): Promise<void>;
}
