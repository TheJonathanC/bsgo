import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ALL_WEAPON_IDS,
  ActiveGrenade,
  ActiveSmokeCloud,
  ArmoryPanel,
  ArmoryWeaponId,
  BeanDummy,
  CameraPose,
  Collider,
  GrenadeKind,
  GrenadeTrajectoryPreview,
  HillZone,
  PickupRuntimeState,
  PlayerLoadout,
  SurfaceType,
  TimeOfDayId,
  WEAPONS,
  WeaponId,
  World,
  degToRad,
  radToDeg,
  raycastWorld,
} from '../../sim';
import { TeamId } from '../../net/protocol';
import { InterpolatedRemotePlayer } from '../net/NetClient';
import { ClientSettings } from '../settings';

export interface RenderStats {
  drawCalls: number;
  triangles: number;
}

interface DummyVisual {
  id: number;
  group: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  headMat: THREE.MeshStandardMaterial;
  baseColor: THREE.Color;
  hpCanvas: HTMLCanvasElement;
  hpCtx: CanvasRenderingContext2D;
  hpTex: THREE.CanvasTexture;
  lastHp: number;
}

interface RemotePlayerVisual {
  id: number;
  group: THREE.Group;
  upperRig: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  headMat: THREE.MeshStandardMaterial;
  weaponAnchor: THREE.Group;
  weaponModels: Record<WeaponId, THREE.Object3D>;
  baseColor: THREE.Color;
  team: TeamId;
  tagSprite: THREE.Sprite;
  tagCanvas: HTMLCanvasElement;
  tagCtx: CanvasRenderingContext2D;
  tagTex: THREE.CanvasTexture;
  lastTagKey: string;
  meleeSwingTimer: number;
  wasMeleeActive: boolean;
}

function createSurfaceTexture(surface: SurfaceType): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (surface === 'concrete') {
    ctx.fillStyle = '#d4d8df';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 1800; i++) {
      const x = (i * 73) % size;
      const y = ((i * 197) ^ (i * 13)) % size;
      const v = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(20,25,35,0.06)';
      ctx.fillStyle = v;
      ctx.fillRect(x, y, 2, 2);
    }

    ctx.strokeStyle = 'rgba(15, 22, 34, 0.24)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

    ctx.strokeStyle = 'rgba(15, 22, 34, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
  } else if (surface === 'metal') {
    ctx.fillStyle = '#c8d2dc';
    ctx.fillRect(0, 0, size, size);

    for (let y = 0; y < size; y += 2) {
      ctx.fillStyle = y % 4 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(15,25,35,0.06)';
      ctx.fillRect(0, y, size, 1);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    for (let y = 16; y < size; y += 32) {
      for (let x = 16; x < size; x += 32) {
        ctx.fillRect(x - 4, y - 1, 8, 2);
        ctx.fillRect(x - 1, y - 4, 2, 8);
      }
    }

    ctx.strokeStyle = 'rgba(15, 25, 38, 0.30)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);
  } else if (surface === 'wood') {
    ctx.fillStyle = '#d6c3aa';
    ctx.fillRect(0, 0, size, size);

    const planks = 4;
    const plankH = size / planks;
    for (let p = 0; p < planks; p++) {
      const y0 = p * plankH;
      ctx.fillStyle = p % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(60,35,15,0.07)';
      ctx.fillRect(0, y0, size, plankH);

      ctx.strokeStyle = 'rgba(45,25,10,0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y0);
      ctx.lineTo(size, y0);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(60,35,15,0.08)';
      ctx.lineWidth = 1;
      for (let g = 8; g < plankH; g += 10) {
        ctx.beginPath();
        ctx.moveTo(0, y0 + g);
        ctx.lineTo(size, y0 + g + ((p % 2) * 3 - 1.5));
        ctx.stroke();
      }
    }
  } else if (surface === 'gravel') {
    ctx.fillStyle = '#c5c1b8';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2400; i++) {
      const x = (i * 97 + (i >> 3) * 31) % size;
      const y = (i * 53 + (i >> 2) * 71) % size;
      const r = 1 + (i % 3);
      ctx.fillStyle =
        i % 3 === 0
          ? 'rgba(255,255,255,0.18)'
          : i % 3 === 1
            ? 'rgba(30,28,24,0.22)'
            : 'rgba(95,88,78,0.16)';
      ctx.fillRect(x, y, r, r);
    }
  } else {
    ctx.fillStyle = '#b9ccb2';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2200; i++) {
      const x = (i * 89 + (i >> 2) * 19) % size;
      const y = (i * 67 + (i >> 3) * 43) % size;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(20,55,25,0.16)';
      ctx.fillRect(x, y, 2, 5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createSprayBoardTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#e6ebf2';
  ctx.fillRect(0, 0, size, size);

  // Clean calibration grid
  ctx.strokeStyle = 'rgba(30, 41, 59, 0.14)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= size; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Bullseye rings positioned around chest/head height (lower-middle so upward spray fits!)
  const cx = size * 0.5;
  const cy = size * 0.62;
  const radii = [125, 85, 48, 18];
  const colors = ['rgba(59,130,246,0.22)', 'rgba(59,130,246,0.34)', 'rgba(239,68,68,0.45)', '#ef4444'];
  for (let i = 0; i < radii.length; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, radii[i]!, 0, Math.PI * 2);
    ctx.strokeStyle = colors[i]!;
    ctx.lineWidth = i === 3 ? 6 : 4;
    ctx.stroke();
  }
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, Math.PI * 2);
  ctx.fill();

  // Crosshairs
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 150, cy);
  ctx.lineTo(cx + 150, cy);
  ctx.moveTo(cx, cy - 220);
  ctx.lineTo(cx, cy + 150);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createArmoryHeaderTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#0d121c';
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, 12, c.height);
  ctx.fillRect(c.width - 12, 0, 12, c.height);

  ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, c.width - 4, c.height - 4);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 38px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ARMORY WALL  ·  WEAPON RACK', c.width * 0.5, 48);

  ctx.fillStyle = '#fcd34d';
  ctx.font = '700 22px monospace';
  ctx.fillText('SHOOT ANY PLAQUE  OR  AIM + PRESS [G]  TO SWITCH', c.width * 0.5, 94);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawWeaponSilhouette(ctx: CanvasRenderingContext2D, weaponId: ArmoryWeaponId): void {
  ctx.save();
  ctx.translate(256, 128);
  ctx.fillStyle = '#e2e8f0';
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 3;

  if (weaponId === 'ak47') {
    // Classic AK-47 profile: angled stock, receiver, curved banana mag, front sight & muzzle
    ctx.beginPath();
    ctx.moveTo(-165, -4);
    ctx.lineTo(-92, -16);
    ctx.lineTo(75, -16);
    ctx.lineTo(158, -11);
    ctx.lineTo(158, -3);
    ctx.lineTo(132, -3);
    ctx.lineTo(132, -22);
    ctx.lineTo(123, -22);
    ctx.lineTo(123, -3);
    ctx.lineTo(68, -2);
    ctx.lineTo(64, 12);
    ctx.lineTo(26, 12);
    ctx.lineTo(44, 54);
    ctx.lineTo(20, 58);
    ctx.lineTo(2, 16);
    ctx.lineTo(-34, 16);
    ctx.lineTo(-50, 48);
    ctx.lineTo(-68, 44);
    ctx.lineTo(-58, 14);
    ctx.lineTo(-96, 14);
    ctx.lineTo(-162, 34);
    ctx.closePath();
    ctx.fill();
  } else if (weaponId === 'awm') {
    // Long sniper rifle with elevated telescopic scope & bipod
    ctx.fillRect(-172, -10, 120, 26);
    ctx.fillRect(-54, -14, 130, 22);
    ctx.fillRect(76, -11, 108, 9);
    ctx.fillRect(178, -14, 12, 15); // muzzle brake
    // Scope & rings
    ctx.fillRect(-38, -36, 98, 14);
    ctx.fillRect(-46, -39, 14, 20);
    ctx.fillRect(56, -40, 20, 22);
    ctx.fillRect(-16, -22, 8, 10);
    ctx.fillRect(28, -22, 8, 10);
    // Thumbhole & mag
    ctx.fillRect(-8, 8, 28, 24);
    ctx.fillRect(-62, 12, 20, 32);
  } else if (weaponId === 'remington870') {
    // Classic pump-action shotgun with wooden forend & under-barrel tube
    ctx.beginPath();
    ctx.moveTo(-168, 22);
    ctx.lineTo(-92, -10);
    ctx.lineTo(166, -10);
    ctx.lineTo(166, 0);
    ctx.lineTo(118, 0);
    ctx.lineTo(118, 10);
    ctx.lineTo(-42, 10);
    ctx.lineTo(-68, 18);
    ctx.lineTo(-158, 42);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#d97706';
    ctx.fillRect(18, 1, 68, 16); // pump forend highlight
  } else if (weaponId === 'mp5') {
    // Compact H&K MP5 SMG with curved slim mag & collapsible stock
    ctx.fillRect(-130, -14, 64, 10);
    ctx.fillRect(-134, -20, 10, 32);
    ctx.fillRect(-68, -20, 148, 28);
    ctx.fillRect(80, -14, 44, 10);
    ctx.fillRect(62, -28, 10, 10);
    // Curved slim 9mm mag
    ctx.beginPath();
    ctx.moveTo(12, 8);
    ctx.lineTo(30, 8);
    ctx.lineTo(42, 54);
    ctx.lineTo(24, 56);
    ctx.closePath();
    ctx.fill();
    // Grip
    ctx.beginPath();
    ctx.moveTo(-44, 8);
    ctx.lineTo(-22, 8);
    ctx.lineTo(-34, 46);
    ctx.lineTo(-54, 42);
    ctx.closePath();
    ctx.fill();
  } else if (weaponId === 'glock17') {
    // Sleek boxy 9mm pistol
    ctx.fillRect(-74, -26, 152, 26);
    ctx.fillRect(-64, 0, 118, 10);
    ctx.beginPath();
    ctx.moveTo(-64, 8);
    ctx.lineTo(-24, 8);
    ctx.lineTo(-38, 60);
    ctx.lineTo(-76, 56);
    ctx.closePath();
    ctx.fill();
    ctx.strokeRect(-22, 8, 30, 20);
  } else if (weaponId === 'deagle') {
    // Heavy angular Desert Eagle .50 AE
    ctx.beginPath();
    ctx.moveTo(-88, -32);
    ctx.lineTo(100, -32);
    ctx.lineTo(108, -14);
    ctx.lineTo(94, 4);
    ctx.lineTo(-74, 4);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-74, 4);
    ctx.lineTo(-26, 4);
    ctx.lineTo(-42, 62);
    ctx.lineTo(-86, 56);
    ctx.closePath();
    ctx.fill();
    ctx.strokeRect(-22, 4, 34, 22);
  } else if (weaponId === 'frag') {
    // M67 Frag sphere + fuse head + spoon + pull ring
    ctx.beginPath();
    ctx.arc(0, 12, 38, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-13, -40, 26, 18);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(-26, -31, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillRect(13, -38, 12, 52);
  } else if (weaponId === 'smoke') {
    // M18 Smoke cylinder canister
    ctx.fillRect(-26, -34, 52, 86);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(-26, -12, 52, 16);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-12, -50, 24, 16);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(-24, -42, 11, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // M84 Flashbang canister with vent ports
    ctx.fillRect(-22, -36, 44, 88);
    ctx.fillStyle = '#0f172a';
    for (const dy of [-14, 8, 30]) {
      ctx.beginPath();
      ctx.arc(-9, dy, 5, 0, Math.PI * 2);
      ctx.arc(9, dy, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(-22, -28, 44, 8);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-11, -52, 22, 16);
  }

  ctx.restore();
}

function createArmoryPanelTexture(weaponId: ArmoryWeaponId): THREE.CanvasTexture {
  const spec = WEAPONS[weaponId];
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  // Dark obsidian tactical plate
  ctx.fillStyle = '#0f1520';
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle blueprint grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 32; x < c.width; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, c.height);
    ctx.stroke();
  }
  for (let y = 32; y < c.height; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(c.width, y);
    ctx.stroke();
  }

  // Category tag pill top-left
  const catLabel = spec.slot === 1 ? 'PRIMARY' : spec.slot === 2 ? 'SIDEARM' : 'ORDNANCE';
  const catColor = spec.slot === 1 ? '#f59e0b' : spec.slot === 2 ? '#38bdf8' : '#34d399';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fillRect(18, 16, 118, 28);
  ctx.fillStyle = catColor;
  ctx.fillRect(18, 16, 5, 28);
  ctx.font = '800 15px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(catLabel, 32, 31);

  // Slot number top-right
  ctx.fillStyle = 'rgba(226, 232, 240, 0.45)';
  ctx.font = '700 16px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(spec.slot === 4 ? 'KEY C' : `SLOT ${spec.slot}`, c.width - 18, 31);

  // Crisp silhouette in center
  drawWeaponSilhouette(ctx, weaponId);

  // Weapon name bottom bar
  ctx.fillStyle = 'rgba(7, 10, 16, 0.72)';
  ctx.fillRect(0, 198, c.width, 58);
  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 32px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.name, c.width * 0.5, 228);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

