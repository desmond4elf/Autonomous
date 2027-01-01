// Splash animation: the logo's two diamond pieces orbit each other like a Ferris
// wheel seen in 3D. The orbit plane stands perpendicular to the screen and contains
// a random axis on screen chosen each launch, so the pieces travel back and
// forth along that angle while one passes in front (nearer, larger) and the
// other passes behind. The orbit loops continuously, in one direction, for as long
// as the splash is shown. The window is transparent.
import * as THREE from 'three';
import leftUrl from '../src/assets/logo-part-left.png';
import rightUrl from '../src/assets/logo-part-right.png';
import fullUrl from '../src/assets/icon-512.png';

// Geometry of the 512px source logo (see scripts/split_logo.py).
const SRC = 512;
const LEFT_AXIS = 176;
const RIGHT_AXIS = 336;
const PLANE = 200; // world units for the full 512px image
const LOGO_PX = 150; // on-screen size of the assembled 512px image

const LEAVE_END = 0.45; // seconds: pieces move from the assembled pose onto the orbit
const ECC = 0.28; // Keplerian speed variation (faster near periapsis)
const ORBIT_PERIOD = 1.05; // seconds per revolution (2 revolutions in 2.1 s, as before)
const PRECESSION = THREE.MathUtils.degToRad(10); // subtle sway of the orbital plane around the diagonal
const RADIUS_GROWTH = 0.45; // orbit grows a little while the pieces separate
// Each launch picks a random orbit angle across the screen (-90..+90 deg) and direction.
const ORBIT_ANGLE = (Math.random() - 0.5) * Math.PI;
const ORBIT_AXIS = new THREE.Vector3(Math.cos(ORBIT_ANGLE), Math.sin(ORBIT_ANGLE), 0);
const ORBIT_DIRECTION = Math.random() < 0.5 ? 1 : -1;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (v: number) => {
  const x = clamp01(v);
  return x * x * (3 - 2 * x);
};

