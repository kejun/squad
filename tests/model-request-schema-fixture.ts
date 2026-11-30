import assert from 'node:assert/strict';
import type { CapturedModelRequest } from './model-regeneration-fixture.js';

export interface JsonSchema {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  $defs?: Record<string, JsonSchema>;
  $ref?: string;
}

export type SchemaRequest = Pick<CapturedModelRequest, 'messages'> & { response_format?: unknown };

export function readRequestSchema<T = JsonSchema>(request: SchemaRequest, prefix = 'Final output JSON Schema: '): T {
  const lines = request.messages.filter(message => message.role === 'system')
    .flatMap(message => message.content.split('\n')).filter(line => line.startsWith(prefix));
  assert.equal(lines.length, 1, `Expected exactly one system prompt line starting with ${prefix.trim()}`);
  return JSON.parse(lines[0]!.slice(prefix.length)) as T;
}

export function outputSchemas(schema: JsonSchema): Record<string, JsonSchema> {
  return Object.fromEntries((schema.oneOf ?? schema.anyOf ?? [schema]).map(output => {
    const resolved = referencedSchema(schema, output);
    const discriminator = resolved.properties?.type?.const ?? resolved.properties?.type?.enum?.[0];
    assert.equal(typeof discriminator, 'string', 'Expected a concrete type for every model response');
    assert(resolved.required?.includes('type'));
    return [discriminator, resolved];
  }));
}

export function referencedSchema(root: JsonSchema, value: JsonSchema): JsonSchema {
  if (!value.$ref) return value;
  const reference = /^#\/\$defs\/(.+)$/.exec(value.$ref);
  const resolved = reference && root.$defs?.[reference[1]!];
  assert(resolved, `Unknown schema reference ${value.$ref}`);
  return resolved;
}

export function userMessages(request: SchemaRequest): Record<string, unknown>[] {
  return request.messages.filter(message => message.role === 'user').map(message => JSON.parse(message.content) as Record<string, unknown>);
}
