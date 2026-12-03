# BSGO — Bean FPS

A browser-first tactical FPS for 2–10 players with bean (capsule) characters, procedural maps & guns built entirely in code, and zero-cost hosting on Vercel + WebRTC.

See [docs/BUILD_PLAN.md](./docs/BUILD_PLAN.md) for the full architecture, physics specs, netcode design, and 6-phase roadmap.

## Current status — Phase 1 (Foundation & Movement)

- **Pure TypeScript 64 Hz deterministic `src/sim/`** (zero DOM/Three.js/network dependencies, `mulberry32` PRNG, quantized inputs)
- **Quake/Source movement controller** tuned for Valorant-style feel (counter-strafing ~80 ms stop, ground/air accel with no bunny-hop speed gain, landing penalty, 0.40 m step-up, 46° max walkable slope, ground-snap, slide-move capsule collision vs AABBs/OBBs/cylinders)
- **Crouch & Lean/Peek** (110 ms top-down/bottom-up crouch with low-ceiling checks and crouch-jumping; 120 ms Q/E lean with wall collision checks)
- **Three.js Test Box Map**, raw Pointer Lock mouse input (`unadjustedMovement: true`), Valorant/CS2 sensitivity conversion, Web Audio surface footsteps, `F3` perf/sim overlay, `F4` live tunables panel, and `ESC` settings & keybinds

## Development

```bash
npm install
npm run dev       # Start Vite dev server
npm test          # Run deterministic 64 Hz sim unit tests
npm run build     # Type-check and build production bundle
```
