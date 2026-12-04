import * as THREE from 'three';
import { SurfaceType, WeaponId } from '../../sim';

interface Casing {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  age: number;
  maxAge: number;
  bounces: number;
}

interface Tracer {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
}

interface ImpactParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  gravity: number;
  age: number;
  duration: number;
  baseOpacity?: number;
  growRate?: number;
}

interface ExplosionFlashLight {
  light: THREE.PointLight;
  age: number;
  duration: number;
  maxIntensity: number;
}

interface ShockwaveRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  maxRadius: number;
}

const MAX_CASINGS = 64;
const MAX_DECALS = 256;

function createBulletHoleTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  // Scorched outer halo
  const outer = ctx.createRadialGradient(cx, cy, 4, cx, cy, 28);
  outer.addColorStop(0, 'rgba(12, 12, 14, 0.96)');
  outer.addColorStop(0.35, 'rgba(28, 26, 24, 0.85)');
  outer.addColorStop(0.62, 'rgba(95, 92, 88, 0.35)');
  outer.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(cx, cy, 28, 0, Math.PI * 2);
  ctx.fill();

  // Sharp dark center impact pit
  ctx.fillStyle = '#070709';
  ctx.beginPath();
  ctx.arc(cx, cy, 9, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createScorchCraterTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);
  const g = ctx.createRadialGradient(cx, cy, 6, cx, cy, 60);
  g.addColorStop(0, 'rgba(8, 8, 10, 0.94)');
  g.addColorStop(0.32, 'rgba(18, 15, 13, 0.82)');
  g.addColorStop(0.65, 'rgba(32, 26, 22, 0.42)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, 60, 0, Math.PI * 2);
  ctx.fill();

  // Radial blast rays
  ctx.strokeStyle = 'rgba(10, 10, 12, 0.55)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + (i % 3) * 0.14;
    const len = 36 + (i % 4) * 7;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 8, cy + Math.sin(a) * 8);
    ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pooled weapon VFX:
 * - Instanced brass shell casings (max 64) with bounce physics
 * - Bullet-hole decals (max 256, FIFO ring buffer)
 * - Every-3rd-bullet rifle tracers (60 ms fade)
 * - Surface-matched impact sparks/dust/splinters & barrel smoke wisps
 * - Heavy M67 Frag Grenade explosions (dynamic blast light, shockwave ring, fireball, rising smoke, shrapnel & scorch crater)
 */
export class EffectsManager {
  private readonly scene: THREE.Scene;

  // Instanced brass shell casings
  private readonly casingMesh: THREE.InstancedMesh;
  private readonly casings: Casing[] = [];
  private casingCursor = 0;
  private readonly dummyObj = new THREE.Object3D();

  // Pooled bullet-hole & scorch decals (up to 256, oldest recycled first)
  private readonly decalGeo: THREE.PlaneGeometry;
  private readonly decalMat: THREE.MeshBasicMaterial;
  private readonly scorchGeo = new THREE.PlaneGeometry(4.4, 4.4);
  private readonly scorchMat: THREE.MeshBasicMaterial;
  private readonly decals: THREE.Mesh[] = [];
  private decalCursor = 0;

  // Active transient tracers, particles, dynamic blast lights & shockwave rings
  private readonly tracers: Tracer[] = [];
  private readonly particles: ImpactParticle[] = [];
  private readonly blastLights: ExplosionFlashLight[] = [];
  private readonly shockwaves: ShockwaveRing[] = [];
  private readonly particleGeo = new THREE.BoxGeometry(0.025, 0.025, 0.025);
  private readonly smokeGeo = new THREE.SphereGeometry(0.032, 6, 6);
  private readonly blastSphereGeo = new THREE.IcosahedronGeometry(0.5, 2);
  private readonly shockRingGeo = new THREE.RingGeometry(0.76, 1.0, 36);

