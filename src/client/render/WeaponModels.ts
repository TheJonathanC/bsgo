import * as THREE from 'three';
import { WeaponId, clamp } from '../../sim';

export interface WeaponRig {
  root: THREE.Group;
  /** Moving bolt carrier, pistol slide, shotgun pump forend, sniper bolt handle, or MP5 cocking handle */
  slideOrBolt: THREE.Object3D;
  /** Detachable magazine (or grenade pull-pin for throwables) */
  mag: THREE.Object3D;
  muzzlePoint: THREE.Object3D;
  ejectPoint: THREE.Object3D;
  flashGroup: THREE.Group;
  hipPos: THREE.Vector3;
  adsPos: THREE.Vector3;
  hipRot: THREE.Euler;
  adsRot: THREE.Euler;
  boltRestZ: number;
  boltBackZ: number;
  magRestPos: THREE.Vector3;
}

export interface ViewmodelMaterials {
  receiverBlack: THREE.MeshStandardMaterial;
  steelDark: THREE.MeshStandardMaterial;
  steelChrome: THREE.MeshStandardMaterial;
  steelStainless: THREE.MeshStandardMaterial;
  polymerMatte: THREE.MeshStandardMaterial;
  polymerGrip: THREE.MeshStandardMaterial;
  olivePolymer: THREE.MeshStandardMaterial;
  bakeliteMag: THREE.MeshStandardMaterial;
  walnutWood: THREE.MeshStandardMaterial;
  brassMetal: THREE.MeshStandardMaterial;
  smokeBandYellow: THREE.MeshStandardMaterial;
  opticGlass: THREE.MeshPhysicalMaterial;
  reticleGlow: THREE.MeshBasicMaterial;
  tritiumGreen: THREE.MeshBasicMaterial;
  tritiumWhite: THREE.MeshBasicMaterial;
}

function createBrushedMetalMaps(): { roughnessMap: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#5c5c5c';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const v = 82 + ((y * 41) % 34);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(0, y, size, 1);
  }
  for (let i = 0; i < 900; i++) {
    const x = (i * 53) % size;
    const y = (i * 97) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.09)';
    ctx.fillRect(x, y, 22, 1);
  }

  const roughTex = new THREE.CanvasTexture(c);
  roughTex.wrapS = THREE.RepeatWrapping;
  roughTex.wrapT = THREE.RepeatWrapping;

  const bumpTex = new THREE.CanvasTexture(c);
  bumpTex.wrapS = THREE.RepeatWrapping;
  bumpTex.wrapT = THREE.RepeatWrapping;
  return { roughnessMap: roughTex, bumpMap: bumpTex };
}

function createPolymerStippleMap(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const shade = 88 + (((x * 19 + y * 37) ^ (x * y)) & 72);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}

