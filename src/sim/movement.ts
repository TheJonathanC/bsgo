import {
  depenetrateCapsule,
  hasCapsuleClearance,
  sweepCapsule,
  sweepGround,
  traceLeanClearance,
} from './collision';
import { InputButton, PlayerInput, TICK_DT, dequantizePitch, dequantizeYaw } from './input';
import { angleDelta, clamp, degToRad, len2, lerp } from './math';
import { MovementTunables } from './tunables';
import { SurfaceType, World } from './world';

export interface PlayerState {
  tick: number;
  x: number;
  y: number; // capsule feet Y
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;

  grounded: boolean;
  groundNormalX: number;
  groundNormalY: number;
  groundNormalZ: number;
  groundSurface: SurfaceType;

  crouchFraction: number;      // 0 = standing, 1 = crouched
  leanAmount: number;          // desired/interpolated lean [-1..1]
  leanEffective: number;       // wall-clamped lean [-1..1]

  airTime: number;             // continuous seconds airborne
  landingPenaltyTimer: number; // brief penalty window after hard landing

  stepOffsetVisual: number;    // smoothed vertical step offset for camera
  stepDistance: number;        // distance accumulator for footsteps

  // Per-tick event flags (consumed by client audio/VFX)
  jumpedThisTick: boolean;
  landedThisTick: boolean;
  landImpactSpeed: number;
  footstepThisTick: boolean;
}

export interface CameraPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export function createInitialPlayerState(world: World): PlayerState {
  return {
    tick: 0,
    x: world.spawn.x,
    y: world.spawn.y,
    z: world.spawn.z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: world.spawn.yaw,
    pitch: 0,

    grounded: true,
    groundNormalX: 0,
    groundNormalY: 1,
    groundNormalZ: 0,
    groundSurface: 'concrete',

    crouchFraction: 0,
    leanAmount: 0,
    leanEffective: 0,

    airTime: 0,
    landingPenaltyTimer: 0,

    stepOffsetVisual: 0,
    stepDistance: 0,

    jumpedThisTick: false,
    landedThisTick: false,
    landImpactSpeed: 0,
    footstepThisTick: false,
  };
}

export function clonePlayerState(s: PlayerState): PlayerState {
  return { ...s };
}

export function interpolatePlayerState(prev: PlayerState, curr: PlayerState, alpha: number): PlayerState {
  const t = clamp(alpha, 0, 1);
  return {
    ...curr,
    x: lerp(prev.x, curr.x, t),
    y: lerp(prev.y, curr.y, t),
    z: lerp(prev.z, curr.z, t),
    vx: lerp(prev.vx, curr.vx, t),
    vy: lerp(prev.vy, curr.vy, t),
    vz: lerp(prev.vz, curr.vz, t),
    yaw: prev.yaw + angleDelta(prev.yaw, curr.yaw) * t,
    pitch: lerp(prev.pitch, curr.pitch, t),
    crouchFraction: lerp(prev.crouchFraction, curr.crouchFraction, t),
    leanAmount: lerp(prev.leanAmount, curr.leanAmount, t),
    leanEffective: lerp(prev.leanEffective, curr.leanEffective, t),
    stepOffsetVisual: lerp(prev.stepOffsetVisual, curr.stepOffsetVisual, t),
  };
}

export function getPlayerHeight(crouchFraction: number, tunables: MovementTunables): number {
  return lerp(tunables.standingHeight, tunables.crouchedHeight, crouchFraction);
}

export function getPlayerEyeHeight(crouchFraction: number, tunables: MovementTunables): number {
  return lerp(tunables.standingEyeHeight, tunables.crouchedEyeHeight, crouchFraction);
}

/**
 * Computes world-space first-person camera pose from player state (optionally overriding
 * yaw/pitch with live unquantized mouse angles for minimal input-to-photon latency).
 */
export function getCameraPose(
  state: PlayerState,
  tunables: MovementTunables,
  overrideYaw?: number,
  overridePitch?: number,
): CameraPose {
  const yaw = overrideYaw ?? state.yaw;
  const pitch = overridePitch ?? state.pitch;

  const eyeHeight = getPlayerEyeHeight(state.crouchFraction, tunables);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  const leanOffset = state.leanEffective * tunables.leanDistance;
  // Leaning right (+1) rolls clockwise (negative Z rotation in Three.js YXZ)
  const roll = -state.leanEffective * degToRad(tunables.leanRollDeg);

  return {
    x: state.x + rightX * leanOffset,
    y: state.y + eyeHeight + state.stepOffsetVisual,
    z: state.z + rightZ * leanOffset,
    yaw,
    pitch,
    roll,
  };
}

