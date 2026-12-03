import * as THREE from 'three';
import { WEAPONS, WeaponId, WeaponState, clamp, lerp } from '../../sim';

interface WeaponRig {
  root: THREE.Group;
  slideOrBolt: THREE.Object3D;
  mag: THREE.Object3D;
  leftHand: THREE.Object3D;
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
  leftHandRestPos: THREE.Vector3;
}

interface ViewmodelMaterials {
  metalDark: THREE.MeshStandardMaterial;
  metalBrushed: THREE.MeshStandardMaterial;
  polymer: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  glove: THREE.MeshStandardMaterial;
  gloveAccent: THREE.MeshStandardMaterial;
  sightGlow: THREE.MeshBasicMaterial;
  sightRear: THREE.MeshBasicMaterial;
}

function createBrushedMetalMaps(): { roughnessMap: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const size = 256;
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d')!;

  rctx.fillStyle = '#686868';
  rctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const v = 90 + ((y * 37) % 36);
    rctx.fillStyle = `rgb(${v},${v},${v})`;
    rctx.fillRect(0, y, size, 1);
  }
  for (let i = 0; i < 600; i++) {
    const x = (i * 53) % size;
    const y = (i * 97) % size;
    rctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    rctx.fillRect(x, y, 18, 1);
  }

  const roughTex = new THREE.CanvasTexture(roughCanvas);
  roughTex.wrapS = THREE.RepeatWrapping;
  roughTex.wrapT = THREE.RepeatWrapping;

  const bumpTex = new THREE.CanvasTexture(roughCanvas);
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
  for (let y = 0; y < size; y += 3) {
    for (let x = 0; x < size; x += 3) {
      const shade = 95 + (((x * 13 + y * 29) ^ (x * y)) & 63);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

function createWoodGrainMap(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#8b5128';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 2) {
    const wave = Math.sin(y * 0.14) * 14 + Math.cos(y * 0.05) * 10;
    const r = clamp(Math.round(135 + wave), 85, 170);
    const g = clamp(Math.round(78 + wave * 0.6), 45, 110);
    const b = clamp(Math.round(38 + wave * 0.35), 20, 62);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, size, 2);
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

  // Soft outer orange halo
  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, size * 0.48);
  grad.addColorStop(0, 'rgba(255, 252, 225, 1)');
  grad.addColorStop(0.28, 'rgba(255, 200, 90, 0.92)');
  grad.addColorStop(0.65, 'rgba(255, 115, 25, 0.35)');
  grad.addColorStop(1, 'rgba(255, 80, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Star rays
  ctx.fillStyle = 'rgba(255, 245, 200, 0.9)';
  const rays = 6;
  for (let i = 0; i < rays; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((i * Math.PI) / (rays / 2) + 0.15);
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(size * 0.46, 0);
    ctx.lineTo(0, 6);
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
  const q2 = new THREE.Mesh(new THREE.PlaneGeometry(scale * 1.15, scale * 0.72), mat);
  q2.rotation.y = Math.PI / 2;
  q2.position.z = -scale * 0.35;
  const q3 = new THREE.Mesh(new THREE.PlaneGeometry(scale * 1.15, scale * 0.72), mat);
  q3.rotation.y = Math.PI / 2;
  q3.rotation.x = Math.PI / 2;
  q3.position.z = -scale * 0.35;

  g.add(q1, q2, q3);
  g.visible = false;
  return g;
}

function createGlovedHand(mats: ViewmodelMaterials, width = 0.068, length = 0.11): THREE.Group {
  const g = new THREE.Group();
  const palm = new THREE.Mesh(new THREE.BoxGeometry(width, 0.052, length), mats.glove);
  g.add(palm);

  // Knuckle guard accent
  const guard = new THREE.Mesh(new THREE.BoxGeometry(width * 0.92, 0.016, 0.032), mats.gloveAccent);
  guard.position.set(0, 0.026, -length * 0.18);
  g.add(guard);

  // Wrist / forearm sleeve
  const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.24, 6, 12), mats.gloveAccent);
  arm.rotation.x = Math.PI / 2;
  arm.position.set(0, -0.018, length * 0.5 + 0.12);
  g.add(arm);

  return g;
}

