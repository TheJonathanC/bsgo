# BSGO (`v0.7.0`)

A browser-first competitive 3D tactical FPS for 2–10 players featuring bean (capsule) operators, realistic multi-part procedural firearms & audio, deterministic seeded set-piece maps, 5 authoritative game modes, and zero-cost peer-to-peer WebRTC multiplayer on Vercel + Upstash Redis.

See [docs/BUILD_PLAN.md](./docs/BUILD_PLAN.md) for the original architecture, physics specification, and netcode design.

---

## Features

### Movement & Gunplay (`src/sim/`)
- **Deterministic 64 Hz Simulation**: Pure TypeScript (`src/sim/`) with zero DOM, Three.js, or network dependencies, `mulberry32` PRNG, and quantized binary inputs.
- **Tactical Source/Valorant-Style Movement**: Crisp counter-strafing (~80 ms stop), ground/air acceleration with no bunny-hop speed gain, landing penalty, 0.40 m stair step-up, 46° max walkable slope, crouch & crouch-jumping with ceiling clearance checks, and wall-checked `Q`/`E` lean peeking.
- **Realistic 10-Weapon Arsenal** (multi-part procedural 3D viewmodels & 3rd-person silhouettes, custom Web Audio procedural foley & acoustics):
  - **Primary (Slot 1)**:
    - **AK-47** — 7.62 mm assault rifle (585 RPM, deterministic spray pattern, 1-tap headshots)
    - **AWM** — Bolt-action sniper rifle with full-screen mil-dot telescopic scope overlay, 2-stage zoom (`2.6×` / `4.4×`), animated bolt cycle, and 1-shot chest/head lethality
    - **Remington 870** — 12-gauge pump shotgun with 8-pellet spread, pump rack animation, and shell-by-shell interruptible reload
    - **MP5** — 800 RPM SMG with tight moving accuracy and HK-slap empty reload
  - **Secondary (Slot 2)**:
    - **Glock 17** — Crisp 9 mm semi-auto sidearm
    - **Desert Eagle** — `.50 AE` heavy hand-cannon with 1-tap headshots and heavy recoil
  - **Melee (Slot 3 / `F` Quick Slash)**:
    - **Combat Knife** — `+18%` sprint speed, windup + active hit-frame window, wide swept cleave arc, lunge target assist, knockback & camera hitstun. Flat **50** dmg quick/LMB slash (2-hit kill), **65–90** dmg chargeable RMB stab (`0.55 s` hold, extended reach), and **150** dmg rear-cone backstab (1-shot kill).
  - **Tactical Grenades (Slot 4 / `G`)**:
    - **M67 Frag** — Deterministic bounce physics & wall-occluded radial splash damage
    - **M18 Smoke** — 13-second expanding volumetric smoke screen
    - **M84 Flashbang** — Wall-occluded & look-angle weighted whiteout blind with tinnitus ring

### Maps, Pickups & Atmosphere (`src/sim/mapgen/`, `src/client/render/`)
- **Seeded Set-Piece Map Generator**:
  - Deterministic reusable text/numeric seeds (`?seed=VORTEX-742` URL support)
  - Configurable grid sizes: **`3×3`** (108×108 m), **`4×4`** (144×144 m), **`5×5`** (180×180 m) built from `36×36 m` cells
  - 3 spawn layouts: **Diagonal Corners**, **Same-Side Flank**, and **Opposite Edge Centers**
  - 7 rotation-aware curated architectural set pieces (Spawn Courtyard, Central Plaza Overpass, Industrial Container Yard, 2-Storey City Block, Ruined Courtyard, Warehouse Mezzanine, Market Alley) with anti-duplicate placement and BFS reachability validation
- **Handcrafted Presets**: Classic 3-Lane **Tactical Arena** (`140×110 m`) and **Firing & Movement Range**
- **Health & Ammo Pickups**: Glowing 3D walk-over pads (**Health `+35 HP`**, 22 s respawn; **Ammo `+2 mags + grenade`**, 25 s respawn) with animated cooldown rings
- **Visuals & Lighting**: Tiled procedural surface textures, baked contact vertex AO, glowing KOTH zone beacons, orbiting 3D menu camera, and 4 **Time-of-Day** presets (`Noon`, `Golden Hour / Sunset`, `Overcast`, `Night`)

