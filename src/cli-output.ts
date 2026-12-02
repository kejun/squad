import type { EvidenceStream } from './task/evidence.js';

/** Older receipts used one flag for both captured streams and the log. */
export function cliOutputTruncated(data: Record<string, unknown>, stream: EvidenceStream): boolean | undefined {
  const specific = data[`${stream}Truncated`];
  if (typeof specific === 'boolean') return specific;
  return typeof data.truncated === 'boolean' ? data.truncated : undefined;
}

export function cliTruncationFlags(data: Record<string, unknown>) {
  const { truncated, stdoutTruncated, stderrTruncated, logTruncated } = data;
  return {
    ...(typeof truncated === 'boolean' ? { truncated } : {}),
    ...(typeof stdoutTruncated === 'boolean' ? { stdoutTruncated } : {}),
    ...(typeof stderrTruncated === 'boolean' ? { stderrTruncated } : {}),
    ...(typeof logTruncated === 'boolean' ? { logTruncated } : {}),
  };
}