  constructor(scene: THREE.Scene) {
    this.scorchMat = new THREE.MeshBasicMaterial({
      map: createScorchCraterTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.scene = scene;

    // Instanced brass casings
    const casingGeo = new THREE.CylinderGeometry(0.0055, 0.0058, 0.026, 8);
    casingGeo.rotateZ(Math.PI / 2);
    const casingMat = new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      roughness: 0.32,
      metalness: 0.85,
    });
    this.casingMesh = new THREE.InstancedMesh(casingGeo, casingMat, MAX_CASINGS);
    this.casingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.casingMesh.frustumCulled = false;

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_CASINGS; i++) {
      this.casingMesh.setMatrixAt(i, zeroMatrix);
      this.casings.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        age: 0,
        maxAge: 6,
        bounces: 0,
      });
    }
    this.casingMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.casingMesh);

    // Bullet-hole decal pool resources
    this.decalGeo = new THREE.PlaneGeometry(0.1, 0.1);
    this.decalMat = new THREE.MeshBasicMaterial({
      map: createBulletHoleTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
  }

  spawnCasing(origin: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, forward: THREE.Vector3, weaponId: WeaponId): void {
    const c = this.casings[this.casingCursor]!;
    this.casingCursor = (this.casingCursor + 1) % MAX_CASINGS;

    c.active = true;
    c.age = 0;
    c.maxAge = 5.5;
    c.bounces = 0;
    c.pos.copy(origin);

    const isHeavy = weaponId === 'ak47' || weaponId === 'awm' || weaponId === 'remington870';
    const sideSpeed = (isHeavy ? 2.4 : 1.8) + Math.random() * 0.9;
    const upSpeed = 1.15 + Math.random() * 0.6;
    const backSpeed = -0.35 + (Math.random() - 0.5) * 0.4;

    c.vel
      .copy(right)
      .multiplyScalar(sideSpeed)
      .addScaledVector(up, upSpeed)
      .addScaledVector(forward, backSpeed);
    c.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    c.rotVel.set(
      (Math.random() - 0.5) * 26,
      (Math.random() - 0.5) * 26,
      (Math.random() - 0.5) * 26,
    );
  }

  spawnTracer(start: THREE.Vector3, end: THREE.Vector3, isRemote = false): void {
    const delta = new THREE.Vector3().subVectors(end, start);
    const len = delta.length();
    if (len < 0.6) return;

    const beamLen = isRemote ? Math.min(len * 0.94, 42) : Math.min(len * 0.82, 24);
    const rTip = isRemote ? 0.011 : 0.0045;
    const rTail = isRemote ? 0.016 : 0.007;
    const geo = new THREE.CylinderGeometry(rTip, rTail, beamLen, 6, 1, true);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: isRemote ? 0xffd26a : 0xffe49e,
      transparent: true,
      opacity: isRemote ? 0.98 : 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(geo, mat);
    const mid = start.clone().lerp(end, isRemote ? 0.5 : 0.55);
    mesh.position.copy(mid);
    mesh.lookAt(end);
    this.scene.add(mesh);

    this.tracers.push({ mesh, mat, age: 0, duration: isRemote ? 0.11 : 0.068 });
  }

  /**
   * Renders a crisp 3rd-person muzzle flash starburst at another player's gun barrel
   * so players immediately see who is firing even across Mid/Sites.
   */
  spawnRemoteMuzzleFlash(muzzlePos: THREE.Vector3, targetPos: THREE.Vector3): void {
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffcf5c,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const coreGeo = new THREE.SphereGeometry(0.11, 8, 6);
    const core = new THREE.Mesh(coreGeo, mat);
    const spikeGeo = new THREE.ConeGeometry(0.085, 0.42, 6);
    spikeGeo.rotateX(Math.PI / 2);
    const spike = new THREE.Mesh(spikeGeo, mat);
    spike.position.z = 0.16;

    group.add(core, spike);
    group.position.copy(muzzlePos);
    group.lookAt(targetPos);
    this.scene.add(group);

    // Track via tracers array by attaching a tiny wrapper mesh or updating directly:
    // Reuse a dedicated single-mesh starburst by merging into core mesh? Even cleaner:
    // add both meshes to tracers with identical short 65 ms lifetime!
    group.remove(core, spike);
    this.scene.remove(group);

    core.position.copy(muzzlePos);
    this.scene.add(core);
    this.tracers.push({ mesh: core, mat, age: 0, duration: 0.065 });

    const spikeMat = mat.clone();
    const dir = new THREE.Vector3().subVectors(targetPos, muzzlePos).normalize();
    spike.position.copy(muzzlePos).addScaledVector(dir, 0.14);
    spike.lookAt(targetPos);
    spike.material = spikeMat;
    this.scene.add(spike);
    this.tracers.push({ mesh: spike, mat: spikeMat, age: 0, duration: 0.065 });
  }

  spawnBulletDecal(point: THREE.Vector3, normal: THREE.Vector3): void {
    let mesh: THREE.Mesh;
    if (this.decals.length < MAX_DECALS) {
      mesh = new THREE.Mesh(this.decalGeo, this.decalMat);
      this.scene.add(mesh);
      this.decals.push(mesh);
    } else {
      mesh = this.decals[this.decalCursor]!;
      this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;
    }

    mesh.position.copy(point).addScaledVector(normal, 0.005);
    const target = mesh.position.clone().add(normal);
    mesh.lookAt(target);
    mesh.rotateZ(Math.random() * Math.PI * 2);
  }

  clearDecals(): void {
    for (const d of this.decals) {
      this.scene.remove(d);
    }
    this.decals.length = 0;
    this.decalCursor = 0;
  }

  spawnImpact(point: THREE.Vector3, normal: THREE.Vector3, surface: SurfaceType, isDummy = false): void {
    const count = surface === 'metal' || isDummy ? 7 : 5;
    const color = isDummy
      ? 0xff5a5f
      : surface === 'metal'
        ? 0xffd166
        : surface === 'wood'
          ? 0xc8955e
          : surface === 'grass'
            ? 0x6ba368
            : 0xcbd2db;

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(point).addScaledVector(normal, 0.02);
      const scale = surface === 'metal' ? 0.65 : 1.1;
      mesh.scale.setScalar(scale * (0.6 + Math.random() * 0.7));

      const vel = new THREE.Vector3(
        normal.x * (1.8 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.6,
        normal.y * (1.8 + Math.random() * 2.4) + Math.random() * 2.2,
        normal.z * (1.8 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.6,
      );
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        vel,
        gravity: surface === 'metal' ? 11 : 8,
        age: 0,
        duration: surface === 'metal' ? 0.22 : 0.34,
      });
    }
  }

  spawnBarrelSmoke(muzzlePos: THREE.Vector3): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xd8e0ea,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.smokeGeo, mat);
    mesh.position.copy(muzzlePos);
    this.scene.add(mesh);
    this.particles.push({
      mesh,
      mat,
      vel: new THREE.Vector3((Math.random() - 0.5) * 0.18, 0.45 + Math.random() * 0.2, (Math.random() - 0.5) * 0.18),
      gravity: -0.35,
      age: 0,
      duration: 0.65,
    });
  }

  /**
   * Massive M67 Frag Grenade explosion:
   * - Dynamic orange-amber blast PointLight illuminating nearby walls/floors
   * - Rapidly expanding ground shockwave ring (0.4m -> 8.2m)
   * - Blinding white-yellow core + multi-layer fiery orange/red blast plume
   * - Thick billowing dark charcoal smoke column rising 5–7 m high
   * - 36 high-velocity glowing shrapnel sparks & flying debris chunks
   * - Ground charred scorch crater decal
   */
  spawnExplosion(pos: THREE.Vector3): void {
    // 1. Dynamic blast flash PointLight
    const blastLight = new THREE.PointLight(0xff8c2a, 28, 22, 1.5);
    blastLight.position.set(pos.x, pos.y + 0.9, pos.z);
    this.scene.add(blastLight);
    this.blastLights.push({
      light: blastLight,
      age: 0,
      duration: 0.36,
      maxIntensity: 28,
    });

    // 2. Permanent charred scorch crater decal near the ground
    const crater = new THREE.Mesh(this.scorchGeo, this.scorchMat);
    crater.position.set(pos.x, Math.max(0.02, pos.y + 0.02), pos.z);
    crater.rotation.x = -Math.PI / 2;
    crater.rotation.z = Math.random() * Math.PI * 2;
    if (this.decals.length < MAX_DECALS) {
      this.scene.add(crater);
      this.decals.push(crater);
    } else {
      const old = this.decals[this.decalCursor]!;
      this.scene.remove(old);
      this.scene.add(crater);
      this.decals[this.decalCursor] = crater;
      this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;
    }

    // 3. Rapidly expanding ground shockwave ring
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd79a,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(this.shockRingGeo, ringMat);
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.set(pos.x, Math.max(0.08, pos.y + 0.12), pos.z);
    ringMesh.scale.setScalar(0.4);
    this.scene.add(ringMesh);
    this.shockwaves.push({
      mesh: ringMesh,
      mat: ringMat,
      age: 0,
      duration: 0.34,
      maxRadius: 8.2,
    });

    // 4. Blinding white-hot center fireball core (expands to ~3.4 m diameter)
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfff6cf,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(this.blastSphereGeo, coreMat);
    coreMesh.position.set(pos.x, pos.y + 0.65, pos.z);
    coreMesh.scale.setScalar(1.3);
    this.scene.add(coreMesh);
    this.particles.push({
      mesh: coreMesh,
      mat: coreMat,
      vel: new THREE.Vector3(0, 2.2, 0),
      gravity: -2.0,
      age: 0,
      duration: 0.24,
      baseOpacity: 1.0,
      growRate: 9.5,
    });

    // 5. Billowing orange-crimson flame puffs (radius 1.4-2.8 m)
    const fireColors = [0xffae2b, 0xff6b1a, 0xe83b18, 0xffcc4d];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + Math.random() * 0.45;
      const rOff = 0.25 + Math.random() * 0.7;
      const mat = new THREE.MeshBasicMaterial({
        color: fireColors[i % fireColors.length]!,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.blastSphereGeo, mat);
      mesh.position.set(pos.x + Math.cos(a) * rOff, pos.y + 0.45 + Math.random() * 0.55, pos.z + Math.sin(a) * rOff);
      mesh.scale.setScalar(1.0 + Math.random() * 0.75);
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        vel: new THREE.Vector3(
          Math.cos(a) * (2.6 + Math.random() * 3.0),
          2.8 + Math.random() * 3.6,
          Math.sin(a) * (2.6 + Math.random() * 3.0),
        ),
        gravity: -1.4,
        age: 0,
        duration: 0.42 + Math.random() * 0.22,
        baseOpacity: 0.95,
        growRate: 4.2,
      });
    }

    // 6. Thick billowing dark charcoal blast smoke plume (rises 5-7 m high, hangs ~1.8 s)
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + Math.random() * 0.4;
      const rOff = 0.35 + Math.random() * 1.1;
      const shade = i % 3 === 0 ? 0x1c1e24 : i % 3 === 1 ? 0x2c3038 : 0x3f444f;
      const mat = new THREE.MeshBasicMaterial({
        color: shade,
        transparent: true,
        opacity: 0.84,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.blastSphereGeo, mat);
      mesh.position.set(pos.x + Math.cos(a) * rOff, pos.y + 0.55 + Math.random() * 0.9, pos.z + Math.sin(a) * rOff);
      mesh.scale.setScalar(1.15 + Math.random() * 0.95);
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        vel: new THREE.Vector3(
          Math.cos(a) * (1.8 + Math.random() * 2.2),
          2.6 + Math.random() * 3.4,
          Math.sin(a) * (1.8 + Math.random() * 2.2),
        ),
        gravity: -0.75,
        age: 0,
        duration: 1.45 + Math.random() * 0.65,
        baseOpacity: 0.84,
        growRate: 1.85,
      });
    }

    // 7. High-velocity scorching shrapnel sparks & flying charred debris chunks
    for (let i = 0; i < 36; i++) {
      const isSpark = i < 22;
      const mat = new THREE.MeshBasicMaterial({
        color: isSpark ? (i % 2 === 0 ? 0xffe066 : 0xff7b29) : 0x262930,
        transparent: true,
        opacity: 1.0,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.set(pos.x, pos.y + 0.35, pos.z);
      mesh.scale.setScalar(isSpark ? 1.8 + Math.random() * 1.6 : 2.6 + Math.random() * 2.4);
      this.scene.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const spd = 6.0 + Math.random() * 13.5;
      this.particles.push({
        mesh,
        mat,
        vel: new THREE.Vector3(Math.cos(a) * spd, 4.2 + Math.random() * 8.5, Math.sin(a) * spd),
        gravity: 16.5,
        age: 0,
        duration: 0.55 + Math.random() * 0.45,
        baseOpacity: 1.0,
      });
    }
  }

  /**
   * Bright M84 Flashbang detonation pop burst + dynamic white flash light.
   */
  spawnFlashPop(pos: THREE.Vector3): void {
    const flashLight = new THREE.PointLight(0xffffff, 26, 20, 1.4);
    flashLight.position.set(pos.x, pos.y + 0.6, pos.z);
    this.scene.add(flashLight);
    this.blastLights.push({
      light: flashLight,
      age: 0,
      duration: 0.2,
      maxIntensity: 26,
    });

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.blastSphereGeo, mat);
    mesh.position.copy(pos).add(new THREE.Vector3(0, 0.3, 0));
    mesh.scale.setScalar(1.4);
    this.scene.add(mesh);
    this.particles.push({
      mesh,
      mat,
      vel: new THREE.Vector3(0, 0.3, 0),
      gravity: 0,
      age: 0,
      duration: 0.22,
      baseOpacity: 1.0,
      growRate: 8.0,
    });
  }

  update(dt: number): void {
    const safeDt = Math.min(dt, 0.05);

    // 1. Shell casings physics
    let casingsDirty = false;
    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = this.casings[i]!;
      if (!c.active) continue;
      casingsDirty = true;
      c.age += safeDt;
      if (c.age >= c.maxAge) {
        c.active = false;
        this.dummyObj.scale.set(0, 0, 0);
        this.dummyObj.updateMatrix();
        this.casingMesh.setMatrixAt(i, this.dummyObj.matrix);
        continue;
      }

      if (c.bounces < 4) {
        c.vel.y -= 13.0 * safeDt;
        c.pos.addScaledVector(c.vel, safeDt);
        c.rot.x += c.rotVel.x * safeDt;
        c.rot.y += c.rotVel.y * safeDt;
        c.rot.z += c.rotVel.z * safeDt;

        // Floor bounce at y = 0.008
        if (c.pos.y <= 0.008) {
          c.pos.y = 0.008;
          c.vel.y = Math.abs(c.vel.y) * 0.42;
          c.vel.x *= 0.6;
          c.vel.z *= 0.6;
          c.rotVel.multiplyScalar(0.55);
          c.bounces++;
          if (c.vel.y < 0.2) {
            c.bounces = 4;
            c.vel.set(0, 0, 0);
            c.rot.x = 0;
          }
        }
      }

      const fadeScale = c.age > c.maxAge - 0.6 ? Math.max(0, (c.maxAge - c.age) / 0.6) : 1;
      this.dummyObj.position.copy(c.pos);
      this.dummyObj.rotation.copy(c.rot);
      this.dummyObj.scale.setScalar(fadeScale);
      this.dummyObj.updateMatrix();
      this.casingMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    if (casingsDirty) {
      this.casingMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. Tracers (60 ms crisp fade)
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i]!;
      tr.age += safeDt;
      if (tr.age >= tr.duration) {
        this.scene.remove(tr.mesh);
        tr.mesh.geometry.dispose();
        tr.mat.dispose();
        this.tracers.splice(i, 1);
      } else {
        tr.mat.opacity = 0.92 * (1 - tr.age / tr.duration);
      }
    }

    // 3. Dynamic explosion blast lights
    for (let i = this.blastLights.length - 1; i >= 0; i--) {
      const bl = this.blastLights[i]!;
      bl.age += safeDt;
      if (bl.age >= bl.duration) {
        this.scene.remove(bl.light);
        this.blastLights.splice(i, 1);
      } else {
        const life = 1 - bl.age / bl.duration;
        bl.light.intensity = bl.maxIntensity * life * life;
      }
    }

    // 4. Expanding ground shockwave rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i]!;
      sw.age += safeDt;
      if (sw.age >= sw.duration) {
        this.scene.remove(sw.mesh);
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
      } else {
        const prog = sw.age / sw.duration;
        const eased = 1 - (1 - prog) * (1 - prog);
        sw.mesh.scale.setScalar(0.4 + eased * sw.maxRadius);
        sw.mat.opacity = 0.88 * (1 - prog);
      }
    }

    // 5. Impact particles, barrel smoke, fireballs & blast smoke plumes
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.age += safeDt;
      if (p.age >= p.duration) {
        this.scene.remove(p.mesh);
        p.mat.dispose();
        this.particles.splice(i, 1);
      } else {
        p.vel.y -= p.gravity * safeDt;
        p.mesh.position.addScaledVector(p.vel, safeDt);
        const life = 1 - p.age / p.duration;
        const baseOp = p.baseOpacity ?? (p.gravity < 0 ? 0.28 : 0.95);
        p.mat.opacity = baseOp * life;
        if (p.growRate) {
          p.mesh.scale.addScalar(safeDt * p.growRate);
        } else if (p.gravity < 0) {
          p.mesh.scale.addScalar(safeDt * 1.4);
        }
      }
    }
  }
}
