<!-- xipzer -->
# GRIT

A survival game that runs in the browser. You wake on a seeded island chain
with a rock, gather resources, craft tools and weapons, build a base, hunt
creatures, sail the coast, and can play with other people on one server.

Built with TypeScript, [three.js](https://threejs.org) and [Vite](https://vite.dev).

| | |
|---|---|
| ![Meadow at noon](docs/images/world-meadow.png) | ![Dawn](docs/images/world-dawn.png) |
| ![Crafting](docs/images/crafting.png) | ![Inventory](docs/images/inventory.png) |

## Run it

You need [Node.js](https://nodejs.org) 22 or newer (the dedicated server uses 24).

```bash
npm install
npm run dev
```

Open http://localhost:5173. Click the play area to capture the mouse.

## Multiplayer

The dedicated server needs no build step.

```bash
node server/server.mjs
```

Then open the game with `?server=ws://127.0.0.1:8080`. Environment variables
(port, seed, save file, admin token) are listed in
[docs/NETWORKING.md](docs/NETWORKING.md).

## Checks

```bash
npm run typecheck
npm run verify:all      # every battery; starts its own preview server
```

Browser batteries use Puppeteer. This repo does not depend on it: install it
(`npm i -D puppeteer`) or point `PUPPETEER_PATH` at an existing install.
`CHROME_PATH` selects the browser binary.

## Documentation

- [docs/MISSION.md](docs/MISSION.md): what GRIT is, where it came from, where it is going
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is organised
- [docs/DESIGN.md](docs/DESIGN.md): game design
- [docs/WORLD.md](docs/WORLD.md): terrain, biomes and monuments
- [docs/NETWORKING.md](docs/NETWORKING.md): multiplayer protocol and authority
- [docs/TESTING.md](docs/TESTING.md): the check batteries
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md): measured budgets
- [docs/ROADMAP.md](docs/ROADMAP.md): milestones
- [docs/ASSETS.md](docs/ASSETS.md): art sources and credit
- [AGENTS.md](AGENTS.md): onboarding for AI agents

## Credits

Built by [Xipz](https://github.com/Xipzer) with AI coding agents running on
SubQ Savant 1.4.

## License

MIT. See [LICENSE](LICENSE).
