import { cliOutputTruncated } from './cli-output.js';
import type { LocalAction, LocalToolResult } from './local-operation.js';

export const yuqueDocumentUsage = 'Use yuque show doc <group>/<book>/<doc>. Verify the installed command with yuque --help and yuque show doc --help in the approved host environment.';

export const yuqueDocumentCommand = (action: Extract<LocalAction, { type: 'runCli' }>) =>
  action.executable === 'yuque' && action.args[0] === 'show' && action.args[1] === 'doc';

export function yuqueDocumentPath(value: string | undefined): string[] | undefined {
  const parts = value?.split('/');
  return parts?.length === 3 && parts.every(part => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(part)) ? parts : undefined;
}

export function yuqueDeviceAuthorizationPending(result: LocalToolResult): boolean {
  const stderr = result.data.stderr;
  return !result.ok && result.code === 'failed' && typeof result.data.exitCode === 'number'
    && result.data.exitCode !== 0 && !result.data.signal && cliOutputTruncated(result.data, 'stderr') === false
    && typeof stderr === 'string' && /^\s*(?:Error:\s*)?device license authorization (?:pending|required)[.!]?\s*$/im.test(stderr.replace(/\x1b\[[0-9;]*m/g, ''));
}
