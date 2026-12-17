// The globe's pictures, fetched and decoded off the main thread, once per
// visit. Home calls warmExplore() when the browser is idle (and the nav calls
// it on hover), so by the time someone opens Explore the Earth is ready.

const cache = new Map<string, Promise<ImageBitmap | HTMLImageElement>>();

export function loadTexture(url: string): Promise<ImageBitmap | HTMLImageElement> {
  let p = cache.get(url);
  if (!p) {
    p = typeof createImageBitmap === "function"
      ? fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(url)))).then((b) => createImageBitmap(b))
      : new Promise((res, rej) => {
          const img = new Image();
          img.decoding = "async";
          img.onload = () => img.decode().catch(() => undefined).then(() => res(img));
          img.onerror = rej;
          img.src = url;
        });
    // if the fast path fails (some browsers, low memory), load it the plain way instead
    p = p.catch(() => new Promise<HTMLImageElement>((res, rej) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = url;
    }));
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}

/** Sharp pictures for big screens, lighter ones first everywhere. */
export const TEX = {
  quick: ["/data/globe-day-2048.jpg", "/data/globe-night-2048.jpg"] as const,
  sharp: ["/data/globe-day-4096.jpg", "/data/globe-night-4096.jpg"] as const,
};

let warmed = false;
/** Get Explore's code and the globe's first pictures ready in the background. */
export function warmExplore() {
  if (warmed) return;
  warmed = true;
  import("../../pages/Explore").catch(() => { warmed = false; });
  TEX.quick.forEach((u) => loadTexture(u).catch(() => undefined));
  // and have the graphics card build the globe's shader ahead of time
  import("./GlobeGL").then((m) => m.prewarmGlobeShader()).catch(() => undefined);
}
