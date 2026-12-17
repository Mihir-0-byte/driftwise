/**
 * Draws the reel's clips through one full-screen shader so the cuts between
 * them can be crafted rather than slid: the outgoing clip drifts away and
 * leans into a soft lens, the incoming one is poured in through a flowing,
 * noise-shaped seam that smears and splits the light where the two meet.
 * The cursor bends the glass a little and catches a highlight.
 *
 * Plain WebGL 1, no libraries. Frames are uploaded only when a clip has a new
 * one, and only for the one or two clips on screen.
 */

const vertex = /* glsl */ `
  attribute vec2 position;
  varying vec2 vUv;
  void main() { vUv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }
`;

const fragment = /* glsl */ `
  precision highp float;
  uniform sampler2D uA;
  uniform sampler2D uB;
  uniform vec2 uSizeA;
  uniform vec2 uSizeB;
  uniform vec2 uRes;
  uniform vec2 uMouse;   // -1..1, y down
  uniform float uP;      // 0..1 progress from A to B
  uniform float uTime;
  uniform float uVel;    // scroll speed, roughly 0..1
  uniform float uEnd;    // 0..1 the closing push-in
  uniform float uStyle;  // which cut: 0 ridge, 1 tide, 2 ripple, 3 sunlight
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

  // centred uv (-0.5..0.5) to texture uv with "object-fit: cover", mirrored at the edges
  vec2 cover(vec2 c, vec2 tex) {
    float rs = uRes.x / uRes.y, rt = tex.x / tex.y;
    vec2 s = rs > rt ? vec2(1.0, rt / rs) : vec2(rs / rt, 1.0);
    vec2 uv = c * s + 0.5;
    uv = 1.0 - abs(1.0 - mod(uv, 2.0));
    return vec2(uv.x, 1.0 - uv.y);
  }

  vec3 sampleSplit(sampler2D t, vec2 c, vec2 size, vec2 dir, float amt) {
    return vec3(
      texture2D(t, cover(c + dir * amt, size)).r,
      texture2D(t, cover(c, size)).g,
      texture2D(t, cover(c - dir * amt, size)).b
    );
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uRes.x / uRes.y;
    float p = clamp(uP, 0.0, 1.0);
    float pe = p * p * (3.0 - 2.0 * p);
    float e = sin(3.14159 * p);           // 0 at rest, 1 mid-cut

    // --- the glass: a slight parallax and a soft dent under the cursor
    vec2 m = vec2(uMouse.x, -uMouse.y) * 0.5 + 0.5;
    vec2 dm = (uv - m) * vec2(aspect, 1.0);
    float md = length(dm);
    vec2 c = uv - 0.5;
    c -= vec2(uMouse.x, -uMouse.y) * 0.006;
    c += (uv - m) * 0.018 * exp(-md * 5.0);

    // --- a lens that only appears while moving
    float r2 = dot(c * vec2(aspect, 1.0), c * vec2(aspect, 1.0));
    c *= 1.0 - e * 0.10 * r2 - uEnd * 0.06;

    // --- four cuts, one per arrival. Each sets: edge (B shows where edge > th),
    //     how both clips move (ca, cb), which way the seam smears (sd),
    //     how soft it is (w) and how much light it gives off (gain).
    float n = fbm(uv * vec2(2.6, 3.6) + vec2(uTime * 0.07, -uTime * 0.16));
    float th = mix(1.6, -0.6, pe);
    vec2 auv = (uv - 0.5) * vec2(aspect, 1.0);
    float edge, w = 0.09, gain = 1.0;
    vec2 ca, cb, sd;
    if (uStyle < 0.5) {
      // THE ALPS: a mountain ridge rises from below, the old view lifts away
      float ridge = (0.5 - abs(fract(uv.x * 2.1 + 0.18) - 0.5)) * 0.34
                  + (0.5 - abs(fract(uv.x * 5.3 + 0.6) - 0.5)) * 0.08
                  + (n - 0.5) * 0.16;
      edge = 1.05 - uv.y + ridge - 0.12;
      ca = c * (1.0 - 0.06 * pe) - vec2(0.0, pe * 0.10);
      cb = c * (1.0 + 0.12 * (1.0 - pe)) + vec2(0.0, (1.0 - pe) * 0.14);
      sd = vec2(0.0, 1.0);
      w = 0.05;
      gain = 1.1;
    } else if (uStyle < 1.5) {
      // THE COAST: a tide line washes in from the right
      float wave = sin(uv.y * 9.0 + uTime * 1.6 + n * 4.0) * 0.06 + sin(uv.y * 23.0 - uTime * 2.3) * 0.015;
      edge = uv.x + (n - 0.5) * 0.7 + wave + (uv.y - 0.5) * 0.22;
      ca = c * (1.0 - 0.10 * pe) + vec2(pe * 0.16, 0.0);
      cb = c * (1.0 + 0.18 * (1.0 - pe)) - vec2((1.0 - pe) * 0.16, 0.0);
      sd = vec2(1.0, (n - 0.5) * 1.4);
    } else if (uStyle < 2.5) {
      // VENICE: a ripple spreads from the middle, like a stone dropped in the canal
      float r = length(auv);
      edge = 1.0 - r * 1.6 + (n - 0.5) * 0.22 + sin(r * 26.0 - uTime * 2.4) * 0.022;
      vec2 rd = auv / max(r, 0.001);
      float ring = sin(r * 44.0 - uTime * 5.0) * 0.011 * e;
      ca = c * (1.0 - 0.14 * pe) + rd * ring;
      cb = c * (1.0 + 0.26 * (1.0 - pe)) + rd * ring;
      sd = -rd;
      w = 0.11;
      gain = 0.85;
    } else {
      // THE BAY: the old view burns away into sunlight
      float d = fbm(uv * vec2(3.0, 2.2) + vec2(uTime * 0.05, uTime * 0.02));
      edge = d * 1.25 + uv.x * 0.3 - 0.25;
      ca = c * (1.0 - 0.05 * pe) + vec2(pe * 0.04, 0.0);
      cb = c * (1.0 + 0.08 * (1.0 - pe)) - vec2((1.0 - pe) * 0.04, 0.0);
      sd = vec2(0.0);
      w = 0.15;
      gain = 1.5;
    }
    float mask = smoothstep(th - w, th + w, edge);  // 1 shows B
    float seam = 1.0 - abs(mask * 2.0 - 1.0);
    seam *= seam;
    // liquid smear across the seam
    ca += sd * seam * 0.06;
    cb -= sd * seam * 0.06;

    float split = seam * 0.010 + e * 0.002 + uVel * 0.006;
    vec2 dir = normalize(vec2(1.0, (uv.y - 0.5) * 0.6));
    vec3 a = sampleSplit(uA, ca, uSizeA, dir, split);
    vec3 b = p > 0.0 ? sampleSplit(uB, cb, uSizeB, dir, split) : a;
    vec3 col = mix(a, b, mask);

    // --- light caught in the seam, and on the glass under the cursor
    float dEdge = abs(edge - th);
    float glow = e * gain * (exp(-dEdge * 4.5) * 0.24 + exp(-dEdge * 26.0) * 0.22);
    // tinted by the incoming clip, so it reads as light through water, not a spark
    vec3 tint = texture2D(uB, cover(cb - sd * 0.06, uSizeB)).rgb;
    vec3 light = mix(vec3(1.0, 0.95, 0.88), tint * 1.8 + 0.12, 0.65);
    col += light * glow * (1.0 - col * 0.5);
    // the bay's cut also floods the frame with a little sun
    if (uStyle > 2.5) col += vec3(1.0, 0.9, 0.74) * e * 0.12 * (1.0 - col * 0.5);
    col += vec3(1.0, 0.95, 0.9) * exp(-md * 2.6) * 0.07;

    // vignette and grain
    col *= 1.0 - 0.28 * smoothstep(0.35, 1.05, length((uv - 0.5) * vec2(aspect * 0.8, 1.0)));
    col += (hash(uv * uRes + fract(uTime) * 97.0) - 0.5) * 0.035;
    gl_FragColor = vec4(col, 1.0);
  }
`;

