// Interactive 3D globe for the hero, drawn as a point cloud of the Earth:
// tens of thousands of points sampled from a map of the planet, land bright
// and sea faint, with a sweep of light that passes through every few seconds.
// Destinations are lime points; the chosen one carries a callout with its
// real coordinates that follows it as the globe turns.
//
// Exposes window.driftGlobe.focus(cityKey) and window.driftGlobe.addCity(cityKey, lat, lon).
// If three.js or WebGL is unavailable, the CSS fallback in styles.css stays visible.
(function () {
  const mount = document.getElementById("globe");
  if (!mount || !window.THREE) return;

  const CITY_COORDS = {
    Pune: { lat: 18.52, lon: 73.86 },
    Goa: { lat: 15.3, lon: 74.12 },
    // Popular destinations shown as quick picks (their places load when clicked)
    Paris: { lat: 48.857, lon: 2.352 },
    Tokyo: { lat: 35.676, lon: 139.65 },
    "New York City": { lat: 40.713, lon: -74.006 },
    Honolulu: { lat: 21.307, lon: -157.858 },
    Dubai: { lat: 25.205, lon: 55.271 },
    London: { lat: 51.507, lon: -0.128 },
    Bali: { lat: -8.41, lon: 115.189 },
    Sydney: { lat: -33.869, lon: 151.209 },
    "Rio de Janeiro": { lat: -22.907, lon: -43.173 },
    "Cape Town": { lat: -33.925, lon: 18.424 },
    Rome: { lat: 41.903, lon: 12.496 },
    Bangkok: { lat: 13.756, lon: 100.502 },
  };
  // Only used to tell land from sea; the map itself is never shown.
  const EARTH_MAP = "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_atmos_2048.jpg";

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch (err) {
    return;
  }

  // Colours come from the design tokens in styles.css (--point-lo, --point-mid,
  // --point-hi, --color-accent), read back through a 1px canvas so the page's
  // palette lives in one place.
  function tokenColour(name) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const pixel = document.createElement("canvas").getContext("2d");
    pixel.fillStyle = value || "gray";
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
    return new THREE.Color(r / 255, g / 255, b / 255);
  }
  const COLOURS = {
    lo: tokenColour("--point-lo"),
    mid: tokenColour("--point-mid"),
    hi: tokenColour("--point-hi"),
    found: tokenColour("--color-accent"),
  };

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  mount.appendChild(renderer.domElement);
  renderer.domElement.setAttribute("aria-hidden", "true");
  mount.classList.add("is-live");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.z = 3.6;

  const globe = new THREE.Group();
  scene.add(globe);

  function toVector(lat, lon, radius) {
    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lon + 180) * Math.PI) / 180;
    return new THREE.Vector3(
      -radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta)
    );
  }

  // ---------------------------------------------------------------------------
  // The point cloud
  // ---------------------------------------------------------------------------

  const small = window.matchMedia("(max-width: 720px)").matches;
  const CANDIDATES = small ? 60000 : 120000; // evenly spread over the sphere

  const pointMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uLo: { value: COLOURS.lo },
      uMid: { value: COLOURS.mid },
      uHi: { value: COLOURS.hi },
      uSweep: { value: 5 }, // y of the sweep plane; far away = off
      uSize: { value: small ? 1.5 : 1.7 },
      uPixelRatio: { value: renderer.getPixelRatio() },
    },
    vertexShader: `
      attribute float aLevel;
      uniform float uSweep;
      uniform float uSize;
      uniform float uPixelRatio;
      uniform vec3 uLo;
      uniform vec3 uMid;
      uniform vec3 uHi;
      varying vec3 vColour;
      varying float vAlpha;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vec4 view = viewMatrix * world;
        // colour by "height": sea low, land mid to high
        vec3 colour = aLevel < 0.5 ? mix(uLo, uMid, aLevel * 2.0) : mix(uMid, uHi, (aLevel - 0.5) * 2.0);
        // the sweep plane lifts the points it passes toward white
        float lift = 1.0 - smoothstep(0.0, 0.09, abs(world.y - uSweep));
        vColour = mix(colour, uHi, lift * 0.9);
        // soft depth fade: the far side of the globe recedes
        float facing = dot(normalize(world.xyz), normalize(cameraPosition));
        vAlpha = mix(0.12, 1.0, smoothstep(-0.35, 0.55, facing));
        gl_PointSize = uSize * uPixelRatio * (3.6 / -view.z) * (0.7 + 0.6 * aLevel + lift * 0.6);
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: `
      varying vec3 vColour;
      varying float vAlpha;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        if (dot(c, c) > 0.25) discard; // round points, hard edged: no glow
        gl_FragColor = vec4(vColour, vAlpha);
      }
    `,
  });

  let cloud = null;

  function buildCloud(isLand) {
    // Fibonacci sphere: evenly spread candidate points, kept on land, thinned at sea
    const positions = [];
    const levels = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < CANDIDATES; i++) {
      const y = 1 - (2 * (i + 0.5)) / CANDIDATES;
      const lat = (Math.asin(y) * 180) / Math.PI;
      let lon = ((i * golden * 180) / Math.PI) % 360;
      lon = lon > 180 ? lon - 360 : lon;
      // A random but repeatable pick per point, so the thinning makes no stripes
      const pick = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const chance = pick < 0 ? pick + 1 : pick;
      const sample = isLand(lat, lon);
      if (sample === null) {
        if (chance > 0.1) continue; // the sea is a faint sparse shell
        levels.push(0.06);
      } else {
        if (chance > 0.55) continue; // land at about half the candidate density
        levels.push(sample);
      }
      const v = toVector(lat, lon, 1);
      positions.push(v.x, v.y, v.z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("aLevel", new THREE.Float32BufferAttribute(levels, 1));
    if (cloud) {
      cloud.geometry.dispose();
      cloud.geometry = geometry;
    } else {
      cloud = new THREE.Points(geometry, pointMaterial);
      globe.add(cloud);
    }
  }

  // Until the map arrives (or if it never does), a plain sphere of points
  buildCloud(() => 0.3);

  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      buildCloud((lat, lon) => {
        const x = Math.min(canvas.width - 1, Math.floor(((lon + 180) / 360) * canvas.width));
        const y = Math.min(canvas.height - 1, Math.floor(((90 - lat) / 180) * canvas.height));
        const i = (y * canvas.width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (b > r + 20 && b > g + 8) return null; // sea
        const brightness = (r + g + b) / 765; // deserts and ice bright, forests dark
        return 0.32 + Math.min(1, brightness * 1.3) * 0.5;
      });
    } catch (err) {
      // The map could not be read; the plain sphere stays
    }
  };
  image.src = EARTH_MAP;

  // ---------------------------------------------------------------------------
  // Destinations: lime points, and a callout on the chosen one
  // ---------------------------------------------------------------------------

  const pins = {};
  const pinMaterial = new THREE.PointsMaterial({ color: COLOURS.found, size: small ? 0.05 : 0.045, sizeAttenuation: true });
  const activeMaterial = new THREE.PointsMaterial({ color: COLOURS.found, size: small ? 0.09 : 0.08, sizeAttenuation: true });

  function addCity(key, lat, lon) {
    if (pins[key] || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    CITY_COORDS[key] = { lat, lon };
    const position = toVector(lat, lon, 1.012);
    const geometry = new THREE.BufferGeometry().setFromPoints([position]);
    const point = new THREE.Points(geometry, pinMaterial);
    globe.add(point);
    pins[key] = { point, position };
  }

  Object.keys(CITY_COORDS).forEach((key) => addCity(key, CITY_COORDS[key].lat, CITY_COORDS[key].lon));

  const callout = document.createElement("div");
  callout.className = "globe-callout";
  callout.setAttribute("aria-hidden", "true");
  callout.innerHTML = '<span class="callout-leader"></span><span class="callout-body"><span class="callout-name"></span><span class="callout-coord"></span></span>';
  mount.appendChild(callout);
  const calloutName = callout.querySelector(".callout-name");
  const calloutCoord = callout.querySelector(".callout-coord");

  function formatCoord(lat, lon) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lon >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
  }

  // ---------------------------------------------------------------------------
  // Turning, dragging, tilting and focusing
  // ---------------------------------------------------------------------------

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TURN_SPEED = (Math.PI * 2) / 70; // one revolution in seventy seconds
  let rotX = 0.35;
  let rotY = 0;
  let targetX = 0.35;
  let targetY = 0;
  let tiltX = 0;
  let tiltY = 0;
  let activeKey = null;
  let dragging = false;
  let lastPointer = { x: 0, y: 0 };
  let pausedUntil = 0;
  let visible = true;

  function focus(key) {
    const pin = pins[key];
    if (!pin) return;
    if (activeKey && pins[activeKey]) pins[activeKey].point.material = pinMaterial;
    activeKey = key;
    pin.point.material = activeMaterial;
    calloutName.textContent = key;
    calloutCoord.textContent = formatCoord(CITY_COORDS[key].lat, CITY_COORDS[key].lon);

    // Spin the shortest way round so the city faces the camera
    const wanted = Math.atan2(-pin.position.x, pin.position.z);
    let delta = (wanted - targetY) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    targetY += delta;
    targetX = ((CITY_COORDS[key].lat * Math.PI) / 180) * 0.6;
    pausedUntil = performance.now() + 6000;
  }

  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", (event) => {
    dragging = true;
    lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    mount.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    targetY += (event.clientX - lastPointer.x) * 0.006;
    targetX = Math.max(-0.9, Math.min(0.9, targetX + (event.clientY - lastPointer.y) * 0.006));
    lastPointer = { x: event.clientX, y: event.clientY };
  });
  const endDrag = () => {
    dragging = false;
    pausedUntil = performance.now() + 2500;
    mount.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  // The pointer tilts the view a few degrees
  if (!reducedMotion && window.matchMedia("(hover: hover)").matches) {
    window.addEventListener("pointermove", (event) => {
      tiltY = ((event.clientX / window.innerWidth) - 0.5) * 0.12;
      tiltX = ((event.clientY / window.innerHeight) - 0.5) * 0.08;
    }, { passive: true });
  }

  function resize() {
    const size = mount.clientWidth;
    if (size) renderer.setSize(size, size, false);
  }
  resize();
  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(mount);
  else window.addEventListener("resize", resize);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => (visible = entries[0].isIntersecting)).observe(mount);
  }

  // The sweep passes every seven seconds and takes 2.4 seconds to cross
  const SWEEP_EVERY = 7000;
  const SWEEP_TAKES = 2400;
  const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const projected = new THREE.Vector3();
  let lastFrame = performance.now();

  function placeCallout() {
    const pin = activeKey && pins[activeKey];
    if (!pin) {
      callout.classList.remove("is-shown");
      return;
    }
    pin.point.updateMatrixWorld();
    projected.copy(pin.position).applyMatrix4(globe.matrixWorld);
    const facing = projected.clone().normalize().dot(camera.position.clone().normalize());
    projected.project(camera);
    const size = mount.clientWidth;
    const x = (projected.x * 0.5 + 0.5) * size;
    const y = (-projected.y * 0.5 + 0.5) * size;
    callout.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    callout.classList.toggle("is-shown", facing > 0.25);
    // On the right half, point the leader left so the label stays on screen
    callout.classList.toggle("is-left", x > size * 0.55);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (!visible) return;

    if (!dragging && !reducedMotion && now > pausedUntil) targetY += TURN_SPEED * dt;
    rotX += (targetX - rotX) * 0.08;
    rotY += (targetY - rotY) * 0.08;
    globe.rotation.x = rotX + tiltX;
    globe.rotation.y = rotY + tiltY;

    if (reducedMotion) {
      pointMaterial.uniforms.uSweep.value = 0.2; // one still frame, the sweep stopped mid-globe
    } else {
      const t = (now % SWEEP_EVERY) / SWEEP_TAKES;
      pointMaterial.uniforms.uSweep.value = t < 1 ? 1.15 - easeInOut(t) * 2.3 : 5;
    }

    renderer.render(scene, camera);
    placeCallout();
  }
  requestAnimationFrame(frame);

  window.driftGlobe = { focus, addCity };
})();
