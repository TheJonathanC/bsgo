import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BeanDummy,
  CameraPose,
  Collider,
  MapMarker,
  SurfaceType,
  World,
  degToRad,
  radToDeg,
} from '../../sim';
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

function createSkyDome(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(260, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x3b6ea5) },
      horizonColor: { value: new THREE.Color(0xcbdcf0) },
      bottomColor: { value: new THREE.Color(0x6e7b8b) },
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
      uniform vec3 sunDir;
      varying vec3 vWorldDir;
      void main() {
        vec3 d = normalize(vWorldDir);
        float h = d.y;
        vec3 col = h >= 0.0
          ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(horizonColor, bottomColor, clamp(-h * 3.0, 0.0, 1.0));
        float sunAmt = max(dot(d, sunDir), 0.0);
        col += vec3(1.0, 0.94, 0.82) * pow(sunAmt, 160.0) * 1.1;
        col += vec3(1.0, 0.92, 0.80) * pow(sunAmt, 14.0) * 0.14;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

function createMarkerSprite(marker: MapMarker): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = 'rgba(13, 18, 28, 0.78)';
  ctx.beginPath();
  ctx.roundRect(12, 16, 488, 96, 14);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f3f7ff';
  ctx.font = '700 28px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(marker.title, 256, marker.subtitle ? 48 : 64, 456);

  if (marker.subtitle) {
    ctx.fillStyle = '#9bb2cc';
    ctx.font = '500 18px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(marker.subtitle, 256, 86, 456);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(marker.x, marker.y, marker.z);
  sprite.scale.set(3.4, 0.85, 1);
  return sprite;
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

function drawDummyHpBadge(ctx: CanvasRenderingContext2D, label: string, hp: number, maxHp: number): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(13, 18, 28, 0.8)';
  ctx.beginPath();
  ctx.roundRect(12, 8, w - 24, h - 16, 10);
  ctx.fill();

  ctx.fillStyle = '#e2ecf8';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${label}  ·  ${hp} HP`, w / 2, 32);

  // Health bar track
  const barX = 28;
  const barY = 52;
  const barW = w - 56;
  const barH = 14;
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, barH, 6);
  ctx.fill();

  const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
  ctx.fillStyle = ratio > 0.5 ? '#34d399' : ratio > 0.25 ? '#fbbf24' : '#f87171';
  if (ratio > 0) {
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW * ratio, barH, 6);
    ctx.fill();
  }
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

export class SceneRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly textures = new Map<SurfaceType, THREE.CanvasTexture>();
  private readonly worldGroup = new THREE.Group();
  private readonly dummyVisuals = new Map<number, DummyVisual>();
  private horizontalFovDeg = 103;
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
    this.scene.fog = new THREE.FogExp2(0xc4d5e8, 0.0028);

    this.camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 360);
    this.camera.rotation.order = 'YXZ';

    this.scene.add(createSkyDome());

    const hemi = new THREE.HemisphereLight(0xe4f0ff, 0x707b8a, 1.05);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 1.55);
    this.sunLight.position.set(52, 82, 56);
    this.sunLight.castShadow = settings.shadows !== 'off';
    this.sunLight.shadow.camera.left = -78;
    this.sunLight.shadow.camera.right = 78;
    this.sunLight.shadow.camera.top = 78;
    this.sunLight.shadow.camera.bottom = -78;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 220;
    this.sunLight.shadow.bias = -0.0006;
    this.scene.add(this.sunLight);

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

    this.buildWorldMeshes(world);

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
      const { key, mat } = getMaterial(c);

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
          const mesh = new THREE.Mesh(geo, [mat, mat, mat, mat, targetMat, mat]);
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
        pushToBucket(buckets, key, geo);
      } else {
        const h = c.yMax - c.yMin;
        const geo = new THREE.CylinderGeometry(c.radius, c.radius, h, 20);
        geo.translate(c.x, (c.yMin + c.yMax) * 0.5, c.z);
        pushToBucket(buckets, key, geo);
      }
    }

    // Merge all static structures per material (keeps draw calls ~15-25 even on huge maps!)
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

    for (const m of world.markers) {
      this.worldGroup.add(createMarkerSprite(m));
    }
  }

  syncDummies(dummies: readonly BeanDummy[]): void {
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
