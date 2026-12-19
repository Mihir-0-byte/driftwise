import { createStore, useStore } from "../lib/store";
import { readJSON, writeJSON } from "./storage";
import { call } from "./http";
import { createFavSync } from "./favsync";
import { notify } from "./notices";
import { findDestination } from "../data/destinations";

const favorites = createStore<string[]>(readJSON("favorites", []), (v) => writeJSON("favorites", v));

export function useFavorites() {
  return useStore(favorites);
}

let signedOut = () => {};
/** account.ts says what to do when the sign-in has run out */
export const onFavoritesSignedOut = (run: () => void) => { signedOut = run; };

/** Keeps the hearts the same on every device while someone is signed in (favsync.ts) */
export const favSync = createFavSync({
  call,
  get: favorites.get,
  set: (list) => favorites.set(list),
  read: readJSON,
  write: writeJSON,
  onSignedOut: () => signedOut(),
  onRefused: (id, message) => notify({ tone: "problem", text: `${findDestination(id)?.name ?? "That place"} wasn't saved. ${message}`.trim() }),
  later: (run, ms) => window.setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer),
});

export const toggleFavorite = (id: string) => favSync.toggle(id);
