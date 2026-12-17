/**
 * The night globe, drawn by one full-screen shader (WebGL 2): each pixel's
 * ray is traced against a perfect sphere, so the edge and the air around it
 * are smooth at any size. City lights (NASA Black Marble) on the night side,
 * Blue Marble daylight on a thin crescent, a blue rim of atmosphere and the
 * sun just breaking over the horizon. Stars behind.
 */

const VS = /* glsl */ `#version 300 es
  in vec2 aPos;
  out vec2 vNdc;
  void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FS = /* glsl */ `#version 300 es
  precision highp float;
  in vec2 vNdc;
  uniform sampler2D uDay;
  uniform sampler2D uNight;
  uniform mat3 uRot;      // globe orientation (local → view)
  uniform vec3 uSun;      // direction to the sun, view space
  uniform float uAspect;
  uniform float uTanHalf;
  uniform float uDist;    // camera distance from the globe's centre
  uniform vec2 uShift;    // where the globe sits on screen (world units)
  uniform float uTime;
  uniform float uReady;   // fades the textures in once loaded
  out vec4 outColor;

  float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

  vec3 stars(vec3 rd) {
    // directions → a grid on a cube-ish projection; one star per cell, most cells empty
    vec2 p = vec2(atan(rd.x, -rd.z), rd.y) * vec2(140.0, 140.0);
    vec2 c = floor(p), f = fract(p) - 0.5;
    float h = hash(c);
    if (h < 0.93) return vec3(0.0);
    vec2 o = vec2(hash(c + 7.1), hash(c + 3.7)) - 0.5;
    float d = length(f - o * 0.7);
    float tw = 0.75 + 0.25 * sin(uTime * (1.0 + h * 3.0) + h * 40.0);
    float b = smoothstep(0.09, 0.0, d) * (h - 0.93) * 14.0 * tw;
    return mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.9, 0.78), hash(c + 1.3)) * b;
  }

  void main() {
    vec3 ro = vec3(-uShift.x, -uShift.y, uDist);
    vec3 rd = normalize(vec3(vNdc.x * uAspect * uTanHalf, vNdc.y * uTanHalf, -1.0));
    float b = dot(ro, rd);
    float c = dot(ro, ro) - 1.0;
    float disc = b * b - c;
    vec3 sun = normalize(uSun);
    vec3 col = vec3(0.0);
    float hit = 0.0;
    vec3 airCol = vec3(0.28, 0.52, 1.0);

    // closest the ray comes to the centre: drives the glow of air around the limb
    float tc = -b;
    vec3 pc = ro + rd * tc;
    float dc = length(pc);

    if (disc > 0.0) {
      hit = 1.0;
      float t = -b - sqrt(disc);
      vec3 p = ro + rd * t;
      vec3 n = normalize(p);
      vec3 l = transpose(uRot) * n;                       // back into the globe's own frame
      float lat = asin(clamp(l.y, -1.0, 1.0));
      float lng = atan(l.x, l.z);
      vec2 uv = vec2(lng / 6.2831853 + 0.5, 0.5 - lat / 3.1415927);

      vec3 day = texture(uDay, uv).rgb;
      vec3 night = texture(uNight, uv).rgb;
      float dl = dot(n, sun);
      float lit = smoothstep(-0.08, 0.25, dl);
      // daylight: the Blue Marble, sunlit, with a glint off the sea
      vec3 dayCol = day * (0.15 + 1.25 * max(dl, 0.0));
      float sea = smoothstep(0.02, 0.12, day.b - day.r);
      vec3 h = normalize(sun - rd);
      dayCol += vec3(1.0, 0.92, 0.8) * pow(max(dot(n, h), 0.0), 60.0) * sea * 0.9 * step(0.0, dl);
      // night: city lights glow warm, the land faintly moonlit
      vec3 lights = pow(night, vec3(1.3)) * vec3(1.6, 1.28, 0.85) * 2.1;
      vec3 nightCol = lights + night * vec3(0.1, 0.13, 0.22);
      col = mix(nightCol, dayCol, lit) * uReady;
      // a warm line where day turns to night
      col += vec3(1.0, 0.45, 0.15) * exp(-abs(dl - 0.02) * 26.0) * 0.18 * uReady;
      // air seen edge-on: a blue rim, brighter toward the sun
      float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
      col += airCol * fres * (0.25 + 1.4 * smoothstep(-0.3, 0.6, dl));
    } else {
      col = stars(rd);
    }

    // glow of the atmosphere beyond the edge
    if (tc > 0.0) {
      float g = exp(-max(dc - 1.0, 0.0) * 38.0) * step(0.999, dc);
      float side = smoothstep(-0.4, 0.7, dot(normalize(pc), sun));
      col += airCol * g * (0.18 + 1.2 * side);
      // the sun breaking over the limb: a bright point with a soft haze and streak
      float s = max(dot(rd, sun), 0.0);
      float flare = pow(s, 2200.0) * 6.0 + pow(s, 260.0) * 0.6 + pow(s, 40.0) * 0.12;
      float behind = smoothstep(0.995, 1.03, dc);            // only where the globe isn't in the way
      col += vec3(1.0, 0.93, 0.82) * flare * behind;
      col += vec3(1.0, 0.85, 0.65) * exp(-abs(dc - 1.0) * 60.0) * pow(s, 18.0) * 1.6;
    }

    // gentle filmic curve
    col = 1.0 - exp(-col * 1.15);
    col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) * 0.012;
    // transparent around the globe, so it can sit on any dark background
    outColor = vec4(col, hit > 0.5 ? 1.0 : clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0));
  }