interface SlideOutcome {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  hitWall: boolean;
  hitWalkable: boolean;
  walkableNx: number;
  walkableNy: number;
  walkableNz: number;
  walkableSurface: SurfaceType;
}

const MAX_CLIP_PLANES = 4;

/**
 * Standard Quake/Source slide move with up to 4 collision planes & crease sliding.
 */
function runSlideMove(
  startX: number,
  startY: number,
  startZ: number,
  startVx: number,
  startVy: number,
  startVz: number,
  duration: number,
  height: number,
  radius: number,
  skinWidth: number,
  minGroundNormalY: number,
  groundedStart: boolean,
  world: World,
): SlideOutcome {
  let x = startX;
  let y = startY;
  let z = startZ;
  let vx = startVx;
  let vy = startVy;
  let vz = startVz;

  let timeLeft = duration;
  let hitWall = false;
  let hitWalkable = false;
  let walkableNx = 0;
  let walkableNy = 1;
  let walkableNz = 0;
  let walkableSurface: SurfaceType = 'concrete';

  const planeNx = new Float64Array(MAX_CLIP_PLANES);
  const planeNy = new Float64Array(MAX_CLIP_PLANES);
  const planeNz = new Float64Array(MAX_CLIP_PLANES);
  let numPlanes = 0;

  for (let bump = 0; bump < MAX_CLIP_PLANES; bump++) {
    const dx = vx * timeLeft;
    const dy = vy * timeLeft;
    const dz = vz * timeLeft;

    if (dx * dx + dy * dy + dz * dz < 1e-12) {
      break;
    }

    const sweep = sweepCapsule(x, y, z, dx, dy, dz, height, radius, skinWidth, world);

    if (sweep.fraction > 0) {
      x += dx * sweep.fraction;
      y += dy * sweep.fraction;
      z += dz * sweep.fraction;
    }

    if (!sweep.hit) {
      break;
    }

    timeLeft *= 1 - sweep.fraction;

    let nx = sweep.nx;
    let ny = sweep.ny;
    let nz = sweep.nz;

    if (ny >= minGroundNormalY) {
      hitWalkable = true;
      walkableNx = nx;
      walkableNy = ny;
      walkableNz = nz;
      walkableSurface = sweep.surface;
    } else {
      hitWall = true;
      // When grounded and sliding into a steep (>46°) unwalkable slope,
      // treat the blocking clip plane horizontally so steep walls don't launch you upward.
      if (groundedStart && ny > 0.01) {
        const hLen = len2(nx, nz);
        if (hLen > 1e-5) {
          nx /= hLen;
          ny = 0;
          nz /= hLen;
        }
      }
    }

    // Deduplicate near-identical planes
    let duplicate = false;
    for (let i = 0; i < numPlanes; i++) {
      const d = nx * planeNx[i]! + ny * planeNy[i]! + nz * planeNz[i]!;
      if (d > 0.995) {
        // Nudge velocity out of duplicate plane slightly
        const into = vx * nx + vy * ny + vz * nz;
        if (into < 0) {
          vx -= nx * into;
          vy -= ny * into;
          vz -= nz * into;
        }
        duplicate = true;
        break;
      }
    }

    if (!duplicate && numPlanes < MAX_CLIP_PLANES) {
      planeNx[numPlanes] = nx;
      planeNy[numPlanes] = ny;
      planeNz[numPlanes] = nz;
      numPlanes++;
    }

    // Resolve velocity against all accumulated contact planes (Quake PM_SlideMove)
    let resolved = false;
    for (let i = 0; i < numPlanes; i++) {
      const pnx = planeNx[i]!;
      const pny = planeNy[i]!;
      const pnz = planeNz[i]!;
      const into = vx * pnx + vy * pny + vz * pnz;
      if (into >= 0) continue;

      let cvx = vx - pnx * into;
      let cvy = vy - pny * into;
      let cvz = vz - pnz * into;

      // Check if clipped velocity still penetrates any other plane
      let j = 0;
      for (; j < numPlanes; j++) {
        if (j === i) continue;
        const jnx = planeNx[j]!;
        const jny = planeNy[j]!;
        const jnz = planeNz[j]!;
        if (cvx * jnx + cvy * jny + cvz * jnz < -1e-5) {
          // Slide along the crease between plane i and plane j
          const cx = pny * jnz - pnz * jny;
          const cy = pnz * jnx - pnx * jnz;
          const cz = pnx * jny - pny * jnx;
          const cLenSq = cx * cx + cy * cy + cz * cz;

          if (cLenSq > 1e-8) {
            const invC = 1 / Math.sqrt(cLenSq);
            const ux = cx * invC;
            const uy = cy * invC;
            const uz = cz * invC;
            const proj = vx * ux + vy * uy + vz * uz;
            cvx = ux * proj;
            cvy = uy * proj;
            cvz = uz * proj;
          } else {
            cvx = 0;
            cvy = 0;
            cvz = 0;
          }

          // Check against any 3rd plane -> concave corner stop
          for (let k = 0; k < numPlanes; k++) {
            if (k === i || k === j) continue;
            if (cvx * planeNx[k]! + cvy * planeNy[k]! + cvz * planeNz[k]! < -1e-5) {
              cvx = 0;
              cvy = 0;
              cvz = 0;
              break;
            }
          }
          break;
        }
      }

      vx = cvx;
      vy = cvy;
      vz = cvz;
      resolved = true;
      break;
    }

    if (!resolved) {
      // Push velocity out of current plane directly
      const into = vx * nx + vy * ny + vz * nz;
      if (into < 0) {
        vx -= nx * into;
        vy -= ny * into;
        vz -= nz * into;
      }
    }

    // Prevent reversing direction against original velocity (prevents corner oscillation)
    if (vx * startVx + vy * startVy + vz * startVz <= 0) {
      vx = 0;
      vy = 0;
      vz = 0;
      break;
    }
  }

  return {
    x,
    y,
    z,
    vx,
    vy,
    vz,
    hitWall,
    hitWalkable,
    walkableNx,
    walkableNy,
    walkableNz,
    walkableSurface,
  };
}

