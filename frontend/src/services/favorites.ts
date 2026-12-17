import { createStore, useStore } from "../lib/store";
import { readJSON, writeJSON } from "./storage";

const favorites = createStore<string[]>(readJSON("favorites", []), (v) => writeJSON("favorites", v));

export function useFavorites() {
  return useStore(favorites);
}

export function toggleFavorite(id: string) {
  favorites.set((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
}
