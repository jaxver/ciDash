# Contributing

Thanks for contributing to ciDash.

## Setup

Requires Node 22.13+ (for built-in `node:sqlite`).

```sh
npm ci
npm test
npm run typecheck
npm run build
```

For local development with live reload, run `npm run dev` (server) and `npx vite` (UI proxy on `:5173`).

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/), e.g.:

- `feat: ...`
- `fix: ...`
- `chore(deps): ...`
- `docs: ...`

## Pull Requests

- Keep changes focused and small.
- Add or update tests under `server/__tests__/` for server behavior changes (`npm test` uses in-memory SQLite and loopback only).
- Ensure `npm test`, `npm run typecheck`, and `npm run build` pass before opening a PR.
- Do not commit `.env`, `config/hosts.json`, `deploy/ssh/config`, private keys, or SQLite database files.
