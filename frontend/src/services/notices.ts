// Short messages at the bottom of the page ("You're signed out").
// Shown by components/Notices.tsx.
import { createStore, useStore } from "../lib/store";

export interface Notice {
  id: number;
  tone: "good" | "info" | "problem";
  text: string;
  /** A link or button, for example "Sign in" */
  action?: { label: string; to?: string; run?: () => void };
  /** Important ones stay until they're closed */
  stay?: boolean;
}

const notices = createStore<Notice[]>([]);
export const useNotices = () => useStore(notices);
let next = 1;

export function notify(n: Omit<Notice, "id">) {
  const id = next++;
  // (the same message twice would only be noise; and never more than three at once)
  notices.set((list) => [...list.filter((x) => x.text !== n.text), { ...n, id }].slice(-3));
  if (!n.stay) setTimeout(() => dismiss(id), 7000);
  return id;
}

export const dismiss = (id: number) => notices.set((list) => list.filter((n) => n.id !== id));