interface TimeOfDayPreset {
  topColor: number;
  horizonColor: number;
  bottomColor: number;
  sunTint: number;
  sunPos: [number, number, number];
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  exposure: number;
}

const TIME_OF_DAY_PRESETS: Record<TimeOfDayId, TimeOfDayPreset> = {
  noon: {
    topColor: 0x3b6ea5,
    horizonColor: 0xcbdcf0,
    bottomColor: 0x6e7b8b,
    sunTint: 0xfff0d1,
    sunPos: [52, 86, 56],
    sunColor: 0xfff6e5,
    sunIntensity: 1.55,
    hemiSky: 0xe4f0ff,
    hemiGround: 0x707b8a,
    hemiIntensity: 1.05,
    fogColor: 0xc4d5e8,
    fogDensity: 0.0026,
    exposure: 1.05,
  },
  golden: {
    topColor: 0x2a3b64,
    horizonColor: 0xe89960,
    bottomColor: 0x4b3f49,
    sunTint: 0xffb366,
    sunPos: [-84, 34, -52],
    sunColor: 0xffba75,
    sunIntensity: 1.75,
    hemiSky: 0xffd5a6,
    hemiGround: 0x4b4a62,
    hemiIntensity: 0.92,
    fogColor: 0xd99b6c,
    fogDensity: 0.0034,
    exposure: 1.08,
  },
  overcast: {
    topColor: 0x5c6d7e,
    horizonColor: 0xa4b3c0,
    bottomColor: 0x59626c,
    sunTint: 0xd9e4ee,
    sunPos: [25, 74, 38],
    sunColor: 0xdce6f0,
    sunIntensity: 0.95,
    hemiSky: 0xc9d7e3,
    hemiGround: 0x616972,
    hemiIntensity: 1.25,
    fogColor: 0x9eacb8,
    fogDensity: 0.0044,
    exposure: 1.0,
  },
  night: {
    topColor: 0x070d19,
    horizonColor: 0x16243d,
    bottomColor: 0x090f18,
    sunTint: 0x9ec5ff,
    sunPos: [-48, 66, 52],
    sunColor: 0x9cc0ff,
    sunIntensity: 0.95,
    hemiSky: 0x38527a,
    hemiGround: 0x151c27,
    hemiIntensity: 0.72,
    fogColor: 0x111c30,
    fogDensity: 0.0046,
    exposure: 1.12,
  },
};

function createSkyDome(): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
  const geo = new THREE.SphereGeometry(290, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x3b6ea5) },
      horizonColor: { value: new THREE.Color(0xcbdcf0) },
      bottomColor: { value: new THREE.Color(0x6e7b8b) },
      sunTint: { value: new THREE.Color(0xfff0d1) },
      sunDir: { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 bottomColor;
      uniform vec3 sunTint;
      uniform vec3 sunDir;
      varying vec3 vWorldDir;
      void main() {
        vec3 d = normalize(vWorldDir);
        float h = d.y;
        vec3 col = h >= 0.0
          ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(horizonColor, bottomColor, clamp(-h * 3.0, 0.0, 1.0));
        float sunAmt = max(dot(d, sunDir), 0.0);
        col += sunTint * pow(sunAmt, 160.0) * 1.1;
        col += sunTint * pow(sunAmt, 14.0) * 0.16;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, mat };
}

function applyBoxWorldUvs(geo: THREE.BoxGeometry, sx: number, sy: number, sz: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const faceDims: Array<[number, number]> = [
    [sz, sy],
    [sz, sy],
    [sx, sz],
    [sx, sz],
    [sx, sy],
    [sx, sy],
  ];
  for (let f = 0; f < 6; f++) {
    const [uScale, vScale] = faceDims[f]!;
    for (let v = 0; v < 4; v++) {
      const idx = f * 4 + v;
      uv.setXY(idx, uv.getX(idx) * uScale, uv.getY(idx) * vScale);
    }
  }
  uv.needsUpdate = true;
}

/**
 * Bakes subtle vertical contact ambient occlusion into vertex colors so walls, crates,
 * and stairs ground crisply into floors with zero extra draw calls.
 */
function applyVertexContactAo(geo: THREE.BufferGeometry, minY: number, maxY: number, isFloor: boolean): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const span = Math.max(0.25, maxY - minY);
  for (let i = 0; i < count; i++) {
    const wy = pos.getY(i);
    let shade = 1.0;
    if (!isFloor) {
      const hFrac = Math.max(0, Math.min(1, (wy - minY) / span));
      // Subtle contact darkening near ground/base (0.80 -> 1.02 at top edge)
      const groundPenalty = wy < 0.25 ? 0.8 : 0.87;
      shade = groundPenalty + (1.02 - groundPenalty) * Math.pow(hFrac, 0.7);
    }
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function drawDummyHpBadge(ctx: CanvasRenderingContext2D, _label: string, hp: number, maxHp: number): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  const barW = w * 0.6;
  const barH = 8;
  const barX = (w - barW) / 2;
  const barY = h / 2 - barH / 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.fillRect(barX - 2, barY - 2, barW + 4, barH + 4);

  const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
  ctx.fillStyle = ratio > 0.25 ? '#f2f3f5' : '#ff5a5f';
  ctx.fillRect(barX, barY, barW * ratio, barH);
}

function createDummyVisual(dummy: BeanDummy): DummyVisual {
  const group = new THREE.Group();
  const baseColor = new THREE.Color(dummy.color);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: baseColor.clone(),
    roughness: 0.45,
    metalness: 0.08,
  });

  // Bean torso/legs capsule matching 1.80m silhouette (body below head)
  const bodyGeo = new THREE.CapsuleGeometry(0.31, 0.82, 10, 20);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.position.y = 0.72;
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  // Distinct head sphere matching exact server head hitbox (r = 0.17 m at y = 1.59 m)
  const headMat = new THREE.MeshStandardMaterial({
    color: baseColor.clone().offsetHSL(0, 0, 0.1),
    roughness: 0.35,
    metalness: 0.12,
  });
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.185, 18, 14), headMat);
  headMesh.position.y = 1.59;
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  group.add(headMesh);

  // Tactical visor facing +Z (toward player firing line)
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.18,
    metalness: 0.72,
  });
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.085, 0.11), visorMat);
  visor.position.set(0, 1.59, 0.13);
  group.add(visor);

  // Floating HP + range label badge at y = 2.05 m
  const hpCanvas = document.createElement('canvas');
  hpCanvas.width = 280;
  hpCanvas.height = 80;
  const hpCtx = hpCanvas.getContext('2d')!;
  drawDummyHpBadge(hpCtx, dummy.label, dummy.hp, dummy.maxHp);
  const hpTex = new THREE.CanvasTexture(hpCanvas);
  hpTex.colorSpace = THREE.SRGBColorSpace;
  const hpSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: hpTex, transparent: true, depthWrite: false }),
  );
  hpSprite.position.set(0, 2.08, 0);
  hpSprite.scale.set(1.3, 0.37, 1);
  group.add(hpSprite);

  group.position.set(dummy.x, dummy.y, dummy.z);

  return {
    id: dummy.id,
    group,
    bodyMesh,
    bodyMat,
    headMat,
    baseColor,
    hpCanvas,
    hpCtx,
    hpTex,
    lastHp: dummy.hp,
  };
}

