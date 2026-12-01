import { cliArtifactMaxBytes, type LocalAction } from '../local-operation.js';
import { savedResourceAcquisitions } from '../resource-acquisition.js';
import type { Artifact, Intent, TaskContext } from '../types.js';
import { canReadSourceWork } from './evidence.js';

type EvidenceArtifactSave = Extract<LocalAction, { type: 'saveEvidenceArtifact' }>;

/** Resolve complete original content only from an authorized immutable acquisition. */
export function savedEvidenceArtifactSource(c: TaskContext, work: Intent, action: EvidenceArtifactSave) {
  const receipt = savedResourceAcquisitions(c).find(item => item.id === action.sourceEvidenceId && item.contentHash === action.expectedContentHash);
  const author = receipt ? c.intents.find(item => item.id === receipt.workId) : undefined;
  if (!receipt || !author || !canReadSourceWork(c, work, author, receipt.operationId)
    || receipt.content.includes('\0') || new TextEncoder().encode(receipt.content).byteLength > cliArtifactMaxBytes) return;
  const sourceEvidence: NonNullable<Artifact['sourceEvidence']> = { sourceEvidenceId: receipt.id, sourceOperationId: receipt.operationId,
    contentHash: action.expectedContentHash, capturedAt: receipt.at };
  const existing = c.artifacts.find(artifact => artifact.goalVersion === c.goalVersion && artifact.name === action.name
    && artifact.sourceEvidence?.sourceEvidenceId === receipt.id && artifact.sourceEvidence.contentHash === action.expectedContentHash);
  return { content: receipt.content, sourceEvidence, existing };
}