/**
 * Extrudes a 2D silhouette in the (Z, Y) side-profile plane centered along X.
 * Shape X maps to -Z (forward along barrel), Shape Y maps to +Y (up).
 */
function extrudeSideProfile(
  shape: THREE.Shape,
  widthX: number,
  bevel = 0.0025,
  mat: THREE.Material,
): THREE.Mesh {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: widthX,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 8,
  });
  // Center extruded depth around X=0 and orient profile so +shapeX -> -Z (barrel forward)
  geo.translate(0, 0, -widthX * 0.5);
  geo.rotateY(Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  return mesh;
}

function buildRifleRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Extruded AK/Vandal receiver + angled stock + dust cover
  const recShape = new THREE.Shape();
  recShape.moveTo(-0.22, -0.012); // buttstock heel bottom
  recShape.lineTo(-0.22, 0.028);  // buttstock top
  recShape.lineTo(-0.08, 0.044);  // stock neck
  recShape.lineTo(0.14, 0.048);   // sloped dust cover front
  recShape.lineTo(0.165, 0.034);  // front trunnion top
  recShape.lineTo(0.165, -0.022); // trunnion bottom
  recShape.lineTo(-0.06, -0.022); // receiver bottom
  recShape.lineTo(-0.095, -0.004);
  recShape.closePath();
  root.add(extrudeSideProfile(recShape, 0.036, 0.0028, mats.metalDark));

  // Brushed top dust-cover rib
  const dustRib = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.01, 0.2), mats.metalBrushed);
  dustRib.position.set(0, 0.049, -0.03);
  root.add(dustRib);

  // Pistol grip (polymer)
  const gripShape = new THREE.Shape();
  gripShape.moveTo(-0.078, -0.02);
  gripShape.lineTo(-0.045, -0.02);
  gripShape.lineTo(-0.068, -0.105);
  gripShape.lineTo(-0.098, -0.1);
  gripShape.closePath();
  root.add(extrudeSideProfile(gripShape, 0.028, 0.0025, mats.polymer));

  // Trigger guard + trigger
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.005, 0.055), mats.metalDark);
  guard.position.set(0, -0.046, 0.025);
  root.add(guard);
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.02, 0.007), mats.metalBrushed);
  trigger.position.set(0, -0.033, 0.03);
  trigger.rotation.x = 0.25;
  root.add(trigger);

  // Wood lower & upper handguard
  const lowerHg = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.034, 0.21), mats.wood);
  lowerHg.position.set(0, 0.0, -0.27);
  root.add(lowerHg);

  const upperHg = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.017, 0.18, 12), mats.wood);
  upperHg.rotation.x = Math.PI / 2;
  upperHg.position.set(0, 0.028, -0.265);
  root.add(upperHg);

  // Gas tube + gas block
  const gasTube = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.14, 10), mats.metalDark);
  gasTube.rotation.x = Math.PI / 2;
  gasTube.position.set(0, 0.03, -0.4);
  root.add(gasTube);

  const gasBlock = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.038, 0.028), mats.metalDark);
  gasBlock.position.set(0, 0.018, -0.45);
  root.add(gasBlock);

  // Lathed steel barrel + slant-cut muzzle brake
  const barrelPoints = [
    new THREE.Vector2(0.011, 0),
    new THREE.Vector2(0.01, 0.22),
    new THREE.Vector2(0.0085, 0.23),
    new THREE.Vector2(0.0085, 0.37),
    new THREE.Vector2(0.013, 0.38),
    new THREE.Vector2(0.0135, 0.425),
    new THREE.Vector2(0.009, 0.43),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelPoints, 16);
  barrelGeo.rotateX(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mats.metalBrushed);
  barrel.position.set(0, 0.008, -0.22);
  root.add(barrel);

  // Iron sights: rear notch + front sight tower & luminous post
  const rearL = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.016, 0.018), mats.metalDark);
  rearL.position.set(-0.01, 0.058, -0.155);
  const rearR = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.016, 0.018), mats.metalDark);
  rearR.position.set(0.01, 0.058, -0.155);
  const rearDotL = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.0028, 0.002), mats.sightRear);
  rearDotL.position.set(-0.0085, 0.06, -0.145);
  const rearDotR = new THREE.Mesh(new THREE.BoxGeometry(0.0028, 0.0028, 0.002), mats.sightRear);
  rearDotR.position.set(0.0085, 0.06, -0.145);
  root.add(rearL, rearR, rearDotL, rearDotR);

  const frontBase = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.044, 0.022), mats.metalDark);
  frontBase.position.set(0, 0.032, -0.575);
  const hoodL = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.022, 0.014), mats.metalDark);
  hoodL.position.set(-0.009, 0.058, -0.575);
  const hoodR = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.022, 0.014), mats.metalDark);
  hoodR.position.set(0.009, 0.058, -0.575);
  const frontPost = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.016, 0.003), mats.sightGlow);
  frontPost.position.set(0, 0.058, -0.575);
  root.add(frontBase, hoodL, hoodR, frontPost);

  // Animated charging handle / bolt carrier (right side)
  const boltGroup = new THREE.Group();
  const carrier = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.018, 0.085), mats.metalBrushed);
  carrier.position.set(0.021, 0.026, -0.075);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.009, 0.013), mats.metalBrushed);
  handle.position.set(0.032, 0.026, -0.105);
  boltGroup.add(carrier, handle);
  root.add(boltGroup);

  // Curved extruded banana magazine
  const magGroup = new THREE.Group();
  const magShape = new THREE.Shape();
  magShape.moveTo(0.055, -0.015);
  magShape.lineTo(0.115, -0.015);
  magShape.quadraticCurveTo(0.132, -0.1, 0.165, -0.185);
  magShape.lineTo(0.112, -0.195);
  magShape.quadraticCurveTo(0.08, -0.11, 0.055, -0.015);
  magGroup.add(extrudeSideProfile(magShape, 0.026, 0.002, mats.polymer));
  root.add(magGroup);

  // Gloved hands
  const rightHand = createGlovedHand(mats, 0.058, 0.09);
  rightHand.position.set(0.008, -0.07, 0.08);
  rightHand.rotation.set(0.38, -0.08, 0.06);
  root.add(rightHand);

  const leftHand = createGlovedHand(mats, 0.064, 0.095);
  const leftHandRestPos = new THREE.Vector3(-0.022, -0.038, -0.26);
  leftHand.position.copy(leftHandRestPos);
  leftHand.rotation.set(0.16, 0.32, -0.35);
  root.add(leftHand);

  // Muzzle & ejection points
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.008, -0.66);
  root.add(muzzlePoint);

  const flashGroup = createMuzzleFlashGroup(flashTex, 0.22);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.035, 0.03, -0.075);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: boltGroup,
    mag: magGroup,
    leftHand,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.21, -0.175, -0.44),
    adsPos: new THREE.Vector3(0.0, -0.062, -0.29),
    hipRot: new THREE.Euler(0.015, -0.06, 0.0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.085,
    magRestPos: new THREE.Vector3(0, 0, 0),
    leftHandRestPos,
  };
}