function drawPlayerNametag(
  ctx: CanvasRenderingContext2D,
  name: string,
  team: TeamId,
  hp: number,
  showHp: boolean,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Plain team-colored name with a soft shadow — no boxes
  ctx.font = '600 24px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 6;
  ctx.fillStyle = team === 'blue' ? '#4da3ff' : '#ff5a5f';
  ctx.fillText(name, w / 2, 28, w - 24);
  ctx.shadowBlur = 0;

  if (showHp) {
    const barW = w * 0.5;
    const barH = 5;
    const barX = (w - barW) / 2;
    const barY = 50;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
    const ratio = Math.max(0, Math.min(1, hp / 100));
    ctx.fillStyle = ratio > 0.25 ? '#f2f3f5' : '#ff5a5f';
    ctx.fillRect(barX, barY, barW * ratio, barH);
  }
}

function createRemotePlayerVisual(p: InterpolatedRemotePlayer): RemotePlayerVisual {
  const group = new THREE.Group();
  const baseColor = new THREE.Color(p.team === 'blue' ? 0x3b82f6 : 0xef4444);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: baseColor.clone(),
    roughness: 0.42,
    metalness: 0.1,
  });
  const headMat = new THREE.MeshStandardMaterial({
    color: baseColor.clone().offsetHSL(0, 0, 0.1),
    roughness: 0.34,
    metalness: 0.12,
  });

  // Lower/torso bean capsule
  const bodyMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.31, 0.82, 10, 20), bodyMat);
  bodyMesh.position.y = 0.72;
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  // Upper leanable rig (head + visor + held 3rd-person weapon)
  const upperRig = new THREE.Group();
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 14), headMat);
  headMesh.position.y = 1.59;
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  upperRig.add(headMesh);

  // Visor facing -Z (forward in player's yaw space)
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.16,
    metalness: 0.78,
  });
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.085, 0.11), visorMat);
  visor.position.set(0, 1.59, -0.14);
  upperRig.add(visor);

  // Third-person weapon silhouettes (angled with pitch) for all 10 real weapons
  const weaponAnchor = new THREE.Group();
  weaponAnchor.position.set(0.26, 1.24, -0.16);
  const gunMetal = new THREE.MeshStandardMaterial({ color: 0x1e242d, roughness: 0.35, metalness: 0.82 });
  const gunWood = new THREE.MeshStandardMaterial({ color: 0x7c4a26, roughness: 0.58, metalness: 0.06 });
  const gunOlive = new THREE.MeshStandardMaterial({ color: 0x4b5842, roughness: 0.65, metalness: 0.1 });
  const bladeMetal = new THREE.MeshStandardMaterial({ color: 0xbac4d0, roughness: 0.22, metalness: 0.9 });
  const smokeBand = new THREE.MeshStandardMaterial({ color: 0xd9a82e, roughness: 0.45, metalness: 0.2 });

  // 1. AK-47
  const ak47Model = new THREE.Group();
  const akBody = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.072, 0.72), gunMetal);
  akBody.position.set(0, 0, -0.22);
  const akStock = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.082, 0.2), gunWood);
  akStock.position.set(0, -0.025, 0.14);
  const akHandguard = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.056, 0.22), gunWood);
  akHandguard.position.set(0, -0.004, -0.35);
  const akMag = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.18, 0.06), gunWood);
  akMag.position.set(0, -0.11, -0.24);
  akMag.rotation.x = 0.24;
  ak47Model.add(akBody, akStock, akHandguard, akMag);

  // 2. AWM Sniper (olive stock + long barrel + scope)
  const awmModel = new THREE.Group();
  const awmStock = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.088, 0.56), gunOlive);
  awmStock.position.set(0, -0.015, -0.06);
  const awmBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.62, 10), gunMetal);
  awmBarrel.rotation.x = Math.PI / 2;
  awmBarrel.position.set(0, 0.02, -0.52);
  const awmScope = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.02, 0.3, 10), gunMetal);
  awmScope.rotation.x = Math.PI / 2;
  awmScope.position.set(0, 0.075, -0.16);
  awmModel.add(awmStock, awmBarrel, awmScope);

  // 3. Remington 870 Shotgun (walnut stock + long barrel + ribbed pump)
  const remModel = new THREE.Group();
  const remStock = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.085, 0.28), gunWood);
  remStock.position.set(0, -0.03, 0.1);
  const remRec = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.07, 0.24), gunMetal);
  remRec.position.set(0, 0.004, -0.12);
  const remBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.018, 0.58, 10), gunMetal);
  remBarrel.rotation.x = Math.PI / 2;
  remBarrel.position.set(0, 0.02, -0.48);
  const remPump = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.2, 10), gunWood);
  remPump.rotation.x = Math.PI / 2;
  remPump.position.set(0, -0.012, -0.4);
  remModel.add(remStock, remRec, remBarrel, remPump);

  // 4. MP5 SMG (compact receiver + curved SMG mag)
  const mp5Model = new THREE.Group();
  const mp5Body = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.075, 0.48), gunMetal);
  mp5Body.position.set(0, 0.005, -0.18);
  const mp5Mag = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.165, 0.04), gunMetal);
  mp5Mag.position.set(0, -0.105, -0.25);
  mp5Mag.rotation.x = 0.2;
  mp5Model.add(mp5Body, mp5Mag);

  // 5. Glock 17
  const glockModel = new THREE.Group();
  const pSlide = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 0.24), gunMetal);
  pSlide.position.set(0, 0.01, -0.12);
  const pGrip = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.11, 0.05), gunMetal);
  pGrip.position.set(0, -0.05, -0.04);
  pGrip.rotation.x = 0.22;
  glockModel.add(pSlide, pGrip);

  // 6. Desert Eagle (brushed stainless heavy pistol)
  const deagleModel = new THREE.Group();
  const dBarrel = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.058, 0.31), bladeMetal);
  dBarrel.position.set(0, 0.014, -0.15);
  const dGrip = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.12, 0.058), gunMetal);
  dGrip.position.set(0, -0.055, -0.04);
  dGrip.rotation.x = 0.22;
  deagleModel.add(dBarrel, dGrip);

  // 7. Combat Knife
  const knifeModel = new THREE.Group();
  const kBladeShape = new THREE.Shape();
  kBladeShape.moveTo(0, -0.02);
  kBladeShape.lineTo(0.22, -0.018);
  kBladeShape.lineTo(0.32, 0.01);
  kBladeShape.lineTo(0.24, 0.026);
  kBladeShape.lineTo(0, 0.025);
  kBladeShape.closePath();
  const kBladeGeo = new THREE.ExtrudeGeometry(kBladeShape, { depth: 0.01, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 1 });
  kBladeGeo.translate(0, 0, -0.005);
  kBladeGeo.rotateY(Math.PI / 2);
  const kBlade = new THREE.Mesh(kBladeGeo, bladeMetal);
  const kGuard = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.075, 0.018), gunMetal);
  kGuard.position.set(0, 0, 0.004);
  const kHandle = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.038, 0.14), gunMetal);
  kHandle.position.set(0, 0, 0.08);
  knifeModel.add(kBlade, kGuard, kHandle);

  // 8-10. Grenades
  const fragModel = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), gunOlive);
  fragModel.position.set(0, 0, -0.1);
  const smokeModel = new THREE.Group();
  const smCan = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.14, 10), gunOlive);
  const smBand = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.028, 10), smokeBand);
  smBand.position.y = 0.02;
  smokeModel.add(smCan, smBand);
  smokeModel.position.set(0, 0, -0.1);
  const flashModel = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.14, 10), gunMetal);
  flashModel.position.set(0, 0, -0.1);

  const weaponModels: Record<WeaponId, THREE.Object3D> = {
    ak47: ak47Model,
    awm: awmModel,
    remington870: remModel,
    mp5: mp5Model,
    glock17: glockModel,
    deagle: deagleModel,
    knife: knifeModel,
    frag: fragModel,
    smoke: smokeModel,
    flash: flashModel,
  };

  for (const id of ALL_WEAPON_IDS) {
    weaponAnchor.add(weaponModels[id]);
    weaponModels[id].visible = id === p.weapon;
  }
  upperRig.add(weaponAnchor);
  group.add(upperRig);

  // Floating nametag sprite at y = 2.12 m
  const tagCanvas = document.createElement('canvas');
  tagCanvas.width = 280;
  tagCanvas.height = 76;
  const tagCtx = tagCanvas.getContext('2d')!;
  drawPlayerNametag(tagCtx, p.name, p.team, p.hp, true);
  const tagTex = new THREE.CanvasTexture(tagCanvas);
  tagTex.colorSpace = THREE.SRGBColorSpace;
  const tagSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tagTex, transparent: true, depthWrite: false }),
  );
  tagSprite.position.set(0, 2.12, 0);
  tagSprite.scale.set(1.28, 0.35, 1);
  group.add(tagSprite);

  return {
    id: p.id,
    group,
    upperRig,
    bodyMesh,
    bodyMat,
    headMat,
    weaponAnchor,
    weaponModels,
    baseColor,
    team: p.team,
    tagSprite,
    tagCanvas,
    tagCtx,
    tagTex,
    lastTagKey: '',
    meleeSwingTimer: 0,
    wasMeleeActive: false,
  };
}

