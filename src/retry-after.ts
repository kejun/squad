export function retryAfterMilliseconds(value: string | null, at: number): number | undefined {
  const text = value?.trim();
  if (!text) return;
  const delay = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - at;
  return Number.isSafeInteger(delay) && Number.isSafeInteger(at + delay) ? Math.max(0, delay) : undefined;
}