function buildPistolRig(mats: ViewmodelMaterials, flashTex: THREE.CanvasTexture): WeaponRig {
  const root = new THREE.Group();

  // 1. Extruded polymer Glock frame + stippled angled grip
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.025, 0.01);  // beaver tail
  frameShape.lineTo(0.165, 0.012);  // rail nose
  frameShape.lineTo(0.165, -0.008); // underbarrel rail
  frameShape.lineTo(0.082, -0.008); // front of trigger guard
  frameShape.lineTo(0.076, -0.042);
  frameShape.lineTo(0.028, -0.042); // rear of trigger guard
  frameShape.lineTo(0.02, -0.022);
  frameShape.lineTo(0.002, -0.115); // front of grip bottom
  frameShape.lineTo(-0.042, -0.105);// rear of grip bottom
  frameShape.lineTo(-0.016, -0.01);
  frameShape.closePath();
  root.add(extrudeSideProfile(frameShape, 0.027, 0.002, mats.polymer));

  // Trigger
  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.018, 0.006), mats.metalDark);
  trigger.position.set(0, -0.022, -0.048);
  trigger.rotation.x = 0.2;
  root.add(trigger);

  // Inner barrel (exposed when slide kicks back!)
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0072, 0.0072, 0.16, 12), mats.metalBrushed);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.025, -0.085);
  root.add(barrel);

  // 2. Animated Parkerized metal slide + rear serrations + three-dot sights
  const slideGroup = new THREE.Group();
  const slideBody = new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.029, 0.195), mats.metalDark);
  slideBody.position.set(0, 0.026, -0.074);
  slideGroup.add(slideBody);

  // Machined top bevel highlight
  const slideTop = new THREE.Mesh(new THREE.BoxGeometry(0.023, 0.004, 0.192), mats.metalBrushed);
  slideTop.position.set(0, 0.041, -0.074);
  slideGroup.add(slideTop);

  // Rear slide serration grooves (both sides)
  for (let i = 0; i < 6; i++) {
    const z = 0.01 - i * 0.007;
    const groove = new THREE.Mesh(new THREE.BoxGeometry(0.031, 0.02, 0.0025), mats.polymer);
    groove.position.set(0, 0.025, z);
    slideGroup.add(groove);
  }

  // Three-dot sights (luminous green front dot + twin white rear dots)
  const rearL = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.007, 0.008), mats.metalDark);
  rearL.position.set(-0.0075, 0.045, 0.014);
  const rearR = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.007, 0.008), mats.metalDark);
  rearR.position.set(0.0075, 0.045, 0.014);
  const dotL = new THREE.Mesh(new THREE.BoxGeometry(0.0026, 0.0026, 0.002), mats.sightRear);
  dotL.position.set(-0.0075, 0.0455, 0.0185);
  const dotR = new THREE.Mesh(new THREE.BoxGeometry(0.0026, 0.0026, 0.002), mats.sightRear);
  dotR.position.set(0.0075, 0.0455, 0.0185);

  const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.0036, 0.007, 0.008), mats.metalDark);
  frontSight.position.set(0, 0.045, -0.16);
  const frontDot = new THREE.Mesh(new THREE.BoxGeometry(0.0026, 0.0028, 0.002), mats.sightGlow);
  frontDot.position.set(0, 0.046, -0.1555);

  slideGroup.add(rearL, rearR, dotL, dotR, frontSight, frontDot);
  root.add(slideGroup);

  // 3. Detachable magazine inside grip
  const magGroup = new THREE.Group();
  const magBody = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.115, 0.032), mats.metalDark);
  magBody.position.set(0, -0.062, 0.02);
  magBody.rotation.x = 0.2;
  const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.012, 0.038), mats.polymer);
  magBase.position.set(0, -0.118, 0.032);
  magBase.rotation.x = 0.2;
  magGroup.add(magBody, magBase);
  root.add(magGroup);

  // 4. Two-handed gloved grip
  const rightHand = createGlovedHand(mats, 0.056, 0.088);
  rightHand.position.set(0.012, -0.065, 0.055);
  rightHand.rotation.set(0.24, -0.08, 0.08);
  root.add(rightHand);

  const leftHand = createGlovedHand(mats, 0.058, 0.088);
  const leftHandRestPos = new THREE.Vector3(-0.018, -0.068, 0.048);
  leftHand.position.copy(leftHandRestPos);
  leftHand.rotation.set(0.22, 0.14, -0.14);
  root.add(leftHand);

  // Muzzle & ejection points
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.position.set(0, 0.025, -0.185);
  root.add(muzzlePoint);

  const flashGroup = createMuzzleFlashGroup(flashTex, 0.14);
  muzzlePoint.add(flashGroup);

  const ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.024, 0.032, -0.06);
  root.add(ejectPoint);

  return {
    root,
    slideOrBolt: slideGroup,
    mag: magGroup,
    leftHand,
    muzzlePoint,
    ejectPoint,
    flashGroup,
    hipPos: new THREE.Vector3(0.155, -0.155, -0.34),
    adsPos: new THREE.Vector3(0.0, -0.0465, -0.26),
    hipRot: new THREE.Euler(0.01, -0.035, 0.0),
    adsRot: new THREE.Euler(0, 0, 0),
    boltRestZ: 0,
    boltBackZ: 0.042,
    magRestPos: new THREE.Vector3(0, 0, 0),
    leftHandRestPos,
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
 * Separate FOV 54° depth-cleared first-person weapon renderer with procedural
 * extruded/lathed geometry, PBR canvas maps, PMREM sky reflections, and spring animations.
 */
export class ViewmodelRenderer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly rigs: Record<WeaponId, WeaponRig>;
  private readonly flashLight: THREE.PointLight;
  private flashFramesRemaining = 0;

  // Critically damped fire-kick spring state
  private kickZ = 0;
  private kickZVel = 0;
  private kickPitch = 0;
  private kickPitchVel = 0;
  private kickRoll = 0;
  private kickRollVel = 0;

  // Slide / bolt blowback cycle timer
  private blowbackTimer = 0;
  private blowbackDuration = 0.09;

  // Mouse sway & strafe tilt springs
  private swayX = 0;
  private swayY = 0;
  private strafeTilt = 0;
  private bobPhase = 0;

  constructor(webglRenderer: THREE.WebGLRenderer) {
    // Independent 54° FOV with 1 cm near plane so gun never clips walls or stretches at high FOV
    this.camera = new THREE.PerspectiveCamera(54, window.innerWidth / Math.max(window.innerHeight, 1), 0.01, 10);

    // Small PMREM sky environment map so brushed metal catches real highlights
    const pmrem = new THREE.PMREMGenerator(webglRenderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x88a8cc);
    const envSky = new THREE.Mesh(
      new THREE.SphereGeometry(5, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xcfe2f5, side: THREE.BackSide }),
    );
    const envSun = new THREE.Mesh(
      new THREE.SphereGeometry(0.6, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xfff8e6 }),
    );
    envSun.position.set(2.2, 3.2, 1.5);
    const envFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10),
      new THREE.MeshBasicMaterial({ color: 0x3b424f }),
    );
    envFloor.rotation.x = -Math.PI / 2;
    envFloor.position.y = -2;
    envScene.add(envSky, envSun, envFloor);
    const envRT = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = envRT.texture;
    pmrem.dispose();

    // Crisp studio-style viewmodel lighting
    const hemi = new THREE.HemisphereLight(0xdcebff, 0x454e5d, 0.95);
    const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.65);
    keyLight.position.set(1.5, 2.5, 1.2);
    const rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.6);
    rimLight.position.set(-2, 1, -1.5);
    this.flashLight = new THREE.PointLight(0xffb454, 0, 2.2);
    this.flashLight.position.set(0.15, -0.08, -0.8);
    this.scene.add(hemi, keyLight, rimLight, this.flashLight);

    // Procedural PBR material set
    const { roughnessMap, bumpMap } = createBrushedMetalMaps();
    const stipple = createPolymerStippleMap();
    const woodMap = createWoodGrainMap();

    const mats: ViewmodelMaterials = {
      metalDark: new THREE.MeshStandardMaterial({
        color: 0x2a2f38,
        roughness: 0.42,
        metalness: 0.78,
        roughnessMap,
        bumpMap,
        bumpScale: 0.0018,
      }),
      metalBrushed: new THREE.MeshStandardMaterial({
        color: 0x5c6470,
        roughness: 0.3,
        metalness: 0.88,
        roughnessMap,
        bumpMap,
        bumpScale: 0.0014,
      }),
      polymer: new THREE.MeshStandardMaterial({
        color: 0x20242b,
        roughness: 0.78,
        metalness: 0.08,
        bumpMap: stipple,
        bumpScale: 0.003,
      }),
      wood: new THREE.MeshStandardMaterial({
        color: 0xb97442,
        map: woodMap,
        roughness: 0.62,
        metalness: 0.04,
      }),
      glove: new THREE.MeshStandardMaterial({
        color: 0x2b303a,
        roughness: 0.88,
        metalness: 0.04,
      }),
      gloveAccent: new THREE.MeshStandardMaterial({
        color: 0x3b4454,
        roughness: 0.72,
        metalness: 0.12,
      }),
      sightGlow: new THREE.MeshBasicMaterial({ color: 0x5ef2c2 }),
      sightRear: new THREE.MeshBasicMaterial({ color: 0xeaf2ff }),
    };

    const flashTex = createMuzzleFlashTexture();
    this.rigs = {
      rifle: buildRifleRig(mats, flashTex),
      pistol: buildPistolRig(mats, flashTex),
    };

    this.scene.add(this.rigs.rifle.root, this.rigs.pistol.root);
    this.rigs.pistol.root.visible = false;
  }

  resize(aspect: number): void {
    this.camera.aspect = Math.max(aspect, 0.1);
    this.camera.updateProjectionMatrix();
  }

  triggerFire(weaponId: WeaponId): void {
    const isRifle = weaponId === 'rifle';
    // Kick back ~3 cm and pitch up ~2 deg (scaled down subtly for pistol)
    this.kickZVel += isRifle ? 0.56 : 0.42;
    this.kickPitchVel += isRifle ? 0.62 : 0.95;
    this.kickRollVel += (Math.random() * 2 - 1) * (isRifle ? 0.45 : 0.35);

    // Slide / bolt blowback synchronized to fire interval
    this.blowbackDuration = (1 / WEAPONS[weaponId].fireRate) * 0.85;
    this.blowbackTimer = this.blowbackDuration;

    // 1-2 frame muzzle flash with randomized star roll
    const rig = this.rigs[weaponId];
    rig.flashGroup.visible = true;
    rig.flashGroup.rotation.z = Math.random() * Math.PI * 2;
    const s = 0.85 + Math.random() * 0.35;
    rig.flashGroup.scale.setScalar(s);
    this.flashFramesRemaining = 2;
    this.flashLight.intensity = isRifle ? 4.5 : 3.2;
  }

  addMouseSway(dx: number, dy: number): void {
    this.swayX = clamp(this.swayX - dx * 0.00018, -0.032, 0.032);
    this.swayY = clamp(this.swayY + dy * 0.00014, -0.025, 0.025);
  }

  /**
   * Computes world-space coordinates for the active weapon's muzzle or ejection port
   * projected from the viewmodel camera into the main world camera.
   */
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

    // Map viewmodel camera-space vector directly into main camera world space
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
    const rig = this.rigs[weapon.active];

    // Muzzle flash 1-frame pulse
    if (this.flashFramesRemaining > 0) {
      this.flashFramesRemaining--;
      if (this.flashFramesRemaining === 0) {
        rig.flashGroup.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    // Critically damped fire kick spring (snappy ~120 ms return)
    const omega = 28;
    const stepSpring = (p: number, v: number): [number, number] => {
      const a = -omega * omega * p - 2 * omega * v;
      const nv = v + a * safeDt;
      const np = p + nv * safeDt;
      return [np, nv];
    };
    [this.kickZ, this.kickZVel] = stepSpring(this.kickZ, this.kickZVel);
    [this.kickPitch, this.kickPitchVel] = stepSpring(this.kickPitch, this.kickPitchVel);
    [this.kickRoll, this.kickRollVel] = stepSpring(this.kickRoll, this.kickRollVel);

    // Sway & strafe tilt decay
    const swayDecay = Math.exp(-safeDt * 14);
    this.swayX *= swayDecay;
    this.swayY *= swayDecay;
    const targetTilt = clamp(-strafeRightVel * 0.0085, -0.055, 0.055);
    this.strafeTilt += (targetTilt - this.strafeTilt) * (1 - Math.exp(-safeDt * 12));

    // Figure-8 step bob (near zero when walking slowly with ADS)
    const ads = easeInOutQuad(weapon.adsFraction);
    const speedFrac = grounded ? clamp(horizSpeed / 6.75, 0, 1.15) : 0;
    if (speedFrac > 0.05) {
      this.bobPhase += safeDt * (6.2 + speedFrac * 4.5);
    }
    const bobScale = speedFrac * (1 - ads * 0.88);
    const bobX = Math.cos(this.bobPhase) * 0.0085 * bobScale;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * 0.0075 * bobScale;

    // Base hip -> ADS pose
    const posX = lerp(rig.hipPos.x, rig.adsPos.x, ads);
    const posY = lerp(rig.hipPos.y, rig.adsPos.y, ads);
    const posZ = lerp(rig.hipPos.z, rig.adsPos.z, ads);

    let rotX = lerp(rig.hipRot.x, rig.adsRot.x, ads);
    let rotY = lerp(rig.hipRot.y, rig.adsRot.y, ads);
    let rotZ = lerp(rig.hipRot.z, rig.adsRot.z, ads);

    let offX = this.swayX * (1 - ads * 0.72) + bobX;
    let offY = this.swayY * (1 - ads * 0.72) - bobY;
    let offZ = this.kickZ * (1 - ads * 0.35);

    rotX += this.kickPitch * (1 - ads * 0.35);
    rotZ += this.kickRoll + this.strafeTilt * (1 - ads * 0.75);

    // Equip raise curve
    if (weapon.equipTimerSec > 0 && weapon.equipDurationSec > 0) {
      const p = 1 - weapon.equipTimerSec / weapon.equipDurationSec;
      const e = 1 - easeOutCubic(p);
      offY -= e * 0.22;
      rotX -= e * 0.65;
      rotZ -= e * 0.25;
    }

    // Inspect showcase curve (F)
    if (weapon.inspectTimerSec > 0 && weapon.inspectDurationSec > 0) {
      const p = 1 - weapon.inspectTimerSec / weapon.inspectDurationSec;
      const env = Math.sin(p * Math.PI);
      const tilt = Math.sin(p * Math.PI * 2);
      offX -= env * 0.06;
      offY += env * 0.04;
      rotY += env * 0.55;
      rotZ += env * 0.42 + tilt * 0.14;
    }

    // Reload scripted sequence (tilt -> mag out -> mag in -> bolt/slide rack)
    rig.mag.position.copy(rig.magRestPos);
    rig.mag.rotation.set(0, 0, 0);
    rig.leftHand.position.copy(rig.leftHandRestPos);

    let reloadRackOffset = 0;
    if (weapon.reloadTimerSec > 0 && weapon.reloadDurationSec > 0) {
      const p = 1 - weapon.reloadTimerSec / weapon.reloadDurationSec;
      const tiltEnv = Math.sin(clamp(p / 0.92, 0, 1) * Math.PI);
      offY -= tiltEnv * 0.045;
      rotZ += tiltEnv * 0.38;
      rotX += tiltEnv * 0.14;

      if (p >= 0.15 && p < 0.45) {
        // Mag out
        const t = easeInOutQuad((p - 0.15) / 0.3);
        rig.mag.position.y -= t * 0.26;
        rig.mag.position.z += t * 0.04;
        rig.leftHand.position.lerp(new THREE.Vector3(-0.02, -0.22, -0.05), t);
      } else if (p >= 0.45 && p < 0.72) {
        // Mag in
        const t = 1 - easeOutCubic((p - 0.45) / 0.27);
        rig.mag.position.y -= t * 0.26;
        rig.mag.position.z += t * 0.04;
        rig.leftHand.position.lerp(new THREE.Vector3(-0.02, -0.22, -0.05), t);
      } else if (weapon.reloadWasEmpty && p >= 0.75 && p < 0.96) {
        // Rack charging handle / release slide
        const t = Math.sin(((p - 0.75) / 0.21) * Math.PI);
        reloadRackOffset = t * (rig.boltBackZ - rig.boltRestZ);
        rig.leftHand.position.lerp(new THREE.Vector3(0.02, 0.02, -0.08), t);
      }
    }

    // Slide / bolt blowback cycle (and pistol slide lock when empty)
    let blowbackOffset = 0;
    if (this.blowbackTimer > 0) {
      this.blowbackTimer = Math.max(0, this.blowbackTimer - safeDt);
      const frac = this.blowbackTimer / Math.max(0.01, this.blowbackDuration);
      // Fast snap back, smooth spring return
      blowbackOffset = Math.sin(frac * Math.PI) * (rig.boltBackZ - rig.boltRestZ);
    }
    const emptyLock =
      weapon.active === 'pistol' &&
      weapon.slots.pistol.ammoInMag === 0 &&
      weapon.reloadTimerSec <= 0
        ? (rig.boltBackZ - rig.boltRestZ) * 0.85
        : 0;

    rig.slideOrBolt.position.z = rig.boltRestZ + Math.max(blowbackOffset, reloadRackOffset, emptyLock);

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
