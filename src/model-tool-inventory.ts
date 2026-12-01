import { createHash } from 'node:crypto';
import { cliEntryVersion, type ToolInventorySnapshot } from './tool-inventory.js';
import type { ToolInventoryView } from './cli-readiness.js';

interface ToolPermissions { local: boolean; search: boolean; fetch: boolean; findSkills: boolean; saveEvidenceArtifact?: boolean }
export const localGatewayActions = ['cliHelp', 'describeCli', 'discoverHost', 'listSkills', 'loadSkill', 'readSkillResource', 'readEvidence', 'readWorkspaceText', 'readArtifact', 'runCli'] as const;
export const ownerLocalGatewayActions = ['saveEvidenceArtifact'] as const;
const webNames = ['web_search', 'web_fetch', 'findSkills'];
export function builtinGatewayAction(name: string): string | undefined {
  const action = name.startsWith('system.') ? name.slice(7) : '';
  return localGatewayActions.some(available => available === action) || ownerLocalGatewayActions.some(available => available === action)
    || webNames.includes(action) || action === 'readCheckSource' ? action : undefined;
}

/** Host observations only. Definitions and registration details stay behind the gateway. */
export function modelToolInventory(snapshot: ToolInventoryView | undefined, permissions: ToolPermissions) {
  const actions = [...(permissions.local ? localGatewayActions : []),
    ...(permissions.local && permissions.saveEvidenceArtifact ? ownerLocalGatewayActions : []),
    ...(permissions.search ? ['web_search'] : []), ...(permissions.fetch ? ['web_fetch'] : []),
    ...(permissions.findSkills ? ['findSkills'] : [])];
  if (!snapshot && !actions.length) return undefined;
  const metadata = snapshot ? {
    schemaVersion: snapshot.schemaVersion, metadataOnly: snapshot.metadataOnly, executionAuthority: snapshot.executionAuthority,
    catalogVersion: snapshot.catalogVersion, observedAt: snapshot.observedAt, environment: snapshot.environment,
    catalogProjection: snapshot.catalogProjection, refresh: snapshot.refresh,
    cli: { ...snapshot.cli, entries: snapshot.cli.entries.map(({ command, execution, entryVersion, variants }) =>
      ({ command, execution, entryVersion, variants })) },
    skills: { catalogVersion: snapshot.skills.catalogVersion, skillCount: snapshot.skills.skillCount,
      complete: snapshot.skills.complete, diagnostics: snapshot.skills.diagnostics.map(({ code }) => ({ code })), skills: [] },
  } : { schemaVersion: 1, metadataOnly: true, executionAuthority: false,
    catalogVersion: createHash('sha256').update(JSON.stringify(actions)).digest('hex') };
  return { ...metadata, actions, localTools: snapshot ? 'connected' : permissions.local ? 'not_configured' : 'not_allowed' };
}

/** A changed unrelated entry never invalidates this choice; unregistered explicit commands remain supported. */
export function selectedToolMetadataChanged(before: ToolInventorySnapshot | undefined, current: ToolInventorySnapshot | undefined, executable: string): boolean {
  if (!before || !current || before.cli.catalogVersion === current.cli.catalogVersion) return false;
  const original = before.cli.entries.find(entry => entry.command === executable);
  if (!original) return false;
  const selected = current.cli.entries.find(entry => entry.command === executable);
  return !selected || cliEntryVersion(original) !== cliEntryVersion(selected);
}
