# Bean FPS — Build Plan

*Nov 28, 2026 · @Jon*

## Overview

A browser FPS for 2–10 players, with bean (capsule) characters, a large map built entirely from code, and two guns to start: a Glock-style pistol and an AK/Vandal-style rifle. It costs \$0 to build, host and play.

The design rests on one rule: **Vercel never runs the game loop.** Vercel serves the game files and brokers the handshake between players. The match itself runs in the host player's browser, and other players connect to it directly over WebRTC. That keeps every free-tier meter near zero no matter how long people play.

**Priorities, in order:**

1. **Feel:** movement and guns that hold up next to Valorant and CS. Every gameplay number is a live, tunable value.
2. **Clean:** high, stable frame rates, low input latency, crisp visuals, a readable HUD, nothing janky.
3. **Fair-enough multiplayer:** client prediction and lag compensation, with the host validating everything the other players send.
4. **Variety:** a big seeded map with distinct zones, so it never feels like a grey box.

Out of scope for v1: accounts, progression, anti-cheat beyond host-side checks, and mobile controls.

![Architecture diagram: Vercel only brokers the join; matches run browser to browser](./assets/architecture.png)

Once a match starts, game traffic moves only on the WebRTC link between the host and the other players (through Cloudflare TURN for the few who can't connect directly).

---

## Tech stack and hosting

The whole stack runs on four free services. Vercel is the only one players touch directly; the others sit behind it.

| Piece | Service | What it does | Free allowance | Our expected use |
| --- | --- | --- | --- | --- |
| Game files + API | [Vercel Hobby](https://vercel.com/docs/plans/hobby) | Serves the static game build and ~5 small API functions (create room, join, signaling, TURN credentials) | 1M function invocations/month, 100 GB bandwidth/month, non-commercial only | Build is ~1 MB, so ~100k game loads/month; ~30 invocations per player join |
| Room state + rate limits | [Upstash Redis](https://upstash.com/docs/redis/overall/billing) via the Vercel Marketplace | Room codes, signaling messages (short TTL), rate-limit counters | 500K commands/month, 256 MB | ~40 commands per join, so ~12k joins/month |
| NAT traversal (STUN) | Cloudflare STUN (`stun.cloudflare.com`) | Lets peers find their public address | [Free and unlimited](https://developers.cloudflare.com/realtime/turn/faq/) | Every connection |
| Relay fallback (TURN) | [Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/pricing/) | Relays traffic when two players can't connect directly (strict NATs, some school/work Wi-Fi) | 1,000 GB egress/month free | ~10–20% of players; ~30 MB per player-hour, so ~30k relayed player-hours/month |
| Bot protection | Cloudflare Turnstile | Invisible challenge before creating a room | Free | Room creation only |

**Client libraries:** Three.js (rendering), Vite + TypeScript (build), plain browser WebRTC (`RTCPeerConnection` + data channels), Web Audio API (sound). No game engine, no physics engine, no asset files.

**Why not Vercel WebSockets for the game itself?** They exist now (GA since October 2026), but a connection is capped at the function's max duration (5 minutes on Hobby), different players can land on different instances, and a 60 Hz loop would burn through Hobby's 4 hours of Active CPU in days. We may still use them for signaling, since that lasts seconds.

**Why not a dedicated server?** Free options either sleep (Render) or cost money (Fly.io). A Cloudflare Durable Object is the one free upgrade path if host advantage or cheating becomes a problem; the netcode is written so the host logic can move there unchanged.

**Deploy flow:** GitHub repo → Vercel project (auto-deploys on push, preview URL per branch) → Upstash Redis added from the Vercel Marketplace (env vars injected automatically) → Cloudflare TURN key and Turnstile keys added as Vercel env vars.

---

## Code architecture

Game logic lives in a shared `sim/` package that knows nothing about rendering, the DOM or the network. The client, the host and a future dedicated server all run the same code, which is what makes prediction and reconciliation work.

**Fixed tick:** the simulation advances in steps of exactly `1/64 s` (64 Hz; Valorant's server rate is 128, CS2 uses 64). Rendering runs at the display's refresh rate and interpolates between the last two sim states, so a 240 Hz monitor stays smooth.

**Deterministic by construction:**

- One seeded random generator (`mulberry32`) for anything random: spread, map generation, recoil jitter.
- No `Math.random()`, no wall-clock time, no frame-rate-dependent maths inside `sim/`.
- Inputs are quantized (view angles to `1/65536` of a turn, movement to `-1/0/1` per axis) so host and client compute identical results from the same input.

```text
src/
  sim/              shared, pure TypeScript
    movement.ts     player controller, collision response
    weapons.ts      fire logic, spread, recoil pattern, ammo, reload state
    hitscan.ts      ray vs map + ray vs hitboxes
    world.ts        map collision data, spatial grid
    mapgen/         seeded generator, one file per zone
    tunables.ts     every gameplay number, typed, with ranges for the debug panel
  client/
    render/         Three.js scene, viewmodel, materials, VFX, decals
    audio/          Web Audio synth voices, mixer, spatial panning
    input/          pointer lock, raw mouse, keybinds
    ui/             HUD, menus, settings, debug panel
    net/            prediction, reconciliation, interpolation buffer
  host/             authoritative loop, lag compensation, validation
  net/              WebRTC setup, binary packet codec, signaling client
api/                Vercel functions (room, signal, turn-creds)
```

Packets are binary, not JSON: a hand-written codec over `DataView`. An input packet is ~20 bytes; a full snapshot for 10 players is ~300 bytes before delta compression.

---

## Player movement and controls

Movement uses the Quake/Source acceleration model, tuned toward Valorant: fast, grounded, with instant stops and no bunny-hop speed gains. All values below are starting points, exposed as sliders.

**The bean:** a capsule 1.8 m tall standing (radius 0.35 m), 1.3 m crouched. Eye height 1.62 m standing, 1.12 m crouched.

**Ground movement, per tick:**

- **Friction:** `speed -= max(speed, stopSpeed) × friction × dt`, clamped at 0.
- **Acceleration:** project velocity onto the wish direction; add `accel × maxSpeed × dt`, capped so the projection never exceeds `maxSpeed`.
- **Counter-strafe:** pressing the opposite key applies acceleration against current velocity, which with high friction stops you in about 80 ms. That is the window where shots become accurate again.

**Air movement:** same accelerate function with a low `airAccel` and a small `airMaxSpeed`, which gives slight air control and strafe curving, but the speed cap stops bunny-hopping from gaining speed. A landing applies a brief speed penalty if you were airborne for over 0.3 s.

| Tunable | Start value | Why |
| --- | --- | --- |
| Run speed | 6.75 m/s | Valorant's knife-out speed |
| Walk speed (Shift) | 3.8 m/s | Silent footsteps, keeps some accuracy |
| Crouch speed | 2.9 m/s | |
| Ground accel | 10 | Snappy start |
| Friction | 6 | Fast stop, enables counter-strafing |
| Jump velocity | 4.6 m/s | ~1.0 m jump height |
| Gravity | 13 m/s² | Heavier than real, keeps jumps short |
| Air accel / air max speed | 1.5 / 0.9 m/s | Slight air control, no speed gain |
| Step height | 0.4 m | Stairs and kerbs without jumping |
| Max walkable slope | 46° | Ramps yes, rock faces no |

**Collision:** a swept capsule against the map's boxes, ramps and cylinders. Each tick it moves, finds the earliest contact, slides along the surface, and repeats up to 4 times ("slide move"). Step-up is tried first when blocked by something shorter than step height. Ground snapping keeps the bean glued to stairs and slopes going down. A small skin width (1 cm) prevents getting stuck in corners.

**Lean / peek (`Q` and `E`, hold or toggle):** the camera and the upper hitbox (head + chest) shift 0.35 m sideways and roll 8°, over 120 ms. Leaning slows you to walk speed. A collision check stops you leaning into walls, so you can't see through them. Leaning shows a real, smaller target to enemies, so the peek trade-off is honest.

**Crouch:** toggles or holds (setting). Transition takes 110 ms; the capsule shrinks from the top on the ground and from the bottom in the air (crouch-jumping onto boxes works). Uncrouching is blocked under low ceilings.

**Controls:**

- **Mouse:** Pointer Lock with `unadjustedMovement: true` (raw input, no OS acceleration where the browser supports it). Look is applied on every mouse event, not once per frame.
- **Sensitivity:** entered as a Valorant or CS2 value and converted (`CS2 sens ÷ 3.18 = Valorant sens`). Separate scoped sensitivity multiplier.
- **Default binds:** `WASD`, `Space` jump, `Ctrl` crouch, `Shift` walk, `Q`/`E` lean, `R` reload, `F` inspect, `1`/`2` weapons, mouse wheel swap, right click ADS/scope. All rebindable.
- **FOV:** 70–110° horizontal, default 103 (Valorant's fixed value).
- **Footsteps:** audible to others when running, silent when walking or crouching, with surface-specific sound (metal, concrete, wood, gravel, grass).

---

## Guns

Gun feel comes from three things done precisely: shots that land exactly where the rules say, recoil you can learn, and feedback (visual, audio, hit confirmation) that arrives within a frame of the click. Both guns are modelled, animated and voiced entirely in code.

### Starting stats

| Stat | Pistol (Glock-style) | Rifle (AK/Vandal-style) |
| --- | --- | --- |
| Fire mode | Semi-auto | Full-auto |
| Fire rate | 6.75 shots/s cap | 9.75 shots/s (585 RPM) |
| Magazine / reserve | 17 / 51 | 30 / 90 |
| Damage head / body / legs (0–20 m) | 78 / 26 / 22 | 160 / 40 / 34 |
| Damage falloff | ×0.85 at 20–50 m | None |
| Headshot kill | 2 taps (100 HP, no armour) | 1 tap |
| Reload (tactical / empty) | 1.6 s / 2.0 s | 2.5 s / 3.0 s |
| Equip time | 0.75 s | 1.0 s |
| First-shot spread (standing still) | 0.4° | 0.25° |
| Moving spread (at run speed) | 3.0° | 6.0° |
| ADS | 1.15× zoom, −15% spread | 1.25× zoom, −25% spread, −24% move speed |

### Firing and accuracy

- Hitscan, resolved on the tick the click lands in. The client shows the impact immediately, and the host confirms the hit with lag compensation (see Multiplayer).
- `Spread = base + movement term + jump term + recoil-bloom term`, as a cone. Movement inaccuracy scales with actual horizontal speed, so counter-strafing to 0 m/s restores first-shot accuracy, with a 0.1 m/s dead zone.
- First-shot accuracy recovers after 0.35 s (rifle) or 0.22 s (pistol) without firing.
- Pistol spam: each shot inside 0.3 s of the last adds 0.6° of bloom, so tapping is rewarded over spamming.
- Fire-rate is tick-exact: a cooldown counter in ticks, so 585 RPM is the same on every machine and frame rate.

### Recoil

Two layers, kept separate, the way CS2 does it:

- **Bullet pattern (where shots go):** a fixed 30-entry table of `(pitch, yaw)` offsets for the rifle. Shots 1–3 climb nearly straight, 4–9 continue up with a slight right drift, 10–30 snake left and right near the top. A tiny seeded jitter (±0.1°) keeps it from being robotic, but it is the same for everyone. Pulling down against it is the skill.
- **View punch (what the camera does):** the camera follows ~60% of the pattern, so the crosshair tells the truth about where the next shot goes, plus a short punch impulse that a critically damped spring recovers in ~150 ms. Nothing floats.
- The pattern resets over 0.45 s after you stop firing, at a rate faster than the climb, so short bursts are accurate. The pistol uses a 6-entry pattern with stronger per-shot punch and quicker recovery.

### Viewmodel

- Rendered as a separate pass with its own camera (FOV 54°, independent of the player FOV), near plane 1 cm, cleared depth. The gun never clips into walls and never stretches at high FOV.
- Modelled in code from extruded 2D profiles (receiver, slide, magazine silhouettes drawn as paths), bevelled boxes and lathed cylinders (barrel, muzzle device). The AK-style rifle gets a curved mag, wood or polymer furniture, a gas tube, and an iron-sight rear notch and front post; the pistol gets a slide with serrations, a polymer frame, a trigger guard and three-dot sights.
- Materials: physically based (`MeshStandardMaterial`), with roughness and normal maps generated at load on a canvas: brushed and Parkerized metal, polymer stipple on grips, worn edges. Lit by a small environment map rendered from the sky, so metal catches real highlights.
- Arms: simple gloved hands built from rounded boxes, so reload animations have hands to sell them.

### Animation

No keyframe files. Every motion is either a spring or a short procedural curve:

- **Fire:** slide/bolt moves back and returns in one fire interval; the gun kicks back 3 cm and up 2°, then a spring returns it.
- **Sway:** the gun lags behind mouse movement (a spring on view delta) and tilts into strafes.
- **Bob:** a figure-8 tied to step phase, scaled by speed; zero when walking slowly with ADS.
- **Reload:** a scripted sequence of poses (tilt, mag out, mag in, slide/charging handle on empty) with eased transitions, timed to the stats table and synced to sounds.
- **Equip, inspect, ADS:** snappy ease-out curves, 120–250 ms.

### Visual effects

- Muzzle flash: two crossed additive quads with a randomised star texture, plus a point light for one frame.
- Tracers on every 3rd rifle bullet (all bullets when spectating), fading over 60 ms.
- Shell casings: instanced brass, simple physics, bounce and settle, pooled (max 64).
- Impacts by surface: sparks on metal, dust puff on concrete, splinters on wood, dirt on ground. Bullet-hole decals projected onto the hit surface, up to 256, oldest removed first.
- Smoke wisp from the barrel after a long spray.

### Hit feedback

- Hitmarker on the crosshair the same frame (client-side), with colour for headshot; it turns solid when the host confirms.
- Distinct headshot "tink" and body "thud" sounds, plus kill confirmation.
- Optional damage numbers.
- Hit enemies flash and play a short flinch.

### Audio

Web Audio only, synthesized live, with a voice pool so 10 rifles firing don't overload anything:

- **Gunshot = 3 layers:** a sharp transient (filtered noise burst, 5 ms), a body (sine sweep 120 → 40 Hz plus distortion, 80 ms), and a tail (decaying filtered noise through a short algorithmic reverb whose size depends on whether you're indoors).
- **Mechanical sounds:** mag out/in, slide release, dry fire, bolt rack, built from short clicks and resonant filters.
- **Spatial:** other players' shots use `PannerNode` with HRTF, distance falloff, and a low-pass filter when the shooter is behind a wall.
- **Optional recorded sounds:** if CC0 sound files are dropped into `/public/sfx/`, they load automatically and replace the synth layers. The game ships without them.

---

## Clean FPS: performance and polish

**Target:** a locked 144 fps on a mid-range laptop with integrated graphics at 1080p, and over 240 fps on a gaming PC. Input-to-photon latency should be one frame plus the display's own delay.

**Frame pacing and latency:**

- `requestAnimationFrame` render loop; the sim catches up in fixed ticks before each frame (max 4 ticks per frame, so a hitch never spirals).
- Mouse look applied the moment the event arrives; the shot uses the latest view angle, not last tick's.
- No post-processing that adds latency. Optional FXAA only.
- A frame-time graph in the debug overlay (`F3`), plus ping, packet loss and tick drift in multiplayer.

**Render budget per frame:** under 150 draw calls, under 400k triangles visible, two shadow-map cascades at most, one directional sun. Repeated props (crates, barrels, sandbags, rocks) are `InstancedMesh`; static buildings in each zone are merged into a few large meshes.

**Settings menu** (saved in `localStorage`): sensitivity and scoped multiplier, FOV, render scale (50–100%), shadow quality, max fps, crosshair editor (colour, length, thickness, gap, outline, dot), keybinds, volume per channel.

**HUD:** minimal. A crosshair, health, ammo, weapon slot, a kill feed and a small ping indicator. White text with a soft shadow, readable against any background. The crosshair optionally shows movement error (expands with spread).

---

## Map generation

The map is a 320 × 320 m world generated from a single seed number. The same seed always gives the same map, so the host only sends the seed, and every client builds it locally in under a second.

**Layout:** a 4 × 4 grid of 80 m cells. The generator assigns zones to cells with rules (the open field stays on an edge; the city block sits in the middle; no two identical zones touch) and then connects neighbours with roads, alleys, bridges or tunnels.

| Zone | What's in it | What it tests |
| --- | --- | --- |
| Industrial yard | Stacked shipping containers (1–3 high), catwalks, crane, forklift pallets, warehouse with mezzanine | Vertical angles, tight corners, crouch-jumps |
| City block | 2–4 storey buildings with enterable floors, stairwells, windows, rooftops linked by planks; alleys, parked cars | Indoor CQB, window peeks, stairs |
| Ruins | Broken walls with holes, rubble piles, half-collapsed floors, arches | Lots of peek angles, ramps of rubble |
| Open field | Rolling terrain from noise, rock clusters, trenches, sandbag lines, a watchtower | Long range, rifle falloff, strafing |
| Plaza / market | Stalls, a fountain, low walls, pillared arcade | Mid-range duels |
| Connectors | A river with a bridge, an underground tunnel, an overpass, ramps | Rotations, chokepoints |

**How a building is generated:** pick a footprint, a number of floors, a stair position and a window rule; emit walls as boxes with gaps for doors and windows; add floors, a stair ramp or stepped boxes, and a roof parapet. A ruin is the same building with a seeded "damage" pass that removes wall segments, lowers some floors, and scatters rubble.

**Terrain:** a heightfield from 2-octave simplex noise, flattened under every zone so structures sit level, and blended at the edges.

**Collision data** is generated alongside the visuals: every piece emits axis-aligned boxes, oriented boxes for ramps, or cylinders. They go into a uniform spatial grid (4 m cells) so movement and bullet rays only test nearby shapes. The terrain uses its own heightfield collision.

**Visual variety, still from code:** each zone gets its own palette and materials (corrugated metal, painted concrete, brick, plaster, wood, rock) as canvas-generated textures, plus vertex-colour ambient occlusion baked during generation (corners and floor edges darken), so geometry reads clearly without lightmaps. A sky shader with sun position, fog by distance, and a time-of-day setting (noon, golden hour, overcast) chosen by the host.

**Spawns:** about 24 spawn points scattered by the generator, each checked to have cover and no direct line of sight to other spawns. Respawns pick the point furthest from living enemies.

---

## Multiplayer

One player hosts and runs the authoritative simulation in their browser; up to 9 others connect directly to the host over WebRTC data channels (a star, not a mesh). Vercel is involved only for the 1–2 seconds it takes to join.

### Room codes and joining

Codes are 6 characters from a 31-character alphabet with no look-alikes (no `0`/`O`, `1`/`I`/`L`), e.g. `K7QX3M`, which gives about 887 million combinations. Rooms live in Redis with a 2-hour TTL, refreshed by the host every 60 s while the match runs.

1. **Host clicks Create.** Turnstile runs invisibly, then `POST /api/room` creates the code and returns a host secret (random 128-bit token) used to prove ownership later.
2. **Host opens a listening slot.** The host polls `GET /api/signal?room=K7QX3M` every 1.5 s while the lobby is open, backing off to 5 s when idle.
3. **Player enters the code.** `POST /api/join` checks the room exists, isn't full and isn't locked, and returns a join ticket (single use, 60 s TTL). An optional room password is checked here.
4. **Offer and answer.** The joiner creates a WebRTC offer, waits for all ICE candidates (non-trickle, ~300 ms, fewer round trips), and posts it with the ticket. The host's next poll picks it up, the host posts its answer, and the joiner's poll picks that up.
5. **Direct connection.** ICE tries direct first, then Cloudflare TURN. Short-lived TURN credentials (2 h) come from `GET /api/turn`, which needs a valid join ticket or host secret.
6. **In-game handshake.** Over the new channel: protocol version, player name, map seed, current game state. Signaling records are deleted.

### Channels

- `unreliable` (`ordered: false, maxRetransmits: 0`): inputs and snapshots, like UDP.
- `reliable` (`ordered: true`): join/leave, kills, chat, settings changes.

### Netcode

- **Client inputs:** every tick the client sends its input (buttons, view angles, tick number), redundantly bundling the last 3 inputs so one lost packet loses nothing.
- **Client-side prediction:** the client applies its own inputs immediately using the shared `sim/` code, so your movement and shooting have zero network delay.
- **Reconciliation:** each snapshot from the host includes the last input tick it processed for you. The client rewinds to the host's state for that tick and replays the inputs since then. If the error is under 2 cm, it's corrected smoothly over 100 ms; larger errors snap.
- **Snapshots:** the host sends world state at 32 Hz (every 2nd tick). Delta-compressed against the last snapshot each client acknowledged, quantized positions (1 mm) and angles. Expected ~1–2 KB/s per client downstream.
- **Entity interpolation:** other players are drawn ~2 snapshots (about 62 ms) in the past, interpolated between known states, so they move smoothly despite jitter. Extrapolation for up to 150 ms if packets go missing, then freeze.
- **Lag compensation:** the host keeps 1 s of hitbox history (64 ticks). When a shot arrives tagged with the client's view time (tick + interpolation fraction), the host rewinds every other player's hitboxes to that moment, casts the ray, and applies damage. Rewind is capped at 200 ms so high-ping players can't shoot people long behind cover.
- **Hitboxes:** server-side shapes per bean, independent of the visual model: head sphere (r 0.17 m), upper body capsule, lower body capsule, legs. Lean offsets the head and upper body.
- Peeker's advantage emerges naturally from interpolation + latency, as in Valorant and CoD; with low tick and small interp delay it stays modest.

### Host leaves

v1: the match ends with a message. Later: host migration — every client keeps a recent full snapshot, the lowest-ping remaining player becomes host, and others reconnect through signaling with the same room code (about 3 s of interruption).

### Bandwidth check

A 10-player host uploads ~10–20 KB/s total, fine on any home connection. For the TURN budget, ~30 MB per relayed player-hour.

---

## Game modes, names and seeds

The host picks a mode and a map seed in the lobby. Every mode runs on the host as one state machine (`lobby → warmup → live → round end → match end`), driven by a small config, so adding a variant like 2v2 is a few lines.

| Mode | Players | Respawns | Win condition |
| --- | --- | --- | --- |
| Free for all | 2–10 | Yes, 3 s, at the spawn furthest from enemies | First to 30 kills, or most kills after 10 min |
| Team deathmatch | 2–10, two teams | Yes, 4 s, at team spawns | First team to 75 kills, or most after 10 min |
| 1v1 | 2 | No, round-based | First to 7 rounds; 100 s per round |
| 3v3 | 6 | No, round-based | First to 7 rounds; 100 s per round |
| 5v5 | 10 | No, round-based | First to 13 rounds; 100 s per round |

**Round rules (1v1, 3v3, 5v5):** both guns given at round start, 5 s freeze time, last team standing wins the round, a draw if the timer runs out with both alive. Dead players spectate living teammates. Teams spawn in two opposite spawn zones that the generator picks to be far apart with no line of sight between them.

**Teams:** auto-balanced on join, with a team-swap button in the lobby. Friendly fire is off by default (host toggle). Beans are tinted by team (blue and red); in free for all each bean gets its own colour.

### Player names above beans

- Entered on first visit and saved in the browser; 2–16 characters (letters, numbers, spaces, `_`). Duplicates in a room get a suffix (`Jon#2`).
- Drawn as a nametag 2.1 m above the bean: a canvas-text sprite that always faces the camera and keeps the same on-screen size at any distance.
- Teammates: always shown, faded when behind walls, with a small health bar.
- Enemies: shown only when you can actually see them (a client-side line-of-sight ray) and within 40 m, so tags never reveal anyone through walls.
- Names also appear in the kill feed, the scoreboard (`Tab`) and chat.

### Map seeds

- Every map comes from a seed shown as a short code, e.g. `v1-4K9Q2X7P`. The `v1` prefix is the generator version, so old seeds keep producing the same map after the generator improves (old versions stay in the build).
- Lobby controls: Random rolls a new seed, a text box accepts a pasted one, and a Copy button copies it. A top-down preview of the map renders before the match starts.
- The seed shows on the scoreboard and pause menu during a match, so a good map can be saved mid-game.
- Favourites: star a seed to save it in the browser with a name you give it. A share link (`/?seed=v1-4K9Q2X7P`) opens the lobby with that seed filled in.
- Room code and map seed are independent: the same seed can be played in any room.

---

## Spam, abuse and rate limiting

The free tiers are the thing to protect: one script hammering the API could use a month of invocations or Redis commands in a day, and Vercel Hobby pauses the feature for the rest of the 30 days once you exceed a limit. So every endpoint is rate limited before it does any work, and the expensive parts are gated.

### API layer (Vercel functions + `@upstash/ratelimit`)

| Endpoint | Limit per IP | Extra protection |
| --- | --- | --- |
| `POST /api/room` (create) | 3 / 10 min | Turnstile token required; max 1 open room per host secret |
| `POST /api/join` | 10 / min | Max 20 failed codes / hour per IP, then 1 h block (stops code guessing) |
| `POST /api/signal` (offer/answer) | 20 / min | Needs a valid join ticket or host secret; body max 8 KB |
| `GET /api/signal` (poll) | 60 / min | Needs ticket or host secret; long backoff when idle |
| `GET /api/turn` | 5 / 10 min | Needs ticket or host secret; credentials expire in 2 h |
| All endpoints | 300 / hour | Global per-IP ceiling |

Plus a **global daily budget**: a Redis counter of total invocations. If it passes 30,000 in a day (≈ the monthly 1M spread evenly), room creation pauses with a "servers busy" message, so one bad day can't take the game down for a month.

Rate-limit checks use a sliding window and cost 1–2 Redis commands each. IPs are hashed with a salt before they're stored, never kept raw.

### Room codes

- 887 million possible codes, and at most ~1,000 rooms open at once, so a random guess hits about 1 in 900,000. With 20 failed guesses per hour per IP, guessing is not practical.
- Optional room password, and the host can lock the room after everyone has joined.
- Rooms expire if the host stops refreshing them.

### In-game (host-side validation)

The host treats every packet from another player as untrusted:

- **Packet rate:** max 80 input packets/s per player (64 + burst); excess is dropped; 3 seconds over the limit gets you kicked.
- **Packet size:** fixed-size binary inputs; anything malformed or oversized is dropped.
- **Movement:** the host re-simulates every input, so speed hacks and teleporting don't work. Input is only buttons and angles; clients never send positions.
- **Shooting:** fire rate enforced by the host's own cooldown; shots claiming a rewind beyond 200 ms or a view time in the future are rejected; ammo tracked on the host.
- **Chat:** 1 message / 1.5 s, 120 characters max, burst of 3; repeated identical messages are dropped; a basic word filter (optional).
- **Names:** 2–16 characters, letters, numbers, spaces and `_` only.
- **Host tools:** kick, and a ban for the rest of the session (by connection fingerprint), plus a mute button for every player.

What this doesn't stop: a modified client can still aim-bot or wall-hack (it receives enemy positions). Host-side checks stop the cheap cheats, not those. Acceptable for games with friends; a dedicated server and visibility culling would be the next step.

---

## Roadmap

![Roadmap: 6 phases from Foundation & movement to Polish](./assets/roadmap.png)

1. **Phase 1 · Foundation and movement**
   - Vite + Three.js project, 64 Hz fixed-tick sim, raw mouse input, keybinds
   - Bean controller: accel, friction, counter-strafe, jump, crouch, lean, stairs, slopes
   - *Gate: strafing and stopping feel tight on a test box map; never stuck on geometry*
2. **Phase 2 · Map generator**
   - Seeded 320 m map, six zones, buildings and ruins, terrain, spatial-grid collision
   - Zone materials, baked AO, sky, fog, time of day, spawn points
   - *Gate: 144 fps on integrated graphics; every zone walkable*
3. **Phase 3 · Guns**
   - Pistol and rifle models, viewmodel pass, hitscan, spread, recoil patterns
   - Spring animations, reloads, muzzle flash, casings, decals, synthesized audio
   - *Gate: you sign off on gun feel in the range*
4. **Phase 4 · Firing range, tuning, first deploy**
   - Bean dummies with hitboxes, recoil visualizer, damage numbers, hitmarkers
   - Live debug panel for every tunable, settings menu, deploy to Vercel
   - *Gate: public Vercel URL, playable solo*
5. **Phase 5 · Multiplayer**
   - Room API, Upstash, Turnstile, rate limits, WebRTC signaling, Cloudflare TURN
   - Prediction, reconciliation, interpolation, lag compensation, host validation
   - *Gate: 4 players at 100 ms ping; hits register where the shooter aimed*
6. **Phase 6 · Polish**
   - Game modes (FFA, TDM, 1v1, 3v3, 5v5), nametags, seed picker, kill feed, chat
   - Kick and ban, host migration, netgraph, performance pass, browser testing

Each phase ends in a playable build. Phases 1–4 are single-player on purpose: movement and guns get tuned without network noise, and the shared `sim/` code is ready for the host to run in Phase 5.

---

## Risks and open questions

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Some players can't connect even with TURN (very strict firewalls) | They can't join | TURN over TLS on port 443 works through almost all firewalls |
| Host has a bad connection or a slow PC | Everyone lags | Show host ping and fps in the lobby; the host can hand off to another player (after host migration ships) |
| Gun sound without recordings may sound "synthetic" | Feel suffers | Optional CC0 sound pack in `/public/sfx/`, loaded automatically |
| Browser differences (Safari WebRTC, raw mouse support) | Inconsistent feel | Chrome, Edge and Firefox are the targets; Safari supported best-effort |
| Free-tier limits change | Costs or outages | Daily budget guard; every service can be swapped (Redis → Cloudflare KV, TURN → Metered free tier) |
| Vercel Hobby is non-commercial only | Can't monetise | Fine for a personal project; moving to Cloudflare Pages is easy if needed |

### Open questions

- Max players per room: 10 assumed. Fine?
- Player names only for now (decided); simple accounts later?
- Decided: random seed by default, shown and reusable; is a public list of good seeds wanted later?
