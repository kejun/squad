import type { SkillMetadata } from './local-skills.js';
import type { SkillBinding } from './local-operation.js';
import { metadataTerms } from './tool-recommendation.js';

const maxHints = 3;
const maxBytes = 300;
const minSummaryBytes = 16;
const genericTerms = new Set(['this', 'that', 'when', 'using', 'skill', 'skills', 'task',
  '使用', '用于', '技能', '任务', '需要', '进行', '可以', '一个', '帮我']);

function terms(text: string): string[] {
  return metadataTerms(text.replace(/[._/\\]/gu, ' ')).filter(term => !genericTerms.has(term));
}

interface SkillHint { skillId: string; name: string; summary: string }

/** Owned by one published registry. Queries read only validated metadata from that generation. */
export class PlannerSkillIndex {
  private readonly byName = new Map<string, SkillMetadata[]>();
  private readonly postings = new Map<string, SkillMetadata[]>();

  constructor(private readonly skills: readonly SkillMetadata[]) {
    for (const skill of skills) {
      const namesakes = this.byName.get(skill.name) ?? [];
      namesakes.push(skill);
      this.byName.set(skill.name, namesakes);
      this.byName.set(skill.skillId, [skill]);
      for (const term of terms(`${skill.name} ${skill.description} ${skill.compatibility ?? ''}`)) {
        const matches = this.postings.get(term) ?? [];
        matches.push(skill);
        this.postings.set(term, matches);
      }
    }
  }

  search(objective: string, sourceName = '', bindings: readonly SkillBinding[] = []): SkillHint[] {
    const named = new Map<SkillMetadata, number>();
    const scores = new Map<SkillMetadata, number>();
    for (const match of objective.toLowerCase().matchAll(/(\$|`)?(local:[a-f0-9]{20}|[a-z0-9_]+(?:-[a-z0-9_]+)*)/g)) {
      const name = match[2]!;
      const priority = match.index + (match[1] || name.startsWith('local:') ? 0 : objective.length + 1);
      for (const skill of this.byName.get(name) ?? []) {
        named.set(skill, Math.min(priority, named.get(skill) ?? Infinity));
        scores.set(skill, 0);
      }
    }
    for (const term of terms(objective.slice(0, 12_000))) {
      const matches = this.postings.get(term);
      if (!matches) continue;
      const weight = Math.log1p(this.skills.length / matches.length);
      for (const skill of matches) scores.set(skill, (scores.get(skill) ?? 0) + weight);
    }
    const relatedFile = new Set(terms(sourceName).flatMap(term => this.postings.get(term) ?? []));
    const pinned = new Map(bindings.map(binding => [binding.skillId, binding.skillVersion]));
    const candidates = [...scores.keys()].filter(skill => !pinned.has(skill.skillId) || pinned.get(skill.skillId) === skill.skillVersion);
    return candidates.sort((a, b) =>
      (named.get(a) ?? Number.MAX_SAFE_INTEGER) - (named.get(b) ?? Number.MAX_SAFE_INTEGER)
      || scores.get(b)! - scores.get(a)!
      || Number(relatedFile.has(b)) - Number(relatedFile.has(a))
      || a.name.localeCompare(b.name, 'en') || a.skillId.localeCompare(b.skillId, 'en'))
      .slice(0, maxHints).map(skill => ({ skillId: skill.skillId, name: skill.name,
        summary: [skill.compatibility, skill.description].filter(Boolean).join(' · ') }));
  }
}

const encode = (skills: SkillHint[]) => JSON.stringify({ type: 'planning_skill_hints', untrusted: true,
  bySkillId: Object.fromEntries(skills.map(({ skillId, name, summary }) => [skillId, [name, summary]])) });
const jsonTextBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

function clipSummary(text: string, bytes: number): string {
  if (jsonTextBytes(text) <= bytes) return text;
  let result = '';
  let available = bytes - Buffer.byteLength('…');
  for (const character of text) {
    available -= jsonTextBytes(character);
    if (available < 0) break;
    result += character;
  }
  return result.trimEnd() + '…';
}

/** Include JSON escaping and the envelope in the byte bound, after host redaction. */
export function formatPlanningSkillHints(hints: SkillHint[]): string | undefined {
  const entries = hints.map(hint => ({ ...hint, summary: hint.summary.replace(/\s+/gu, ' ').trim() }));
  while (entries.length) {
    const envelope = encode(entries.map(entry => ({ ...entry, summary: '' })));
    let remaining = maxBytes - Buffer.byteLength(envelope);
    if (remaining < minSummaryBytes * entries.length) {
      entries.pop();
      continue;
    }
    // Preserve complete short summaries when possible, then share space among longer ones.
    const byLength = [...entries].sort((a, b) => jsonTextBytes(a.summary) - jsonTextBytes(b.summary));
    for (const [i, entry] of byLength.entries()) {
      const slots = entries.length - i;
      const full = jsonTextBytes(entry.summary);
      const budget = full <= remaining - minSummaryBytes * (slots - 1) ? full : Math.floor(remaining / slots);
      entry.summary = clipSummary(entry.summary, budget);
      remaining -= jsonTextBytes(entry.summary);
    }
    return encode(entries);
  }
  return undefined;
}
