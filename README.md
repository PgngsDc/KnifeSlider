# EDGE — browser-based 3D multiplayer knife combat

A first-person knife-fighting FPS that runs in the browser. Three.js renderer,
React UI, TypeScript throughout, Vite for the client, Node + Express +
Socket.IO for a **server-authoritative** backend. Two people on two different
computers connect to the same server and fight each other; there are no bots
and no simulated opponents anywhere in the codebase.

```bash
npm install
npm run dev          # client on :5173 (proxying to the server on :3000)
# or a single production process:
npm run build && npm start      # serves the built client + game server on :3000
npm test                        # integration test: two real clients vs the server
```

To play with someone else, run the server somewhere both machines can reach and
open it in both browsers — **Create private lobby** gives a 5-character code,
or **Find match** puts you in the fullest open lobby for that mode.

## Performance

The renderer targets a steady frame rate rather than the highest one it can
reach.

- **Frame rate** (Settings -> Video): `Auto` runs at 60 and drops to a locked
  30 when a frame's measured work exceeds the 60Hz budget for a second and a
  half, then climbs back when there is headroom. A steady 30 plays better than
  a 45 that wobbles. `Locked 30`, `Locked 60` and `Uncapped` override it.
- **Adaptive effects**: ambient occlusion and bloom are dropped automatically
  when frames run long, and restored when they do not, independently of the
  quality setting.
- **Quality**: `high` adds shadows, half-res AO and bloom at 1.5x device
  pixels; `medium` keeps shadows and the grade pass; `low` skips the post
  chain entirely and renders straight to the canvas.
- Shadows re-render every other frame from a 36m frustum that follows the
  player; characters only cast them on `high`.


## Architecture

```
shared/     code that must agree on both sides
  constants.ts   every movement/combat tunable
  maps.ts        map data: boxes, spawns, lighting (used for render AND collision)
  collision.ts   grid-broadphase AABB sweep, step offset, slab raycast
  movement.ts    the movement tick — the single source of truth
  protocol.ts    socket event signatures, snapshots, knife catalog
server/
  index.ts       express + socket.io wiring, REST endpoints
  Room.ts        authoritative simulation, combat validation, scoring, respawns
  Matchmaker.ts  room lifecycle, public queue, private codes
  Profiles.ts    persistent profiles and stats (JSON on disk)
src/game/        renderer, world builder, materials, viewmodel, effects,
                 remote-player interpolation, input, net client
src/ui/          React menus and in-game HUD
```

### Netcode

`shared/movement.ts` runs on both sides. The client predicts its own movement
every frame and sends the input that produced it; the server runs the *same*
function over those inputs and its result is what counts. Each snapshot carries
the player's full authoritative movement state — position, velocity, ground
flag, slide timer, slide cooldown, air jumps, capsule height, coyote and buffer
timers — and the client rewinds to it and replays any unacknowledged inputs.
Sending only position here is a classic bug: replaying inputs on a partially
restored state double-advances the slide and jump timers and the slide dies
early.

Remote players are rendered 110 ms in the past and interpolated between
snapshots, with mild extrapolation if the buffer starves.

Anti-cheat that is actually in place and tested:

- The server never trusts a client's claimed position — it is received for
  drift measurement only and is otherwise ignored.
- A client's `dt` is clamped against a budget of real elapsed time, so it
  cannot claim large frame times to run faster than everyone else.
- Horizontal and vertical speed are clamped; out-of-bounds positions are
  rejected.
- Melee is validated against the server's own positions: cooldown, range, a
  70° arc and a line-of-sight raycast. Thrown knives are simulated entirely on
  the server (gravity, world collision, body and head hit spheres).

Lag compensation is deliberately minimal: melee range is extended by a small
amount scaled to the attacker's ping, but hits are never rewound against
historical positions.

## Gameplay

**Movement** — walk, sprint, crouch, slide (with a speed boost and a gentle
decay), slide-jump that converts the slide into forward momentum, double jump
that redirects toward your input, air strafing that rewards aiming into the
turn, coyote time, jump buffering and a 0.6 m step offset. Camera bob, strafe
and slide lean, landing kick and speed-driven FOV all key off the same state.

**Combat** — melee slash with a backstab multiplier, a throwable knife with
server-side projectile physics, pickup by walking over a stuck knife and a
recall after a short delay. Five procedurally modelled knives with different
swing speed and throw power; they are unlocked by career eliminations.

