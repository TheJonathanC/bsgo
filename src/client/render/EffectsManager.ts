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

/**
 * Pooled weapon VFX:
 * - Instanced brass shell casings (max 64) with bounce physics
 * - Bullet-hole decals (max 256, FIFO ring buffer)
 * - Every-3rd-bullet rifle tracers (60 ms fade)
 * - Surface-matched impact sparks/dust/splinters & barrel smoke wisps
 */
export class EffectsManager {
  private readonly scene: THREE.Scene;

  // Instanced brass shell casings
  private readonly casingMesh: THREE.InstancedMesh;
  private readonly casings: Casing[] = [];
  private casingCursor = 0;
  private readonly dummyObj = new THREE.Object3D();

  // Pooled bullet-hole decals (up to 256, oldest recycled first)
  private readonly decalGeo: THREE.PlaneGeometry;
  private readonly decalMat: THREE.MeshBasicMaterial;
  private readonly decals: THREE.Mesh[] = [];
  private decalCursor = 0;

  // Active transient tracers & particles
  private readonly tracers: Tracer[] = [];
  private readonly particles: ImpactParticle[] = [];
  private readonly particleGeo = new THREE.BoxGeometry(0.025, 0.025, 0.025);
  private readonly smokeGeo = new THREE.SphereGeometry(0.032, 6, 6);

  constructor(scene: THREE.Scene) {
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
   * Dramatic M67 Frag Grenade explosion: fiery core flash, scorching debris chunks, and rising dark blast smoke.
   */
  spawnExplosion(pos: THREE.Vector3): void {
    // Fiery expanding blast flash
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffa43b,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const flashMesh = new THREE.Mesh(this.smokeGeo, flashMat);
    flashMesh.position.copy(pos).add(new THREE.Vector3(0, 0.25, 0));
    flashMesh.scale.setScalar(18);
    this.scene.add(flashMesh);
    this.particles.push({
      mesh: flashMesh,
      mat: flashMat,
      vel: new THREE.Vector3(0, 1.4, 0),
      gravity: -4.0,
      age: 0,
      duration: 0.28,
    });

    // Dark billowing blast smoke puffs
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.random() * 0.4;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0x2a2d33 : 0x454952,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.smokeGeo, mat);
      mesh.position.copy(pos).add(new THREE.Vector3(Math.cos(a) * 0.4, 0.35, Math.sin(a) * 0.4));
      mesh.scale.setScalar(12 + Math.random() * 8);
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        vel: new THREE.Vector3(Math.cos(a) * (1.8 + Math.random() * 1.4), 2.2 + Math.random() * 2.0, Math.sin(a) * (1.8 + Math.random() * 1.4)),
        gravity: -0.8,
        age: 0,
        duration: 1.05 + Math.random() * 0.35,
      });
    }

    // Hot shrapnel sparks & flying debris
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i < 10 ? 0xffd166 : 0x3f434a,
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(pos).add(new THREE.Vector3(0, 0.2, 0));
      mesh.scale.setScalar(1.6 + Math.random() * 1.4);
      this.scene.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const spd = 4.5 + Math.random() * 9.0;
      this.particles.push({
        mesh,
        mat,
        vel: new THREE.Vector3(Math.cos(a) * spd, 3.5 + Math.random() * 6.5, Math.sin(a) * spd),
        gravity: 16.0,
        age: 0,
        duration: 0.48 + Math.random() * 0.32,
      });
    }
  }

  /**
   * Bright M84 Flashbang detonation pop burst.
   */
  spawnFlashPop(pos: THREE.Vector3): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.smokeGeo, mat);
    mesh.position.copy(pos).add(new THREE.Vector3(0, 0.2, 0));
    mesh.scale.setScalar(22);
    this.scene.add(mesh);
    this.particles.push({
      mesh,
      mat,
      vel: new THREE.Vector3(0, 0.2, 0),
      gravity: -2.0,
      age: 0,
      duration: 0.22,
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

    // 3. Impact particles & barrel smoke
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
        p.mat.opacity = p.gravity < 0 ? 0.28 * life : 0.95 * life;
        if (p.gravity < 0) {
          p.mesh.scale.addScalar(safeDt * 1.4);
        }
      }
    }
  }
}
