import * as THREE from 'three';
import { WEAPONS, WeaponId, WeaponState, clamp, lerp } from '../../sim';

interface WeaponRig {
  root: THREE.Group;
  slideOrBolt: THREE.Object3D;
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

interface ViewmodelMaterials {
  receiverBlack: THREE.MeshStandardMaterial;
  steelDark: THREE.MeshStandardMaterial;
  steelChrome: THREE.MeshStandardMaterial;
  polymerMatte: THREE.MeshStandardMaterial;
  polymerGrip: THREE.MeshStandardMaterial;
  bakeliteMag: THREE.MeshStandardMaterial;
  walnutWood: THREE.MeshStandardMaterial;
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

function createMuzzleFlashTexture(): THREE.CanvasTexture {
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
    curveSegments: 10,
  });
  geo.translate(0, 0, -widthX * 0.5);
  geo.rotateY(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

/**
 * Modernized Tactical AK-Vandal Carbine — detailed stamped steel receiver, ribbed dust cover,
 * Picatinny top rail, low-profile holographic reflex sight, vented walnut handguard, gas tube,
 * lathed barrel with multi-port muzzle brake, brushed steel bolt carrier, and curved ribbed magazine.
 * Zero blocky hands.
 */
function buildRifleRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Stamped steel lower receiver body
  const recShape = new THREE.Shape();
  recShape.moveTo(-0.075, -0.022);
  recShape.lineTo(0.165, -0.022);
  recShape.lineTo(0.175, -0.01);
  recShape.lineTo(0.175, 0.026);
  recShape.lineTo(-0.075, 0.026);
  recShape.closePath();
  root.add(extrudeSideProfile(recShape, 0.032, 0.0022, mats.receiverBlack));

  // Beveled upper dust cover with 3 stamped stiffening ribs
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

  // Receiver rivets (tiny steel pins along both sides for realistic stamped look)
  const rivetGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.038, 8);
  rivetGeo.rotateZ(Math.PI / 2);
  const rivetPositions: Array<[number, number]> = [
    [-0.145, 0.012],
    [-0.145, -0.008],
    [-0.115, -0.012],
    [0.045, 0.008],
    [0.055, -0.01],
  ];
  for (const [z, y] of rivetPositions) {
    const r = new THREE.Mesh(rivetGeo, mats.steelChrome);
    r.position.set(0, y, z);
    root.add(r);
  }