### 5 Authoritative Game Modes, Tactical Menu & Local Profile (`src/host/`, `src/client/`)
- **Game Modes** (all host-customizable in the Pre-Match Room Lobby):
  1. **Team Deathmatch (TDM)** — Red vs Blue squad warfare (default 30 kills / 10 min)
  2. **Free-For-All (FFA)** — Every operator for themselves with smart furthest-spawn placement (default 20 kills / 8 min)
  3. **King of the Hill (KOTH)** — Rotating capture zones every 45 s with contested pause (default 150 pts)
  4. **Gun Game** — 7-weapon ladder (`MP5 → Remington 870 → AK-47 → AWM → Desert Eagle → Glock 17 → Combat Knife`) to win; getting knifed demotes 1 tier
  5. **1v1 Arena Duels** — Best-of-9 mirrored weapon rounds with 3 s freeze countdown and instant round resets
- **Tactical Menu & Pre-Match Lobby**: Tabbed UI (**Play**, **Loadout**, **Profile**, **Settings**) over the live orbiting 3D map, room code & `?room=` invite link sharing, live team roster, host match/map controls, and Match End Summary with Rematch / Return to Lobby.
- **Local-First Operator Profile**: Career stats (K/D, headshot %, melee kills, backstabs, grenade kills, wins, pickups) saved in `localStorage` with JSON Export/Import backup, built behind an `AccountProvider` interface ready for future cloud OAuth (Supabase / Clerk).

---

## Default Controls

| Action | Default Key |
| --- | --- |
| Move | `W` `A` `S` `D` |
| Fire / ADS (Scope) | `LMB` / `RMB` |
| Sniper 2-Stage Zoom | `Scroll` / `Middle Click` (while scoped) |
| Jump / Crouch | `Space` / `Ctrl` |
| Lean Left / Right | `Q` / `E` |
| Primary / Secondary / Knife / Grenade | `1` / `2` / `3` / `4` (or `Scroll`) |
| Quick Knife Slash | `F` |
| Quick Grenade | `G` |
| Reload | `R` |
| Inspect Weapon | `V` |
| Scoreboard | `Tab` |
| Perf / Sim Debug Overlay | `F3` |
| Pause / Menu | `Esc` |

All keybinds, sensitivity (including Valorant/CS2 conversion), crosshair, FOV, shadows, and render scale are customizable in **Settings**.

---

## Architecture Overview

```text
api/                  Vercel serverless WebRTC room signaling + TURN credential endpoints
public/               Static assets (favicon.svg)
src/
  sim/                Pure 64 Hz deterministic physics, weapons, hitscan, projectiles, pickups & seeded mapgen
  host/               Authoritative HostServer + 5 game mode rules & match lifecycle
  net/                Binary snapshot/input codec (32 Hz snapshots / 64 Hz inputs), WebRTC peer & signaling client
  client/
    account/          Local-first AccountProvider & career stats persistence
    audio/            Procedural Web Audio synthesizer (gunshots, reload foley, melee, grenades, footsteps)
    input/            Raw pointer-lock mouse input & keybind manager
    net/              NetClient (Solo / Host / Client prediction, reconciliation & interpolation)
    render/           Three.js SceneRenderer, ViewmodelRenderer, realistic WeaponModels & EffectsManager
    ui/               MenuHub, Hud, SettingsModal & DebugOverlay
```

---

## Development

```bash
npm install
npm run dev        # Start Vite dev server
npm run typecheck  # TypeScript strict check (tsc --noEmit)
npm test           # Run Vitest unit suite (sim, mapgen, codec, signaling, host & game modes)
npm run build      # Type-check and build production bundle into dist/
```

---

## Deploying Multiplayer (Zero-Cost Stack)

BSGO runs game traffic peer-to-peer over WebRTC DataChannels, using Vercel serverless functions only for room signaling and ICE/TURN discovery:

1. Deploy the repository to **Vercel** (Vite static frontend + `api/` Edge/Serverless routes).
2. Configure environment variables in Vercel (optional in local dev — falls back to in-memory room store & public STUN):
   - **Upstash Redis** (room signaling TTL store): `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
   - **TURN Relay** (for strict NAT/symmetric firewalls — pick one):
     - Metered.ca free tier: `METERED_DOMAIN` + `METERED_API_KEY` (or `METERED_TURN_URL`)
     - Cloudflare Calls TURN: `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN`
     - Custom ICE JSON: `ICE_SERVERS_JSON`
   - Optional rate-limit salt: `BSGO_RATE_SALT`
