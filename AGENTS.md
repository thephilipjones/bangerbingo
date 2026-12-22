# BangerBingo

Spotify-powered music bingo. Svelte 5 SPA (`src/client`) and a Hono + `ws` server (`src/server`), SQLite via `better-sqlite3`. The app is feature-complete for its purpose; current work is maintenance and small enhancements. See `README.md` for product, setup and deployment detail.

## Commands

Use Node 22 (`.nvmrc`). Agent shells may not load nvm, so start with:

```sh
. ~/.nvm/nvm.sh && nvm use
```

- `scripts/setup-worktree.sh`: install dependencies and copy `.env` (fresh checkout or worktree)
- `npm run lint`: typecheck
- `npm test`: Vitest
- `npm run build`: production build
- `npm run dev`: server on 3000, client on 5173

Lint, test and build must pass before work is called done; CI runs all three.

## Working here

- Open the app at `http://127.0.0.1:5173`, not `localhost`: Spotify rejects `localhost` and the login cookie is bound to the origin.
- If 3000/5173 are taken by another worktree, run `PORT=3001 VITE_PORT=5174 npm run dev`. Spotify host login works only on the registered redirect port, so test host flows on 5173.
- Playback goes through the `MusicProvider` interface (`src/server/music/`).
- Branches are `feat/<slug>` or `fix/<slug>`, merged to `main`.

## Remotes and deploys

- `origin` is Gitea (https://git.philipjones.app/philip/bangerbingo), the canonical host. It fetches over HTTP on the tailnet and pushes over SSH via the `gitea` alias in `~/.ssh/config`. The public HTTPS address does not work with git: Authelia sits in front. `github` is the GitHub copy.
- Ideas and bugs live in Gitea Issues, readable with `fj` or T3's issue tools.
- CI and deploys are Gitea Actions in `.gitea/workflows/`; GitHub does not run them.
- A push to `main` on Gitea deploys staging. A `prod-YYYY-MM-DD-NN` tag deploys production.
- Push feature branches freely (`git push -u origin feat/<slug>`). Ship only when Philip asks, and only with `scripts/ship`, never by pushing `main` or a tag yourself:
  - "ship to staging": commit, rebase onto `origin/main`, then `scripts/ship staging`. It tests, pushes and watches the deploy.
  - "ship to prod": run `scripts/ship status`, then `scripts/ship prod <commit>` with the commit staging runs. "Works" from Philip means he tried staging.
  - Each asks Philip for approval. Say in one or two lines what will ship first. Allow the command 10 minutes; if it times out, run it again. If it refuses or fails, report why and stop.
  - In a harness that does not show an approval for these commands, ask in chat and wait for a yes.

## Planning documents

BMAD v7 skills are installed (`.claude/skills/`, config in `_bmad/`). Use them when asked or for work big enough to need a plan; a small fix needs none.

`_bmad-output/` holds documents written with BMAD v6 and not migrated. Treat them as history, and trust the code where they differ.

- Epics and stories: `_bmad-output/planning-artifacts/epics.md`
- Status: `_bmad-output/implementation-artifacts/sprint-status.yaml` (open: 14-1, 14-6)
- Known debt: `_bmad-output/implementation-artifacts/deferred-work.md`