`;

export interface GlobeView {
  /** degrees: the longitude/latitude facing the viewer */
  lng: number;
  lat: number;
}

export function rotationFor(v: GlobeView) {
  // R = Rx(lat) · Ry(-lng), column-major for GLSL
  const a = (-v.lng * Math.PI) / 180, t = (v.lat * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(t), st = Math.sin(t);
  // Ry(a): [ca 0 sa; 0 1 0; -sa 0 ca]; Rx(t): [1 0 0; 0 ct -st; 0 st ct]
  const m = [
    [ca, 0, sa],
    [st * sa, ct, -st * ca],
    [-ct * sa, st, ct * ca],
  ];
  return m; // rows
}

export const GLOBE = { dist: 4.3, fov: 0.62 };

export function createGlobe(canvas: HTMLCanvasElement, dprCap: number) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
  if (!gl) return null;
  const mk = (t: number, s: string) => {
    const sh = gl.createShader(t)!;
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
    return sh;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, mk(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, mk(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = Object.fromEntries(
    ["uDay", "uNight", "uRot", "uSun", "uAspect", "uTanHalf", "uDist", "uShift", "uTime", "uReady"].map((n) => [n, gl.getUniformLocation(prog, n)])
  );

  const blank = (unit: number) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  };
  const tex = [blank(0), blank(1)];
  const an = gl.getExtension("EXT_texture_filter_anisotropic");
  function setTexture(unit: 0 | 1, img: TexImageSource) {
    gl!.activeTexture(gl!.TEXTURE0 + unit);
    gl!.bindTexture(gl!.TEXTURE_2D, tex[unit]);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, img);
    gl!.generateMipmap(gl!.TEXTURE_2D);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR_MIPMAP_LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.REPEAT);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    if (an) gl!.texParameterf(gl!.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl!.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  }
  gl.uniform1i(U.uDay, 0);
  gl.uniform1i(U.uNight, 1);

  let quality = Math.max(1, Math.min(devicePixelRatio || 1, dprCap));
  let w = 0, h = 0;
  const size = { cssW: 1, cssH: 1 };

  let dist = GLOBE.dist;
  function render(o: { rot: number[][]; sun: [number, number, number]; shift: [number, number]; time: number; ready: number; dist?: number }) {
    dist = o.dist ?? GLOBE.dist;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    size.cssW = cw;
    size.cssH = ch;
    const pw = Math.round(cw * quality), ph = Math.round(ch * quality);
    if (pw !== w || ph !== h) { w = canvas.width = pw; h = canvas.height = ph; gl!.viewport(0, 0, w, h); }
    const r = o.rot;
    // column-major mat3 from rows
    gl!.uniformMatrix3fv(U.uRot, false, [r[0][0], r[1][0], r[2][0], r[0][1], r[1][1], r[2][1], r[0][2], r[1][2], r[2][2]]);
    gl!.uniform3fv(U.uSun, o.sun);
    gl!.uniform1f(U.uAspect, cw / Math.max(1, ch));
    gl!.uniform1f(U.uTanHalf, Math.tan(GLOBE.fov / 2));
    gl!.uniform1f(U.uDist, dist);
    gl!.uniform2fv(U.uShift, o.shift);
    gl!.uniform1f(U.uTime, o.time);
    gl!.uniform1f(U.uReady, o.ready);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  }

  /** Globe point (lat/lng) → screen CSS px, and whether it faces the viewer. */
  function project(rot: number[][], shift: [number, number], lat: number, lng: number, lift = 1.0) {
    const la = (lat * Math.PI) / 180, lo = (lng * Math.PI) / 180;
    const l = [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
    const p = rot.map((row) => (row[0] * l[0] + row[1] * l[1] + row[2] * l[2]) * lift);
    const x = p[0] + shift[0], y = p[1] + shift[1], z = p[2];
    const depth = dist - z;
    const t = Math.tan(GLOBE.fov / 2), aspect = size.cssW / Math.max(1, size.cssH);
    const nx = x / depth / (t * aspect), ny = y / depth / t;
    // facing: surface normal against the direction to the camera
    const cx = -shift[0], cy = -shift[1];
    const vx = cx - x + shift[0], vy = cy - y + shift[1], vz = dist - z;
    const facing = (p[0] * vx + p[1] * vy + p[2] * vz) / Math.hypot(vx, vy, vz);
    return { x: (nx * 0.5 + 0.5) * size.cssW, y: (0.5 - ny * 0.5) * size.cssH, facing };
  }

  return {
    render,
    project,
    setTexture,
    setQuality(dir: number) {
      const max = Math.max(1, Math.min(devicePixelRatio || 1, dprCap));
      quality = Math.max(1, Math.min(max, quality + dir * 0.125));
    },
    destroy() {
      tex.forEach((t) => gl!.deleteTexture(t));
      gl!.deleteBuffer(buf);
      gl!.deleteProgram(prog);
      gl!.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/**
 * Build the globe's shader once in the background, on a tiny hidden canvas,
 * so the graphics driver has it ready (and cached) before Explore opens.
 * The first build of a big shader can take seconds on built-in graphics;
 * this moves that wait to a moment when nothing is happening. Uses the
 * browser's parallel compile when it has it, so the page never freezes.
 */
export function prewarmGlobeShader(): Promise<void> {
  return new Promise((done) => {
    let canvas: HTMLCanvasElement | null = document.createElement("canvas");
    canvas.width = canvas.height = 2;
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (!gl) return done();
    const par = gl.getExtension("KHR_parallel_shader_compile") as { COMPLETION_STATUS_KHR: number } | null;
    const mk = (t: number, s: string) => { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, mk(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    const finish = () => {
      // one tiny draw, so the driver also builds the final GPU code for it
      try {
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.useProgram(prog);
          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
          const loc = gl.getAttribLocation(prog, "aPos");
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.finish();
        }
      } catch { /* warming is only a head start */ }
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas = null;
      done();
    };
    if (!par) return void setTimeout(finish, 0);
    const poll = () => (gl.getProgramParameter(prog, par.COMPLETION_STATUS_KHR) ? finish() : setTimeout(poll, 60));
    poll();
  });
}
