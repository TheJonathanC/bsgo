import { TICK_DT } from './input';
import { PickupKind, PickupSpawn } from './mapgen/types';
import { WEAPONS, WeaponState, refillGrenadeAmmo } from './weapons';

export const HEALTH_PICKUP_AMOUNT = 35;
export const HEALTH_PICKUP_RESPAWN_SEC = 22.0;
export const AMMO_PICKUP_MAGS = 2;
export const AMMO_PICKUP_RESPAWN_SEC = 25.0;
export const PICKUP_TRIGGER_RADIUS = 1.45;

export interface PickupRuntimeState {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  z: number;
  respawnTimerSec: number;
  maxRespawnSec: number;
}

export function createPickupRuntimeStates(spawns: readonly PickupSpawn[]): PickupRuntimeState[] {
  return spawns.map((s) => ({
    id: s.id,
    kind: s.kind,
    x: s.x,
    y: s.y,
    z: s.z,
    respawnTimerSec: 0,
    maxRespawnSec: s.kind === 'health' ? HEALTH_PICKUP_RESPAWN_SEC : AMMO_PICKUP_RESPAWN_SEC,
  }));
}

export function stepPickupTimers(pickups: PickupRuntimeState[], dt = TICK_DT): void {
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i]!;
    if (p.respawnTimerSec > 0) {
      p.respawnTimerSec = Math.max(0, p.respawnTimerSec - dt);
    }
  }
}

export function isPlayerWithinPickup(px: number, py: number, pz: number, pickup: PickupRuntimeState): boolean {
  if (pickup.respawnTimerSec > 0) return false;
  const dx = px - pickup.x;
  const dz = pz - pickup.z;
  const dy = Math.abs(py - pickup.y);
  return dy <= 1.35 && dx * dx + dz * dz <= PICKUP_TRIGGER_RADIUS * PICKUP_TRIGGER_RADIUS;
}

/**
 * Attempts to apply an ammo pickup (+2 mags to primary & secondary, +1 tactical grenade).
 * Returns true if the player actually received ammo or a grenade.
 */
export function applyAmmoPickupToWeapon(weapon: WeaponState): boolean {
  let gained = false;
  const ids = [weapon.loadout.primary, weapon.loadout.secondary] as const;
  for (const id of ids) {
    const spec = WEAPONS[id];
    const slot = weapon.slots[id];
    if (slot.reserveAmmo < spec.reserveMax) {
      slot.reserveAmmo = Math.min(spec.reserveMax, slot.reserveAmmo + spec.magSize * AMMO_PICKUP_MAGS);
      gained = true;
    }
  }
  const gSlot = weapon.slots[weapon.loadout.grenade];
  if (gSlot.ammoInMag < 1) {
    refillGrenadeAmmo(weapon);
    gained = true;
  }
  return gained;
}
