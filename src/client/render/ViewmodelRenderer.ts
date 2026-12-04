import * as THREE from 'three';
import {
  ALL_WEAPON_IDS,
  TimeOfDayId,
  WEAPONS,
  WeaponId,
  WeaponState,
  clamp,
  isSniperScopeActive,
  lerp,
} from '../../sim';
import {
  WeaponRig,
  buildAllWeaponRigs,
  createMuzzleFlashTexture,
  createViewmodelMaterials,
} from './WeaponModels';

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
 * Renders all 10 realistic procedural weapons with time-of-day matched PBR lighting
 * and signature mechanical animations (bolt cycle, pump rack, HK slap, slide lock, grenade cooking/throw).
 */
export class ViewmodelRenderer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly rigs: Record<WeaponId, WeaponRig>;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly flashlightSpill: THREE.PointLight;
  private readonly flashLight: THREE.PointLight;
  private flashFramesRemaining = 0;
  private currentTimeOfDay: TimeOfDayId = 'noon';
  private flashlightEnabled = false;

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

    // High-contrast studio PMREM environment scaled dynamically by time of day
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
    this.scene.environmentIntensity = 0.88;
    pmrem.dispose();

    this.hemiLight = new THREE.HemisphereLight(0xdcebff, 0x353c48, 0.92);
    this.keyLight = new THREE.DirectionalLight(0xfff6e8, 1.6);
    this.keyLight.position.set(1.6, 2.6, 1.4);
    this.fillLight = new THREE.DirectionalLight(0xeef6ff, 1.05);
    this.fillLight.position.set(-2.4, 1.8, 2.0);
    this.rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    this.rimLight.position.set(-2.2, 1.3, -1.6);

    // Subtle warm spill light along front rail/muzzle when tactical flashlight is toggled on
    this.flashlightSpill = new THREE.PointLight(0xfff1d6, 0, 1.45, 1.6);
    this.flashlightSpill.position.set(0.24, -0.1, -0.78);

    this.flashLight = new THREE.PointLight(0xffb454, 0, 2.6);
    this.flashLight.position.set(0.12, -0.06, -0.8);
    this.scene.add(
      this.hemiLight,
      this.keyLight,
      this.fillLight,
      this.rimLight,
      this.flashlightSpill,
      this.flashLight,
    );

    const mats = createViewmodelMaterials();
    const flashTex = createMuzzleFlashTexture();
    this.rigs = buildAllWeaponRigs(mats, flashTex);

    for (const id of ALL_WEAPON_IDS) {
      this.scene.add(this.rigs[id].root);
      this.rigs[id].root.visible = id === 'ak47';
    }
  }

  setTimeOfDay(tod: TimeOfDayId): void {
    this.currentTimeOfDay = tod;
    if (tod === 'night') {
      this.scene.environmentIntensity = 0.16;
      this.hemiLight.color.setHex(0x283e66);
      this.hemiLight.groundColor.setHex(0x0b1018);
      this.hemiLight.intensity = 0.34;
      this.keyLight.color.setHex(0x88b2f2);
      this.keyLight.intensity = 0.38;
      this.fillLight.color.setHex(0x1f304d);
      this.fillLight.intensity = 0.22;
      this.rimLight.color.setHex(0x6da1f5);
      this.rimLight.intensity = 0.44;
    } else if (tod === 'golden') {
      this.scene.environmentIntensity = 0.68;
      this.hemiLight.color.setHex(0xffd7ad);
      this.hemiLight.groundColor.setHex(0x3a3242);
      this.hemiLight.intensity = 0.78;
      this.keyLight.color.setHex(0xffb56b);
      this.keyLight.intensity = 1.5;
      this.fillLight.color.setHex(0x8ba2c7);
      this.fillLight.intensity = 0.65;
      this.rimLight.color.setHex(0xffc98b);
      this.rimLight.intensity = 0.85;
    } else if (tod === 'overcast') {
      this.scene.environmentIntensity = 0.7;
      this.hemiLight.color.setHex(0xc6d4e0);
      this.hemiLight.groundColor.setHex(0x4a525c);
      this.hemiLight.intensity = 1.0;
      this.keyLight.color.setHex(0xdbe5f0);
      this.keyLight.intensity = 0.9;
      this.fillLight.color.setHex(0xc5d2de);
      this.fillLight.intensity = 0.75;
      this.rimLight.color.setHex(0x9fb5cc);
      this.rimLight.intensity = 0.5;
    } else {
      // noon
      this.scene.environmentIntensity = 0.88;
      this.hemiLight.color.setHex(0xdcebff);
      this.hemiLight.groundColor.setHex(0x353c48);
      this.hemiLight.intensity = 0.92;
      this.keyLight.color.setHex(0xfff6e8);
      this.keyLight.intensity = 1.6;
      this.fillLight.color.setHex(0xeef6ff);
      this.fillLight.intensity = 1.05;
      this.rimLight.color.setHex(0x93c5fd);
      this.rimLight.intensity = 0.85;
    }
    this.syncFlashlightSpill();
  }

  setFlashlightEnabled(on: boolean): void {
    this.flashlightEnabled = on;
    this.syncFlashlightSpill();
  }

  private syncFlashlightSpill(): void {
    if (!this.flashlightEnabled) {
      this.flashlightSpill.intensity = 0;
    } else {
      this.flashlightSpill.intensity = this.currentTimeOfDay === 'night' ? 0.95 : 0.25;
    }
  }

  resize(aspect: number): void {
    this.camera.aspect = Math.max(aspect, 0.1);
    this.camera.updateProjectionMatrix();
  }

  triggerFire(weaponId: WeaponId): void {
    const spec = WEAPONS[weaponId];
    if (spec.isMeleeOnly || spec.isGrenade) return;

    if (weaponId === 'awm') {
      this.kickZVel += 1.35;
      this.kickPitchVel += 1.95;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.55;
    } else if (weaponId === 'remington870') {
      this.kickZVel += 1.25;
      this.kickPitchVel += 1.75;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.65;
    } else if (weaponId === 'deagle') {
      this.kickZVel += 0.92;
      this.kickPitchVel += 2.15;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.52;
    } else if (weaponId === 'mp5') {
      this.kickZVel += 0.42;
      this.kickPitchVel += 0.45;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.32;
    } else if (weaponId === 'glock17') {
      this.kickZVel += 0.46;
      this.kickPitchVel += 1.02;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.36;
    } else {
      // ak47
      this.kickZVel += 0.62;
      this.kickPitchVel += 0.68;
      this.kickRollVel += (Math.random() * 2 - 1) * 0.48;
    }

    if (spec.cycleAction === 'none') {
      this.blowbackDuration = Math.min(0.11, (1 / spec.fireRate) * 0.82);
      this.blowbackTimer = this.blowbackDuration;
    }

    const rig = this.rigs[weaponId];
    rig.flashGroup.visible = true;
    rig.flashGroup.rotation.z = Math.random() * Math.PI * 2;
    rig.flashGroup.scale.setScalar(0.85 + Math.random() * 0.35);
    this.flashFramesRemaining = 2;
    this.flashLight.intensity = weaponId === 'awm' || weaponId === 'remington870' ? 6.0 : weaponId === 'deagle' ? 5.2 : 4.2;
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
    const hideForScope = isSniperScopeActive(weapon);

    for (const id of ALL_WEAPON_IDS) {
      this.rigs[id].root.visible = id === weapon.active && !hideForScope;
    }
    const rig = this.rigs[weapon.active];
    const spec = WEAPONS[weapon.active];

    if (this.flashFramesRemaining > 0) {
      this.flashFramesRemaining--;
      if (this.flashFramesRemaining === 0) {
        for (const id of ALL_WEAPON_IDS) {
          this.rigs[id].flashGroup.visible = false;
        }
        this.flashLight.intensity = 0;
      }
    }

    // Critically damped fire kick spring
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

    // Figure-8 walk bob (damped near zero in ADS)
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
        rotX -= e * 1.4;
      }
    }

    // Inspect (V)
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

    // Grenade pin-pull, cooking wind-back + fuse tremor, and release throw animation
    if (spec.isGrenade) {
      rig.mag.position.copy(rig.magRestPos);
      rig.mag.visible = true;
      if (weapon.grenadeCooking) {
        const fuseFrac =
          weapon.grenadeFuseMaxSec > 0
            ? clamp(1 - weapon.grenadeFuseRemainingSec / weapon.grenadeFuseMaxSec, 0, 1)
            : 0;
        const pull = easeOutCubic(clamp(fuseFrac * 5.5, 0, 1));
        // Pull pin cleanly out of the fuse head
        rig.mag.position.x = rig.magRestPos.x - pull * 0.085;
        rig.mag.position.y = rig.magRestPos.y + pull * 0.03;
        if (pull > 0.85) rig.mag.visible = false;

        // Escalating subtle tremor as fuse runs down
        const danger = clamp((fuseFrac - 0.38) / 0.62, 0, 1);
        const tremor = danger * Math.sin(performance.now() * 0.075) * 0.0055;

        offX += pull * 0.045 + tremor;
        offZ += pull * 0.125;
        offY += weapon.grenadeCookUnderhand ? -pull * 0.085 : pull * 0.085;
        rotX += weapon.grenadeCookUnderhand ? -pull * 0.42 : pull * 0.48;
        rotZ -= pull * 0.16;
      } else if (weapon.grenadeThrowTimerSec > 0 && weapon.grenadeThrowDurationSec > 0) {
        rig.mag.visible = false;
        const p = 1 - weapon.grenadeThrowTimerSec / weapon.grenadeThrowDurationSec;
        const t = easeOutCubic(p);
        offZ += lerp(0.12, -0.4, t);
        offY += weapon.grenadeThrowUnderhand ? lerp(-0.08, 0.14, t) : lerp(0.08, -0.15, t);
        rotX += lerp(0.42, -0.82, t);
      }
    }

    // RMB Heavy Stab Charge Pose
    if (weapon.active === 'knife' && weapon.meleeChargeFrac > 0 && weapon.meleeTimerSec <= 0) {
      const c = easeOutCubic(weapon.meleeChargeFrac);
      const tremor =
        weapon.meleeChargeFrac >= 0.96 ? Math.sin(performance.now() * 0.055) * 0.0035 : 0;
      offX += c * 0.065 + tremor;
      offY -= c * 0.055;
      offZ += c * 0.125;
      rotX -= c * 0.52;
      rotY -= c * 0.22;
      rotZ -= c * 0.62;
    }

    // Melee animations: Quick Knife Slash (F), Knife Slash Combo (LMB), Charged Heavy Stab (RMB)
    if (weapon.meleeTimerSec > 0 && weapon.meleeDurationSec > 0 && weapon.meleeKind !== 'none') {
      const p = 1 - weapon.meleeTimerSec / weapon.meleeDurationSec;

      if (weapon.meleeKind === 'quick_slash') {
        if (p < 0.18) {
          const w = easeOutCubic(p / 0.18);
          offX += lerp(-0.34, 0.14, w);
          offY += lerp(-0.24, 0.07, w);
          offZ += lerp(0.14, 0.04, w);
          rotX += lerp(-0.7, 0.18, w);
          rotY += lerp(0.6, -0.55, w);
          rotZ += lerp(0.8, -0.58, w);
        } else if (p < 0.44) {
          const s = easeOutCubic((p - 0.18) / 0.26);
          offX += lerp(0.14, -0.34, s);
          offY += lerp(0.07, -0.11, s);
          offZ += lerp(0.04, -0.22, Math.sin(s * Math.PI));
          rotX += lerp(0.18, -0.52, s);
          rotY += lerp(-0.55, 1.38, s);
          rotZ += lerp(-0.58, 1.18, s);
        } else {
          const r = easeInOutQuad((p - 0.44) / 0.56);
          offX += lerp(-0.34, -0.28, r);
          offY += lerp(-0.11, -0.34, r);
          offZ += lerp(-0.04, 0.12, r);
          rotX += lerp(-0.52, -0.95, r);
          rotY += lerp(1.38, 0.65, r);
          rotZ += lerp(1.18, 0.55, r);
        }
      } else if (weapon.meleeKind === 'slash') {
        const dir = weapon.meleeComboFlip ? 1 : -1;
        if (p < 0.18) {
          const w = easeOutCubic(p / 0.18);
          offX += dir * (0.11 * w);
          offY += w * 0.06;
          offZ += w * 0.06;
          rotY -= dir * (0.48 * w);
          rotZ -= dir * (0.42 * w);
          rotX += w * 0.16;
        } else if (p < 0.46) {
          const s = easeOutCubic((p - 0.18) / 0.28);
          offX += dir * lerp(0.11, -0.34, s);
          offY += lerp(0.06, -0.11, s);
          offZ += lerp(0.06, -0.22, Math.sin(s * Math.PI));
          rotY += dir * lerp(-0.48, 1.35, s);
          rotZ += dir * lerp(-0.42, 1.12, s);
          rotX += lerp(0.16, -0.46, s);
        } else {
          const r = 1 - easeInOutQuad((p - 0.46) / 0.54);
          offX += dir * (-0.34 * r);
          offY -= r * 0.11;
          rotY += dir * (1.35 * r);
          rotZ += dir * (1.12 * r);
          rotX -= r * 0.46;
        }
      } else {
        const power = 1 + weapon.meleeSwingChargeFrac * 0.45;
        if (p < 0.17) {
          const w = easeOutCubic(p / 0.17);
          offX += w * 0.06 * power;
          offY -= w * 0.055 * power;
          offZ += w * 0.12 * power;
          rotX -= w * 0.48 * power;
          rotZ -= w * 0.56 * power;
        } else if (p < 0.40) {
          const s = easeOutCubic((p - 0.17) / 0.23);
          offX += lerp(0.06 * power, -0.16 * power, s);
          offY += lerp(-0.055 * power, 0.07, s);
          offZ += lerp(0.12 * power, -0.34 * power, s);
          rotX += lerp(-0.48 * power, 0.36 * power, s);
          rotY += lerp(0, 0.28, s);
          rotZ += lerp(-0.56 * power, 0.72 * power, s);
        } else {
          const r = 1 - easeInOutQuad((p - 0.40) / 0.60);
          offX -= r * 0.16 * power;
          offY += r * 0.07;
          offZ -= r * 0.34 * power;
          rotX += r * 0.36 * power;
          rotY += r * 0.28;
          rotZ += r * 0.72 * power;
        }
      }
    }

    // Reload animations (magazine swap OR Remington 870 shell-by-shell loading)
    if (!spec.isMeleeOnly && !spec.isGrenade) {
      rig.mag.position.copy(rig.magRestPos);
      rig.mag.rotation.set(0, 0, 0);
      rig.slideOrBolt.rotation.set(0, 0, 0);
    }

    let reloadRackOffset = 0;
    if (!spec.isMeleeOnly && !spec.isGrenade && weapon.reloadTimerSec > 0 && weapon.reloadDurationSec > 0) {
      const p = 1 - weapon.reloadTimerSec / weapon.reloadDurationSec;

      if (spec.reloadShellByShell) {
        // Remington 870: cant shotgun upside-sideways and push a fresh 12ga shell into bottom gate!
        const shove = Math.sin(p * Math.PI);
        offX -= 0.04;
        offY -= 0.035 - shove * 0.018;
        rotZ += 0.68;
        rotX += 0.28 + shove * 0.08;
      } else {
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
          // MP5 HK slap tilts sharply right as left hand slaps charging handle!
          rotZ += weapon.active === 'mp5' ? -t * 0.28 : -t * 0.14;
        }
      }
    }

    // Mechanical cycling: AWM bolt-action lift-pull-push OR Remington 870 pump rack!
    let cycleSlideOffset = 0;
    if (weapon.cycleTimerSec > 0 && weapon.cycleDurationSec > 0) {
      const p = 1 - weapon.cycleTimerSec / weapon.cycleDurationSec;
      if (spec.cycleAction === 'bolt') {
        // Subtle tactical cant while working the AWM bolt
        const env = Math.sin(p * Math.PI);
        rotZ += env * 0.22;
        rotX += env * 0.08;
        offY -= env * 0.022;
        if (p < 0.22) {
          // Lift bolt handle up
          rig.slideOrBolt.rotation.z = easeOutCubic(p / 0.22) * 0.85;
        } else if (p < 0.52) {
          // Pull bolt back
          rig.slideOrBolt.rotation.z = 0.85;
          cycleSlideOffset = easeInOutQuad((p - 0.22) / 0.3) * (rig.boltBackZ - rig.boltRestZ);
        } else if (p < 0.8) {
          // Push bolt forward
          rig.slideOrBolt.rotation.z = 0.85;
          cycleSlideOffset = (1 - easeInOutQuad((p - 0.52) / 0.28)) * (rig.boltBackZ - rig.boltRestZ);
        } else {
          // Lock bolt handle down
          rig.slideOrBolt.rotation.z = (1 - easeOutCubic((p - 0.8) / 0.2)) * 0.85;
        }
      } else if (spec.cycleAction === 'pump') {
        // Crisp 870 pump-action rack back & forward!
        const rack = Math.sin(clamp((p - 0.12) / 0.72, 0, 1) * Math.PI);
        cycleSlideOffset = rack * (rig.boltBackZ - rig.boltRestZ);
        rotX += rack * 0.11;
        offZ += rack * 0.02;
      }
    }

    // Semi/auto slide & bolt blowback + Glock/Deagle slide lock on empty
    if (!spec.isMeleeOnly && !spec.isGrenade) {
      let blowbackOffset = 0;
      if (this.blowbackTimer > 0) {
        this.blowbackTimer = Math.max(0, this.blowbackTimer - safeDt);
        const frac = this.blowbackTimer / Math.max(0.01, this.blowbackDuration);
        blowbackOffset = Math.sin(frac * Math.PI) * (rig.boltBackZ - rig.boltRestZ);
      }
      const emptyLock =
        (weapon.active === 'glock17' || weapon.active === 'deagle') &&
        weapon.slots[weapon.active].ammoInMag === 0 &&
        weapon.reloadTimerSec <= 0
          ? (rig.boltBackZ - rig.boltRestZ) * 0.88
          : 0;

      rig.slideOrBolt.position.z =
        rig.boltRestZ + Math.max(blowbackOffset, reloadRackOffset, cycleSlideOffset, emptyLock);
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
