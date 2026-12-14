import { randomUUID } from 'node:crypto';
import type { TeamEngine } from './engine.js';

export interface ToolReceiptKey {
  roomId: string;
  taskId: string;
  intentId: string;
  attempt: number;
}

export interface ToolReceipt extends ToolReceiptKey {
  source: 'idempotency' | 'lookup';
  status: 'succeeded';
  resultId: string;
}

/** The host may read an existing external receipt or outcome, never replay the request. */
export type ToolReceiptQuery = (key: Readonly<ToolReceiptKey>) => Promise<ToolReceipt | null>;

/** Call after RECOVER. Only the engine can settle an uncertain intent, never this lookup alone. */
export async function reconcileUncertainTools(
  engine: TeamEngine, roomId: string, query?: ToolReceiptQuery, clock: () => number = Date.now,
): Promise<void> {
  if (!query || !engine.healthy) return;
  const deletion = engine.roomDeletion(roomId);
  if (deletion && deletion.value !== 'idle') return;
  for (const { context } of engine.viewTasks(roomId)) {
    for (const work of context.intents) {
      if (work.kind !== 'tool' || work.status !== 'uncertain') continue;
      const key = { roomId, taskId: context.taskId, intentId: work.id, attempt: work.attempt };
      let receipt: ToolReceipt | null;
      try { receipt = await query(Object.freeze(key)); }
      catch { continue; } // An unavailable provider proves nothing. Keep waiting for reconciliation.
      if (!receipt || receipt.status !== 'succeeded' || !['idempotency', 'lookup'].includes(receipt.source)
        || receipt.roomId !== roomId || receipt.taskId !== key.taskId || receipt.intentId !== key.intentId
        || receipt.attempt !== key.attempt || typeof receipt.resultId !== 'string' || !receipt.resultId.trim()) continue;
      engine.send(roomId, key.taskId, {
        type: 'RECONCILE', id: randomUUID(), at: clock(), intentId: key.intentId, resolution: 'confirmed',
        detail: JSON.stringify({ source: receipt.source, resultId: receipt.resultId }),
      });
    }
  }
}