  // Right-side fire selector lever
  const selector = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.012, 0.095), mats.steelDark);
  selector.position.set(0.02, 0.008, -0.02);
  selector.rotation.x = -0.06;
  root.add(selector);

  // Rear angled tactical buttstock
  const stockShape = new THREE.Shape();
  stockShape.moveTo(-0.072, 0.028);
  stockShape.lineTo(-0.24, 0.012);
  stockShape.lineTo(-0.24, -0.068);
  stockShape.lineTo(-0.215, -0.068);
  stockShape.lineTo(-0.075, -0.012);
  stockShape.closePath();
  root.add(extrudeSideProfile(stockShape, 0.028, 0.003, mats.polymerMatte));

  // Ergonomic angled pistol grip with stipple texture
  const gripShape = new THREE.Shape();
  gripShape.moveTo(-0.056, -0.02);
  gripShape.lineTo(-0.022, -0.02);
  gripShape.lineTo(-0.046, -0.112);
  gripShape.lineTo(-0.082, -0.106);
  gripShape.closePath();
  root.add(extrudeSideProfile(gripShape, 0.025, 0.0025, mats.polymerGrip));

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

  // Machined Picatinny top rail along receiver cover
  const railBase = new THREE.Mesh(new THREE.BoxGeometry(0.021, 0.006, 0.21), mats.receiverBlack);
  railBase.position.set(0, 0.054, -0.035);
  root.add(railBase);
  for (let i = 0; i < 12; i++) {
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.004, 0.0085), mats.steelDark);
    tooth.position.set(0, 0.058, 0.056 - i * 0.0165);
    root.add(tooth);
  }

  // Low-profile open Reflex / Red-Dot Optic (wide window + pinpoint dot for crystal-clear long-range ADS!)
  const opticMount = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.009, 0.056), mats.receiverBlack);
  opticMount.position.set(0, 0.063, -0.055);
  const hoodL = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.036, 0.042), mats.steelDark);
  hoodL.position.set(-0.021, 0.086, -0.055);
  const hoodR = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.036, 0.042), mats.steelDark);
  hoodR.position.set(0.021, 0.086, -0.055);
  const hoodTop = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.0028, 0.042), mats.steelDark);
  hoodTop.position.set(0, 0.104, -0.055);
  const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.039, 0.033), mats.opticGlass);
  lens.position.set(0, 0.086, -0.055);
  // Razor-sharp pinpoint reflex dot (0.38 mm radius -> ~3 px dot, never blocks distant heads!)
  const reticleDot = new THREE.Mesh(new THREE.CircleGeometry(0.00038, 12), mats.reticleGlow);
  reticleDot.position.set(0, 0.086, -0.054);
  root.add(opticMount, hoodL, hoodR, hoodTop, lens, reticleDot);

  // Rear iron-sight block (low-profile backup)
  const rearBlock = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.016, 0.045), mats.receiverBlack);
  rearBlock.position.set(0, 0.043, -0.175);
  root.add(rearBlock);

  // Vented dark walnut lower handguard + contoured upper wood handguard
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

  // Steel handguard retainer ring + vent slots
  const retainer = new THREE.Mesh(new THREE.BoxGeometry(0.041, 0.034, 0.014), mats.receiverBlack);
  retainer.position.set(0, 0.004, -0.382);
  root.add(retainer);

  // Steel gas tube + angled gas block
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

  // Lathed heavy barrel + multi-port compensator muzzle brake
  const barrelPts = [
    new THREE.Vector2(0.0115, 0.0),
    new THREE.Vector2(0.0102, 0.22),
    new THREE.Vector2(0.0086, 0.23),
    new THREE.Vector2(0.0086, 0.4),
    new THREE.Vector2(0.0135, 0.408),
    new THREE.Vector2(0.0135, 0.435),
    new THREE.Vector2(0.0112, 0.44),
    new THREE.Vector2(0.0135, 0.448),
    new THREE.Vector2(0.0135, 0.472),
    new THREE.Vector2(0.009, 0.478),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelPts, 18);
  barrelGeo.rotateX(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mats.steelDark);
  barrel.position.set(0, 0.008, -0.195);
  root.add(barrel);

  // Under-barrel steel cleaning rod
  const cleanRod = new THREE.Mesh(new THREE.CylinderGeometry(0.0026, 0.0026, 0.34, 8), mats.steelChrome);
  cleanRod.rotation.x = Math.PI / 2;
  cleanRod.position.set(0, -0.008, -0.42);
  root.add(cleanRod);

  // Front sight tower + hooded ring
  const fsBase = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.044, 0.022), mats.receiverBlack);
  fsBase.position.set(0, 0.03, -0.585);
  const fsHood = new THREE.Mesh(new THREE.TorusGeometry(0.011, 0.0022, 8, 16), mats.receiverBlack);
  fsHood.position.set(0, 0.058, -0.585);
  const fsPost = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.014, 0.0025), mats.steelDark);
  fsPost.position.set(0, 0.054, -0.585);
  root.add(fsBase, fsHood, fsPost);

  // Exposed brushed-steel bolt carrier + curved charging handle (cycles every shot!)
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

  // Curved ribbed Bakelite/polymer 30-rd banana magazine
  const magGroup = new THREE.Group();
  const magShape = new THREE.Shape();
  magShape.moveTo(0.052, -0.018);
  magShape.lineTo(0.116, -0.018);
  magShape.quadraticCurveTo(0.135, -0.105, 0.172, -0.195);
  magShape.lineTo(0.116, -0.208);
  magShape.quadraticCurveTo(0.08, -0.115, 0.052, -0.018);
  magGroup.add(extrudeSideProfile(magShape, 0.024, 0.0022, mats.bakeliteMag));

  // Reinforced mag floorplate
  const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.009, 0.064), mats.polymerMatte);
  magBase.position.set(0, -0.203, -0.145);
  magBase.rotation.x = 0.24;
  magGroup.add(magBase);
  root.add(magGroup);

  // Muzzle & ejection points
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.008, -0.68);
  root.add(muzzlePoint);

  const flashGroup = createMuzzleFlashGroup(flashTex, 0.21);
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
    hipPos: new THREE.Vector3(0.195, -0.155, -0.44),
    adsPos: new THREE.Vector3(0.0, -0.086, -0.25),
    hipRot: new THREE.Euler(0.012, -0.055, 0.0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.092,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

/**
 * Machined Glock-17 Tactical Sidearm — chamfered matte slide with front & rear cocking serrations,
 * recessed ejection port exposing brushed steel barrel chamber, tritium 3-dot sights,
 * sculpted polymer frame with undercut trigger guard, Picatinny rail, and flared magwell.
 * Zero blocky hands.
 */
function buildPistolRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Sculpted polymer lower frame + undercut trigger guard + angled grip
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.028, 0.012);  // beaver tail
  frameShape.lineTo(0.172, 0.013);   // dustcover nose
  frameShape.lineTo(0.172, -0.009);  // under-rail bottom
  frameShape.lineTo(0.085, -0.009);
  frameShape.lineTo(0.078, -0.044);  // front trigger guard
  frameShape.lineTo(0.026, -0.044);  // undercut rear guard
  frameShape.lineTo(0.018, -0.018);
  frameShape.lineTo(0.004, -0.118);  // front grip
  frameShape.lineTo(-0.046, -0.106); // backstrap
  frameShape.lineTo(-0.016, -0.004);
  frameShape.closePath();
  root.add(extrudeSideProfile(frameShape, 0.026, 0.0022, mats.polymerGrip));

  // Under-barrel Picatinny accessory rail slots
  for (let i = 0; i < 3; i++) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.004, 0.006), mats.receiverBlack);
    slot.position.set(0, -0.011, -0.118 - i * 0.016);
    root.add(slot);
  }

  // Flared polymer magwell collar
  const magwell = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.012, 0.054), mats.polymerMatte);
  magwell.position.set(0, -0.112, 0.022);
  magwell.rotation.x = 0.22;
  root.add(magwell);

  // Slide stop lever, takedown pin & trigger
  const slideStop = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.007, 0.028), mats.steelDark);
  slideStop.position.set(-0.016, 0.009, -0.026);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.02, 0.0065), mats.receiverBlack);
  trigger.position.set(0, -0.022, -0.048);
  trigger.rotation.x = 0.24;
  root.add(slideStop, trigger);

  // Brushed stainless barrel + chamber hood (gleams inside ejection port & when slide locks back!)
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0074, 0.0074, 0.175, 16), mats.steelChrome);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.026, -0.09);
  const chamberHood = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.017, 0.044), mats.steelChrome);
  chamberHood.position.set(0.003, 0.031, -0.062);
  root.add(barrel, chamberHood);

  // 2. Machined chamfered steel slide (cycles back on every shot, locks open on empty!)
  const slideGroup = new THREE.Group();

  // Rear slide section (behind ejection port)
  const slideRear = new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.028, 0.072), mats.steelDark);
  slideRear.position.set(0, 0.027, -0.005);
  // Left wall alongside ejection port
  const slidePortWall = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.028, 0.044), mats.steelDark);
  slidePortWall.position.set(-0.0105, 0.027, -0.062);
  // Front slide section (ahead of ejection port)
  const slideFront = new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.028, 0.094), mats.steelDark);
  slideFront.position.set(0, 0.027, -0.13);
  // Chamfered top crown ridge
  const slideCrownRear = new THREE.Mesh(new THREE.BoxGeometry(0.023, 0.0045, 0.072), mats.receiverBlack);
  slideCrownRear.position.set(0, 0.042, -0.005);
  const slideCrownFront = new THREE.Mesh(new THREE.BoxGeometry(0.023, 0.0045, 0.094), mats.receiverBlack);
  slideCrownFront.position.set(0, 0.042, -0.13);
  // Rear slide backplate
  const backplate = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.024, 0.003), mats.receiverBlack);
  backplate.position.set(0, 0.027, 0.031);

  slideGroup.add(slideRear, slidePortWall, slideFront, slideCrownRear, slideCrownFront, backplate);

  // Rear & front cocking serrations
  for (let i = 0; i < 6; i++) {
    const zRear = 0.022 - i * 0.0068;
    const grooveR = new THREE.Mesh(new THREE.BoxGeometry(0.0305, 0.021, 0.0024), mats.receiverBlack);
    grooveR.position.set(0, 0.026, zRear);
    slideGroup.add(grooveR);
  }
  for (let i = 0; i < 4; i++) {
    const zFront = -0.142 - i * 0.0068;
    const grooveF = new THREE.Mesh(new THREE.BoxGeometry(0.0305, 0.019, 0.0024), mats.receiverBlack);
    grooveF.position.set(0, 0.026, zFront);
    slideGroup.add(grooveF);
  }

  // Crisp low-profile Tritium 3-dot iron sights (aligned at y = 0.049 in ADS!)
  const rearL = new THREE.Mesh(new THREE.BoxGeometry(0.0072, 0.0085, 0.01), mats.receiverBlack);
  rearL.position.set(-0.0076, 0.0475, 0.022);
  const rearR = new THREE.Mesh(new THREE.BoxGeometry(0.0072, 0.0085, 0.01), mats.receiverBlack);
  rearR.position.set(0.0076, 0.0475, 0.022);
  const dotL = new THREE.Mesh(new THREE.CircleGeometry(0.0017, 10), mats.tritiumWhite);
  dotL.position.set(-0.0076, 0.0485, 0.0275);
  const dotR = new THREE.Mesh(new THREE.CircleGeometry(0.0017, 10), mats.tritiumWhite);
  dotR.position.set(0.0076, 0.0485, 0.0275);

  const frontBlade = new THREE.Mesh(new THREE.BoxGeometry(0.0034, 0.0088, 0.011), mats.receiverBlack);
  frontBlade.position.set(0, 0.048, -0.168);
  const frontDot = new THREE.Mesh(new THREE.CircleGeometry(0.0018, 10), mats.tritiumGreen);
  frontDot.position.set(0, 0.049, -0.162);

  slideGroup.add(rearL, rearR, dotL, dotR, frontBlade, frontDot);
  root.add(slideGroup);

  // 3. Detachable steel-lined magazine with extended tactical basepad
  const magGroup = new THREE.Group();
  const magBody = new THREE.Mesh(new THREE.BoxGeometry(0.019, 0.118, 0.031), mats.steelDark);
  magBody.position.set(0, -0.064, 0.019);
  magBody.rotation.x = 0.21;
  const magPad = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.016, 0.04), mats.receiverBlack);
  magPad.position.set(0, -0.123, 0.032);
  magPad.rotation.x = 0.21;
  magGroup.add(magBody, magPad);
  root.add(magGroup);

  // Muzzle & ejection points
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.026, -0.195);
  root.add(muzzlePoint);

  const flashGroup = createMuzzleFlashGroup(flashTex, 0.13);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.022, 0.034, -0.062);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: slideGroup,
    mag: magGroup,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.15, -0.135, -0.35),
    adsPos: new THREE.Vector3(0.0, -0.049, -0.255),
    hipRot: new THREE.Euler(0.014, -0.045, 0.0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.044,
    magRestPos: new THREE.Vector3(0, 0, 0),
  };
}