**Modes** — Free For All, 1v1, 2v2, Practice; public matchmaking and private
lobbies with join codes. Three maps: Foundry (open-roof industrial, catwalks
and slide lanes), Dune Court (outdoor rooftops, long jumps), Vault (tight duel
arena). Maps rotate between matches.

## Rendering

Everything is generated at runtime — no asset pipeline, no binary downloads.
Materials are built from procedural canvas textures with derived normal maps,
lit by a sun with cascaded-free shadow mapping, a hemisphere light and a PMREM
environment so metals actually reflect. Level geometry is merged per material
into one draw call each; scatter detail uses an instanced mesh; particles are a
single pooled additive point cloud; the first-person knife renders in a second
pass with its own camera so it cannot clip through walls. Sound is synthesized
with the Web Audio API.

## Deploying

The client is static and the game server is not. The server holds every room
in memory and ticks each one 30 times a second, independently of any request,
so it needs a process that stays alive — one process, because rooms are not
shared between instances.

**Vercel caveat.** Vercel added WebSocket support for Functions (public beta,
June 2026) and Socket.IO works over it, but a connection is pinned to a single
function instance with no built-in cross-instance broadcast, and it is bounded
by the function's maximum duration. Two players can land on different
instances and never see each other — matchmaking succeeds and the match is
silently empty. Do not host the game server there.

**Vercel only (peer-to-peer).** With no `VITE_SERVER_URL` set, the client runs
in peer-to-peer mode: one player's browser hosts the match by running the same
`RoomCore` simulation the dedicated server runs, and everyone else connects to
it over WebRTC data channels. The only backend is `api/signal.ts`, a short
request/response function that introduces peers — no sockets, so none of the
WebSocket limits apply.

1. Import the repo on Vercel. `vercel.json` sets the build and keeps `/api`
   out of the SPA rewrite.
2. Leave `VITE_SERVER_URL` unset. Solo practice works immediately.
3. For other players to join, add a Redis store from the Vercel Marketplace
   (Upstash is the usual choice) and connect it to the project. Connecting it
   sets the credentials for you — nothing to type. The function accepts
   `KV_REST_API_*`, `UPSTASH_REDIS_REST_*` or `REDIS_REST_API_*`, whichever
   your store provides. Without one, the lobby directory lives in a single
   instance's memory and join codes only work if both players happen to reach
   that instance.

Open `https://your-app.vercel.app/api/signal` in a browser to check: it
reports which store it found and whether join codes will work.

Trade-offs, stated plainly: the hosting player's browser is the authority, so
a modified host client can cheat; players behind strict NATs may fail to
connect, because there is no TURN relay; and when the host leaves, the match
ends rather than migrating to another player.

**Split deploy (client on Vercel, server on a process host):**

1. Deploy the server anywhere that runs a container or a long-lived Node
   process — Render, Railway, Fly.io, a VPS. A `Dockerfile` and a
   `render.yaml` are included; `npm start` is the entrypoint. Set
   `CLIENT_ORIGIN` to your Vercel URL so CORS is not wide open.
2. Point Vercel at this repo. `vercel.json` already sets the build command and
   output directory. Add one environment variable:

   ```
   VITE_SERVER_URL = https://your-server-host.example.com
   ```

   It is baked in at build time, so redeploy after changing it. Leave it unset
   and the client talks to its own origin.

**Single process (simplest).** `npm run build && npm start` serves the built
client and the game server together on one port. Deploy that one container and
skip Vercel entirely.

If the menu shows **Offline**, the client cannot reach the server: check
`VITE_SERVER_URL`, that the server host serves HTTPS (a page on HTTPS cannot
open a `ws://` socket), and that `CLIENT_ORIGIN` includes your client's origin.

## What is verified

`npm test` runs two real socket.io clients against a running server and checks
20 behaviours end to end: joining, team assignment, that the server moves a
player purely from its inputs, that an out-of-range swing does nothing, that
melee kills register in the feed and on the scoreboard, respawn, projectile
spawning and recall, that a thrown knife damages a target, reconnecting into
the same match, and that a client claiming a teleport does not move.

## Known gaps

- **No player-versus-player collision.** Players pass through each other.
  Adding it correctly means feeding other players' positions into the shared
  movement step and is the next thing worth doing.
- Hit registration is not lag-compensated by rewinding to historical positions,
  so a high-ping attacker is at a real disadvantage against a strafing target.
- No server-side anti-cheat on aim, and profiles are identified by a
  bearer token in `localStorage` with no real account system.
- Profiles persist to a JSON file, which is fine for one server process and
  not for more than one.
- Art is procedural. It reads as a coherent style but it is not authored art.