export interface ReelState {
  /** index of the outgoing clip */
  a: number;
  /** index of the incoming clip */
  b: number;
  /** 0..1 progress between them */
  p: number;
  /** 0..1 closing push-in */
  end: number;
  vel: number;
  mx: number;
  my: number;
}

export function startReelGL(canvas: HTMLCanvasElement, videos: HTMLVideoElement[], state: ReelState, dprCap: number) {
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: "high-performance" });
  if (!gl) return null;

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "position");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const u = (name: string) => gl.getUniformLocation(prog, name);
  const U = {
    A: u("uA"), B: u("uB"), sizeA: u("uSizeA"), sizeB: u("uSizeB"), res: u("uRes"),
    mouse: u("uMouse"), p: u("uP"), time: u("uTime"), vel: u("uVel"), end: u("uEnd"), style: u("uStyle"),
  };
  gl.uniform1i(U.A, 0);
  gl.uniform1i(U.B, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  // one texture per clip, filled once it has a frame
  const tex = videos.map(() => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([13, 15, 31, 255]));
    return t;
  });
  const size = videos.map(() => [16, 9]);
  const fresh = videos.map(() => true);
  const lastTime = videos.map(() => -1);
  const hasRVFC = "requestVideoFrameCallback" in HTMLVideoElement.prototype;

  // only re-upload when the clip has actually moved on to a new frame
  type RVFC = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
  videos.forEach((v, i) => {
    const vv = v as RVFC;
    if (hasRVFC) {
      const tick = () => { fresh[i] = true; vv.requestVideoFrameCallback!(tick); };
      vv.requestVideoFrameCallback(tick);
    }
  });
  const upload = (i: number, unit: number) => {
    const v = videos[i];
    gl.activeTexture(unit === 0 ? gl.TEXTURE0 : gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex[i]);
    if (v.readyState < 2) return;
    const changed = hasRVFC ? fresh[i] : v.currentTime !== lastTime[i];
    if (!changed) return;
    fresh[i] = false;
    lastTime[i] = v.currentTime;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
    size[i] = [v.videoWidth || 16, v.videoHeight || 9];
  };

  let w = 0, h = 0;
  const resize = () => {
    const dpr = Math.max(1, Math.min(devicePixelRatio || 1, dprCap));
    const cw = Math.round(canvas.clientWidth * dpr), ch = Math.round(canvas.clientHeight * dpr);
    if (cw !== w || ch !== h) { w = canvas.width = cw; h = canvas.height = ch; gl.viewport(0, 0, w, h); }
  };

  let raf = 0, running = false;
  const t0 = performance.now();
  const frame = () => {
    raf = requestAnimationFrame(frame);
    resize();
    const { a, b, p } = state;
    upload(a, 0);
    if (p > 0) upload(b, 1);
    else { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[a]); }
    gl.uniform2f(U.sizeA, size[a][0], size[a][1]);
    gl.uniform2f(U.sizeB, size[b][0], size[b][1]);
    gl.uniform2f(U.res, w, h);
    gl.uniform2f(U.mouse, state.mx, state.my);
    gl.uniform1f(U.p, p);
    gl.uniform1f(U.time, (performance.now() - t0) / 1000);
    gl.uniform1f(U.vel, state.vel);
    gl.uniform1f(U.end, state.end);
    gl.uniform1f(U.style, Math.max(0, b - 1));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    start() { if (!running) { running = true; raf = requestAnimationFrame(frame); } },
    stop() { running = false; cancelAnimationFrame(raf); },
    destroy() {
      running = false;
      cancelAnimationFrame(raf);
      tex.forEach((t) => gl.deleteTexture(t));
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