interface PickupVisual {
  group: THREE.Group;
  iconGroup: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
}

export class SceneRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly textures = new Map<SurfaceType, THREE.CanvasTexture>();
  private readonly worldGroup = new THREE.Group();
  private readonly dummyVisuals = new Map<number, DummyVisual>();
  private readonly remoteVisuals = new Map<number, RemotePlayerVisual>();
  private readonly grenadeVisuals = new Map<number, THREE.Group>();
  private readonly smokeVisuals = new Map<number, THREE.Group>();
  private readonly pickupVisuals = new Map<number, PickupVisual>();
  private hillGroup: THREE.Group | null = null;
  private hillRingMat: THREE.MeshBasicMaterial | null = null;
  private hillBeamMat: THREE.MeshBasicMaterial | null = null;

  // Tactical weapon-mounted flashlight (auto-enabled at Night, toggleable anytime with T)
  private readonly flashlightSpot: THREE.SpotLight;
  private readonly flashlightTarget = new THREE.Object3D();
  private readonly flashlightFill: THREE.PointLight;
  private flashlightEnabled = false;
  private currentTimeOfDay: TimeOfDayId = 'noon';
  private readonly camFwdScratch = new THREE.Vector3();
  private readonly camRightScratch = new THREE.Vector3();
  private readonly camUpScratch = new THREE.Vector3();

  // Translucent 3D grenade trajectory ribbon, animated flow beads, surface-aligned bounce rings, and far drop beacon
  private readonly trajGroup = new THREE.Group();
  private readonly trajRibbonGeo: THREE.BufferGeometry;
  private readonly trajRibbonMat: THREE.MeshBasicMaterial;
  private readonly trajRibbonPositions = new Float32Array(256 * 2 * 3);
  private readonly trajRibbonIndices: number[] = [];
  private readonly trajBeads: THREE.Mesh[] = [];
  private readonly trajBeadMat: THREE.MeshBasicMaterial;
  private readonly trajBounceRings: THREE.Mesh[] = [];
  private readonly trajBounceDots: THREE.Mesh[] = [];
  private readonly trajBounceMat: THREE.MeshBasicMaterial;
  private readonly trajEndRing: THREE.Mesh;
  private readonly trajEndRingMat: THREE.MeshBasicMaterial;
  private readonly trajEndCore: THREE.Mesh;
  private readonly trajEndCoreMat: THREE.MeshBasicMaterial;
  private readonly trajEndBeacon: THREE.Mesh;
  private readonly trajEndBeaconMat: THREE.MeshBasicMaterial;
  private readonly trajBlastRing: THREE.Mesh;
  private readonly trajBlastRingMat: THREE.MeshBasicMaterial;
  private readonly trajZAxis = new THREE.Vector3(0, 0, 1);
  private readonly trajScratchNormal = new THREE.Vector3();
  private readonly trajScratchDir = new THREE.Vector3();
  private readonly trajScratchToCam = new THREE.Vector3();
  private readonly trajScratchSide = new THREE.Vector3();

  // Interactive Armory Wall weapon plaques
  private readonly armoryGroup = new THREE.Group();
  private readonly armoryVisuals = new Map<
    string,
    { panel: ArmoryPanel; frameMat: THREE.MeshBasicMaterial; faceMat: THREE.MeshStandardMaterial }
  >();
  private readonly armoryTexCache = new Map<ArmoryWeaponId, THREE.CanvasTexture>();
  private armoryHeaderTex: THREE.CanvasTexture | null = null;

  private currentWorldBounds = { minX: -70, maxX: 70, minZ: -55, maxZ: 55 };
  private dummiesVisible = true;
  private horizontalFovDeg = 112;
  private speedFovBonusDeg = 0;
  private zoomFactor = 1.0;
  private renderScale = 1.0;

  constructor(container: HTMLElement, world: World, dummies: readonly BeanDummy[], settings: ClientSettings) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = settings.shadows !== 'off';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xc4d5e8, 0.0026);

    this.camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 420);
    this.camera.rotation.order = 'YXZ';

    const sky = createSkyDome();
    this.skyMat = sky.mat;
    this.scene.add(sky.mesh);

    this.hemiLight = new THREE.HemisphereLight(0xe4f0ff, 0x707b8a, 1.05);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 1.55);
    this.sunLight.position.set(52, 86, 56);
    this.sunLight.castShadow = settings.shadows !== 'off';
    this.sunLight.shadow.camera.left = -95;
    this.sunLight.shadow.camera.right = 95;
    this.sunLight.shadow.camera.top = 95;
    this.sunLight.shadow.camera.bottom = -95;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 280;
    this.sunLight.shadow.bias = -0.0006;
    this.scene.add(this.sunLight);

    // Tactical flashlight beam + close-quarters bounce fill
    this.flashlightSpot = new THREE.SpotLight(0xfff4df, 0, 58, Math.PI / 5.2, 0.44, 1.2);
    this.flashlightSpot.target = this.flashlightTarget;
    this.flashlightFill = new THREE.PointLight(0xffeed4, 0, 9.5, 1.7);
    this.scene.add(this.flashlightSpot, this.flashlightTarget, this.flashlightFill);

    // Translucent 3D camera-facing trajectory ribbon (never degenerates to 1px WebGL line!)
    this.trajRibbonGeo = new THREE.BufferGeometry();
    this.trajRibbonGeo.setAttribute('position', new THREE.BufferAttribute(this.trajRibbonPositions, 3));
    for (let i = 0; i < 255; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      this.trajRibbonIndices.push(a, b, c, b, d, c);
    }
    this.trajRibbonGeo.setIndex(this.trajRibbonIndices);
    this.trajRibbonMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ribbonMesh = new THREE.Mesh(this.trajRibbonGeo, this.trajRibbonMat);
    ribbonMesh.frustumCulled = false;
    this.trajGroup.add(ribbonMesh);

    // 18 glowing translucent beads flowing smoothly along the arc for instant depth & speed perception
    this.trajBeadMat = new THREE.MeshBasicMaterial({
      color: 0xfef3c7,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const beadGeo = new THREE.SphereGeometry(0.052, 10, 8);
    for (let i = 0; i < 18; i++) {
      const bead = new THREE.Mesh(beadGeo, this.trajBeadMat);
      bead.visible = false;
      this.trajBeads.push(bead);
      this.trajGroup.add(bead);
    }

    // Surface-aligned translucent rings + core dots at every wall/floor bounce
    this.trajBounceMat = new THREE.MeshBasicMaterial({
      color: 0xfde68a,
      transparent: true,
      opacity: 0.74,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const bounceRingGeo = new THREE.RingGeometry(0.18, 0.3, 24);
    const bounceDotGeo = new THREE.SphereGeometry(0.085, 10, 8);
    for (let i = 0; i < 6; i++) {
      const ring = new THREE.Mesh(bounceRingGeo, this.trajBounceMat);
      ring.visible = false;
      this.trajBounceRings.push(ring);
      const dot = new THREE.Mesh(bounceDotGeo, this.trajBounceMat);
      dot.visible = false;
      this.trajBounceDots.push(dot);
      this.trajGroup.add(ring, dot);
    }

    // Far-readable drop/detonation target ring, glowing core, vertical beacon needle & frag blast ring
    this.trajEndRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trajEndRing = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.48, 32), this.trajEndRingMat);
    this.trajEndRing.rotation.x = -Math.PI / 2;

    this.trajEndCoreMat = new THREE.MeshBasicMaterial({
      color: 0xfef3c7,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.trajEndCore = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), this.trajEndCoreMat);

    this.trajEndBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.trajEndBeacon = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.045, 1.35, 10, 1, true), this.trajEndBeaconMat);

    this.trajBlastRingMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trajBlastRing = new THREE.Mesh(new THREE.RingGeometry(2.75, 2.98, 48), this.trajBlastRingMat);
    this.trajBlastRing.rotation.x = -Math.PI / 2;

    this.trajGroup.add(this.trajEndRing, this.trajEndCore, this.trajEndBeacon, this.trajBlastRing);
    this.trajGroup.visible = false;
    this.scene.add(this.trajGroup);
    this.scene.add(this.armoryGroup);

    const surfaces: SurfaceType[] = ['concrete', 'metal', 'wood', 'gravel', 'grass'];
    for (const s of surfaces) {
      this.textures.set(s, createSurfaceTexture(s));
    }

    this.scene.add(this.worldGroup);
    this.loadWorld(world, dummies);

    this.applySettings(settings);
    this.handleResize();
    window.addEventListener('resize', this.handleResize);
  }

  applyTimeOfDay(tod: TimeOfDayId): void {
    this.currentTimeOfDay = tod;
    const p = TIME_OF_DAY_PRESETS[tod] ?? TIME_OF_DAY_PRESETS.noon;
    (this.skyMat.uniforms.topColor!.value as THREE.Color).setHex(p.topColor);
    (this.skyMat.uniforms.horizonColor!.value as THREE.Color).setHex(p.horizonColor);
    (this.skyMat.uniforms.bottomColor!.value as THREE.Color).setHex(p.bottomColor);
    (this.skyMat.uniforms.sunTint!.value as THREE.Color).setHex(p.sunTint);
    (this.skyMat.uniforms.sunDir!.value as THREE.Vector3).set(p.sunPos[0], p.sunPos[1], p.sunPos[2]).normalize();

    this.sunLight.position.set(p.sunPos[0], p.sunPos[1], p.sunPos[2]);
    this.sunLight.color.setHex(p.sunColor);
    this.sunLight.intensity = p.sunIntensity;

    this.hemiLight.color.setHex(p.hemiSky);
    this.hemiLight.groundColor.setHex(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;

    this.scene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);
    this.renderer.toneMappingExposure = p.exposure;

    // Auto-enable tactical flashlight in Night maps, off by default during daytime
    this.flashlightEnabled = tod === 'night';
  }

  setFlashlightEnabled(on: boolean): void {
    this.flashlightEnabled = on;
  }

  isFlashlightEnabled(): boolean {
    return this.flashlightEnabled;
  }

  toggleFlashlight(): boolean {
    this.flashlightEnabled = !this.flashlightEnabled;
    return this.flashlightEnabled;
  }

  /**
   * Renders a readable 3D curved translucent trajectory ribbon launching smoothly from the right hand
   * into the exact deterministic bounce & drop points, plus animated flow beads, surface-aligned bounce rings,
   * and a far-readable vertical drop beacon.
   */
  syncGrenadeTrajectory(
    preview: GrenadeTrajectoryPreview | null,
    kind: GrenadeKind,
    cooking: boolean,
    fuseFracRemaining: number,
    camPose?: CameraPose,
  ): void {
    if (!preview || preview.points.length < 2 || !camPose) {
      this.trajGroup.visible = false;
      return;
    }

    this.trajGroup.visible = true;
    const rawPts = preview.points;
    const maxPts = Math.min(256, rawPts.length);

    // Camera basis for right-hand visual arc offset so the curve reads cleanly in 3D from 1st-person POV
    const cosP = Math.cos(camPose.pitch);
    const fwdX = -Math.sin(camPose.yaw) * cosP;
    const fwdY = Math.sin(camPose.pitch);
    const fwdZ = -Math.cos(camPose.yaw) * cosP;
    const rightX = Math.cos(camPose.yaw);
    const rightZ = -Math.sin(camPose.yaw);
    // Up = cross(right, fwd)
    const upX = -rightZ * fwdY;
    const upY = rightZ * fwdX - rightX * fwdZ;
    const upZ = rightX * fwdY;

    // Right-hand start offset blended seamlessly into exact physics curve over first 2.8m
    const offX = rightX * 0.27 - upX * 0.2 + fwdX * 0.2;
    const offY = -upY * 0.2 + fwdY * 0.2;
    const offZ = rightZ * 0.27 - upZ * 0.2 + fwdZ * 0.2;

    const visualPts: Array<{ x: number; y: number; z: number; distAlong: number }> = [];
    let totalArcLen = 0;
    for (let i = 0; i < maxPts; i++) {
      const p = rawPts[i]!;
      if (i > 0) {
        const prev = rawPts[i - 1]!;
        totalArcLen += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
      }
      const u = Math.min(1, totalArcLen / 2.8);
      const blend = 1 - u * u * (3 - 2 * u); // 1 at hand -> 0 at 2.8m onward (exact physics!)
      visualPts.push({
        x: p.x + offX * blend,
        y: p.y + offY * blend,
        z: p.z + offZ * blend,
        distAlong: totalArcLen,
      });
    }

    // Build camera-facing translucent 3D ribbon geometry
    for (let i = 0; i < maxPts; i++) {
      const curr = visualPts[i]!;
      const prev = visualPts[Math.max(0, i - 1)]!;
      const next = visualPts[Math.min(maxPts - 1, i + 1)]!;
      this.trajScratchDir.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (this.trajScratchDir.lengthSq() < 1e-8) {
        this.trajScratchDir.set(fwdX, fwdY, fwdZ);
      } else {
        this.trajScratchDir.normalize();
      }
      this.trajScratchToCam.set(camPose.x - curr.x, camPose.y - curr.y, camPose.z - curr.z);
      const distFromCam = this.trajScratchToCam.length();
      if (distFromCam > 1e-4) this.trajScratchToCam.divideScalar(distFromCam);
      else this.trajScratchToCam.set(0, 1, 0);

      this.trajScratchSide.crossVectors(this.trajScratchDir, this.trajScratchToCam);
      if (this.trajScratchSide.lengthSq() < 1e-6) {
        this.trajScratchSide.set(rightX, 0, rightZ);
      } else {
        this.trajScratchSide.normalize();
      }

      // Scale ribbon width gently with distance so the arc stays crisp & readable far away
      const halfW = Math.min(0.095, Math.max(0.024, 0.022 + distFromCam * 0.0024));
      const vi = i * 6;
      this.trajRibbonPositions[vi] = curr.x - this.trajScratchSide.x * halfW;
      this.trajRibbonPositions[vi + 1] = curr.y - this.trajScratchSide.y * halfW;
      this.trajRibbonPositions[vi + 2] = curr.z - this.trajScratchSide.z * halfW;
      this.trajRibbonPositions[vi + 3] = curr.x + this.trajScratchSide.x * halfW;
      this.trajRibbonPositions[vi + 4] = curr.y + this.trajScratchSide.y * halfW;
      this.trajRibbonPositions[vi + 5] = curr.z + this.trajScratchSide.z * halfW;
    }
    this.trajRibbonGeo.setDrawRange(0, (maxPts - 1) * 6);
    (this.trajRibbonGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    const nowMs = performance.now();
    const danger = cooking && fuseFracRemaining < 0.35;
    const pulse = danger ? 0.55 + 0.45 * Math.sin(nowMs * 0.025) : 1;
    const baseHex = danger
      ? 0xef4444
      : kind === 'frag'
        ? 0xfbbf24
        : kind === 'flash'
          ? 0xbae6fd
          : 0xcbd5e1;

    this.trajRibbonMat.color.setHex(baseHex);
    this.trajRibbonMat.opacity = cooking ? 0.28 + 0.16 * pulse : 0.22;

    // Position animated flowing translucent beads evenly along the arc
    this.trajBeadMat.color.setHex(danger ? 0xfca5a5 : 0xfef3c7);
    this.trajBeadMat.opacity = cooking ? 0.78 : 0.58;
    const beadSpacing = Math.max(0.75, totalArcLen / this.trajBeads.length);
    const flowOffset = ((nowMs * 0.001 * 2.2) % beadSpacing);
    let segIdx = 0;
    for (let b = 0; b < this.trajBeads.length; b++) {
      const bead = this.trajBeads[b]!;
      const targetD = flowOffset + b * beadSpacing;
      if (targetD < 0.4 || targetD >= totalArcLen - 0.15) {
        bead.visible = false;
        continue;
      }
      while (segIdx < maxPts - 2 && visualPts[segIdx + 1]!.distAlong < targetD) {
        segIdx++;
      }
      const p0 = visualPts[segIdx]!;
      const p1 = visualPts[segIdx + 1]!;
      const span = Math.max(1e-5, p1.distAlong - p0.distAlong);
      const frac = Math.min(1, Math.max(0, (targetD - p0.distAlong) / span));
      const bx = p0.x + (p1.x - p0.x) * frac;
      const by = p0.y + (p1.y - p0.y) * frac;
      const bz = p0.z + (p1.z - p0.z) * frac;
      const distCam = Math.hypot(bx - camPose.x, by - camPose.y, bz - camPose.z);
      bead.visible = true;
      bead.position.set(bx, by, bz);
      bead.scale.setScalar(Math.min(2.1, Math.max(0.75, 0.7 + distCam * 0.055)));
    }

    // Surface-aligned translucent rings at every predicted wall/floor bounce
    this.trajBounceMat.color.setHex(danger ? 0xfca5a5 : baseHex);
    this.trajBounceMat.opacity = cooking ? 0.78 : 0.62;
    for (let i = 0; i < this.trajBounceRings.length; i++) {
      const ring = this.trajBounceRings[i]!;
      const dot = this.trajBounceDots[i]!;
      const b = preview.bounces[i];
      if (b) {
        ring.visible = true;
        dot.visible = true;
        this.trajScratchNormal.set(b.nx, b.ny, b.nz).normalize();
        ring.position.set(b.x + b.nx * 0.03, b.y + b.ny * 0.03, b.z + b.nz * 0.03);
        ring.quaternion.setFromUnitVectors(this.trajZAxis, this.trajScratchNormal);
        const distCam = Math.hypot(b.x - camPose.x, b.y - camPose.y, b.z - camPose.z);
        const bScale = Math.min(2.0, Math.max(0.9, 0.85 + distCam * 0.03));
        ring.scale.setScalar(bScale);
        dot.position.set(b.x, b.y, b.z);
        dot.scale.setScalar(bScale);
      } else {
        ring.visible = false;
        dot.visible = false;
      }
    }

    // Far-readable end target ring + glowing core + vertical drop beacon + frag blast zone
    const end = preview.endPoint;
    const endDistCam = Math.hypot(end.x - camPose.x, end.y - camPose.y, end.z - camPose.z);
    const endScale = Math.min(2.1, Math.max(1.0, 0.9 + endDistCam * 0.025));

    this.trajEndCore.position.set(end.x, end.y, end.z);
    this.trajEndCoreMat.color.setHex(danger ? 0xfca5a5 : 0xfef3c7);
    this.trajEndCoreMat.opacity = cooking ? 0.88 * pulse : 0.72;
    this.trajEndCore.scale.setScalar(endScale);

    this.trajEndRing.position.set(end.x, end.y + 0.04, end.z);
    this.trajEndRingMat.color.setHex(baseHex);
    this.trajEndRingMat.opacity = cooking ? 0.78 * pulse : 0.6;
    this.trajEndRing.scale.setScalar(endScale * (cooking ? 0.92 + 0.22 * pulse : 1.0));

    this.trajEndBeacon.position.set(end.x, end.y + 0.7, end.z);
    this.trajEndBeaconMat.color.setHex(baseHex);
    this.trajEndBeaconMat.opacity = cooking ? 0.42 * pulse : 0.28;

    this.trajBlastRing.visible = kind === 'frag';
    if (kind === 'frag') {
      this.trajBlastRing.position.set(end.x, Math.max(0.03, end.y), end.z);
      this.trajBlastRingMat.color.setHex(danger ? 0xef4444 : 0xf97316);
      this.trajBlastRingMat.opacity = cooking ? 0.26 * pulse : 0.16;
    }
  }

  private buildArmoryVisuals(world: World): void {
    while (this.armoryGroup.children.length > 0) {
      const child = this.armoryGroup.children[0]!;
      this.armoryGroup.remove(child);
    }
    this.armoryVisuals.clear();

    if (world.armoryPanels.length === 0) return;

    if (!this.armoryHeaderTex) {
      this.armoryHeaderTex = createArmoryHeaderTexture();
    }

    for (const hdr of world.armoryHeaders) {
      const yaw = Math.atan2(hdr.nx, hdr.nz);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(hdr.width, 0.72),
        new THREE.MeshStandardMaterial({
          map: this.armoryHeaderTex,
          emissiveMap: this.armoryHeaderTex,
          emissive: 0xffffff,
          emissiveIntensity: 0.6,
          roughness: 0.5,
          metalness: 0.1,
        }),
      );
      mesh.position.set(hdr.x, hdr.y, hdr.z);
      mesh.rotation.y = yaw;
      this.armoryGroup.add(mesh);
    }

    for (const panel of world.armoryPanels) {
      let tex = this.armoryTexCache.get(panel.weaponId);
      if (!tex) {
        tex = createArmoryPanelTexture(panel.weaponId);
        this.armoryTexCache.set(panel.weaponId, tex);
      }
      const yaw = Math.atan2(panel.nx, panel.nz);

      const frameMat = new THREE.MeshBasicMaterial({ color: 0x334155 });
      const frameMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(panel.width + 0.08, panel.height + 0.08),
        frameMat,
      );
      frameMesh.position.set(panel.x, panel.y, panel.z);
      frameMesh.rotation.y = yaw;

      const faceMat = new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: 0xffffff,
        emissiveIntensity: 0.52,
        roughness: 0.45,
        metalness: 0.15,
      });
      const faceMesh = new THREE.Mesh(new THREE.PlaneGeometry(panel.width, panel.height), faceMat);
      faceMesh.position.set(panel.x + panel.nx * 0.012, panel.y, panel.z + panel.nz * 0.012);
      faceMesh.rotation.y = yaw;

      this.armoryGroup.add(frameMesh, faceMesh);
      this.armoryVisuals.set(panel.id, { panel, frameMat, faceMat });
    }
  }

  syncArmoryPanels(
    loadout: PlayerLoadout,
    hoveredPanelId: string | null,
    flashPanelId: string | null,
  ): void {
    for (const [id, vis] of this.armoryVisuals) {
      const wId = vis.panel.weaponId;
      const isEquipped =
        loadout.primary === wId || loadout.secondary === wId || loadout.grenade === wId;
      if (id === flashPanelId) {
        vis.frameMat.color.setHex(0xffffff);
        vis.faceMat.emissiveIntensity = 1.15;
      } else if (id === hoveredPanelId) {
        vis.frameMat.color.setHex(isEquipped ? 0xfde047 : 0xe2e8f0);
        vis.faceMat.emissiveIntensity = 0.85;
      } else if (isEquipped) {
        vis.frameMat.color.setHex(0xf59e0b);
        vis.faceMat.emissiveIntensity = 0.68;
      } else {
        vis.frameMat.color.setHex(0x334155);
        vis.faceMat.emissiveIntensity = 0.48;
      }
    }
  }

  loadWorld(world: World, dummies: readonly BeanDummy[]): void {
    // Dispose previous world meshes & dummy visuals cleanly
    while (this.worldGroup.children.length > 0) {
      const child = this.worldGroup.children[0]!;
      this.worldGroup.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }
    this.dummyVisuals.clear();
    for (const vis of this.pickupVisuals.values()) {
      this.scene.remove(vis.group);
    }
    this.pickupVisuals.clear();

    this.currentWorldBounds = { ...world.bounds };
    const halfSpan = Math.max(
      Math.abs(world.bounds.minX),
      Math.abs(world.bounds.maxX),
      Math.abs(world.bounds.minZ),
      Math.abs(world.bounds.maxZ),
      72,
    );
    const shadowHalf = Math.min(115, halfSpan + 12);
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.applyTimeOfDay(world.timeOfDay);
    this.buildWorldMeshes(world);
    this.buildArmoryVisuals(world);

    for (const d of dummies) {
      const vis = createDummyVisual(d);
      this.dummyVisuals.set(d.id, vis);
      this.worldGroup.add(vis.group);
    }
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  setZoomAndSpeedFov(zoom: number, speedBonusDeg: number): void {
    const nextZoom = Math.max(1.0, zoom);
    if (
      Math.abs(nextZoom - this.zoomFactor) > 1e-4 ||
      Math.abs(speedBonusDeg - this.speedFovBonusDeg) > 1e-3
    ) {
      this.zoomFactor = nextZoom;
      this.speedFovBonusDeg = speedBonusDeg;
      this.updateCameraFov();
    }
  }

  applySettings(settings: ClientSettings): void {
    this.horizontalFovDeg = settings.fov;
    this.renderScale = settings.renderScale;

    const shadowsOn = settings.shadows !== 'off';
    this.renderer.shadowMap.enabled = shadowsOn;
    this.sunLight.castShadow = shadowsOn;
    const mapSize = settings.shadows === 'high' ? 2048 : 1024;
    if (this.sunLight.shadow.mapSize.width !== mapSize) {
      this.sunLight.shadow.mapSize.set(mapSize, mapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }

    this.handleResize();
  }

  private updateCameraFov(): void {
    const aspect = this.camera.aspect;
    const effHorizontal = (this.horizontalFovDeg + this.speedFovBonusDeg) / this.zoomFactor;
    const hRad = degToRad(effHorizontal);
    const vRad = 2 * Math.atan(Math.tan(hRad * 0.5) / Math.max(aspect, 0.1));
    this.camera.fov = radToDeg(vRad);
    this.camera.updateProjectionMatrix();
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.renderScale;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / Math.max(h, 1);
    this.updateCameraFov();
  };

  private buildWorldMeshes(world: World): void {
    const materialCache = new Map<string, THREE.MeshStandardMaterial>();
    const buckets = new Map<string, THREE.BufferGeometry[]>();
    const floorBuckets = new Map<string, THREE.BufferGeometry[]>();
    const sprayWallTex = createSprayBoardTexture();

    const getMaterial = (c: Collider): { key: string; mat: THREE.MeshStandardMaterial } => {
      const key = `${c.surface}:${c.color}`;
      let mat = materialCache.get(key);
      if (!mat) {
        const roughness =
          c.surface === 'metal'
            ? 0.35
            : c.surface === 'wood'
              ? 0.72
              : c.surface === 'grass'
                ? 0.92
                : 0.82;
        const metalness = c.surface === 'metal' ? 0.52 : 0.04;
        mat = new THREE.MeshStandardMaterial({
          color: c.color,
          map: this.textures.get(c.surface) ?? null,
          roughness,
          metalness,
          vertexColors: true,
        });
        materialCache.set(key, mat);
      }
      return { key, mat };
    };

    const pushToBucket = (
      map: Map<string, THREE.BufferGeometry[]>,
      key: string,
      geo: THREE.BufferGeometry,
    ): void => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(geo);
    };

    const mat4 = new THREE.Matrix4();
    const posVec = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scaleOne = new THREE.Vector3(1, 1, 1);

    for (const c of world.colliders) {
      const { key } = getMaterial(c);

      if (c.kind === 'aabb') {
        const sx = c.maxX - c.minX;
        const sy = c.maxY - c.minY;
        const sz = c.maxZ - c.minZ;
        const geo = new THREE.BoxGeometry(sx, sy, sz);

        if (c.tag === 'spray-wall') {
          const targetMat = new THREE.MeshStandardMaterial({
            map: sprayWallTex,
            roughness: 0.85,
            metalness: 0.02,
          });
          const sideMat = new THREE.MeshStandardMaterial({
            color: c.color,
            map: this.textures.get(c.surface) ?? null,
            roughness: 0.82,
            metalness: 0.04,
          });
          const mesh = new THREE.Mesh(geo, [sideMat, sideMat, sideMat, sideMat, targetMat, sideMat]);
          mesh.position.set(
            (c.minX + c.maxX) * 0.5,
            (c.minY + c.maxY) * 0.5,
            (c.minZ + c.maxZ) * 0.5,
          );
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.worldGroup.add(mesh);
          continue;
        }

        applyBoxWorldUvs(geo, sx, sy, sz);
        geo.translate(
          (c.minX + c.maxX) * 0.5,
          (c.minY + c.maxY) * 0.5,
          (c.minZ + c.maxZ) * 0.5,
        );
        const isFloor = c.tag === 'floor' || sy <= 0.05;
        applyVertexContactAo(geo, c.minY, c.maxY, isFloor);
        pushToBucket(c.tag === 'floor' ? floorBuckets : buckets, key, geo);
      } else if (c.kind === 'obb') {
        const sx = c.halfExtents.x * 2;
        const sy = c.halfExtents.y * 2;
        const sz = c.halfExtents.z * 2;
        const geo = new THREE.BoxGeometry(sx, sy, sz);
        applyBoxWorldUvs(geo, sx, sy, sz);

        const basis = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(c.axisX.x, c.axisX.y, c.axisX.z),
          new THREE.Vector3(c.axisY.x, c.axisY.y, c.axisY.z),
          new THREE.Vector3(c.axisZ.x, c.axisZ.y, c.axisZ.z),
        );
        quat.setFromRotationMatrix(basis);
        posVec.set(c.center.x, c.center.y, c.center.z);
        mat4.compose(posVec, quat, scaleOne);
        geo.applyMatrix4(mat4);
        applyVertexContactAo(geo, c.minY, c.maxY, false);
        pushToBucket(buckets, key, geo);
      } else {
        const h = c.yMax - c.yMin;
        const geo = new THREE.CylinderGeometry(c.radius, c.radius, h, 20);
        geo.translate(c.x, (c.yMin + c.yMax) * 0.5, c.z);
        applyVertexContactAo(geo, c.yMin, c.yMax, false);
        pushToBucket(buckets, key, geo);
      }
    }

    // Merge all static structures per material (keeps draw calls ~15-25 even on huge 5x5 seeded maps!)
    const emitMerged = (map: Map<string, THREE.BufferGeometry[]>, castShadow: boolean): void => {
      for (const [key, geos] of map) {
        const mat = materialCache.get(key);
        if (!mat || geos.length === 0) continue;
        const merged = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
        if (!merged) continue;
        if (geos.length > 1) {
          for (const g of geos) g.dispose();
        }
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        this.worldGroup.add(mesh);
      }
    };

    emitMerged(floorBuckets, false);
    emitMerged(buckets, true);
  }

  setDummiesVisible(visible: boolean): void {
    this.dummiesVisible = visible;
    if (!visible) {
      for (const vis of this.dummyVisuals.values()) {
        vis.group.visible = false;
      }
    }
  }

  syncDummies(dummies: readonly BeanDummy[]): void {
    if (!this.dummiesVisible) return;
    const flashColor = new THREE.Color(0xffffff);
    for (let i = 0; i < dummies.length; i++) {
      const d = dummies[i]!;
      const vis = this.dummyVisuals.get(d.id);
      if (!vis) continue;

      vis.group.visible = d.alive;
      if (!d.alive) continue;

      vis.group.position.set(d.x, d.y, d.z);
      vis.group.rotation.x = -d.flinchAngle;

      if (d.hitFlashSec > 0) {
        const f = Math.min(1, d.hitFlashSec / 0.14);
        vis.bodyMat.color.copy(vis.baseColor).lerp(flashColor, f * 0.78);
        vis.headMat.color.copy(vis.baseColor).lerp(flashColor, f * 0.9);
      } else {
        vis.bodyMat.color.copy(vis.baseColor);
        vis.headMat.color.copy(vis.baseColor).offsetHSL(0, 0, 0.1);
      }

      if (vis.lastHp !== d.hp) {
        vis.lastHp = d.hp;
        drawDummyHpBadge(vis.hpCtx, d.label, d.hp, d.maxHp);
        vis.hpTex.needsUpdate = true;
      }
    }
  }

  syncRemotePlayers(
    players: readonly InterpolatedRemotePlayer[],
    localTeam: TeamId,
    camPose: CameraPose,
    world: World,
    allHostile = false,
  ): void {
    const activeIds = new Set<number>();
    const flashColor = new THREE.Color(0xffffff);

    for (let i = 0; i < players.length; i++) {
      const p = players[i]!;
      activeIds.add(p.id);

      let vis = this.remoteVisuals.get(p.id);
      if (!vis) {
        vis = createRemotePlayerVisual(p);
        this.remoteVisuals.set(p.id, vis);
        this.scene.add(vis.group);
      }

      vis.group.visible = p.alive;
      if (!p.alive) continue;

      // Update color: distinct team colors in team modes, bright hostile amber/crimson in FFA/GunGame
      if (allHostile) {
        vis.baseColor.setHex(0xea580c);
      } else if (vis.team !== p.team) {
        vis.team = p.team;
        vis.baseColor.setHex(p.team === 'blue' ? 0x3b82f6 : 0xef4444);
      }

      vis.group.position.set(p.x, p.y, p.z);
      vis.group.rotation.set(0, p.yaw, 0);

      // Crouch compression & lean shift/roll on upper rig
      const crouchScale = 1 - p.crouch * 0.28;
      vis.bodyMesh.scale.set(1, crouchScale, 1);
      vis.bodyMesh.position.y = 0.72 * crouchScale;
      vis.upperRig.position.set(p.lean * 0.28, -p.crouch * 0.44, 0);
      vis.upperRig.rotation.z = -p.lean * 0.16;
      // Third-person melee swing arc when remote player slashes/stabs
      if (p.meleeActive && !vis.wasMeleeActive) {
        vis.meleeSwingTimer = 0.38;
      }
      vis.wasMeleeActive = p.meleeActive;
      if (vis.meleeSwingTimer > 0) {
        vis.meleeSwingTimer = Math.max(0, vis.meleeSwingTimer - 0.016);
        const sProg = 1 - vis.meleeSwingTimer / 0.38;
        const arc = Math.sin(sProg * Math.PI);
        vis.weaponAnchor.position.set(0.26 - arc * 0.24, 1.24 + arc * 0.06, -0.16 - arc * 0.28);
        vis.weaponAnchor.rotation.set(p.pitch - arc * 0.45, arc * 1.35, arc * 0.85);
      } else {
        vis.weaponAnchor.position.set(0.26, 1.24, -0.16);
        vis.weaponAnchor.rotation.set(p.pitch, 0, 0);
      }

      for (const id of ALL_WEAPON_IDS) {
        vis.weaponModels[id].visible = p.weapon === id;
      }

      if (p.hitFlashSec > 0) {
        const f = Math.min(1, p.hitFlashSec / 0.14);
        vis.bodyMat.color.copy(vis.baseColor).lerp(flashColor, f * 0.8);
        vis.headMat.color.copy(vis.baseColor).lerp(flashColor, f * 0.92);
      } else {
        vis.bodyMat.color.copy(vis.baseColor);
        vis.headMat.color.copy(vis.baseColor).offsetHSL(0, 0, 0.1);
      }

      const isTeammate = !allHostile && p.team === localTeam;
      const dx = p.x - camPose.x;
      const dy = p.y + 1.55 - camPose.y;
      const dz = p.z - camPose.z;
      const dist = Math.hypot(dx, dy, dz);
      let hasLos = true;
      if (dist > 0.3) {
        const hit = raycastWorld(
          camPose.x,
          camPose.y,
          camPose.z,
          dx / dist,
          dy / dist,
          dz / dist,
          dist,
          world,
        );
        hasLos = !hit.hit || hit.distance >= dist - 0.35;
      }

      if (isTeammate) {
        vis.tagSprite.visible = true;
        vis.tagSprite.material.opacity = hasLos ? 0.95 : 0.45;
        vis.tagSprite.material.depthTest = hasLos;
      } else {
        vis.tagSprite.visible = false;
      }

      const tagScale = Math.max(0.9, Math.min(2.4, 0.75 + dist * 0.045));
      vis.tagSprite.scale.set(1.28 * tagScale, 0.35 * tagScale, 1);
      vis.tagSprite.position.y = 2.12 - p.crouch * 0.44;

      const tagKey = `${p.name}|${p.team}|${isTeammate ? p.hp : -1}`;
      if (vis.lastTagKey !== tagKey) {
        vis.lastTagKey = tagKey;
        drawPlayerNametag(vis.tagCtx, p.name, p.team, p.hp, isTeammate);
        vis.tagTex.needsUpdate = true;
      }
    }

    for (const [id, vis] of this.remoteVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        vis.tagTex.dispose();
        vis.bodyMat.dispose();
        vis.headMat.dispose();
        this.remoteVisuals.delete(id);
      }
    }
  }

  syncProjectiles(
    grenades: readonly ActiveGrenade[],
    smokeClouds: readonly ActiveSmokeCloud[],
  ): void {
    const activeGrenadeIds = new Set<number>();
    for (const g of grenades) {
      activeGrenadeIds.add(g.id);
      let mesh = this.grenadeVisuals.get(g.id);
      if (!mesh) {
        mesh = new THREE.Group();
        const bodyMat = new THREE.MeshStandardMaterial({
          color: g.kind === 'frag' ? 0x4b5842 : g.kind === 'smoke' ? 0x55644a : 0x1e242d,
          roughness: 0.48,
          metalness: 0.35,
        });
        const body =
          g.kind === 'frag'
            ? new THREE.Mesh(new THREE.SphereGeometry(0.068, 12, 10), bodyMat)
            : new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.16, 12), bodyMat);
        mesh.add(body);
        if (g.kind === 'smoke') {
          const band = new THREE.Mesh(
            new THREE.CylinderGeometry(0.05, 0.05, 0.032, 12),
            new THREE.MeshBasicMaterial({ color: 0xeab308 }),
          );
          band.position.y = 0.025;
          mesh.add(band);
        }
        const glow = new THREE.Mesh(
          new THREE.SphereGeometry(0.03, 6, 6),
          new THREE.MeshBasicMaterial({
            color: g.kind === 'frag' ? 0xff5a5f : g.kind === 'flash' ? 0xf8fafc : 0x5ef2c2,
          }),
        );
        glow.position.y = 0.075;
        mesh.add(glow);
        this.grenadeVisuals.set(g.id, mesh);
        this.scene.add(mesh);
      }
      mesh.position.set(g.x, g.y, g.z);
      if (!g.settled) {
        mesh.rotation.x += 0.24;
        mesh.rotation.z += 0.16;
      }
    }
    for (const [id, mesh] of this.grenadeVisuals) {
      if (!activeGrenadeIds.has(id)) {
        this.scene.remove(mesh);
        this.grenadeVisuals.delete(id);
      }
    }

    const activeSmokeIds = new Set<number>();
    for (const sc of smokeClouds) {
      activeSmokeIds.add(sc.id);
      let group = this.smokeVisuals.get(sc.id);
      if (!group) {
        group = new THREE.Group();
        const puffGeo = new THREE.IcosahedronGeometry(1, 2);
        const offsets: Array<[number, number, number, number]> = [
          [0, 1.35, 0, 2.35],
          [1.65, 1.15, 0.9, 1.95],
          [-1.65, 1.15, 0.95, 1.9],
          [0.95, 1.25, -1.6, 2.0],
          [-1.2, 1.2, -1.45, 1.85],
          [0, 2.65, 0.2, 1.85],
          [1.2, 2.35, -0.7, 1.65],
          [-1.15, 2.3, 0.8, 1.6],
        ];
        for (let i = 0; i < offsets.length; i++) {
          const [ox, oy, oz, r] = offsets[i]!;
          const shade = i % 2 === 0 ? 0xd2d8e0 : 0xbec6d1;
          const mat = new THREE.MeshStandardMaterial({
            color: shade,
            roughness: 0.96,
            metalness: 0.0,
            transparent: true,
            opacity: 0.92,
            depthWrite: true,
          });
          const puff = new THREE.Mesh(puffGeo, mat);
          puff.position.set(ox, oy, oz);
          puff.scale.setScalar(r);
          group.add(puff);
        }
        group.position.set(sc.x, sc.y, sc.z);
        this.smokeVisuals.set(sc.id, group);
        this.scene.add(group);
      }
      const age = sc.maxDurationSec - sc.remainingSec;
      const grow = Math.min(1, age / 0.85);
      const fade = sc.remainingSec < 2.0 ? Math.max(0, sc.remainingSec / 2.0) : 1;
      const scale = (0.35 + 0.65 * grow) * (0.75 + 0.25 * fade);
      group.scale.setScalar(scale);
      group.rotation.y = age * 0.06;
      for (const child of group.children) {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
          child.material.opacity = 0.93 * fade;
        }
      }
    }
    for (const [id, group] of this.smokeVisuals) {
      if (!activeSmokeIds.has(id)) {
        this.scene.remove(group);
        this.smokeVisuals.delete(id);
      }
    }
  }

  /**
   * Renders glowing 3D Health (emerald medkit cross) & Ammo (amber tactical crate) pickup pads
   * with animated floating spin and cooldown ring state.
   */
  syncPickups(pickups: readonly PickupRuntimeState[], timeSec: number): void {
    const activeIds = new Set<number>();
    for (const p of pickups) {
      activeIds.add(p.id);
      let vis = this.pickupVisuals.get(p.id);
      if (!vis) {
        const group = new THREE.Group();
        const isHealth = p.kind === 'health';
        const accentHex = isHealth ? 0x10b981 : 0xf59e0b;

        // Grounded tactical hexagonal pad
        const padMat = new THREE.MeshStandardMaterial({
          color: 0x222833,
          roughness: 0.55,
          metalness: 0.45,
        });
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.76, 0.09, 6), padMat);
        pad.position.y = 0.045;
        pad.receiveShadow = true;
        group.add(pad);

        // Glowing perimeter ring
        const ringMat = new THREE.MeshBasicMaterial({
          color: accentHex,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        const ringMesh = new THREE.Mesh(new THREE.RingGeometry(0.56, 0.68, 24), ringMat);
        ringMesh.rotation.x = -Math.PI / 2;
        ringMesh.position.y = 0.105;
        group.add(ringMesh);

        // Floating 3D icon (Emerald Medkit Cross OR Amber Tactical Ammo Box)
        const iconGroup = new THREE.Group();
        if (isHealth) {
          const caseMat = new THREE.MeshStandardMaterial({
            color: 0xf1f5f9,
            roughness: 0.35,
            metalness: 0.15,
            emissive: 0x064e3b,
            emissiveIntensity: 0.35,
          });
          const crossMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.32, 0.18), caseMat);
          const barH = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.07, 0.2), crossMat);
          const barV = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.24, 0.2), crossMat);
          iconGroup.add(box, barH, barV);
        } else {
          const crateMat = new THREE.MeshStandardMaterial({
            color: 0x3b4432,
            roughness: 0.48,
            metalness: 0.35,
            emissive: 0x451a03,
            emissiveIntensity: 0.3,
          });
          const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.28, 0.26), crateMat);
          const lid = new THREE.Mesh(new THREE.BoxGeometry(0.49, 0.06, 0.29), crateMat);
          lid.position.y = 0.14;
          const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.055, 0.275), stripeMat);
          stripe.position.y = 0.02;
          iconGroup.add(box, lid, stripe);
        }
        iconGroup.position.y = 0.65;
        group.add(iconGroup);
        group.position.set(p.x, p.y, p.z);
        this.scene.add(group);
        vis = { group, iconGroup, ringMesh, ringMat };
        this.pickupVisuals.set(p.id, vis);
      }

      const ready = p.respawnTimerSec <= 0;
      vis.iconGroup.visible = ready;
      if (ready) {
        vis.iconGroup.position.y = 0.62 + Math.sin(timeSec * 3.1 + p.id) * 0.09;
        vis.iconGroup.rotation.y = timeSec * 1.45 + p.id;
        vis.ringMat.opacity = 0.72 + Math.sin(timeSec * 4.5 + p.id) * 0.2;
        vis.ringMesh.scale.setScalar(1.0);
      } else {
        const frac = 1 - Math.max(0, Math.min(1, p.respawnTimerSec / Math.max(0.1, p.maxRespawnSec)));
        vis.ringMat.opacity = 0.22 + frac * 0.32;
        vis.ringMesh.scale.setScalar(0.35 + frac * 0.65);
      }
    }

    for (const [id, vis] of this.pickupVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        this.pickupVisuals.delete(id);
      }
    }
  }

  /**
   * Renders the glowing 3D King of the Hill capture zone ring and translucent vertical sky beacon.
   */
  syncHillZone(
    hill: HillZone | null,
    ownerTeam: TeamId | 'neutral',
    contested: boolean,
    timeSec: number,
  ): void {
    if (!hill) {
      if (this.hillGroup) this.hillGroup.visible = false;
      return;
    }

    if (!this.hillGroup) {
      this.hillGroup = new THREE.Group();
      this.hillRingMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 48), this.hillRingMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.08;

      this.hillBeamMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 14, 36, 1, true), this.hillBeamMat);
      beam.position.y = 7.0;

      this.hillGroup.add(ring, beam);
      this.scene.add(this.hillGroup);
    }

    this.hillGroup.visible = true;
    this.hillGroup.position.set(hill.x, hill.y, hill.z);
    this.hillGroup.scale.set(hill.radius, 1, hill.radius);

    const colorHex = contested
      ? 0xf59e0b
      : ownerTeam === 'red'
        ? 0xef4444
        : ownerTeam === 'blue'
          ? 0x3b82f6
          : 0x38bdf8;
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * (contested ? 10 : 3.2));
    this.hillRingMat?.color.setHex(colorHex);
    if (this.hillRingMat) this.hillRingMat.opacity = 0.58 + pulse * 0.28;
    this.hillBeamMat?.color.setHex(colorHex);
    if (this.hillBeamMat) this.hillBeamMat.opacity = 0.08 + pulse * 0.07;
  }

  /**
   * Renders a smooth cinematic aerial orbit over the current map for the Tactical Main Menu & Lobby backdrop.
   */
  renderMenuOrbit(timeSec: number): RenderStats {
    const cx = (this.currentWorldBounds.minX + this.currentWorldBounds.maxX) * 0.5;
    const cz = (this.currentWorldBounds.minZ + this.currentWorldBounds.maxZ) * 0.5;
    const span = Math.max(
      this.currentWorldBounds.maxX - this.currentWorldBounds.minX,
      this.currentWorldBounds.maxZ - this.currentWorldBounds.minZ,
      64,
    );
    const radius = Math.min(54, span * 0.36);
    const angle = timeSec * 0.11;
    const camX = cx + Math.cos(angle) * radius;
    const camZ = cz + Math.sin(angle) * radius;
    const camY = 17 + Math.sin(timeSec * 0.25) * 2.5;

    this.flashlightSpot.intensity = 0;
    this.flashlightFill.intensity = 0;
    this.trajGroup.visible = false;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(cx, 1.8, cz);
    this.camera.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  projectToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const visible = v.z >= -1 && v.z <= 1;
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
      visible,
    };
  }

  render(pose: CameraPose): RenderStats {
    this.camera.position.set(pose.x, pose.y, pose.z);
    this.camera.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
    this.camera.updateMatrixWorld();

    if (this.flashlightEnabled) {
      this.camera.matrixWorld.extractBasis(this.camRightScratch, this.camUpScratch, this.camFwdScratch);
      this.camFwdScratch.negate(); // Three.js camera looks down -Z
      this.flashlightSpot.position
        .copy(this.camera.position)
        .addScaledVector(this.camRightScratch, 0.14)
        .addScaledVector(this.camUpScratch, -0.09)
        .addScaledVector(this.camFwdScratch, 0.16);
      this.flashlightTarget.position
        .copy(this.camera.position)
        .addScaledVector(this.camFwdScratch, 26);
      this.flashlightTarget.updateMatrixWorld();

      this.flashlightFill.position
        .copy(this.camera.position)
        .addScaledVector(this.camFwdScratch, 1.2);

      const isNight = this.currentTimeOfDay === 'night';
      this.flashlightSpot.intensity = isNight ? 72 : 24;
      this.flashlightFill.intensity = isNight ? 2.6 : 0.7;
    } else {
      this.flashlightSpot.intensity = 0;
      this.flashlightFill.intensity = 0;
    }

    this.renderer.render(this.scene, this.camera);
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
