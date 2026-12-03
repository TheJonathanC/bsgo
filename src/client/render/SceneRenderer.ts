import * as THREE from 'three';
import {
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

function createSurfaceTexture(surface: SurfaceType): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (surface === 'concrete') {
    ctx.fillStyle = '#d4d8df';
    ctx.fillRect(0, 0, size, size);

    // Subtle concrete grain
    for (let i = 0; i < 1800; i++) {
      const x = (i * 73) % size;
      const y = ((i * 197) ^ (i * 13)) % size;
      const v = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(20,25,35,0.06)';
      ctx.fillStyle = v;
      ctx.fillRect(x, y, 2, 2);
    }

    // 1 m tile border & half-meter subdivision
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

    // Brushed horizontal streaks
    for (let y = 0; y < size; y += 2) {
      ctx.fillStyle = y % 4 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(15,25,35,0.06)';
      ctx.fillRect(0, y, size, 1);
    }

    // Diamond-plate ticks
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

      // Subtle grain lines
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
    // grass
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

  // Clean dark translucent badge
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
  ctx.font = '700 32px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(marker.title, 256, marker.subtitle ? 50 : 64);

  if (marker.subtitle) {
    ctx.fillStyle = '#9bb2cc';
    ctx.font = '500 20px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(marker.subtitle, 256, 86);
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
  sprite.scale.set(3.2, 0.8, 1);
  return sprite;
}

/**
 * Scales BoxGeometry face UVs to real-world meters so textures never stretch.
 */
function applyBoxWorldUvs(geo: THREE.BoxGeometry, sx: number, sy: number, sz: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  // Three.js BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z (4 vertices per face)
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
 * Places a visual reference Bean (1.80 m tall, 0.35 m radius) in the test map
 * so player height, head level, and cover proportions are immediately readable.
 */
function createReferenceBean(): THREE.Group {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.45,
    metalness: 0.08,
  });
  // Total height = length + 2*radius = 1.10 + 0.70 = 1.80 m
  const bodyGeo = new THREE.CapsuleGeometry(0.35, 1.1, 10, 20);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 0.9;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Subtle visor at eye height (1.62 m)
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.2,
    metalness: 0.6,
  });
  const visorGeo = new THREE.BoxGeometry(0.42, 0.14, 0.18);
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 1.56, 0.28);
  group.add(visor);

  return group;
}

export class SceneRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly textures = new Map<SurfaceType, THREE.CanvasTexture>();
  private readonly worldGroup = new THREE.Group();
  private horizontalFovDeg = 103;
  private renderScale = 1.0;

  constructor(container: HTMLElement, world: World, settings: ClientSettings) {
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
    this.scene.fog = new THREE.FogExp2(0xc4d5e8, 0.0045);

    this.camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 320);
    this.camera.rotation.order = 'YXZ';

    // Sky dome
    this.scene.add(createSkyDome());

    // Hemisphere bounce + crisp directional sun
    const hemi = new THREE.HemisphereLight(0xe4f0ff, 0x707b8a, 1.05);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 1.55);
    this.sunLight.position.set(32, 52, 36);
    this.sunLight.castShadow = settings.shadows !== 'off';
    this.sunLight.shadow.camera.left = -42;
    this.sunLight.shadow.camera.right = 42;
    this.sunLight.shadow.camera.top = 42;
    this.sunLight.shadow.camera.bottom = -42;
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 140;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    // Build procedural surface textures
    const surfaces: SurfaceType[] = ['concrete', 'metal', 'wood', 'gravel', 'grass'];
    for (const s of surfaces) {
      this.textures.set(s, createSurfaceTexture(s));
    }

    this.scene.add(this.worldGroup);
    this.buildWorldMeshes(world);

    // Reference bean standing near the counter-strafe lane (facing spawn)
    const refBean = createReferenceBean();
    refBean.position.set(0, 0, -9.5);
    this.worldGroup.add(refBean);

    this.applySettings(settings);
    this.handleResize();
    window.addEventListener('resize', this.handleResize);
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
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
    const hRad = degToRad(this.horizontalFovDeg);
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

    const getMaterial = (c: Collider): THREE.MeshStandardMaterial => {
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
      return mat;
    };

    for (const c of world.colliders) {
      const mat = getMaterial(c);

      if (c.kind === 'aabb') {
        const sx = c.maxX - c.minX;
        const sy = c.maxY - c.minY;
        const sz = c.maxZ - c.minZ;
        const geo = new THREE.BoxGeometry(sx, sy, sz);
        applyBoxWorldUvs(geo, sx, sy, sz);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(
          (c.minX + c.maxX) * 0.5,
          (c.minY + c.maxY) * 0.5,
          (c.minZ + c.maxZ) * 0.5,
        );
        mesh.castShadow = c.tag !== 'floor';
        mesh.receiveShadow = true;
        this.worldGroup.add(mesh);
      } else if (c.kind === 'obb') {
        const sx = c.halfExtents.x * 2;
        const sy = c.halfExtents.y * 2;
        const sz = c.halfExtents.z * 2;
        const geo = new THREE.BoxGeometry(sx, sy, sz);
        applyBoxWorldUvs(geo, sx, sy, sz);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(c.center.x, c.center.y, c.center.z);

        const basis = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(c.axisX.x, c.axisX.y, c.axisX.z),
          new THREE.Vector3(c.axisY.x, c.axisY.y, c.axisY.z),
          new THREE.Vector3(c.axisZ.x, c.axisZ.y, c.axisZ.z),
        );
        mesh.quaternion.setFromRotationMatrix(basis);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.worldGroup.add(mesh);
      } else {
        const h = c.yMax - c.yMin;
        const geo = new THREE.CylinderGeometry(c.radius, c.radius, h, 24);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(c.x, (c.yMin + c.yMax) * 0.5, c.z);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.worldGroup.add(mesh);
      }
    }

    // Floating zone labels
    for (const m of world.markers) {
      this.worldGroup.add(createMarkerSprite(m));
    }
  }

  render(pose: CameraPose): RenderStats {
    this.camera.position.set(pose.x, pose.y, pose.z);
    this.camera.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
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
