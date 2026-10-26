// Interactive 3D globe for the hero.
// Exposes window.driftGlobe.focus(cityKey) and window.driftGlobe.addCity(cityKey, lat, lon).
// If three.js or WebGL is unavailable, the CSS fallback sphere stays visible.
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
  const EARTH_TEXTURE = "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_atmos_2048.jpg";
  const PIN_COLOR = 0xff5a3c;
  const PIN_ACTIVE_COLOR = 0xffc145;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch (err) {
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  mount.appendChild(renderer.domElement);
  mount.classList.add("is-live");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.z = 3.4;

  scene.add(new THREE.AmbientLight(0xffffff, 0.8));
  const sun = new THREE.DirectionalLight(0xffffff, 0.85);
  sun.position.set(-2, 1.5, 3);
  scene.add(sun);

  const globe = new THREE.Group();
  scene.add(globe);

  // The satellite map has near-black oceans. Repaint them sky blue and lift the land
  // so the globe suits a light page. Returns null if the canvas can't be read.
  function brighten(image) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = pixels.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (b > r + 20 && b > g + 8) {
          const depth = 0.85 + (b / 255) * 0.4;
          d[i] = Math.min(255, 70 * depth);
          d[i + 1] = Math.min(255, 172 * depth);
          d[i + 2] = Math.min(255, 238 * depth);
        } else {
          d[i] = Math.min(255, r * 1.4 + 18);
          d[i + 1] = Math.min(255, g * 1.4 + 18);
          d[i + 2] = Math.min(255, b * 1.4 + 18);
        }
      }
      ctx.putImageData(pixels, 0, 0);
      return new THREE.CanvasTexture(canvas);
    } catch (err) {
      return null;
    }
  }

  const earthMaterial =new THREE.MeshPhongMaterial({ color: 0x3aa0e8, shininess: 14 });
  globe.add(new THREE.Mesh(new THREE.SphereGeometry(1, 64, 64), earthMaterial));

  new THREE.TextureLoader().load(
    EARTH_TEXTURE,
    (source) => {
      const texture = brighten(source.image) || source;
      texture.encoding = THREE.sRGBEncoding;
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      earthMaterial.map = texture;
      earthMaterial.color.set(0xffffff);
      // Self-light the map a little so the oceans stay bright against the light page.
      earthMaterial.emissive.set(0xffffff);
      earthMaterial.emissiveMap = texture;
      earthMaterial.emissiveIntensity = 0.35;
      earthMaterial.needsUpdate = true;
    },
    undefined,
    () => {
      // No texture: draw a latitude/longitude grid so the sphere still reads as a globe.
      const grid = new THREE.Mesh(
        new THREE.SphereGeometry(1.002, 24, 16),
        new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.35 })
      );
      globe.add(grid);
    }
  );

  // Atmosphere rim
  scene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(1.07, 48, 48),
      new THREE.MeshBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.22, side: THREE.BackSide })
    )
  );

  function toVector(lat, lon, radius) {
    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lon + 180) * Math.PI) / 180;
    return new THREE.Vector3(
      -radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta)
    );
  }

  const pins = {};

  // Pin a city on the globe. Built-in cities are pinned at start; cities the
  // the travel guide finds are added later with their coordinates.
  function addCity(key, lat, lon) {
    if (pins[key] || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    CITY_COORDS[key] = { lat, lon };
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.028, 16, 16), new THREE.MeshBasicMaterial({ color: PIN_COLOR }));
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.028, 16, 16),
      new THREE.MeshBasicMaterial({ color: PIN_COLOR, transparent: true, opacity: 0.35 })
    );
    const position = toVector(lat, lon, 1.01);
    core.position.copy(position);
    halo.position.copy(position);
    globe.add(core, halo);
    pins[key] = { core, halo, position };
  }

  Object.keys(CITY_COORDS).forEach((key) => addCity(key, CITY_COORDS[key].lat, CITY_COORDS[key].lon));

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let rotX = 0.3;
  let rotY = 0;
  let targetX = 0.3;
  let targetY = 0;
  let activeKey = null;
  let dragging = false;
  let lastPointer = { x: 0, y: 0 };
  let pausedUntil = 0;
  let visible = true;

  function focus(key) {
    const pin = pins[key];
    if (!pin) return;
    activeKey = key;
    Object.keys(pins).forEach((k) => {
      const color = k === key ? PIN_ACTIVE_COLOR : PIN_COLOR;
      pins[k].core.material.color.set(color);
      pins[k].halo.material.color.set(color);
    });

    // Spin the shortest way round so the city faces the camera.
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

  function frame(now) {
    requestAnimationFrame(frame);
    if (!visible) return;

    if (!dragging && !reducedMotion && now > pausedUntil) targetY += 0.0025;
    rotX += (targetX - rotX) * 0.08;
    rotY += (targetY - rotY) * 0.08;
    globe.rotation.x = rotX;
    globe.rotation.y = rotY;

    Object.keys(pins).forEach((key, i) => {
      const pulse = reducedMotion ? 0.5 : (now / 1400 + i * 0.25) % 1;
      const boost = key === activeKey ? 1.5 : 1;
      pins[key].core.scale.setScalar(boost);
      pins[key].halo.scale.setScalar(boost * (1 + pulse * 2.4));
      pins[key].halo.material.opacity = 0.4 * (1 - pulse);
    });

    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  window.driftGlobe = { focus, addCity };
})();