/**
 * Advances the player state by exactly one deterministic 64 Hz tick.
 * Zero randomness, zero wall-clock time, pure function of (prev, input, world, tunables).
 */
export function stepPlayer(
  prev: PlayerState,
  input: PlayerInput,
  world: World,
  tunables: MovementTunables,
  moveSpeedScale = 1,
): PlayerState {
  const minGroundNormalY = Math.cos(degToRad(tunables.maxWalkableSlopeDeg));
  const yaw = dequantizeYaw(input.yawQ);
  const pitch = dequantizePitch(input.pitchQ);

  let x = prev.x;
  let y = prev.y;
  let z = prev.z;
  let vx = prev.vx;
  let vy = prev.vy;
  let vz = prev.vz;
  let grounded = prev.grounded;
  let groundNormalX = prev.groundNormalX;
  let groundNormalY = prev.groundNormalY;
  let groundNormalZ = prev.groundNormalZ;
  let groundSurface = prev.groundSurface;
  let crouchFraction = prev.crouchFraction;
  let leanAmount = prev.leanAmount;
  let leanEffective = prev.leanEffective;
  let airTime = prev.airTime;
  let landingPenaltyTimer = Math.max(0, prev.landingPenaltyTimer - TICK_DT);
  let stepOffsetVisual = prev.stepOffsetVisual;
  let stepDistance = prev.stepDistance;

  let jumpedThisTick = false;
  let landedThisTick = false;
  let landImpactSpeed = 0;
  let footstepThisTick = false;

  // Exponential decay for smooth visual stair/step camera motion (~80 ms)
  stepOffsetVisual *= Math.exp(-TICK_DT * 24);
  if (Math.abs(stepOffsetVisual) < 0.0005) stepOffsetVisual = 0;

  // 1. Crouch transition (110 ms; top-down on ground, bottom-up in air; blocked under low ceilings)
  const wantCrouch = (input.buttons & InputButton.CROUCH) !== 0;
  const crouchStep = TICK_DT / Math.max(tunables.crouchDuration, TICK_DT);
  const currHeight = getPlayerHeight(crouchFraction, tunables);

  if (wantCrouch && crouchFraction < 1) {
    const nextFrac = Math.min(1, crouchFraction + crouchStep);
    const nextHeight = getPlayerHeight(nextFrac, tunables);
    if (!grounded) {
      // Shrink from the bottom in the air so crouch-jumping onto boxes works
      const lift = currHeight - nextHeight;
      y += lift;
      // Preserve eye height smoothly in world space
      stepOffsetVisual -= lift;
    }
    crouchFraction = nextFrac;
  } else if (!wantCrouch && crouchFraction > 0) {
    const nextFrac = Math.max(0, crouchFraction - crouchStep);
    const nextHeight = getPlayerHeight(nextFrac, tunables);
    if (!grounded) {
      // Extend downward in the air if space below; otherwise extend upward if clear
      const drop = nextHeight - currHeight;
      if (hasCapsuleClearance(x, y - drop, z, nextHeight, tunables.capsuleRadius, world)) {
        y -= drop;
        stepOffsetVisual += drop;
        crouchFraction = nextFrac;
      } else if (hasCapsuleClearance(x, y, z, nextHeight, tunables.capsuleRadius, world)) {
        crouchFraction = nextFrac;
      }
    } else {
      // On ground: check ceiling clearance before uncrouching
      if (hasCapsuleClearance(x, y, z, nextHeight, tunables.capsuleRadius, world)) {
        crouchFraction = nextFrac;
      }
    }
  }

  const height = getPlayerHeight(crouchFraction, tunables);
  const radius = tunables.capsuleRadius;
  const skinWidth = tunables.skinWidth;

  // 2. Lean / peek transition (Q/E, 120 ms)
  const leanInput =
    ((input.buttons & InputButton.LEAN_RIGHT) !== 0 ? 1 : 0) -
    ((input.buttons & InputButton.LEAN_LEFT) !== 0 ? 1 : 0);
  const leanStep = TICK_DT / Math.max(tunables.leanDuration, TICK_DT);
  if (leanAmount < leanInput) {
    leanAmount = Math.min(leanInput, leanAmount + leanStep);
  } else if (leanAmount > leanInput) {
    leanAmount = Math.max(leanInput, leanAmount - leanStep);
  }

  // 3. Wish direction & target max speed
  const fwdX = -Math.sin(yaw);
  const fwdZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  let wishX = fwdX * input.moveForward + rightX * input.moveRight;
  let wishZ = fwdZ * input.moveForward + rightZ * input.moveRight;
  const wishLen = len2(wishX, wishZ);
  const hasWish = wishLen > 1e-5;
  if (hasWish) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }

  let maxSpeed = tunables.runSpeed;
  const isCrouching = crouchFraction > 0.25;
  const isWalking = (input.buttons & InputButton.WALK) !== 0;
  const isLeaning = Math.abs(leanAmount) > 0.05;

  if (isCrouching) {
    maxSpeed = Math.min(maxSpeed, tunables.crouchSpeed);
  } else if (isWalking || isLeaning) {
    maxSpeed = Math.min(maxSpeed, tunables.walkSpeed);
  }

  maxSpeed *= clamp(moveSpeedScale, 0.3, 1.25);

  if (landingPenaltyTimer > 0) {
    maxSpeed = Math.min(maxSpeed, tunables.runSpeed * tunables.landingSpeedRetention);
  }

  // 4. Jump trigger (only when grounded)
  const wasGrounded = grounded;
  if (grounded && (input.buttons & InputButton.JUMP) !== 0) {
    vy = tunables.jumpVelocity;
    grounded = false;
    jumpedThisTick = true;
    airTime = 0;
  }

  // 5. Acceleration & friction (Quake/Source model tuned toward Valorant)
  if (grounded) {
    // Ground friction
    const speed = len2(vx, vz);
    if (speed > 1e-5) {
      const control = speed < tunables.stopSpeed ? tunables.stopSpeed : speed;
      const drop = control * tunables.friction * TICK_DT;
      const newSpeed = Math.max(0, speed - drop);
      const scale = newSpeed / speed;
      vx *= scale;
      vz *= scale;
    } else {
      vx = 0;
      vz = 0;
    }

    // Ground acceleration (supports snappy ~80 ms counter-strafing)
    if (hasWish) {
      const currentSpeed = vx * wishX + vz * wishZ;
      const addSpeed = maxSpeed - currentSpeed;
      if (addSpeed > 0) {
        let accelSpeed = tunables.groundAccel * maxSpeed * TICK_DT;
        if (accelSpeed > addSpeed) accelSpeed = addSpeed;
        vx += accelSpeed * wishX;
        vz += accelSpeed * wishZ;
      }

      const hSpeed = len2(vx, vz);
      if (hSpeed > maxSpeed) {
        const s = maxSpeed / hSpeed;
        vx *= s;
        vz *= s;
      }
    }

    // Align move velocity along walkable ramp plane without compounding cos(slope) shrinkage
    vy = 0;
  } else {
    // Airborne: Velocity Verlet half-gravity before move
    vy -= 0.5 * tunables.gravity * TICK_DT;
    airTime += TICK_DT;

    // Air acceleration with strict speed cap (slight air control & strafe curving, no bhop speed gain)
    if (hasWish) {
      const prevHSpeed = len2(vx, vz);
      const wishCap = Math.min(maxSpeed, tunables.airMaxSpeed);
      const currentSpeed = vx * wishX + vz * wishZ;
      const addSpeed = wishCap - currentSpeed;
      if (addSpeed > 0) {
        let accelSpeed = tunables.airAccel * maxSpeed * TICK_DT;
        if (accelSpeed > addSpeed) accelSpeed = addSpeed;
        vx += accelSpeed * wishX;
        vz += accelSpeed * wishZ;
      }

      const newHSpeed = len2(vx, vz);
      const cap = Math.min(Math.max(prevHSpeed, tunables.airMaxSpeed), tunables.runSpeed);
      if (newHSpeed > cap && newHSpeed > 1e-5) {
        const s = cap / newHSpeed;
        vx *= s;
        vz *= s;
      }
    }
  }

  // Compute 3D slide velocity (aligned along walkable ramp plane when grounded on a slope)
  let moveVx = vx;
  let moveVy = vy;
  let moveVz = vz;
  const onWalkableSlope = grounded && groundNormalY < 0.9995 && groundNormalY >= minGroundNormalY;
  if (onWalkableSlope) {
    const hSpeed = len2(vx, vz);
    if (hSpeed > 1e-5) {
      const slopeVy = -(vx * groundNormalX + vz * groundNormalZ) / groundNormalY;
      const totalSpeed = Math.sqrt(vx * vx + slopeVy * slopeVy + vz * vz);
      if (totalSpeed > 1e-5) {
        const normScale = hSpeed / totalSpeed;
        moveVx = vx * normScale;
        moveVy = slopeVy * normScale;
        moveVz = vz * normScale;
      }
    }
  }

  // 6. Collision movement: slide move + step-up (when grounded)
  const startX = x;
  const startY = y;
  const startZ = z;

  const reg = runSlideMove(
    x,
    y,
    z,
    moveVx,
    moveVy,
    moveVz,
    TICK_DT,
    height,
    radius,
    skinWidth,
    minGroundNormalY,
    grounded,
    world,
  );

  let chosen = reg;
  let didStepUp = false;

  if (grounded && reg.hitWall && tunables.stepHeight > 0.01) {
    // Try stepping up onto stairs / curbs <= stepHeight
    const upSweep = sweepCapsule(
      startX,
      startY,
      startZ,
      0,
      tunables.stepHeight,
      0,
      height,
      radius,
      skinWidth,
      world,
    );
    const upDist = upSweep.fraction * tunables.stepHeight;

    if (upDist > 0.02) {
      const stepped = runSlideMove(
        startX,
        startY + upDist,
        startZ,
        vx,
        0,
        vz,
        TICK_DT,
        height,
        radius,
        skinWidth,
        minGroundNormalY,
        true,
        world,
      );

      // Trace back down to land on top of the step (walkable-only so adjacent wall grazes never block step landing)
      const downMax = upDist + 0.05;
      const downSweep = sweepGround(
        stepped.x,
        stepped.y,
        stepped.z,
        downMax,
        height,
        radius,
        skinWidth,
        minGroundNormalY,
        world,
      );

      if (downSweep.hit && downSweep.supportNy >= minGroundNormalY) {
        const landedY = stepped.y - downSweep.fraction * downMax;
        const regHorizSq = (reg.x - startX) ** 2 + (reg.z - startZ) ** 2;
        const stepHorizSq = (stepped.x - startX) ** 2 + (stepped.z - startZ) ** 2;
        const withinTopLimit =
          !Number.isFinite(downSweep.surfaceTopY) ||
          downSweep.surfaceTopY <= startY + tunables.stepHeight + 0.005;

        if (
          withinTopLimit &&
          stepHorizSq > regHorizSq + 1e-5 &&
          stepped.y <= startY + upDist + 0.005 &&
          landedY - startY <= tunables.stepHeight + 0.005
        ) {
          chosen = {
            ...stepped,
            y: landedY,
            vy: 0,
            hitWalkable: true,
            walkableNx: downSweep.supportNy > 0.999 ? 0 : downSweep.nx,
            walkableNy: downSweep.supportNy > 0.999 ? 1 : downSweep.ny,
            walkableNz: downSweep.supportNy > 0.999 ? 0 : downSweep.nz,
            walkableSurface: downSweep.surface,
          };
          didStepUp = true;
        }
      }
    }
  }

  x = chosen.x;
  y = chosen.y;
  z = chosen.z;
  if (onWalkableSlope && !didStepUp) {
    // Restore 3D ramp surface speed back to horizontal (vx, vz) so slopes don't compound cos(angle) loss
    const postSpeed3D = Math.sqrt(chosen.vx * chosen.vx + chosen.vy * chosen.vy + chosen.vz * chosen.vz);
    const postHoriz = len2(chosen.vx, chosen.vz);
    if (postHoriz > 1e-5) {
      const s = postSpeed3D / postHoriz;
      vx = chosen.vx * s;
      vz = chosen.vz * s;
    } else {
      vx = 0;
      vz = 0;
    }
    vy = 0;
  } else {
    vx = chosen.vx;
    vy = chosen.vy;
    vz = chosen.vz;
  }

  // Complete Velocity Verlet second half-gravity when airborne
  if (!grounded) {
    vy -= 0.5 * tunables.gravity * TICK_DT;
  }

  // 7. Depenetrate any tiny residual overlap so corners/wedges can never trap the bean
  const posObj = { x, y, z };
  depenetrateCapsule(posObj, height, radius, skinWidth, world);
  x = posObj.x;
  y = posObj.y;
  z = posObj.z;

  // 8. Ground state update & downward ground-snap for stairs/slopes
  const preLandVy = vy;

  if (jumpedThisTick) {
    grounded = false;
  } else if (wasGrounded) {
    // Snap down onto stairs/ramps up to stepHeight + 0.04 m (walkable-only so wall grazes never drop friction)
    const snapDist = tunables.stepHeight + 0.04;
    const downSweep = sweepGround(
      x,
      y,
      z,
      snapDist,
      height,
      radius,
      skinWidth,
      minGroundNormalY,
      world,
    );
    if (downSweep.hit && downSweep.supportNy >= minGroundNormalY) {
      y = y - downSweep.fraction * snapDist;
      grounded = true;
      vy = 0;
      if (downSweep.supportNy > 0.999) {
        groundNormalX = 0;
        groundNormalY = 1;
        groundNormalZ = 0;
      } else {
        groundNormalX = downSweep.nx;
        groundNormalY = downSweep.ny;
        groundNormalZ = downSweep.nz;
      }
      groundSurface = downSweep.surface;
    } else {
      grounded = false;
      airTime = 0;
    }
  } else {
    // Was airborne: check if we touched walkable ground while descending (or at apex)
    if (vy <= 0.1) {
      const probeDist = 0.04;
      const downSweep = sweepGround(
        x,
        y,
        z,
        probeDist,
        height,
        radius,
        skinWidth,
        minGroundNormalY,
        world,
      );
      if (downSweep.hit && downSweep.supportNy >= minGroundNormalY) {
        y -= downSweep.fraction * probeDist;
        grounded = true;
        landedThisTick = true;
        landImpactSpeed = Math.abs(preLandVy);
        vy = 0;
        if (downSweep.supportNy > 0.999) {
          groundNormalX = 0;
          groundNormalY = 1;
          groundNormalZ = 0;
        } else {
          groundNormalX = downSweep.nx;
          groundNormalY = downSweep.ny;
          groundNormalZ = downSweep.nz;
        }
        groundSurface = downSweep.surface;

        // Brief landing speed penalty after > 0.35 s airborne
        if (airTime >= tunables.landingPenaltyMinAirTime) {
          vx *= tunables.landingSpeedRetention;
          vz *= tunables.landingSpeedRetention;
          landingPenaltyTimer = 0.06;
        }
        airTime = 0;
      } else {
        grounded = false;
      }
    } else {
      grounded = false;
    }
  }

  // 9. Lean wall collision check (prevents leaning into or seeing through walls)
  if (Math.abs(leanAmount) > 1e-4) {
    const eyeH = getPlayerEyeHeight(crouchFraction, tunables);
    const sign = leanAmount > 0 ? 1 : -1;
    const targetDist = Math.abs(leanAmount) * tunables.leanDistance;
    const allowedFrac = traceLeanClearance(
      x,
      y + eyeH,
      z,
      rightX * sign,
      rightZ * sign,
      targetDist,
      0.18,
      world,
    );
    const clampedTarget = leanAmount * allowedFrac;
    // Clamp inward instantly when hitting a wall; ease smoothly outward when clearing cover
    if (Math.abs(clampedTarget) < Math.abs(leanEffective)) {
      leanEffective = clampedTarget;
    } else {
      const diff = clampedTarget - leanEffective;
      if (Math.abs(diff) <= leanStep) {
        leanEffective = clampedTarget;
      } else {
        leanEffective += Math.sign(diff) * leanStep;
      }
    }
  } else {
    leanEffective = 0;
  }

  // 10. Footsteps (audible only when running; silent when walking or crouching)
  if (grounded) {
    const movedHoriz = len2(x - startX, z - startZ);
    const hSpeed = len2(vx, vz);
    const silentSpeedCap = tunables.walkSpeed + 0.35;
    if (hSpeed > silentSpeedCap && !isCrouching && !isWalking) {
      stepDistance += movedHoriz;
      const strideMeters = 2.15;
      if (stepDistance >= strideMeters) {
        stepDistance -= strideMeters;
        footstepThisTick = true;
      }
    } else {
      // Keep cadence primed so first running step feels responsive without spam
      stepDistance = Math.min(stepDistance, 1.4);
    }
  }

  return {
    tick: input.tick,
    x,
    y,
    z,
    vx,
    vy,
    vz,
    yaw,
    pitch,
    grounded,
    groundNormalX,
    groundNormalY,
    groundNormalZ,
    groundSurface,
    crouchFraction,
    leanAmount,
    leanEffective,
    airTime,
    landingPenaltyTimer,
    stepOffsetVisual,
    stepDistance,
    jumpedThisTick,
    landedThisTick,
    landImpactSpeed,
    footstepThisTick,
  };
}

