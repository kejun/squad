/** Deterministic lexical hints over already loaded metadata, never capability or execution proof. */
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stopWords = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'with', 'from', 'is', 'are', 'please', 'use', 'https', 'http']);
export function metadataTerms(text: string): string[] {
  return [...new Set([...segmenter.segment(text.toLowerCase())]
    .filter(word => word.isWordLike && word.segment.length >= 2 && word.segment.length <= 128 && !stopWords.has(word.segment))
    .map(word => word.segment))];
}
