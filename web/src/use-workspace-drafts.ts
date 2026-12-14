import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import type { DeletedRoom, WebBlocker, WebTask } from '../../src/web/contracts';
import { compactGoal } from './TaskProgress';

const storageKey = 'squad:composer-drafts:v1';
const draftSchema = z.object({
  text: z.string().check(z.maxLength(32_000)),
  mentions: z.array(z.string()),
  source: z.optional(z.object({ sourceTaskId: z.string(), artifactId: z.string(), name: z.string() })),
  target: z.string(),
  // Display only. Old sessions can have an identity without a caption.
  origin: z.optional(z.string()),
});
const roomSchema = z.object({
  newTask: z.boolean(),
  reply: z.optional(draftSchema),
  independent: z.optional(draftSchema),
});
type RoomDrafts = z.infer<typeof roomSchema>;
type Draft = z.infer<typeof draftSchema>;

function loadDrafts(): Record<string, RoomDrafts> {
  const drafts: Record<string, RoomDrafts> = {};
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '{}');
    for (const [roomId, item] of Object.entries(saved)) {
      const result = roomSchema.safeParse(item);
      if (result.success) drafts[roomId] = result.data;
    }
  } catch { /* Browser storage is optional. */ }
  return drafts;
}

/** Remember who the user started writing to, including a change from supplement to reply. */
export function useWorkspaceDrafts(roomId: string, task: WebTask | undefined, gate: WebBlocker | undefined,
  deletedRooms: DeletedRoom[] | undefined) {
  const [rooms, setRooms] = useState(loadDrafts);
  const room = rooms[roomId] ?? { newTask: false };
  const slot = room.newTask ? 'independent' : 'reply';
  const target = task ? JSON.stringify([task.id, task.phase === 'waitingHuman', gate?.id, gate?.version]) : '';
  const question = !gate?.operation && gate?.actions.some(action => action.id === 'reply') ? gate.question : undefined;
  const origin = question ? `原问题 · ${compactGoal(question)}` : task ? `原任务 · ${compactGoal(task.goal)}` : undefined;
  const draft: Draft = room[slot] ?? { text: '', mentions: [], target, origin };

  useEffect(() => {
    if (!deletedRooms?.length) return;
    setRooms(previous => {
      if (!deletedRooms.some(item => previous[item.roomId])) return previous;
      const next = { ...previous };
      for (const item of deletedRooms) delete next[item.roomId];
      return next;
    });
  }, [deletedRooms]);

  useEffect(() => {
    try {
      if (Object.keys(rooms).length) window.sessionStorage.setItem(storageKey, JSON.stringify(rooms));
      else window.sessionStorage.removeItem(storageKey);
    } catch { /* Keep drafts in memory if storage is disabled or full. */ }
  }, [rooms]);

  function save(next: RoomDrafts) {
    setRooms(previous => {
      const updated = { ...previous };
      if (next.newTask || next.reply || next.independent) updated[roomId] = next;
      else delete updated[roomId];
      return updated;
    });
  }
  function update(change: Partial<Draft>) {
    const next = { ...draft, ...change };
    save({ ...room, [slot]: next.text || next.source ? next : undefined });
  }
  function setMode(newTask: boolean) {
    save({ ...room, newTask });
  }
  function moveToRoom(id: string) {
    setRooms(previous => {
      const next = { ...previous, [id]: room };
      delete next[roomId];
      return next;
    });
  }
  function sent(id: string) {
    setRooms(previous => {
      const updated = { ...previous };
      const remaining = { ...previous[id], [slot]: undefined, newTask: false };
      if (remaining.reply || remaining.independent) updated[id] = remaining;
      else delete updated[id];
      return updated;
    });
  }
  return {
    draft, question, newTask: room.newTask, hasNewDraft: !!room.independent,
    changed: !room.newTask && !!draft.text.trim() && draft.target !== target,
    update, setMode, moveToRoom, sent,
    retarget: () => update({ target, origin }),
    convertToNew: () => { if (!room.independent) save({ newTask: true, independent: draft }); },
  };
}
