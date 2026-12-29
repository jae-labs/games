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
public/                    static assets
module.ts                  Prisma Composer root module
service.ts                 Prisma Compute service definition
prisma.config.ts           Prisma CLI and regional configuration
```

## Regional configuration

The regional hostnames must be recorded in `src/shared/deployed-nodes.json` after the Games deployments exist. Scores and arenas are scoped to their server instance. Until those hostnames are configured, clients use their current origin.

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