function createWalnutWoodMap(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#6c3a1c';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const wave = Math.sin(y * 0.16) * 14 + Math.cos(y * 0.045) * 10 + Math.sin(y * 0.42) * 4;
    const r = clamp(Math.round(108 + wave), 64, 142);
    const g = clamp(Math.round(58 + wave * 0.55), 32, 84);
    const b = clamp(Math.round(28 + wave * 0.3), 14, 46);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, size, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createViewmodelMaterials(): ViewmodelMaterials {
  const { roughnessMap, bumpMap } = createBrushedMetalMaps();
  const stipple = createPolymerStippleMap();
  const woodMap = createWalnutWoodMap();

  return {
    receiverBlack: new THREE.MeshStandardMaterial({
      color: 0x1b1f26,
      roughness: 0.42,
      metalness: 0.82,
      roughnessMap,
      bumpMap,
      bumpScale: 0.0014,
    }),
    steelDark: new THREE.MeshStandardMaterial({
      color: 0x2c323c,
      roughness: 0.34,
      metalness: 0.88,
      roughnessMap,
      bumpMap,
      bumpScale: 0.0016,
    }),
    steelChrome: new THREE.MeshStandardMaterial({
      color: 0x9aa4b2,
      roughness: 0.22,
      metalness: 0.96,
      roughnessMap,
      bumpMap,
      bumpScale: 0.0009,
    }),
    steelStainless: new THREE.MeshStandardMaterial({
      color: 0xbac4d0,
      roughness: 0.26,
      metalness: 0.94,
      roughnessMap,
      bumpMap,
      bumpScale: 0.0011,
    }),
    polymerMatte: new THREE.MeshStandardMaterial({
      color: 0x1c2026,
      roughness: 0.72,
      metalness: 0.08,
    }),
    polymerGrip: new THREE.MeshStandardMaterial({
      color: 0x181b20,
      roughness: 0.82,
      metalness: 0.06,
      bumpMap: stipple,
      bumpScale: 0.0032,
    }),
    olivePolymer: new THREE.MeshStandardMaterial({
      color: 0x4b5842,
      roughness: 0.68,
      metalness: 0.1,
      bumpMap: stipple,
      bumpScale: 0.0018,
    }),
    bakeliteMag: new THREE.MeshStandardMaterial({
      color: 0x522e20,
      roughness: 0.52,
      metalness: 0.14,
      bumpMap: stipple,
      bumpScale: 0.0012,
    }),
    walnutWood: new THREE.MeshStandardMaterial({
      color: 0xa46334,
      map: woodMap,
      roughness: 0.54,
      metalness: 0.05,
    }),
    brassMetal: new THREE.MeshStandardMaterial({
      color: 0xc8a44d,
      roughness: 0.3,
      metalness: 0.9,
    }),
    smokeBandYellow: new THREE.MeshStandardMaterial({
      color: 0xd9a82e,
      roughness: 0.45,
      metalness: 0.18,
    }),
    opticGlass: new THREE.MeshPhysicalMaterial({
      color: 0x8be9fd,
      transparent: true,
      opacity: 0.06,
      roughness: 0.04,
      metalness: 0.12,
      depthWrite: false,
    }),
    reticleGlow: new THREE.MeshBasicMaterial({
      color: 0xff3b47,
      transparent: true,
      opacity: 0.85,
    }),
    tritiumGreen: new THREE.MeshBasicMaterial({ color: 0x4ade80 }),
    tritiumWhite: new THREE.MeshBasicMaterial({ color: 0xf1f5f9 }),
  };
}

export function createMuzzleFlashTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, size * 0.48);
  grad.addColorStop(0, 'rgba(255, 252, 230, 1)');
  grad.addColorStop(0.26, 'rgba(255, 205, 100, 0.94)');
  grad.addColorStop(0.62, 'rgba(255, 120, 30, 0.36)');
  grad.addColorStop(1, 'rgba(255, 80, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = 'rgba(255, 248, 210, 0.92)';
  const rays = 6;
  for (let i = 0; i < rays; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((i * Math.PI) / (rays / 2) + 0.15);
    ctx.beginPath();
    ctx.moveTo(0, -5.5);
    ctx.lineTo(size * 0.46, 0);
    ctx.lineTo(0, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMuzzleFlashGroup(tex: THREE.CanvasTexture, scale: number): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const q1 = new THREE.Mesh(new THREE.PlaneGeometry(scale, scale), mat);
  const q2 = new THREE.Mesh(new THREE.PlaneGeometry(scale * 1.2, scale * 0.72), mat);
  q2.rotation.y = Math.PI / 2;
  q2.position.z = -scale * 0.38;
  const q3 = new THREE.Mesh(new THREE.PlaneGeometry(scale * 1.2, scale * 0.72), mat);
  q3.rotation.y = Math.PI / 2;
  q3.rotation.x = Math.PI / 2;
  q3.position.z = -scale * 0.38;

  g.add(q1, q2, q3);
  g.visible = false;
  return g;
}

/**
 * Extrudes a 2D side profile in (Z, Y) centered on X, oriented so +shapeX points forward (-Z).
 */
function extrudeSideProfile(
  shape: THREE.Shape,
  widthX: number,
  bevel: number,
  mat: THREE.Material,
): THREE.Mesh {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: widthX,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 12,
  });
  geo.translate(0, 0, -widthX * 0.5);
  geo.rotateY(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

// ============================================================================
// 1. AK-47 (Classic Stamped-Steel Receiver + Walnut Furniture + Curved Mag)
// ============================================================================
function buildAk47Rig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // Stamped steel receiver + ribbed dust cover + rivets
  const recShape = new THREE.Shape();
  recShape.moveTo(-0.075, -0.022);
  recShape.lineTo(0.165, -0.022);
  recShape.lineTo(0.175, -0.01);
  recShape.lineTo(0.175, 0.026);
  recShape.lineTo(-0.075, 0.026);
  recShape.closePath();
  root.add(extrudeSideProfile(recShape, 0.032, 0.0022, mats.receiverBlack));

  const coverShape = new THREE.Shape();
  coverShape.moveTo(-0.072, 0.024);
  coverShape.lineTo(0.155, 0.024);
  coverShape.lineTo(0.14, 0.05);
  coverShape.lineTo(-0.052, 0.048);
  coverShape.closePath();
  root.add(extrudeSideProfile(coverShape, 0.028, 0.003, mats.steelDark));

  for (let i = 0; i < 3; i++) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.0035, 0.009), mats.steelDark);
    rib.position.set(0, 0.041, 0.02 - i * 0.042);
    root.add(rib);
  }

  const rivetGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.038, 8);
  rivetGeo.rotateZ(Math.PI / 2);
  for (const [z, y] of [
    [-0.145, 0.012],
    [-0.145, -0.008],
    [-0.115, -0.012],
    [0.045, 0.008],
    [0.055, -0.01],
  ] as Array<[number, number]>) {
    const r = new THREE.Mesh(rivetGeo, mats.steelChrome);
    r.position.set(0, y, z);
    root.add(r);
  }

  // Selector lever
  const selector = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.012, 0.095), mats.steelDark);
  selector.position.set(0.02, 0.008, -0.02);
  selector.rotation.x = -0.06;
  root.add(selector);

  // Classic angled walnut wood AK buttstock + steel buttplate
  const stockShape = new THREE.Shape();
  stockShape.moveTo(-0.072, 0.024);
  stockShape.lineTo(-0.255, 0.002);
  stockShape.lineTo(-0.255, -0.074);
  stockShape.lineTo(-0.228, -0.074);
  stockShape.lineTo(-0.075, -0.014);
  stockShape.closePath();
  root.add(extrudeSideProfile(stockShape, 0.029, 0.0032, mats.walnutWood));

  // Bakelite/wood angled AK pistol grip
  const gripShape = new THREE.Shape();
  gripShape.moveTo(-0.056, -0.02);
  gripShape.lineTo(-0.022, -0.02);
  gripShape.lineTo(-0.046, -0.112);
  gripShape.lineTo(-0.082, -0.106);
  gripShape.closePath();
  root.add(extrudeSideProfile(gripShape, 0.025, 0.0025, mats.bakeliteMag));

  // Trigger guard, mag release paddle & curved trigger
  const guardBottom = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.004, 0.058), mats.receiverBlack);
  guardBottom.position.set(0, -0.047, -0.002);
  const guardFront = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.026, 0.004), mats.receiverBlack);
  guardFront.position.set(0, -0.034, -0.03);
  const magRelease = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.007), mats.steelDark);
  magRelease.position.set(0, -0.032, -0.04);
  magRelease.rotation.x = 0.25;
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.022, 0.006), mats.steelChrome);
  trigger.position.set(0, -0.033, 0.008);
  trigger.rotation.x = 0.32;
  root.add(guardBottom, guardFront, magRelease, trigger);

  // Tangent rear iron sight leaf + low-profile reflex rail
  const rearBlock = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.018, 0.052), mats.receiverBlack);
  rearBlock.position.set(0, 0.044, -0.178);
  const notchL = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.011, 0.006), mats.steelDark);
  notchL.position.set(-0.006, 0.056, -0.16);
  const notchR = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.011, 0.006), mats.steelDark);
  notchR.position.set(0.006, 0.056, -0.16);
  root.add(rearBlock, notchL, notchR);

  // Vented walnut lower handguard + cylindrical upper wood handguard
  const lowerHgShape = new THREE.Shape();
  lowerHgShape.moveTo(0.175, -0.02);
  lowerHgShape.lineTo(0.375, -0.015);
  lowerHgShape.lineTo(0.385, 0.012);
  lowerHgShape.lineTo(0.175, 0.016);
  lowerHgShape.closePath();
  root.add(extrudeSideProfile(lowerHgShape, 0.036, 0.003, mats.walnutWood));

  const upperHg = new THREE.Mesh(new THREE.CylinderGeometry(0.0155, 0.017, 0.175, 16), mats.walnutWood);
  upperHg.rotation.x = Math.PI / 2;
  upperHg.position.set(0, 0.029, -0.285);
  root.add(upperHg);

  const retainer = new THREE.Mesh(new THREE.BoxGeometry(0.041, 0.034, 0.014), mats.receiverBlack);
  retainer.position.set(0, 0.004, -0.382);
  root.add(retainer);

  // Gas tube + 45-degree gas block
  const gasTube = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.145, 12), mats.steelDark);
  gasTube.rotation.x = Math.PI / 2;
  gasTube.position.set(0, 0.03, -0.41);
  root.add(gasTube);

  const gasBlockShape = new THREE.Shape();
  gasBlockShape.moveTo(0.455, -0.002);
  gasBlockShape.lineTo(0.49, -0.002);
  gasBlockShape.lineTo(0.478, 0.038);
  gasBlockShape.lineTo(0.455, 0.038);
  gasBlockShape.closePath();
  root.add(extrudeSideProfile(gasBlockShape, 0.018, 0.0018, mats.receiverBlack));

  // Lathed barrel + slanted AKM compensator brake
  const barrelPts = [
    new THREE.Vector2(0.0115, 0.0),
    new THREE.Vector2(0.0102, 0.22),
    new THREE.Vector2(0.0086, 0.23),
    new THREE.Vector2(0.0086, 0.42),
    new THREE.Vector2(0.0118, 0.425),
    new THREE.Vector2(0.0118, 0.468),
    new THREE.Vector2(0.0088, 0.476),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelPts, 18);
  barrelGeo.rotateX(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mats.steelDark);
  barrel.position.set(0, 0.008, -0.195);
  root.add(barrel);

  // Under-barrel cleaning rod
  const cleanRod = new THREE.Mesh(new THREE.CylinderGeometry(0.0026, 0.0026, 0.34, 8), mats.steelChrome);
  cleanRod.rotation.x = Math.PI / 2;
  cleanRod.position.set(0, -0.008, -0.42);
  root.add(cleanRod);

  // Iconic AK hooded front sight tower + tritium front tip
  const fsBase = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.044, 0.022), mats.receiverBlack);
  fsBase.position.set(0, 0.03, -0.585);
  const fsHood = new THREE.Mesh(new THREE.TorusGeometry(0.011, 0.0022, 8, 16), mats.receiverBlack);
  fsHood.position.set(0, 0.056, -0.585);
  const fsPost = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.015, 0.0025), mats.steelDark);
  fsPost.position.set(0, 0.053, -0.585);
  const fsDot = new THREE.Mesh(new THREE.BoxGeometry(0.0026, 0.0026, 0.003), mats.tritiumGreen);
  fsDot.position.set(0, 0.06, -0.585);
  root.add(fsBase, fsHood, fsPost, fsDot);

  // Brushed steel bolt carrier + curved charging handle
  const boltGroup = new THREE.Group();
  const carrier = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.017, 0.095), mats.steelChrome);
  carrier.position.set(0.0185, 0.021, -0.072);
  const handleArm = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.0075, 0.011), mats.steelChrome);
  handleArm.position.set(0.029, 0.021, -0.106);
  const handleKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.0045, 0.014, 10), mats.steelChrome);
  handleKnob.rotation.z = Math.PI / 2;
  handleKnob.position.set(0.039, 0.022, -0.106);
  boltGroup.add(carrier, handleArm, handleKnob);
  root.add(boltGroup);

  // Curved 30-rd ribbed steel/bakelite banana magazine
  const magGroup = new THREE.Group();
  const magShape = new THREE.Shape();
  magShape.moveTo(0.052, -0.018);
  magShape.lineTo(0.116, -0.018);
  magShape.quadraticCurveTo(0.135, -0.105, 0.172, -0.195);
  magShape.lineTo(0.116, -0.208);
  magShape.quadraticCurveTo(0.08, -0.115, 0.052, -0.018);
  magGroup.add(extrudeSideProfile(magShape, 0.024, 0.0022, mats.bakeliteMag));

  const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.009, 0.064), mats.polymerMatte);
  magBase.position.set(0, -0.203, -0.145);
  magBase.rotation.x = 0.24;
  magGroup.add(magBase);
  root.add(magGroup);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.008, -0.68);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.22);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.032, 0.026, -0.075);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: boltGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.205, -0.165, -0.37),
    adsPos: new THREE.Vector3(0.0, -0.059, -0.255),
    hipRot: new THREE.Euler(0.01, -0.025, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.072,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 2. AWM (Accuracy International Arctic Warfare Magnum .338 Lapua Sniper)
// ============================================================================
function buildAwmRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Iconic Olive-Drab Thumbhole Polymer Chassis Stock (with real thumbhole cutout!)
  const chassisShape = new THREE.Shape();
  chassisShape.moveTo(-0.32, -0.088);
  chassisShape.lineTo(-0.18, -0.092);
  chassisShape.lineTo(-0.10, -0.095); // grip heel
  chassisShape.lineTo(-0.07, -0.032);
  chassisShape.lineTo(0.03, -0.032);
  chassisShape.lineTo(0.05, -0.022);
  chassisShape.lineTo(0.42, -0.016); // long forend
  chassisShape.lineTo(0.43, 0.008);
  chassisShape.lineTo(0.16, 0.016);
  chassisShape.lineTo(-0.10, 0.016);
  chassisShape.lineTo(-0.16, 0.036); // cheek riser slope
  chassisShape.lineTo(-0.27, 0.036);
  chassisShape.lineTo(-0.32, 0.014);
  chassisShape.closePath();

  // Real thumbhole cutout inside the stock!
  const thumbHole = new THREE.Path();
  thumbHole.moveTo(-0.14, -0.068);
  thumbHole.lineTo(-0.24, -0.064);
  thumbHole.lineTo(-0.25, -0.015);
  thumbHole.lineTo(-0.145, -0.015);
  thumbHole.closePath();
  chassisShape.holes.push(thumbHole);
  root.add(extrudeSideProfile(chassisShape, 0.038, 0.0036, mats.olivePolymer));

  // Rubber recoil buttpad + adjustable matte cheek rest pad
  const buttPad = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.108, 0.022), mats.polymerGrip);
  buttPad.position.set(0, -0.036, 0.33);
  const cheekPad = new THREE.Mesh(new THREE.BoxGeometry(0.043, 0.018, 0.105), mats.polymerMatte);
  cheekPad.position.set(0, 0.042, 0.215);
  root.add(buttPad, cheekPad);

  // Trigger guard & match trigger
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.004, 0.058), mats.receiverBlack);
  guard.position.set(0, -0.056, 0.038);
  const guardFront = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.026, 0.005), mats.receiverBlack);
  guardFront.position.set(0, -0.043, 0.01);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.021, 0.006), mats.steelChrome);
  trigger.position.set(0, -0.043, 0.044);
  trigger.rotation.x = 0.25;
  root.add(guard, guardFront, trigger);

  // 2. Machined Octagonal Steel Action Receiver + Ejection Port
  const action = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.24, 8), mats.receiverBlack);
  action.rotation.x = Math.PI / 2;
  action.rotation.y = Math.PI / 8;
  action.position.set(0, 0.024, -0.045);
  root.add(action);

  // 3. Heavy Fluted Free-Floating Match Barrel + Dual-Chamber Tank Muzzle Brake
  const barrelPts = [
    new THREE.Vector2(0.0165, 0.0),
    new THREE.Vector2(0.0142, 0.16),
    new THREE.Vector2(0.0122, 0.56),
    new THREE.Vector2(0.0118, 0.62),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelPts, 18);
  barrelGeo.rotateX(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mats.steelDark);
  barrel.position.set(0, 0.024, -0.16);
  root.add(barrel);

  // Machined barrel flutes (6 recessed longitudinal dark ribs around barrel)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const flute = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.0028, 0.38), mats.receiverBlack);
    flute.position.set(Math.cos(a) * 0.0124, 0.024 + Math.sin(a) * 0.0124, -0.50);
    root.add(flute);
  }

  // Iconic dual-chamber rectangular AWM muzzle brake
  const brakeBody = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.024, 0.072), mats.receiverBlack);
  brakeBody.position.set(0, 0.024, -0.805);
  const baffle1 = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.014, 0.016), mats.steelDark);
  baffle1.position.set(0, 0.024, -0.785);
  const baffle2 = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.014, 0.016), mats.steelDark);
  baffle2.position.set(0, 0.024, -0.815);
  root.add(brakeBody, baffle1, baffle2);

  // Folded Twin Bipod Legs tucked cleanly under the forend
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.21, 8), mats.steelDark);
    leg.rotation.x = Math.PI / 2;
    leg.position.set(side * 0.022, -0.02, -0.32);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.009, 0.018, 8), mats.polymerGrip);
    foot.rotation.x = Math.PI / 2;
    foot.position.set(side * 0.022, -0.02, -0.21);
    root.add(leg, foot);
  }

  // 4. Right-Side Swept Bolt Carrier, Handle & Oversized Spherical Bolt Knob (cycles on shot!)
  const boltGroup = new THREE.Group();
  const boltBody = new THREE.Mesh(new THREE.CylinderGeometry(0.0115, 0.0115, 0.125, 12), mats.steelChrome);
  boltBody.rotation.x = Math.PI / 2;
  boltBody.position.set(0.004, 0.024, -0.02);
  const boltStem = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.044, 8), mats.steelDark);
  boltStem.rotation.z = -Math.PI / 2.6;
  boltStem.position.set(0.026, 0.016, 0.038);
  const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.0115, 12, 10), mats.polymerMatte);
  boltKnob.position.set(0.047, 0.005, 0.045);
  boltGroup.add(boltBody, boltStem, boltKnob);
  root.add(boltGroup);

  // 5. Detachable 5-Round Steel .338 Box Magazine
  const magGroup = new THREE.Group();
  const magBox = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.095, 0.092), mats.steelDark);
  magBox.position.set(0, -0.052, -0.09);
  const magFloor = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.01, 0.098), mats.polymerMatte);
  magFloor.position.set(0, -0.1, -0.09);
  magGroup.add(magBox, magFloor);
  root.add(magGroup);

  // 6. High-Magnification Schmidt & Bender Lathed Telescopic Scope + Mount Rings + Turrets
  const scopeRail = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.009, 0.21), mats.receiverBlack);
  scopeRail.position.set(0, 0.048, -0.045);
  root.add(scopeRail);

  for (const rz of [-0.115, 0.015]) {
    const ringBase = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.024, 0.022), mats.receiverBlack);
    ringBase.position.set(0, 0.064, rz);
    const ringLoop = new THREE.Mesh(new THREE.TorusGeometry(0.0195, 0.0045, 8, 16), mats.steelDark);
    ringLoop.position.set(0, 0.086, rz);
    root.add(ringBase, ringLoop);
  }

  // Lathed scope tube (ocular bell -> main 34mm tube -> conical taper -> wide 56mm objective bell + sunshade)
  const scopePts = [
    new THREE.Vector2(0.022, 0.0),   // ocular rear
    new THREE.Vector2(0.0235, 0.055),
    new THREE.Vector2(0.017, 0.075), // main tube
    new THREE.Vector2(0.017, 0.235),
    new THREE.Vector2(0.029, 0.285), // objective bell
    new THREE.Vector2(0.030, 0.365), // sunshade front
    new THREE.Vector2(0.027, 0.365),
  ];
  const scopeGeo = new THREE.LatheGeometry(scopePts, 20);
  scopeGeo.rotateX(-Math.PI / 2);
  const scopeMesh = new THREE.Mesh(scopeGeo, mats.receiverBlack);
  scopeMesh.position.set(0, 0.086, 0.11);
  root.add(scopeMesh);

  // Elevation, Windage & Parallax adjustment turrets
  const elevTurret = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.012, 0.022, 14), mats.steelDark);
  elevTurret.position.set(0, 0.112, -0.052);
  const windTurret = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.011, 0.02, 14), mats.steelDark);
  windTurret.rotation.z = Math.PI / 2;
  windTurret.position.set(0.024, 0.086, -0.052);
  const paraTurret = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.011, 0.018, 14), mats.steelDark);
  paraTurret.rotation.z = Math.PI / 2;
  paraTurret.position.set(-0.024, 0.086, -0.052);
  const ocularLens = new THREE.Mesh(new THREE.CircleGeometry(0.019, 16), mats.opticGlass);
  ocularLens.position.set(0, 0.086, 0.111);
  root.add(elevTurret, windTurret, paraTurret, ocularLens);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.024, -0.845);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.3);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.032, 0.028, -0.04);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: boltGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.22, -0.17, -0.39),
    adsPos: new THREE.Vector3(0.0, -0.086, -0.22),
    hipRot: new THREE.Euler(0.01, -0.022, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.095,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 3. Remington 870 (12-Gauge Pump-Action Shotgun — Classic Walnut & Steel)
// ============================================================================
function buildRemington870Rig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Classic Swept Walnut Shotgun Buttstock + Curved Wrist + Rubber Recoil Pad
  const stockShape = new THREE.Shape();
  stockShape.moveTo(-0.072, 0.012);
  stockShape.lineTo(-0.125, -0.012);
  stockShape.lineTo(-0.285, -0.022);
  stockShape.lineTo(-0.295, -0.118);
  stockShape.lineTo(-0.262, -0.122);
  stockShape.lineTo(-0.135, -0.068);
  stockShape.lineTo(-0.095, -0.056);
  stockShape.lineTo(-0.068, -0.022);
  stockShape.closePath();
  root.add(extrudeSideProfile(stockShape, 0.034, 0.0045, mats.walnutWood));

  const recoilPad = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.098, 0.018), mats.polymerGrip);
  recoilPad.position.set(0, -0.07, 0.298);
  recoilPad.rotation.x = 0.08;
  root.add(recoilPad);

  // 2. Smooth Rounded-Top Steel 870 Receiver + Side Ejection Port + Chrome Bolt Face
  const recShape = new THREE.Shape();
  recShape.moveTo(-0.075, -0.026);
  recShape.lineTo(0.145, -0.026);
  recShape.lineTo(0.155, -0.01);
  recShape.lineTo(0.155, 0.034);
  recShape.quadraticCurveTo(0.04, 0.044, -0.065, 0.032);
  recShape.lineTo(-0.075, 0.018);
  recShape.closePath();
  root.add(extrudeSideProfile(recShape, 0.036, 0.0035, mats.receiverBlack));

  // Brushed chrome breech bolt visible in right-side ejection port
  const boltFace = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.018, 0.072), mats.steelChrome);
  boltFace.position.set(0.02, 0.016, -0.062);
  root.add(boltFace);

  // Trigger guard & trigger
  const tGuard = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0038, 6, 14, Math.PI), mats.receiverBlack);
  tGuard.rotation.y = Math.PI / 2;
  tGuard.rotation.z = Math.PI;
  tGuard.position.set(0, -0.028, 0.02);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.018, 0.006), mats.steelChrome);
  trigger.position.set(0, -0.036, 0.025);
  trigger.rotation.x = 0.3;
  root.add(tGuard, trigger);

  // 3. Full-Length Lathed 12-Gauge Barrel + Ventilated Sight Rib + Brass Front Bead
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0128, 0.0145, 0.58, 18), mats.steelDark);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.024, -0.44);
  root.add(barrel);

  // Ventilated raised sighting rib along barrel top
  const ventRib = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.004, 0.54), mats.receiverBlack);
  ventRib.position.set(0, 0.042, -0.44);
  root.add(ventRib);
  for (let i = 0; i < 11; i++) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.006, 0.014), mats.receiverBlack);
    post.position.set(0, 0.038, -0.19 - i * 0.048);
    root.add(post);
  }
  const frontBead = new THREE.Mesh(new THREE.SphereGeometry(0.0038, 10, 10), mats.brassMetal);
  frontBead.position.set(0, 0.047, -0.715);
  root.add(frontBead);

  // 4. Under-Barrel Tubular Magazine + Knurled Mag Cap + Barrel Clamp
  const magTube = new THREE.Mesh(new THREE.CylinderGeometry(0.0122, 0.0122, 0.44, 16), mats.receiverBlack);
  magTube.rotation.x = Math.PI / 2;
  magTube.position.set(0, -0.004, -0.37);
  const magCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0138, 0.0138, 0.024, 14), mats.steelDark);
  magCap.rotation.x = Math.PI / 2;
  magCap.position.set(0, -0.004, -0.598);
  const clampBand = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.046, 0.016), mats.steelDark);
  clampBand.position.set(0, 0.01, -0.575);
  root.add(magTube, magCap, clampBand);

  // 5. Grooved / Ribbed Walnut Pump-Action Forend (slides back & forward on every pump!)
  const pumpGroup = new THREE.Group();
  const pumpBody = new THREE.Mesh(new THREE.CylinderGeometry(0.0225, 0.021, 0.195, 16), mats.walnutWood);
  pumpBody.rotation.x = Math.PI / 2;
  pumpBody.position.set(0, -0.005, -0.355);
  pumpGroup.add(pumpBody);
  for (let i = 0; i < 6; i++) {
    const groove = new THREE.Mesh(new THREE.TorusGeometry(0.0225, 0.0018, 6, 16), mats.receiverBlack);
    groove.position.set(0, -0.005, -0.285 - i * 0.026);
    pumpGroup.add(groove);
  }
  // Dual steel action bars connecting pump to receiver
  for (const side of [-1, 1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.008, 0.16), mats.steelChrome);
    bar.position.set(side * 0.019, -0.004, -0.21);
    pumpGroup.add(bar);
  }
  root.add(pumpGroup);

  const dummyMag = new THREE.Object3D();
  root.add(dummyMag);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.024, -0.735);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.28);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.032, 0.02, -0.062);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: pumpGroup,
    mag: dummyMag,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.21, -0.165, -0.35),
    adsPos: new THREE.Vector3(0.0, -0.048, -0.22),
    hipRot: new THREE.Euler(0.015, -0.022, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.095,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 4. MP5 (Heckler & Koch MP5A3 9mm SMG — Hooded Sight, Drum Diopter, Curved Mag)
// ============================================================================
function buildMp5Rig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Stamped Steel Tubular Upper Receiver + Welded Curved Magwell
  const upperTube = new THREE.Mesh(new THREE.CylinderGeometry(0.0185, 0.0185, 0.245, 16), mats.receiverBlack);
  upperTube.rotation.x = Math.PI / 2;
  upperTube.position.set(0, 0.022, -0.065);
  root.add(upperTube);

  const recLowerShape = new THREE.Shape();
  recLowerShape.moveTo(-0.065, -0.018);
  recLowerShape.lineTo(0.185, -0.018);
  recLowerShape.lineTo(0.185, 0.022);
  recLowerShape.lineTo(-0.065, 0.022);
  recLowerShape.closePath();
  root.add(extrudeSideProfile(recLowerShape, 0.031, 0.0022, mats.receiverBlack));

  // Welded front magazine housing
  const magWell = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.052, 0.048), mats.steelDark);
  magWell.position.set(0, -0.025, -0.145);
  magWell.rotation.x = 0.08;
  root.add(magWell);

  // 2. Navy SEF Polymer Trigger Housing & Contoured Pistol Grip
  const lowerGripShape = new THREE.Shape();
  lowerGripShape.moveTo(-0.062, -0.015);
  lowerGripShape.lineTo(0.092, -0.015);
  lowerGripShape.lineTo(0.085, -0.046);
  lowerGripShape.lineTo(-0.008, -0.046);
  lowerGripShape.lineTo(-0.036, -0.115);
  lowerGripShape.lineTo(-0.072, -0.108);
  lowerGripShape.closePath();
  root.add(extrudeSideProfile(lowerGripShape, 0.027, 0.0028, mats.polymerGrip));

  // Red/white fire selector pictograms accent + selector lever
  const selector = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.008, 0.024), mats.steelDark);
  selector.position.set(-0.017, -0.022, 0.012);
  selector.rotation.x = 0.35;
  root.add(selector);

  // 3. Retractable Dual-Rail Steel MP5A3 Stock + Curved Polymer Buttpad
  const stockCap = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.056, 0.028), mats.receiverBlack);
  stockCap.position.set(0, 0.008, 0.075);
  root.add(stockCap);
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.011, 0.165), mats.steelDark);
    rail.position.set(side * 0.019, 0.004, 0.155);
    root.add(rail);
  }
  const stockPad = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.088, 0.022), mats.polymerGrip);
  stockPad.position.set(0, -0.015, 0.238);
  root.add(stockPad);

  // 4. Classic Wide Sloped "Tropical" MP5 Polymer Handguard
  const hgShape = new THREE.Shape();
  hgShape.moveTo(0.185, -0.026);
  hgShape.lineTo(0.355, -0.004);
  hgShape.lineTo(0.358, 0.016);
  hgShape.lineTo(0.185, 0.016);
  hgShape.closePath();
  root.add(extrudeSideProfile(hgShape, 0.037, 0.0045, mats.polymerMatte));

  // 5. Iconic Tubular Upper Cocking Tube + Folding Left-Side Charging Handle (HK-slap!)
  const cockingTube = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.175, 14), mats.steelDark);
  cockingTube.rotation.x = Math.PI / 2;
  cockingTube.position.set(0, 0.029, -0.275);
  root.add(cockingTube);

  const cockingHandleGroup = new THREE.Group();
  const handleKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.034, 10), mats.polymerMatte);
  handleKnob.rotation.z = Math.PI / 2;
  handleKnob.position.set(-0.022, 0.031, -0.32);
  handleKnob.rotation.y = 0.25;
  cockingHandleGroup.add(handleKnob);
  root.add(cockingHandleGroup);

  // 6. Barrel + 3-Lug Muzzle Flash Hider
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0082, 0.0088, 0.11, 14), mats.steelDark);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.008, -0.405);
  const muzzleLug = new THREE.Mesh(new THREE.CylinderGeometry(0.0108, 0.0108, 0.022, 12), mats.receiverBlack);
  muzzleLug.rotation.x = Math.PI / 2;
  muzzleLug.position.set(0, 0.008, -0.455);
  root.add(barrel, muzzleLug);

  // 7. Unmistakable HK Circular Hooded Front Sight + Open Dual-Ear Rear Sight (clear ADS sight picture!)
  const fsPostBase = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.02), mats.receiverBlack);
  fsPostBase.position.set(0, 0.033, -0.365);
  const fsRing = new THREE.Mesh(new THREE.TorusGeometry(0.0155, 0.0021, 10, 24), mats.receiverBlack);
  fsRing.position.set(0, 0.056, -0.365);
  const fsNeedle = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.012, 0.0022), mats.steelDark);
  fsNeedle.position.set(0, 0.049, -0.365);
  const fsTip = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.0024, 0.0028), mats.tritiumGreen);
  fsTip.position.set(0, 0.056, -0.365);
  root.add(fsPostBase, fsRing, fsNeedle, fsTip);

  // Low-profile open rear sight base with wide side ears so center sightline is 100% unobstructed when ADS
  const rearBase = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.009, 0.026), mats.receiverBlack);
  rearBase.position.set(0, 0.04, -0.025);
  root.add(rearBase);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.BoxGeometry(0.0042, 0.012, 0.014), mats.steelDark);
    ear.position.set(side * 0.011, 0.049, -0.025);
    const dot = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.002, 0.002), mats.tritiumGreen);
    dot.position.set(side * 0.0102, 0.0505, -0.0175);
    root.add(ear, dot);
  }

  // 8. Slim Curved 30-Round Steel 9mm MP5 Magazine
  const magGroup = new THREE.Group();
  const magShape = new THREE.Shape();
  magShape.moveTo(0.125, -0.025);
  magShape.lineTo(0.165, -0.025);
  magShape.quadraticCurveTo(0.175, -0.105, 0.202, -0.188);
  magShape.lineTo(0.164, -0.198);
  magShape.quadraticCurveTo(0.138, -0.112, 0.125, -0.025);
  magGroup.add(extrudeSideProfile(magShape, 0.019, 0.0018, mats.steelDark));
  root.add(magGroup);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.008, -0.47);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.16);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.026, 0.022, -0.09);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: cockingHandleGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.19, -0.15, -0.34),
    adsPos: new THREE.Vector3(0.0, -0.056, -0.245),
    hipRot: new THREE.Euler(0.01, -0.022, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.055,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 5. Glock 17 (9mm Polymer Tactical Pistol)
// ============================================================================
function buildGlock17Rig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.036, -0.012);
  frameShape.lineTo(0.145, -0.012);
  frameShape.lineTo(0.145, 0.011);
  frameShape.lineTo(-0.044, 0.011);
  frameShape.lineTo(-0.052, 0.004);
  frameShape.closePath();
  root.add(extrudeSideProfile(frameShape, 0.028, 0.002, mats.polymerMatte));

  for (let i = 0; i < 3; i++) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.003, 0.006), mats.receiverBlack);
    slot.position.set(0, -0.013, -0.105 - i * 0.013);
    root.add(slot);
  }

  const gripShape = new THREE.Shape();
  gripShape.moveTo(-0.034, -0.01);
  gripShape.lineTo(0.018, -0.01);
  gripShape.lineTo(-0.006, -0.122);
  gripShape.lineTo(-0.06, -0.115);
  gripShape.closePath();
  root.add(extrudeSideProfile(gripShape, 0.027, 0.0026, mats.polymerGrip));

  const tgBottom = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.004, 0.052), mats.polymerMatte);
  tgBottom.position.set(0, -0.042, -0.044);
  const tgFront = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.03, 0.0045), mats.polymerMatte);
  tgFront.position.set(0, -0.026, -0.07);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.02, 0.006), mats.receiverBlack);
  trigger.position.set(0, -0.025, -0.035);
  trigger.rotation.x = 0.25;
  root.add(tgBottom, tgFront, trigger);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0074, 0.0074, 0.145, 14), mats.steelChrome);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.023, -0.088);
  root.add(barrel);

  const slideGroup = new THREE.Group();
  const slideShape = new THREE.Shape();
  slideShape.moveTo(-0.042, 0.011);
  slideShape.lineTo(0.15, 0.011);
  slideShape.lineTo(0.147, 0.039);
  slideShape.lineTo(-0.036, 0.039);
  slideShape.closePath();
  slideGroup.add(extrudeSideProfile(slideShape, 0.026, 0.0024, mats.steelDark));

  const barrelHood = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.006, 0.038), mats.steelChrome);
  barrelHood.position.set(0.006, 0.0375, -0.056);
  slideGroup.add(barrelHood);

  for (let i = 0; i < 6; i++) {
    const z = 0.024 - i * 0.0068;
    const grooveL = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.021, 0.0026), mats.receiverBlack);
    grooveL.position.set(-0.0155, 0.025, z);
    const grooveR = grooveL.clone();
    grooveR.position.x = 0.0155;
    slideGroup.add(grooveL, grooveR);
  }

  const rPostL = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.0075, 0.008), mats.receiverBlack);
  rPostL.position.set(-0.0068, 0.044, 0.028);
  const rPostR = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.0075, 0.008), mats.receiverBlack);
  rPostR.position.set(0.0068, 0.044, 0.028);
  const rDotL = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.0022, 0.0015), mats.tritiumWhite);
  rDotL.position.set(-0.0068, 0.0445, 0.0325);
  const rDotR = rDotL.clone();
  rDotR.position.x = 0.0068;

  const fPost = new THREE.Mesh(new THREE.BoxGeometry(0.0036, 0.0078, 0.008), mats.receiverBlack);
  fPost.position.set(0, 0.0445, -0.14);
  const fDot = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.0024, 0.0015), mats.tritiumGreen);
  fDot.position.set(0, 0.045, -0.1355);
  slideGroup.add(rPostL, rPostR, rDotL, rDotR, fPost, fDot);
  root.add(slideGroup);

  const magGroup = new THREE.Group();
  const magBody = new THREE.Mesh(new THREE.BoxGeometry(0.021, 0.11, 0.036), mats.steelDark);
  magBody.position.set(0, -0.068, 0.026);
  magBody.rotation.x = 0.2;
  const magPad = new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.011, 0.052), mats.polymerMatte);
  magPad.position.set(0, -0.123, 0.036);
  magPad.rotation.x = 0.15;
  magGroup.add(magBody, magPad);
  root.add(magGroup);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.024, -0.17);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.14);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.024, 0.035, -0.055);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: slideGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.185, -0.145, -0.35),
    adsPos: new THREE.Vector3(0.0, -0.0465, -0.255),
    hipRot: new THREE.Euler(0.015, -0.02, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.045,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 6. Desert Eagle (.50 AE Brushed Stainless Hand Cannon)
// ============================================================================
function buildDesertEagleRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Massive Stainless Lower Frame & Beavertail Dust Cover
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.055, -0.014);
  frameShape.lineTo(0.185, -0.014);
  frameShape.lineTo(0.195, 0.008);
  frameShape.lineTo(-0.068, 0.015); // aggressive beavertail
  frameShape.closePath();
  root.add(extrudeSideProfile(frameShape, 0.032, 0.0024, mats.steelStainless));

  // Wide ergonomic black rubber wraparound grip
  const gripShape = new THREE.Shape();
  gripShape.moveTo(-0.044, -0.012);
  gripShape.lineTo(0.024, -0.012);
  gripShape.lineTo(-0.006, -0.132);
  gripShape.lineTo(-0.072, -0.124);
  gripShape.closePath();
  root.add(extrudeSideProfile(gripShape, 0.034, 0.0034, mats.polymerGrip));

  // Squared heavy combat trigger guard
  const tgBottom = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.005, 0.062), mats.steelStainless);
  tgBottom.position.set(0, -0.046, -0.052);
  const tgFront = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.034, 0.006), mats.steelStainless);
  tgFront.position.set(0, -0.028, -0.083);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.022, 0.007), mats.receiverBlack);
  trigger.position.set(0, -0.027, -0.044);
  trigger.rotation.x = 0.25;
  root.add(tgBottom, tgFront, trigger);

  // 2. Iconic Fixed Triangular Fluted Heavy .50 AE Barrel + Top Weaver Rib + Muzzle Ports
  const barrelShroud = new THREE.Shape();
  barrelShroud.moveTo(0.05, 0.008);
  barrelShroud.lineTo(0.228, 0.008);
  barrelShroud.lineTo(0.222, 0.046);
  barrelShroud.lineTo(0.05, 0.046);
  barrelShroud.closePath();
  root.add(extrudeSideProfile(barrelShroud, 0.026, 0.0028, mats.steelStainless));

  // Tapered triangular upper flat rib
  const topRib = new THREE.Mesh(new THREE.BoxGeometry(0.019, 0.006, 0.175), mats.steelDark);
  topRib.position.set(0, 0.049, -0.136);
  root.add(topRib);

  // Dual compensator gas-port cuts near muzzle + dark bore hole
  for (const pz of [-0.196, -0.212]) {
    const port = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.007, 0.007), mats.receiverBlack);
    port.position.set(0, 0.048, pz);
    root.add(port);
  }
  const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.0088, 0.0088, 0.02, 12), mats.receiverBlack);
  bore.rotation.x = Math.PI / 2;
  bore.position.set(0, 0.028, -0.226);
  root.add(bore);

  // Front ramp sight blade
  const fSight = new THREE.Mesh(new THREE.BoxGeometry(0.0042, 0.009, 0.014), mats.receiverBlack);
  fSight.position.set(0, 0.054, -0.215);
  const fDot = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.0028, 0.002), mats.tritiumGreen);
  fDot.position.set(0, 0.055, -0.2075);
  root.add(fSight, fDot);

  // 3. Cut-Back Reciprocating Rear Slide + Exposed Hammer + Aggressive Serrations
  const slideGroup = new THREE.Group();
  const slideShape = new THREE.Shape();
  slideShape.moveTo(-0.054, 0.011);
  slideShape.lineTo(0.058, 0.011);
  slideShape.lineTo(0.054, 0.047);
  slideShape.lineTo(-0.046, 0.047);
  slideShape.closePath();
  slideGroup.add(extrudeSideProfile(slideShape, 0.032, 0.0024, mats.steelStainless));

  // Side slide arms wrapping around barrel
  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.016, 0.075), mats.steelStainless);
    arm.position.set(side * 0.0165, 0.019, -0.09);
    slideGroup.add(arm);
  }
  for (let i = 0; i < 6; i++) {
    const z = 0.035 - i * 0.0075;
    const gL = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.024, 0.003), mats.steelDark);
    gL.position.set(-0.0185, 0.029, z);
    const gR = gL.clone();
    gR.position.x = 0.0185;
    slideGroup.add(gL, gR);
  }

  // Rear combat sights + exposed hammer spur
  const rSightL = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.0085, 0.009), mats.receiverBlack);
  rSightL.position.set(-0.0075, 0.052, 0.038);
  const rSightR = rSightL.clone();
  rSightR.position.x = 0.0075;
  const hammer = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.015, 0.014), mats.steelDark);
  hammer.position.set(0, 0.026, 0.055);
  hammer.rotation.x = -0.5;
  slideGroup.add(rSightL, rSightR, hammer);
  root.add(slideGroup);

  // 4. Wide 7-Round Metallic .50 AE Magazine
  const magGroup = new THREE.Group();
  const magBody = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.118, 0.046), mats.steelDark);
  magBody.position.set(0, -0.072, 0.032);
  magBody.rotation.x = 0.21;
  const magPad = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.012, 0.06), mats.steelStainless);
  magPad.position.set(0, -0.132, 0.044);
  magPad.rotation.x = 0.16;
  magGroup.add(magBody, magPad);
  root.add(magGroup);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.028, -0.24);
  root.add(muzzlePoint);
  const flashGroup = createMuzzleFlashGroup(flashTex, 0.24);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.028, 0.042, -0.068);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: slideGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.195, -0.15, -0.36),
    adsPos: new THREE.Vector3(0.0, -0.055, -0.25),
    hipRot: new THREE.Euler(0.018, -0.022, 0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.058,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 7. Combat Knife (Military Drop-Tanto Steel Blade + Hex-Bolted G10 Handle)
// ============================================================================
function buildKnifeRig(mats: ViewmodelMaterials): WeaponRig {
  const root = new THREE.Group();

  const bladeSteel = new THREE.MeshStandardMaterial({
    color: 0x8f9dad,
    roughness: 0.28,
    metalness: 0.88,
  });
  const bladeDarkFlat = new THREE.MeshStandardMaterial({
    color: 0x2c3440,
    roughness: 0.42,
    metalness: 0.82,
  });
  const guardGunmetal = new THREE.MeshStandardMaterial({
    color: 0x272e38,
    roughness: 0.36,
    metalness: 0.84,
  });
  const handleG10 = new THREE.MeshStandardMaterial({
    color: 0x1d232b,
    roughness: 0.84,
    metalness: 0.08,
    bumpMap: mats.polymerGrip.bumpMap,
    bumpScale: 0.0036,
  });

  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(0.0, -0.0155);
  bladeShape.lineTo(0.142, -0.0145);
  bladeShape.lineTo(0.214, 0.0065);
  bladeShape.lineTo(0.162, 0.0185);
  bladeShape.lineTo(0.012, 0.0185);
  bladeShape.lineTo(0.0, 0.016);
  bladeShape.closePath();
  root.add(extrudeSideProfile(bladeShape, 0.0044, 0.0008, bladeSteel));

  const edgeShape = new THREE.Shape();
  edgeShape.moveTo(0.022, -0.0162);
  edgeShape.lineTo(0.143, -0.0152);
  edgeShape.lineTo(0.216, 0.0065);
  edgeShape.lineTo(0.144, -0.0055);
  edgeShape.lineTo(0.022, -0.0068);
  edgeShape.closePath();
  root.add(extrudeSideProfile(edgeShape, 0.0048, 0.0004, mats.steelChrome));

  const swedgeShape = new THREE.Shape();
  swedgeShape.moveTo(0.162, 0.0188);
  swedgeShape.lineTo(0.215, 0.0068);
  swedgeShape.lineTo(0.158, 0.0125);
  swedgeShape.closePath();
  root.add(extrudeSideProfile(swedgeShape, 0.0046, 0.0003, mats.steelChrome));

  const fuller = new THREE.Mesh(new THREE.BoxGeometry(0.0065, 0.0048, 0.106), bladeDarkFlat);
  fuller.position.set(0, 0.0072, -0.078);
  root.add(fuller);

  for (let i = 0; i < 6; i++) {
    const jimp = new THREE.Mesh(new THREE.BoxGeometry(0.0052, 0.0022, 0.0028), guardGunmetal);
    jimp.position.set(0, 0.0195, -0.009 - i * 0.0052);
    root.add(jimp);
  }
  for (let i = 0; i < 4; i++) {
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.0032, 0.0036), mats.steelChrome);
    tooth.position.set(0, -0.0152, -0.024 - i * 0.006);
    tooth.rotation.x = 0.35;
    root.add(tooth);
  }

  const guardShape = new THREE.Shape();
  guardShape.moveTo(-0.006, -0.028);
  guardShape.lineTo(0.007, -0.024);
  guardShape.lineTo(0.009, 0.021);
  guardShape.lineTo(-0.005, 0.025);
  guardShape.lineTo(-0.01, 0.018);
  guardShape.lineTo(-0.01, -0.021);
  guardShape.closePath();
  root.add(extrudeSideProfile(guardShape, 0.0205, 0.0018, guardGunmetal));

  const handleShape = new THREE.Shape();
  handleShape.moveTo(-0.009, -0.014);
  handleShape.lineTo(-0.032, -0.0175);
  handleShape.lineTo(-0.068, -0.014);
  handleShape.lineTo(-0.114, -0.0165);
  handleShape.lineTo(-0.128, -0.008);
  handleShape.lineTo(-0.128, 0.012);
  handleShape.lineTo(-0.092, 0.017);
  handleShape.lineTo(-0.044, 0.0155);
  handleShape.lineTo(-0.009, 0.0145);
  handleShape.closePath();
  root.add(extrudeSideProfile(handleShape, 0.0175, 0.0026, handleG10));

  const tang = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.031, 0.118), bladeDarkFlat);
  tang.position.set(0, 0.0, 0.068);
  root.add(tang);

  const boltGeo = new THREE.CylinderGeometry(0.0034, 0.0034, 0.0228, 6);
  boltGeo.rotateZ(Math.PI / 2);
  for (const bz of [0.032, 0.07, 0.106]) {
    const bolt = new THREE.Mesh(boltGeo, mats.steelChrome);
    bolt.position.set(0, 0.0, bz);
    root.add(bolt);
  }

  const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.014, 0.016, 8), guardGunmetal);
  pommel.rotation.x = Math.PI / 2;
  pommel.position.set(0, 0.001, 0.132);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.0028, 8, 16), mats.steelChrome);
  ring.rotation.y = Math.PI / 2;
  ring.position.set(0, 0.001, 0.148);
  root.add(pommel, ring);

  const dummyPart = new THREE.Object3D();
  const flashGroup = new THREE.Group();
  flashGroup.visible = false;
  root.add(dummyPart, flashGroup);

  return {
    root,
    slideOrBolt: dummyPart,
    mag: dummyPart,
    muzzlePoint: dummyPart,
    ejectPoint: dummyPart,
    flashGroup,
    hipPos: new THREE.Vector3(0.165, -0.095, -0.34),
    adsPos: new THREE.Vector3(0.165, -0.095, -0.34),
    hipRot: new THREE.Euler(0.18, 0.34, 0.24),
    adsRot: new THREE.Euler(0.18, 0.34, 0.24),
    boltRestZ: 0,
    boltBackZ: 0,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

// ============================================================================
// 8-10. Tactical Grenades: M67 Frag, M18 Smoke, M84 Flashbang
// ============================================================================
function buildGrenadeRig(kind: 'frag' | 'smoke' | 'flash', mats: ViewmodelMaterials): WeaponRig {
  const root = new THREE.Group();

  if (kind === 'frag') {
    // Spherical cast-steel M67 body
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.036, 18, 16), mats.olivePolymer);
    body.scale.set(1, 1.06, 1);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.016, 12), mats.steelDark);
    neck.position.set(0, 0.042, 0);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.012, 6), mats.brassMetal);
    cap.position.set(0, 0.054, 0);
    root.add(body, neck, cap);
  } else if (kind === 'smoke') {
    // Cylindrical M18 Smoke Canister with yellow hazard band & top vents
    const canister = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.031, 0.115, 20), mats.olivePolymer);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0316, 0.0316, 0.022, 20), mats.smokeBandYellow);
    band.position.set(0, 0.022, 0);
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.029, 0.031, 0.008, 20), mats.steelDark);
    topCap.position.set(0, 0.06, 0);
    const fuseHead = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.013, 0.018, 12), mats.steelChrome);
    fuseHead.position.set(0, 0.072, 0);
    root.add(canister, band, topCap, fuseHead);
  } else {
    // M84 Flashbang: matte black hexagonal/cylindrical body with recessed flash-vent ports + chrome caps
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.112, 16), mats.receiverBlack);
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0275, 0.0275, 0.012, 16), mats.steelChrome);
    topCap.position.set(0, 0.056, 0);
    const botCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0275, 0.0275, 0.012, 16), mats.steelChrome);
    botCap.position.set(0, -0.056, 0);
    const fuseHead = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.012, 0.018, 12), mats.steelDark);
    fuseHead.position.set(0, 0.07, 0);
    root.add(body, topCap, botCap, fuseHead);
    // Two rings of 6 flash-vent ports
    for (const py of [-0.02, 0.02]) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const port = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.006, 8), mats.steelStainless);
        port.rotation.z = Math.PI / 2;
        port.rotation.y = -a;
        port.position.set(Math.cos(a) * 0.025, py, Math.sin(a) * 0.025);
        root.add(port);
      }
    }
  }

  // Curved steel safety spoon lever + pull-ring pin (shared realistic fuse assembly)
  const spoonTopY = kind === 'frag' ? 0.058 : 0.076;
  const spoon = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.068, 0.004), mats.steelDark);
  spoon.position.set(0.026, spoonTopY - 0.032, 0);
  spoon.rotation.z = 0.16;
  const spoonArm = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.006, 0.012), mats.steelDark);
  spoonArm.position.set(0.012, spoonTopY, 0);
  const pinRing = new THREE.Mesh(new THREE.TorusGeometry(0.013, 0.0022, 8, 16), mats.steelChrome);
  pinRing.position.set(-0.02, spoonTopY - 0.004, 0.004);
  pinRing.rotation.y = 0.4;
  root.add(spoon, spoonArm, pinRing);

  const dummyPart = new THREE.Object3D();
  const flashGroup = new THREE.Group();
  flashGroup.visible = false;
  root.add(dummyPart, flashGroup);

  return {
    root,
    slideOrBolt: dummyPart,
    mag: pinRing,
    muzzlePoint: dummyPart,
    ejectPoint: dummyPart,
    flashGroup,
    hipPos: new THREE.Vector3(0.155, -0.115, -0.31),
    adsPos: new THREE.Vector3(0.155, -0.115, -0.31),
    hipRot: new THREE.Euler(0.12, -0.25, -0.08),
    adsRot: new THREE.Euler(0.12, -0.25, -0.08),
    boltRestZ: 0,
    boltBackZ: 0,
    magRestPos: pinRing.position.clone(),
  };
}

export function buildAllWeaponRigs(
  mats: ViewmodelMaterials,
  flashTex: THREE.CanvasTexture,
): Record<WeaponId, WeaponRig> {
  return {
    ak47: buildAk47Rig(mats, flashTex),
    awm: buildAwmRig(mats, flashTex),
    remington870: buildRemington870Rig(mats, flashTex),
    mp5: buildMp5Rig(mats, flashTex),
    glock17: buildGlock17Rig(mats, flashTex),
    deagle: buildDesertEagleRig(mats, flashTex),
    knife: buildKnifeRig(mats),
    frag: buildGrenadeRig('frag', mats),
    smoke: buildGrenadeRig('smoke', mats),
    flash: buildGrenadeRig('flash', mats),
  };
}
