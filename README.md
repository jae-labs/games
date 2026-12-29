# Games

Browser games for [games.justanother.engineer](https://games.justanother.engineer), beginning with Snakey. The gallery is designed to accommodate more games.

## Stack

- Vite, TypeScript and Canvas for the client
- Bun and WebSockets for Snakey multiplayer
- Prisma Compute and PostgreSQL for regional servers and scores

## Quick Start

Run `npm ci` and `npm run build`. Use `npm run dev` with Prisma Composer for local development. Run `make ci` and `npm run test:browser` for the checks.

## Project Structure

- `src/client/` contains the gallery and game interfaces.
- `src/shared/` contains shared game logic and regional configuration.
- `src/server/` contains the multiplayer server.
- `tests/` contains automated checks.
- `module.ts`, `service.ts` and `prisma.config.ts` define Prisma Compute infrastructure.

## Repository checks

CI, security, coverage, dependency updates and local Git hooks follow the organization standards in `AGENTS.md` and `.github/`. Deployments use the same reusable regional Prisma workflow as Tools, with Games-specific app names. A merge commit containing `[skip deploy]` skips that deployment.

## Regional configuration

The regional hostnames must be recorded in `src/shared/deployed-nodes.json` after the Games deployments exist. Scores and arenas are scoped to their server instance. Until those hostnames are configured, clients use their current origin.

The archive dependency under `@vercel/nft` is pinned to `tar` 8.2.3 for a security fix. Prisma uses that dependency for tracing native-binary metadata, covered by the packaging test. The node-pre-gyp command-line tools themselves use tar 7 APIs and are not exercised by this application. Remove the override when upstream supports the patched major version.
