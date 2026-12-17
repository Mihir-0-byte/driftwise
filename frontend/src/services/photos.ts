import photos from "../data/photos.json";
import type { Photo } from "../types";

const LIST = photos as Record<string, Photo>;
// bump when photo files change, so browsers fetch the new ones instead of cached copies
const V = "?v=2";

/** Local, compressed copies of each destination photo, in three widths. */
export function photoFor(id: string) {
  const p = LIST[id];
  if (!p) return null;
  return {
    src: `/photos/${id}-1280.webp${V}`,
    srcSet: `/photos/${id}-640.webp${V} 640w, /photos/${id}-1280.webp${V} 1280w, /photos/${id}-1920.webp${V} 1920w`,
    ratio: p.width && p.height ? p.width / p.height : 1.5,
    credit: p.credit,
    page: p.page,
  };
}
