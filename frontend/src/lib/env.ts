// What the visitor's device can handle, checked once.

// Respect the visitor's "reduce motion" setting. Adding ?motion=full to the
// address shows the full animated version anyway (remembered for the visit);
// ?motion=reduced switches it back.
function motionOverride(): "full" | "reduced" | null {
  if (typeof window === "undefined") return null;
  const asked = new URLSearchParams(window.location.search).get("motion");
  if (asked === "full" || asked === "reduced") sessionStorage.setItem("driftwise:motion", asked);
  const saved = sessionStorage.getItem("driftwise:motion");
  return saved === "full" || saved === "reduced" ? saved : null;
}

export const prefersReducedMotion = () => {
  const o = motionOverride();
  if (o) return o === "reduced";
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
};

let webgl: boolean | null = null;
export function canUseWebGL() {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement("canvas");
    webgl = !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    webgl = false;
  }
  return webgl;
}

let gpuName: string | null = null;
function gpu() {
  if (gpuName !== null) return gpuName;
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    gpuName = (info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "").toLowerCase();
  } catch {
    gpuName = "";
  }
  return gpuName;
}

/**
 * Phones, low-memory devices and built-in (integrated) graphics get a lighter
 * 3D scene: fewer points, no extra smoothing, 30 frames a second.
 */
export function isLowPower() {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const g = gpu();
  const integrated = /intel|uhd|iris|mali|adreno|powervr|swiftshader|llvmpipe|microsoft basic/.test(g);
  return (
    integrated ||
    window.innerWidth < 768 ||
    (nav.deviceMemory !== undefined && nav.deviceMemory <= 4) ||
    (navigator.hardwareConcurrency ?? 8) <= 4
  );
}

export const isTouch = () => typeof window !== "undefined" && window.matchMedia("(hover: none), (pointer: coarse)").matches;