/**
 * Sleek hand-free Tactical Tanto Combat Knife:
 * dark brushed carbon-steel blade, gleaming chrome beveled cutting edge,
 * machined fuller groove, steel crossguard, stippled grip handle, and pommel ring.
 */
function buildKnifeRig(mats: ViewmodelMaterials): WeaponRig {
  const root = new THREE.Group();

  // Brushed titanium-steel blade material so the flat bevel catches bright specular highlights
  const bladeTitanium = new THREE.MeshStandardMaterial({
    color: 0xa2b0c2,
    roughness: 0.24,
    metalness: 0.84,
  });
  const guardGunmetal = new THREE.MeshStandardMaterial({
    color: 0x3b4452,
    roughness: 0.36,
    metalness: 0.78,
  });
  const accentCollar = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    roughness: 0.32,
    metalness: 0.65,
  });

  // Tanto blade body (brushed titanium steel)
  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(0.0, -0.014);
  bladeShape.lineTo(0.145, -0.014);
  bladeShape.lineTo(0.205, 0.008); // sharp tanto tip
  bladeShape.lineTo(0.168, 0.018); // spine bevel
  bladeShape.lineTo(0.0, 0.018);
  bladeShape.closePath();
  root.add(extrudeSideProfile(bladeShape, 0.0042, 0.0009, bladeTitanium));

  // Gleaming chrome razor cutting edge along lower & tanto front bevel
  const edgeShape = new THREE.Shape();
  edgeShape.moveTo(0.006, -0.0148);
  edgeShape.lineTo(0.146, -0.0148);
  edgeShape.lineTo(0.206, 0.008);
  edgeShape.lineTo(0.142, -0.0055);
  edgeShape.lineTo(0.006, -0.0065);
  edgeShape.closePath();
  root.add(extrudeSideProfile(edgeShape, 0.0048, 0.0005, mats.steelChrome));

  // Machined fuller (dark recessed groove contrasting against titanium blade)
  const fuller = new THREE.Mesh(new THREE.BoxGeometry(0.0064, 0.0042, 0.098), mats.receiverBlack);
  fuller.position.set(0, 0.007, -0.07);
  root.add(fuller);

  // Machined steel tactical crossguard + cyan tactical collar trim
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.048, 0.012), guardGunmetal);
  guard.position.set(0, 0.001, 0.005);
  const collar = new THREE.Mesh(new THREE.BoxGeometry(0.019, 0.032, 0.0045), accentCollar);
  collar.position.set(0, 0.001, 0.014);
  root.add(guard, collar);

  // Stippled ergonomic polymer handle with machined grip bands
  const handleShape = new THREE.Shape();
  handleShape.moveTo(-0.012, -0.013);
  handleShape.lineTo(-0.118, -0.011);
  handleShape.lineTo(-0.126, 0.0);
  handleShape.lineTo(-0.118, 0.014);
  handleShape.lineTo(-0.012, 0.014);
  handleShape.closePath();
  root.add(extrudeSideProfile(handleShape, 0.0165, 0.0022, mats.polymerGrip));

  for (let i = 0; i < 4; i++) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.029, 0.005), guardGunmetal);
    band.position.set(0, 0.001, 0.032 + i * 0.022);
    root.add(band);
  }

  // Brushed chrome tactical pommel ring
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0155, 0.0036, 10, 18), mats.steelChrome);
  ring.rotation.y = Math.PI / 2;
  ring.position.set(0, -0.001, 0.137);
  root.add(ring);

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