/**
 * Applies a deterministic short forward melee lunge impulse along horizontal (dirX, dirZ).
 * Bounded so players get a snappy close-range gap-closer without launching across geometry.
 */
export function applyMeleeLunge(
  state: PlayerState,
  dirX: number,
  dirZ: number,
  lungeSpeed: number,
): PlayerState {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-5 || lungeSpeed <= 0) return state;
  const nx = dirX / len;
  const nz = dirZ / len;
  const curProj = state.vx * nx + state.vz * nz;
  const targetSpeed = Math.min(10.8, Math.max(curProj, lungeSpeed));
  const add = Math.max(0, targetSpeed - curProj);
  return {
    ...state,
    vx: state.vx + nx * add,
    vz: state.vz + nz * add,
  };
}

/**
 * Applies deterministic melee hit knockback + subtle vertical pop to a struck player.
 */
export function applyMeleeKnockback(
  state: PlayerState,
  dirX: number,
  dirZ: number,
  speed: number,
  liftVy = 1.8,
): PlayerState {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-5 || speed <= 0) return state;
  const nx = dirX / len;
  const nz = dirZ / len;
  return {
    ...state,
    vx: state.vx * 0.35 + nx * speed,
    vy: state.grounded ? Math.max(state.vy, liftVy) : Math.max(state.vy, liftVy * 0.5),
    vz: state.vz * 0.35 + nz * speed,
    grounded: false,
  };
}

