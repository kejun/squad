type CacheInput = { messages: { role: string; content: string }[]; prompt_cache_key?: string };

// An isolated provider with a deterministic tokenizer and 128-token cache blocks.
// Only previously submitted, identical prefix tokens on the same route are readable.
export function cachedFraction(previous: CacheInput, current: CacheInput) {
  const tokens = (request: CacheInput) => request.messages.flatMap(message =>
    [`<${message.role}>`, ...(message.content.match(/[a-z0-9]+|[\s\S]/giu) ?? []), '<end>']);
  const prior = tokens(previous), next = tokens(current);
  let shared = 0;
  if (previous.prompt_cache_key === current.prompt_cache_key) {
    while (shared < next.length && prior[shared] === next[shared]) shared++;
  }
  return shared >= 1024 ? Math.floor(shared / 128) * 128 / next.length : 0;
}