function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return 1 - (1 - c) ** 3;
}

function easeInOutQuad(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 2 * c * c : 1 - (-2 * c + 2) ** 2 / 2;
}

/**
 * Separate FOV 54° depth-cleared first-person weapon renderer.
 * Clean hand-free realistic procedural firearms with studio PMREM metallic highlights
 * and snappy kinetic spring animations.
 */
export class ViewmodelRenderer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly rigs: Record<WeaponId, WeaponRig>;
  private readonly flashLight: THREE.PointLight;
  private flashFramesRemaining = 0;

  // Critically damped fire-kick spring
  private kickZ = 0;
  private kickZVel = 0;
  private kickPitch = 0;
  private kickPitchVel = 0;
  private kickRoll = 0;
  private kickRollVel = 0;

  // Slide / bolt blowback cycle timer
  private blowbackTimer = 0;
  private blowbackDuration = 0.08;

  // Mouse sway & strafe tilt springs
  private swayX = 0;
  private swayY = 0;
  private strafeTilt = 0;
  private bobPhase = 0;

  constructor(webglRenderer: THREE.WebGLRenderer) {
    this.camera = new THREE.PerspectiveCamera(
      54,
      window.innerWidth / Math.max(window.innerHeight, 1),
      0.01,
      10,
    );

    // High-contrast studio PMREM environment so chamfered gunmetal & chrome catch sharp specular rims
    const pmrem = new THREE.PMREMGenerator(webglRenderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x283548);
    const skyStrip = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 3),
      new THREE.MeshBasicMaterial({ color: 0xf4f8ff, side: THREE.DoubleSide }),
    );
    skyStrip.position.set(0, 3.5, -1);
    skyStrip.rotation.x = Math.PI / 2;

    const sideStrip = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 2),
      new THREE.MeshBasicMaterial({ color: 0xdbeafe, side: THREE.DoubleSide }),
    );
    sideStrip.position.set(3.5, 1.2, 0.5);
    sideStrip.rotation.y = -Math.PI / 2;

    const leftStrip = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 2.4),
      new THREE.MeshBasicMaterial({ color: 0xe2eeff, side: THREE.DoubleSide }),
    );
    leftStrip.position.set(-3.4, 1.4, 1.2);
    leftStrip.rotation.y = Math.PI / 2;

    const warmKey = new THREE.Mesh(
      new THREE.SphereGeometry(0.9, 10, 10),
      new THREE.MeshBasicMaterial({ color: 0xfff3d6 }),
    );
    warmKey.position.set(-2.5, 2.5, 2.0);
    envScene.add(skyStrip, sideStrip, leftStrip, warmKey);

    const envRT = pmrem.fromScene(envScene, 0.03);
    this.scene.environment = envRT.texture;
    pmrem.dispose();

    // Crisp 4-point firearm lighting (including front-left fill for right-handed viewmodels)
    const hemi = new THREE.HemisphereLight(0xdcebff, 0x353c48, 0.95);
    const keyLight = new THREE.DirectionalLight(0xfff6e8, 1.7);
    keyLight.position.set(1.6, 2.6, 1.4);
    const fillLight = new THREE.DirectionalLight(0xeef6ff, 1.15);
    fillLight.position.set(-2.4, 1.8, 2.0);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.9);
    rimLight.position.set(-2.2, 1.3, -1.6);
    this.flashLight = new THREE.PointLight(0xffb454, 0, 2.4);
    this.flashLight.position.set(0.12, -0.06, -0.8);
    this.scene.add(hemi, keyLight, fillLight, rimLight, this.flashLight);

    const { roughnessMap, bumpMap } = createBrushedMetalMaps();
    const stipple = createPolymerStippleMap();
    const woodMap = createWalnutWoodMap();

    const mats: ViewmodelMaterials = {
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
      bakeliteMag: new THREE.MeshStandardMaterial({
        color: 0x4b2a1e,
        roughness: 0.52,
        metalness: 0.14,
        bumpMap: stipple,
        bumpScale: 0.0012,
      }),
      walnutWood: new THREE.MeshStandardMaterial({
        color: 0xa46334,
        map: woodMap,
        roughness: 0.56,
        metalness: 0.05,
      }),
      opticGlass: new THREE.MeshPhysicalMaterial({
        color: 0x8be9fd,
        transparent: true,
        opacity: 0.04,
        roughness: 0.04,
        metalness: 0.08,
        depthWrite: false,
      }),
      reticleGlow: new THREE.MeshBasicMaterial({
        color: 0xff3b47,
        transparent: true,
        opacity: 0.82,
      }),
      tritiumGreen: new THREE.MeshBasicMaterial({ color: 0x4ade80 }),
      tritiumWhite: new THREE.MeshBasicMaterial({ color: 0xf1f5f9 }),
    };

    const flashTex = createMuzzleFlashTexture();
    this.rigs = {
      rifle: buildRifleRig(mats, flashTex),
      pistol: buildPistolRig(mats, flashTex),
      knife: buildKnifeRig(mats),
    };

    this.scene.add(this.rigs.rifle.root, this.rigs.pistol.root, this.rigs.knife.root);
    this.rigs.pistol.root.visible = false;
    this.rigs.knife.root.visible = false;
  }

  resize(aspect: number): void {
    this.camera.aspect = Math.max(aspect, 0.1);
    this.camera.updateProjectionMatrix();
  }

  triggerFire(weaponId: WeaponId): void {
    if (weaponId === 'knife') return;
    const isRifle = weaponId === 'rifle';
    this.kickZVel += isRifle ? 0.62 : 0.46;
    this.kickPitchVel += isRifle ? 0.68 : 1.02;
    this.kickRollVel += (Math.random() * 2 - 1) * (isRifle ? 0.48 : 0.36);

    this.blowbackDuration = (1 / WEAPONS[weaponId].fireRate) * 0.82;
    this.blowbackTimer = this.blowbackDuration;

    const rig = this.rigs[weaponId];
    rig.flashGroup.visible = true;
    rig.flashGroup.rotation.z = Math.random() * Math.PI * 2;
    rig.flashGroup.scale.setScalar(0.85 + Math.random() * 0.35);
    this.flashFramesRemaining = 2;
    this.flashLight.intensity = isRifle ? 4.8 : 3.4;
  }

  addMouseSway(dx: number, dy: number): void {
    this.swayX = clamp(this.swayX - dx * 0.00016, -0.028, 0.028);
    this.swayY = clamp(this.swayY + dy * 0.00012, -0.022, 0.022);
  }

  getWorldAttachPoint(
    weaponId: WeaponId,
    which: 'muzzle' | 'eject',
    mainCamera: THREE.PerspectiveCamera,
    out: THREE.Vector3,
  ): THREE.Vector3 {
    const rig = this.rigs[weaponId];
    rig.root.updateMatrixWorld(true);
    const obj = which === 'muzzle' ? rig.muzzlePoint : rig.ejectPoint;
    const localPos = new THREE.Vector3();
    obj.getWorldPosition(localPos);
    return out.copy(localPos).applyQuaternion(mainCamera.quaternion).add(mainCamera.position);
  }

  update(
    dt: number,
    weapon: WeaponState,
    horizSpeed: number,
    grounded: boolean,
    strafeRightVel: number,
  ): void {
    const safeDt = Math.min(dt, 0.05);

    this.rigs.rifle.root.visible = weapon.active === 'rifle';
    this.rigs.pistol.root.visible = weapon.active === 'pistol';
    this.rigs.knife.root.visible = weapon.active === 'knife';
    const rig = this.rigs[weapon.active];

    if (this.flashFramesRemaining > 0) {
      this.flashFramesRemaining--;
      if (this.flashFramesRemaining === 0) {
        this.rigs.rifle.flashGroup.visible = false;
        this.rigs.pistol.flashGroup.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    // Crisp critically damped fire kick spring
    const omega = 34;
    const stepSpring = (p: number, v: number): [number, number] => {
      const a = -omega * omega * p - 2 * omega * v;
      const nv = v + a * safeDt;
      const np = p + nv * safeDt;
      return [np, nv];
    };
    [this.kickZ, this.kickZVel] = stepSpring(this.kickZ, this.kickZVel);
    [this.kickPitch, this.kickPitchVel] = stepSpring(this.kickPitch, this.kickPitchVel);
    [this.kickRoll, this.kickRollVel] = stepSpring(this.kickRoll, this.kickRollVel);

    // Snappy sway & strafe tilt
    const swayDecay = Math.exp(-safeDt * 18);
    this.swayX *= swayDecay;
    this.swayY *= swayDecay;
    const targetTilt = clamp(-strafeRightVel * 0.009, -0.06, 0.06);
    this.strafeTilt += (targetTilt - this.strafeTilt) * (1 - Math.exp(-safeDt * 16));

    // Energetic figure-8 walk bob (damped near zero in ADS)
    const ads = easeInOutQuad(weapon.adsFraction);
    const speedFrac = grounded ? clamp(horizSpeed / 7.6, 0, 1.2) : 0;
    if (speedFrac > 0.05) {
      this.bobPhase += safeDt * (7.5 + speedFrac * 5.2);
    }
    const bobScale = speedFrac * (1 - ads * 0.9);
    const bobX = Math.cos(this.bobPhase) * 0.01 * bobScale;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * 0.0085 * bobScale;

    const posX = lerp(rig.hipPos.x, rig.adsPos.x, ads);
    const posY = lerp(rig.hipPos.y, rig.adsPos.y, ads);
    const posZ = lerp(rig.hipPos.z, rig.adsPos.z, ads);

    let rotX = lerp(rig.hipRot.x, rig.adsRot.x, ads);
    let rotY = lerp(rig.hipRot.y, rig.adsRot.y, ads);
    let rotZ = lerp(rig.hipRot.z, rig.adsRot.z, ads);

    let offX = this.swayX * (1 - ads * 0.78) + bobX;
    let offY = this.swayY * (1 - ads * 0.78) - bobY;
    let offZ = this.kickZ * (1 - ads * 0.4);

    rotX += this.kickPitch * (1 - ads * 0.42);
    rotZ += this.kickRoll + this.strafeTilt * (1 - ads * 0.78);

    // Snappy equip whip-up
    if (weapon.equipTimerSec > 0 && weapon.equipDurationSec > 0) {
      const p = 1 - weapon.equipTimerSec / weapon.equipDurationSec;
      const e = 1 - easeOutCubic(p);
      offY -= e * 0.2;
      rotX -= e * 0.58;
      rotZ -= e * 0.22;
      if (weapon.active === 'knife') {
        rotX -= e * 1.4; // crisp knife flip-draw
      }
    }

    // Inspect (F): firearm showcase tilt OR tactical knife 360° spin!
    if (weapon.inspectTimerSec > 0 && weapon.inspectDurationSec > 0) {
      const p = 1 - weapon.inspectTimerSec / weapon.inspectDurationSec;
      const env = Math.sin(p * Math.PI);
      if (weapon.active === 'knife') {
        offX -= env * 0.08;
        offY += env * 0.04;
        rotX += easeInOutQuad(p) * Math.PI * 2;
        rotZ += env * 0.35;
      } else {
        const tilt = Math.sin(p * Math.PI * 2);
        offX -= env * 0.065;
        offY += env * 0.04;
        rotY += env * 0.58;
        rotZ += env * 0.42 + tilt * 0.14;
      }
    }

    // Melee animations: Gun Bonk (V), Knife Slash (LMB), Knife Heavy Stab (RMB)
    if (weapon.meleeTimerSec > 0 && weapon.meleeDurationSec > 0 && weapon.meleeKind !== 'none') {
      const p = 1 - weapon.meleeTimerSec / weapon.meleeDurationSec;

      if (weapon.meleeKind === 'bonk') {
        // Whatever gun is in hand winds up briefly then whips forward & across in a weighty BONK!
        if (p < 0.18) {
          const w = easeOutCubic(p / 0.18);
          offX += w * 0.07;
          offY += w * 0.05;
          offZ += w * 0.06;
          rotY -= w * 0.45;
          rotZ -= w * 0.35;
        } else if (p < 0.44) {
          const s = easeOutCubic((p - 0.18) / 0.26);
          offX += lerp(0.07, -0.24, s);
          offY += lerp(0.05, -0.05, s);
          offZ += lerp(0.06, -0.22, s);
          rotX += lerp(0, -0.45, s);
          rotY += lerp(-0.45, 0.95, s);
          rotZ += lerp(-0.35, 0.72, s);
        } else {
          const r = 1 - easeInOutQuad((p - 0.44) / 0.56);
          offX -= r * 0.24;
          offY -= r * 0.05;
          offZ -= r * 0.22;
          rotX -= r * 0.45;
          rotY += r * 0.95;
          rotZ += r * 0.72;
        }
      } else if (weapon.meleeKind === 'slash') {
        // Fast diagonal alternating knife slash
        const dir = weapon.meleeComboFlip ? 1 : -1;
        if (p < 0.28) {
          const s = easeOutCubic(p / 0.28);
          offX += dir * (-0.3 * s);
          offY += lerp(0.04, -0.09, s);
          offZ -= Math.sin(s * Math.PI) * 0.18;
          rotY += dir * (1.25 * s);
          rotZ += dir * (1.05 * s);
          rotX -= s * 0.4;
        } else {
          const r = 1 - easeInOutQuad((p - 0.28) / 0.72);
          offX += dir * (-0.3 * r);
          offY -= r * 0.09;
          rotY += dir * (1.25 * r);
          rotZ += dir * (1.05 * r);
          rotX -= r * 0.4;
        }
      } else {
        // Heavy lunge knife stab (RMB)
        if (p < 0.2) {
          const w = easeOutCubic(p / 0.2);
          offX += w * 0.04;
          offY -= w * 0.04;
          offZ += w * 0.09;
          rotX -= w * 0.35;
          rotZ -= w * 0.4;
        } else if (p < 0.42) {
          const s = easeOutCubic((p - 0.2) / 0.22);
          offX += lerp(0.04, -0.14, s);
          offY += lerp(-0.04, 0.06, s);
          offZ += lerp(0.09, -0.32, s);
          rotX += lerp(-0.35, 0.32, s);
          rotY += lerp(0, 0.25, s);
          rotZ += lerp(-0.4, 0.55, s);
        } else {
          const r = 1 - easeInOutQuad((p - 0.42) / 0.58);
          offX -= r * 0.14;
          offY += r * 0.06;
          offZ -= r * 0.32;
          rotX += r * 0.32;
          rotY += r * 0.25;
          rotZ += r * 0.55;
        }
      }
    }

    // Snappy kinetic reload sequence (firearms only)
    if (weapon.active !== 'knife') {
      rig.mag.position.copy(rig.magRestPos);
      rig.mag.rotation.set(0, 0, 0);
    }

    let reloadRackOffset = 0;
    if (weapon.active !== 'knife' && weapon.reloadTimerSec > 0 && weapon.reloadDurationSec > 0) {
      const p = 1 - weapon.reloadTimerSec / weapon.reloadDurationSec;

      const cantIn = easeOutCubic(clamp(p / 0.14, 0, 1));
      const cantOut = 1 - easeOutCubic(clamp((p - 0.86) / 0.14, 0, 1));
      const cant = cantIn * cantOut;

      offY -= cant * 0.032;
      rotZ += cant * 0.46;
      rotX += cant * 0.18;

      if (p >= 0.12 && p < 0.38) {
        const t = easeOutCubic((p - 0.12) / 0.26);
        rig.mag.position.y -= t * 0.3;
        rig.mag.position.z += t * 0.05;
        rig.mag.rotation.x = t * 0.35;
      } else if (p >= 0.38 && p < 0.64) {
        const t = 1 - easeOutCubic((p - 0.38) / 0.26);
        rig.mag.position.y -= t * 0.3;
        rig.mag.position.z += t * 0.05;
        rig.mag.rotation.x = t * 0.35;
      }

      if (p >= 0.6 && p < 0.72) {
        const slap = Math.sin(((p - 0.6) / 0.12) * Math.PI);
        offY += slap * 0.022;
        rotX += slap * 0.09;
      }

      if (weapon.reloadWasEmpty && p >= 0.72 && p < 0.92) {
        const t = Math.sin(((p - 0.72) / 0.2) * Math.PI);
        reloadRackOffset = t * (rig.boltBackZ - rig.boltRestZ);
        offZ += t * 0.018;
        rotZ -= t * 0.14;
      }
    }

    // Slide / bolt blowback cycle + Glock slide lock on empty
    if (weapon.active !== 'knife') {
      let blowbackOffset = 0;
      if (this.blowbackTimer > 0) {
        this.blowbackTimer = Math.max(0, this.blowbackTimer - safeDt);
        const frac = this.blowbackTimer / Math.max(0.01, this.blowbackDuration);
        blowbackOffset = Math.sin(frac * Math.PI) * (rig.boltBackZ - rig.boltRestZ);
      }
      const emptyLock =
        weapon.active === 'pistol' &&
        weapon.slots.pistol.ammoInMag === 0 &&
        weapon.reloadTimerSec <= 0
          ? (rig.boltBackZ - rig.boltRestZ) * 0.88
          : 0;

      rig.slideOrBolt.position.z = rig.boltRestZ + Math.max(blowbackOffset, reloadRackOffset, emptyLock);
    }

    rig.root.position.set(posX + offX, posY + offY, posZ + offZ);
    rig.root.rotation.set(rotX, rotY, rotZ);
  }

  render(webglRenderer: THREE.WebGLRenderer): void {
    const prevAutoClear = webglRenderer.autoClear;
    webglRenderer.autoClear = false;
    webglRenderer.clearDepth();
    webglRenderer.render(this.scene, this.camera);
    webglRenderer.autoClear = prevAutoClear;
  }
}
