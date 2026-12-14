import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DeletedRoom, RoomSnapshot } from '../../src/web/contracts';

type Reading = { anchor: string; offset: number; through: string };
const key = (id: string) => `squad:reading:${id}`;

function stored(id: string): Reading | undefined {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key(id)) ?? 'null');
    if (typeof value?.anchor === 'string' && Number.isFinite(value.offset) && typeof value.through === 'string') return value;
  } catch { /* Reading positions also work without browser storage. */ }
}

function forget(id: string) {
  try { window.sessionStorage.removeItem(key(id)); } catch { /* Optional session storage. */ }
}

// Find the top visible message without measuring every message in a long conversation.
function firstVisible(rows: NodeListOf<HTMLElement>, top: number) {
  let start = 0, end = rows.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (rows[mid]!.getBoundingClientRect().bottom <= top) start = mid + 1;
    else end = mid;
  }
  return rows[start];
}

export function useRoomReading(roomId: string | null, snapshot: RoomSnapshot | null, deleted?: DeletedRoom[]) {
  const chat = useRef<HTMLDivElement>(null);
  const saved = useRef(new Map<string, Reading>());
  const [marker, setMarker] = useState<string>();
  const current = snapshot?.room.id === roomId ? roomId : null;
  const messages = snapshot?.messages ?? [];
  const last = messages.at(-1)?.id;
  const readIndex = marker ? messages.findIndex(message => message.id === marker) : -1;
  const unread = readIndex < 0 ? 0 : messages.length - readIndex - 1;

  useEffect(() => {
    for (const { roomId: id } of deleted ?? []) {
      saved.current.delete(id);
      forget(id);
    }
  }, [deleted]);

  // A send can settle after the user leaves its room.
  function latest(id: string) {
    const log = chat.current;
    if (!log || log.dataset.roomId !== id) return;
    if (saved.current.delete(id)) forget(id);
    setMarker(undefined);
    log.scrollTop = log.scrollHeight;
  }

  useLayoutEffect(() => {
    const log = chat.current;
    if (!log || !current || !last) {
      setMarker(undefined);
      return;
    }
    const positions = saved.current;
    const previous = positions.get(current) ?? stored(current);
    if (previous) positions.set(current, previous);
    const align = () => {
      const position = positions.get(current);
      if (!position) return latest(current);
      const rows = log.querySelectorAll<HTMLElement>('[data-message-id]');
      const anchor = Array.from(rows).find(row => row.dataset.messageId === position.anchor);
      if (!anchor) return latest(current);
      const delta = anchor.getBoundingClientRect().top - log.getBoundingClientRect().top - position.offset;
      if (Math.abs(delta) >= 1) log.scrollTop += delta;
      setMarker(position.through);
    };
    align();
    // Lazy Markdown and changes to the composer or panel width can reflow the log.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align);
    observer?.observe(log);
    if (log.firstElementChild) observer?.observe(log.firstElementChild);
    const persist = () => {
      const position = positions.get(current);
      if (!position) return;
      try { window.sessionStorage.setItem(key(current), JSON.stringify(position)); } catch { /* In-memory only. */ }
    };
    window.addEventListener('pagehide', persist);
    return () => {
      observer?.disconnect();
      window.removeEventListener('pagehide', persist);
      persist();
    };
  }, [current, last, messages.length]);

  function onScroll() {
    const log = chat.current;
    if (!log || !current || !last) return;
    if (log.scrollHeight - log.scrollTop - log.clientHeight < 2) return latest(current);
    const rows = log.querySelectorAll<HTMLElement>('[data-message-id]');
    const bounds = log.getBoundingClientRect();
    const anchor = firstVisible(rows, bounds.top);
    if (!anchor?.dataset.messageId) return;
    const previous = saved.current.get(current)?.through;
    let seen = previous ? messages.findIndex(message => message.id === previous) : -1;
    if (seen < 0) seen = messages.length - 1;
    while (rows[seen + 1] && rows[seen + 1]!.getBoundingClientRect().bottom <= bounds.bottom) seen++;
    const through = messages[seen]!.id;
    saved.current.set(current, { anchor: anchor.dataset.messageId, offset: anchor.getBoundingClientRect().top - bounds.top, through });
    setMarker(through);
  }

  function firstUnread() {
    const log = chat.current;
    const target = log?.querySelectorAll<HTMLElement>('[data-message-id]')[readIndex + 1];
    if (!log || !target) return;
    log.scrollTop += target.getBoundingClientRect().top - log.getBoundingClientRect().top;
    target.focus({ preventScroll: true });
    onScroll();
  }

  return { chat, onScroll, latest, firstUnread, unread, away: !!current && !!marker };
}
