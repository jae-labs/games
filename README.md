<p align="center">
<img src="public/favicon.svg" alt="lui.z Logo" width="120"/>
</p>

<p align="center">
<a href="https://games.justanother.engineer"><img src="https://img.shields.io/website?url=https%3A%2F%2Fgames.justanother.engineer&label=website" alt="Website"></a>
<a href="https://github.com/jae-labs/games/actions/workflows/ci.yml"><img src="https://github.com/jae-labs/games/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://codecov.io/gh/jae-labs/games"><img src="https://codecov.io/gh/jae-labs/games/branch/main/graph/badge.svg" alt="Test coverage"></a>
<a href="https://github.com/jae-labs/games/actions/workflows/deploy.yml"><img src="https://github.com/jae-labs/games/actions/workflows/deploy.yml/badge.svg" alt="Deploy"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/jae-labs/games" alt="License"></a>
<a href="https://github.com/jae-labs/games/issues"><img src="https://img.shields.io/github/issues/jae-labs/games" alt="GitHub issues"></a>
<a href="https://github.com/jae-labs/games/stargazers"><img src="https://img.shields.io/github/stars/jae-labs/games" alt="GitHub stars"></a>
<a href="https://github.com/jae-labs/games/network"><img src="https://img.shields.io/github/forks/jae-labs/games" alt="GitHub forks"></a>
<a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-runtime-f9f1e1?logo=bun&logoColor=000" alt="Bun"></a>
<a href="https://www.prisma.io"><img src="https://img.shields.io/badge/Prisma%20Compute-hosting-2d3748?logo=prisma&logoColor=white" alt="Prisma Compute"></a>
<a href="https://buymeacoffee.com/luiz1361"><img src="https://img.shields.io/badge/Buy%20Me%20A%20Coffee-donate-orange.svg?logo=buymeacoffee" alt="Buy Me A Coffee"></a>
</p>

A collection of browser games for [games.justanother.engineer](https://games.justanother.engineer), starting with Snakey, a real-time multiplayer snake game.

## Stack

- **Runtime and hosting:** Bun, Prisma Compute, PostgreSQL
- **Frontend:** TypeScript, Vite, Tailwind CSS, Canvas
- **Multiplayer:** WebSockets, with regional arenas and scores

## Quick Start

Install the Node.js version in [`.nvmrc`](.nvmrc) and [Bun](https://bun.sh/), then run:

```bash
npm ci
npm run dev
```

Open the local URL printed by Prisma Composer.

## Project Structure

```text
index.html                 document shell
src/client/                game gallery and Snakey interface
src/server.ts              Bun entrypoint
src/server/                HTTP routes and multiplayer server
src/shared/                shared game logic and regional configuration
tests/                     unit, integration and browser tests
scripts/                   regional checks, bundle reporting and arena simulation
public/                    static assets
module.ts                  Prisma Composer root module
service.ts                 Prisma Compute service definition
prisma.config.ts           Prisma CLI and regional configuration
```

## Snakey sessions

- **Offline** runs the shared simulation in the browser with seven bots. Easy, Medium, Hard and Insane change reaction delay, food targeting and hazard detection. The page must already be loaded. The local best stays on the device.
- **Online** connects to the selected region. Opening the server picker measures each region once per lobby session. Refresh repeats the check. The displayed time includes HTTP connection setup and any server startup delay.
- **Controls** use drag, mouse, arrows or WASD. Double-tap and hold, click or hold Space to boost. Turbo moves three steps per tick for four seconds. Slow moves five pixels per tick for five seconds. Both override paid boost. Mini reduces collision radius for eight seconds and cancels Giant.

The server owns movement, pickups, collisions, respawns and scores. A player can only join, steer, request boost, respawn or leave. Active nicknames are unique per process, ignoring case. The name becomes available on disconnect. Anonymous leaderboard entries do not prove ownership, and a valid stream of controls can still be automated.

Each online session uses one WebSocket. A join with `compact: true` requests a full state followed by changes to trails, food and pickups at 20 Hz. A full state follows every 40 ticks and on subscription. Older clients retain their original frame format. A dead player receives the final state, then stops receiving frames until respawn. The simulation stops when the last human leaves.

### Rooms and capacity

Each server hosts up to four independent rooms with 32 human slots each. Auto joins the busiest available room. Friends should choose the same region and room number. Reconnect requests the same room but starts a fresh online run. Each room has its own collision state, seven bots, broadcast topics and snapshot history. Empty rooms release their state.

The default single process owns rooms 1 through 4. To shard one region across processes, set `SNAKE_ROOM_IDS` to disjoint comma-separated lists, such as `1,2` and `3,4`. Route WebSocket upgrades for `/ws/snake?room=N` to the sole owner of N. Direct requests without a room to any owner with capacity. An explicit request sent to the wrong owner returns HTTP 409. Keep room ownership stable for the lifetime of each match. The service reports local occupancy. A regional router must aggregate occupancy and provide shared storage if the region needs one leaderboard. There is no live migration of an in-memory match.

Run `make load-test` with Bun for a local 60-second simulation, or `bun scripts/snake-load.ts 90` for 90 seconds. It fills every room, steers players, respawns them immediately and counts serialized payloads. It reports the distribution of tick times against the 50 ms budget. This excludes network transport, browser rendering, database writes and real client backpressure. Test those separately before increasing the 128-connection ceiling.

## Regional configuration

The regional Prisma hostnames live in `src/shared/deployed-nodes.json`. Scores and arenas are scoped to their server instance.

The deployment workflow uses the shared regional Prisma workflow with Games-specific app names. A merge commit containing `[skip deploy]` skips deployment.

## Local checks

Run `make ci` to install locked dependencies, lint, type-check, test and build. After installation, use `make lint`, `make test` or `make build` individually. Run `npm run test:browser` separately for browser coverage. Install Git hooks with `npx lefthook install`.

The archive dependency under `@vercel/nft` is pinned to `tar` 8.2.3 for a security fix. Prisma uses that dependency for tracing native-binary metadata, covered by the packaging test. The node-pre-gyp command-line tools themselves use tar 7 APIs and are not exercised by this application. Remove the override when upstream supports the patched major version.

## Contributing

See [CONTRIBUTING.md](https://github.com/jae-labs/games?tab=contributing-ov-file).

## Agent Notes

See [AGENTS.md](AGENTS.md).

## License

See [LICENSE](LICENSE).

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=jae-labs/games&type=date&legend=top-left)](https://www.star-history.com/#jae-labs/games&type=date&legend=top-left)
