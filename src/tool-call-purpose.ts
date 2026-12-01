export const toolPurposeMaxLength = 200;

export function toolCallPurpose(action: Record<string, unknown>): string {
  const name = action.type === 'invokeSkill' ? action.name : action.type;
  const inputs = action.type === 'invokeSkill' ? action.inputs as Record<string, unknown> | undefined : action;
  const supplied = [action.purpose, inputs?.reason].find((value): value is string => typeof value === 'string' && !!value.trim());
  const fallback = `Use ${typeof name === 'string' && name ? name : 'the saved tool call'} for the assigned work.`;
  const clean = (supplied ?? fallback).replace(/[\s\u0000]+/g, ' ').trim() || fallback;
  return Array.from(clean).slice(0, toolPurposeMaxLength).join('');
}

export function savedToolCallPurpose(content: string | undefined, fallback: Record<string, unknown> = {}): string {
  if (content) {
    try {
      const value: unknown = JSON.parse(content.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1'));
      if (value && typeof value === 'object' && !Array.isArray(value)) return toolCallPurpose(value as Record<string, unknown>);
    } catch { /* Legacy checkpoints can lack a structured model request. */ }
  }
  return toolCallPurpose(fallback);
}
