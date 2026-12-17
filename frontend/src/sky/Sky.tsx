import { useEffect, useRef } from "react";
import { canUseWebGL } from "../lib/env";

/**
 * Volumetric-looking clouds from one full-screen shader. Drawn at a fraction
 * of screen resolution (clouds are soft, so nobody can tell) and only while
 * the canvas is on screen and the tab is visible.
 *
 * Pages steer it through the `control` object: density 0 = clear sky, 1 = solid cloud.
 */
export interface SkyControl {
  density: number;
  /** 0–1 how warm the light is (sunrise tint on cloud edges) */
  warmth: number;
  /** extra wind speed, e.g. while scrolling */
  gust: number;
}

const vertex = /* glsl */ `
  attribute vec2 position;
  varying vec2 vUv;
  void main() { vUv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }
`;

const fragment = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uDensity;
  uniform float uWarmth;
  uniform vec2 uPointer;
  uniform vec2 uRes;
  varying vec2 vUv;

  float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
    for (int i = 0; i < 4; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
    return v;
  }

  // One layer of cloud: coverage from density, a lit top and a shaded belly
  vec4 layer(vec2 uv, float scale, float speed, float depth) {
    vec2 p = uv * scale + vec2(uTime * speed, uTime * speed * 0.15) + uPointer * depth;
    float n = fbm(p + fbm(p * 0.5 + uTime * 0.02) * 0.8);
    float cover = mix(0.78, 0.18, uDensity);
    float a = smoothstep(cover, cover + 0.28, n);
    float lit = smoothstep(cover, cover + 0.5, fbm(p + vec2(0.0, 0.06)));
    vec3 shade = mix(vec3(0.72, 0.76, 0.92), vec3(1.0), lit);
    vec3 warm = mix(shade, vec3(1.0, 0.86, 0.74), uWarmth * (1.0 - lit) * 0.7);
    return vec4(warm, a);
  }

  void main() {
    vec2 uv = vUv;
    uv.x *= uRes.x / uRes.y;
    vec4 far = layer(uv, 1.6, 0.012, 0.04);
    vec4 near = layer(uv + 7.3, 2.6, 0.03, 0.12);
    vec3 col = mix(far.rgb, near.rgb, near.a);
    float a = 1.0 - (1.0 - far.a * 0.85) * (1.0 - near.a);
    gl_FragColor = vec4(col * a, a);
  }
`;

export default function Sky({ control, className = "", resolution = 0.45 }: { control: SkyControl; className?: string; resolution?: number }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || !canUseWebGL()) return;
    // Plain WebGL: one triangle pair and one shader, no 3D library needed
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    el.appendChild(canvas);
    const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true, powerPreference: "low-power" });
    if (!gl) { canvas.remove(); return; }
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.remove(); return; }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "position");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uTime = u("uTime"), uDensity = u("uDensity"), uWarmth = u("uWarmth"), uPointer = u("uPointer"), uRes = u("uRes");
    gl.clearColor(0, 0, 0, 0);

    const state = { time: Math.random() * 100, density: control.density, warmth: control.warmth, px: 0, py: 0, tx: 0, ty: 0 };
    const scale = Math.min(window.devicePixelRatio || 1, 2) * resolution;
    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, w, h);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const onMove = (e: PointerEvent) => { state.tx = e.clientX / innerWidth - 0.5; state.ty = e.clientY / innerHeight - 0.5; };
    addEventListener("pointermove", onMove, { passive: true });

    let visible = true, raf = 0, last = performance.now();
    function loop(t: number) {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      state.time += dt * (1 + control.gust);
      state.density += (control.density - state.density) * Math.min(1, dt * 4);
      state.warmth += (control.warmth - state.warmth) * Math.min(1, dt * 2);
      state.px += (state.tx - state.px) * Math.min(1, dt * 3);
      state.py += (state.ty - state.py) * Math.min(1, dt * 3);
      control.gust *= 0.94;
      gl!.uniform1f(uTime, state.time);
      gl!.uniform1f(uDensity, state.density);
      gl!.uniform1f(uWarmth, state.warmth);
      gl!.uniform2f(uPointer, state.px, state.py);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      gl!.drawArrays(gl!.TRIANGLES, 0, 6);
      raf = requestAnimationFrame(loop);
    }
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
    });
    io.observe(el);
    raf = requestAnimationFrame(loop);
    const onVis = () => { if (!document.hidden && visible && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    };
  }, [control, resolution]);

  return (
    <div ref={host} className={`pointer-events-none ${className}`} aria-hidden="true">
      {/* Without WebGL: soft painted clouds */}
      {!canUseWebGL() && (
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_40%_25%_at_20%_70%,#fff_0%,transparent_70%),radial-gradient(ellipse_45%_22%_at_75%_30%,#fff_0%,transparent_70%),radial-gradient(ellipse_30%_20%_at_55%_85%,#fff_0%,transparent_70%)] opacity-80" />
      )}
    </div>
  );
}