function solveKepler(M: number, e: number): number {
  let E = M;
  for (let i = 0; i < 6; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}

async function start(): Promise<void> {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
  } catch {
    const img = document.createElement('img');
    img.className = 'fallback';
    img.src = fullUrl;
    document.body.appendChild(img);
    return;
  }
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body.appendChild(renderer.domElement);

  const loader = new THREE.TextureLoader();
  const [leftTex, rightTex, fullTex] = await Promise.all([loader.loadAsync(leftUrl), loader.loadAsync(rightUrl), loader.loadAsync(fullUrl)]);
  for (const tex of [leftTex, rightTex, fullTex]) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 1, 4000);

  const geometry = new THREE.PlaneGeometry(PLANE, PLANE);
  const makeMesh = (map: THREE.Texture) => {
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, depthTest: false });
    return new THREE.Mesh(geometry, material);
  };

  // Very light glow at the common centre: soft radial gradient, additive, low opacity.
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 128;
  glowCanvas.height = 128;
  const g2d = glowCanvas.getContext('2d')!;
  const grad = g2d.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(190,200,255,0.55)');
  grad.addColorStop(0.6, 'rgba(140,120,255,0.15)');
  grad.addColorStop(1, 'rgba(120,100,255,0)');
  g2d.fillStyle = grad;
  g2d.fillRect(0, 0, 128, 128);
  const glowTex = new THREE.CanvasTexture(glowCanvas);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  const glowMat = new THREE.SpriteMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.set(PLANE * 0.42, PLANE * 0.42, 1);
  glow.position.set(0, 0, 0);
  glow.renderOrder = 0;
  scene.add(glow);

  const left = makeMesh(leftTex);
  const right = makeMesh(rightTex);
  const full = makeMesh(fullTex);
  (full.material as THREE.MeshBasicMaterial).opacity = 0;
  full.renderOrder = 3;

  // Offset from each plane's centre to its diamond's centre.
  const unit = PLANE / SRC;
  const leftOff = (LEFT_AXIS - SRC / 2) * unit; // negative
  const rightOff = (RIGHT_AXIS - SRC / 2) * unit; // positive
  const sepAssembled = rightOff - leftOff;
  const baseRadius = sepAssembled / 2; // each piece is this far from the common centre in the logo

  // Pivots sit on each diamond's centre, so depth scaling grows a piece around its own centre.
  const leftPivot = new THREE.Group();
  const rightPivot = new THREE.Group();
  left.position.x = -leftOff;
  right.position.x = -rightOff;
  leftPivot.add(left);
  rightPivot.add(right);
  scene.add(leftPivot, rightPivot, full);

  // Orbit basis. The orbit lies in the plane spanned by the bottom-left -> top-right diagonal and
  // the view axis (perpendicular to the screen). The rotation axis lies in the screen plane,
  // perpendicular to the diagonal (top-left to bottom-right): the Ferris wheel's axle.
  const depth = new THREE.Vector3(0, 0, 1);
  const assembledRight = new THREE.Vector3(baseRadius, 0, 0);

  const place = (theta: number, radius: number, precession: number, leave: number) => {
    // Subtle sway: tilt the plane slightly around the diagonal, so the diagonal itself stays fixed.
    const u = ORBIT_AXIS.clone().applyAxisAngle(ORBIT_AXIS, precession);
    const dz = depth.clone().applyAxisAngle(ORBIT_AXIS, precession);
    // Right piece: theta = 0 is the top-right end of the diagonal. z = -sin(theta): while the piece
    // is in front (z > 0) it moves toward the top-right, matching the arrow.
    const rightPos = u.multiplyScalar(radius * Math.cos(theta)).addScaledVector(dz, -radius * Math.sin(theta));
    // leave: 0 = assembled pose (left piece left, right piece right), 1 = on the orbit.
    if (leave < 1) {
      const from = assembledRight.clone().multiplyScalar(radius / baseRadius);
      rightPos.lerpVectors(from, rightPos, leave);
    }
    rightPivot.position.copy(rightPos);
    leftPivot.position.copy(rightPos).multiplyScalar(-1);

    // Perspective: nearer (larger z) looks bigger and brighter, farther smaller and slightly dimmer.
    const depthScale = (z: number) => 1 + 0.3 * THREE.MathUtils.clamp(z / radius, -1, 1);
    const depthLight = (z: number) => 1 - 0.16 * (1 - (THREE.MathUtils.clamp(z / radius, -1, 1) + 1) / 2);
    rightPivot.scale.setScalar(depthScale(rightPivot.position.z));
    leftPivot.scale.setScalar(depthScale(leftPivot.position.z));
    (right.material as THREE.MeshBasicMaterial).color.setScalar(depthLight(rightPivot.position.z));
    (left.material as THREE.MeshBasicMaterial).color.setScalar(depthLight(leftPivot.position.z));

    // Front/back ordering by real depth (larger z is closer to the camera).
    const rightInFront = rightPivot.position.z >= leftPivot.position.z;
    right.renderOrder = rightInFront ? 2 : 1;
    left.renderOrder = rightInFront ? 1 : 2;
  };

  const startTime = performance.now();
  let frame = 0;
  const animate = () => {
    frame = requestAnimationFrame(animate);
    const t = (performance.now() - startTime) / 1000;
    const leave = smooth(t / LEAVE_END);
    // Continuous loop: the mean anomaly keeps advancing, one revolution per ORBIT_PERIOD.
    const revolutions = Math.max(0, t - LEAVE_END * 0.5) / ORBIT_PERIOD;
    const M = Math.PI * 2 * revolutions * ORBIT_DIRECTION;
    const E = solveKepler(M, ECC);
    const theta = 2 * Math.atan2(Math.sqrt(1 + ECC) * Math.sin(E / 2), Math.sqrt(1 - ECC) * Math.cos(E / 2));
    const radius = baseRadius * (1 + RADIUS_GROWTH * leave);
    const precession = PRECESSION * Math.sin(t * 1.3);
    place(theta, radius, precession, leave);

    // Glow: fades in after start, brightens gently when the pieces are close, fades out as the logo settles.
    const closeness = clamp01(1 - (radius - baseRadius) / (baseRadius * RADIUS_GROWTH));
    const envelope = smooth(t / 0.3);
    const pulse = 0.9 + 0.1 * Math.sin(t * 3.2);
    glowMat.opacity = envelope * (0.08 + 0.22 * closeness * closeness) * pulse;

    renderer.render(scene, camera);
  };

  const applyScale = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    const wantView = (PLANE * window.innerWidth) / LOGO_PX;
    const d = wantView / 2 / Math.tan(THREE.MathUtils.degToRad(15));
    camera.position.set(0, 0, d);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.render(scene, camera);
  };
  window.addEventListener('resize', applyScale);
  applyScale();

  renderer.domElement.classList.add('ready');
  animate();

  const dispose = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', applyScale);
    for (const mesh of [left, right, full]) (mesh.material as THREE.Material).dispose();
    geometry.dispose();
    glowMat.dispose();
    glowTex.dispose();
    leftTex.dispose();
    rightTex.dispose();
    fullTex.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  window.addEventListener('pagehide', dispose, { once: true });
}

void start();
