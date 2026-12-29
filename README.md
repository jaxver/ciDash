# ciDash

[![CI](https://github.com/jaxver/ciDash/actions/workflows/ci.yml/badge.svg)](https://github.com/jaxver/ciDash/actions/workflows/ci.yml)

Part of [agentic-dev-stack](https://github.com/jaxver/agentic-dev-stack).

A self-hosted dashboard for a fleet of self-hosted GitHub Actions runners. It keeps a local SQLite history of workflow
runs, jobs and steps, and shows where CI time goes: queueing versus execution, slow steps, retry waste and per-runner
utilization. Runner hosts can optionally be sampled over SSH for container and host health.

**Status:** built for and used on one repository's runner fleet; unauthenticated by design, so run it on a trusted network. Node, Express, SQLite (`node:sqlite`) and a React UI; 42 tests.

- **History is a fact table.** Runs, jobs and steps are upserted into SQLite by GitHub id. Each poll lists runs created
  since the stored cursor minus a one-hour overlap, re-fetches runs that were still pending when last seen, and fetches
  jobs once per completed attempt (in-progress runs are refreshed on every poll). The 1000-results-per-query GitHub cap
  is handled by per-day slices that bisect when `total_count` exceeds 1000.
- **Run times are job-derived.** Wall time is the last executed job's completion minus the run start, computed once the
  run's jobs are synced. Until then `updated_at` gives a provisional value. Skipped runs never run a job, so they have no duration. Skipped jobs (GitHub gives them bogus timestamps) and jobs that never reached a runner have no queue or execution
  time.
- **PRs are attributed by branch.** GitHub leaves `pull_requests` empty on most `pull_request` runs, so PRs are synced
  and each run is attributed to the PR whose head branch it ran on, within that PR's lifetime (plus a day after it
  closes). Links GitHub already provides are kept. Push runs are not attributed.
- **Runners:** GitHub online/busy state and per-runner utilization from job history. Optional SSH probes add
  `docker stats` and restart counts for runner containers, and a PowerShell probe for Windows runner hosts. The probes
  are read-only.
- **Pages:** Overview (KPIs, daily duration/compute/failure trend, runs per PR, retry waste), Runs (GitHub-style list
  with filters), Run detail (jobs and a step waterfall; every run, job and step links to the same place on GitHub),
  Workflow (job exec vs queue, slowest steps), Runners, Compare (this window vs the previous one).
- `GET /metrics` exposes Prometheus gauges: runner online/busy, host up, host CPU and memory, container restarts, and 24h run counts with median queue and duration.

Step log text is not stored: GitHub only serves it to a logged-in session. Step names link to
`<job url>#step:N:1` on GitHub instead.

## Configuration

Copy `.env.example` to `.env`:

- `GITHUB_TOKEN`: a fine-grained, read-only PAT limited to the repository. Permissions: Actions: Read, Metadata: Read,
  Pull requests: Read, Administration: Read (needed for the self-hosted runner list).
- `GITHUB_REPO`: the `owner/repo` to sync. Required when `GITHUB_TOKEN` is set.

Without a token the server serves stored history only and does not call GitHub.

Runner hosts are optional. They live in `config/hosts.json`; start from `config/hosts.example.json`. `runner_map` ties
each GitHub runner name to the container or Windows host it runs on. SSH probes use a dedicated key and the host
aliases in `deploy/ssh/config`, which you create from `deploy/ssh/config.example`.

The dashboard has no authentication and listens on all interfaces. Expose it only on a trusted network or behind an
authenticating reverse proxy.

## Development

```sh
npm install
npm test                         # node:test, in-memory SQLite, loopback only
npm run typecheck && npm run build
node server/cli.js backfill 14   # one-off history load; needs GITHUB_TOKEN and GITHUB_REPO
npm start                        # http://localhost:8787
npm run dev                      # server with --watch; `npx vite` serves the UI on :5173 and proxies /api and /metrics
```

Requires Node 22.13+ (built-in `node:sqlite`).

## Deploy with Docker

1. `cp .env.example .env`, then set `GITHUB_TOKEN` and `GITHUB_REPO`.
2. Optional: `cp config/hosts.example.json config/hosts.json` and list your hosts. Each `ssh` value is an alias in
   `deploy/ssh/config`.
3. Optional host probes: `cp deploy/ssh/config.example deploy/ssh/config`, set `HostName` and `User` for each alias, and
   place the dedicated private key at `deploy/ssh/cidash_ed25519` (`chmod 600`). The entrypoint copies these files into
   the unprivileged `node` user's `~/.ssh` and then drops root. Host keys are trusted on first use and stored in
   `data/known_hosts`.
4. `docker compose up -d --build`. The dashboard listens on port 8787. The SQLite database is kept in `./data`.

## Related

- [agentic-dev-stack](https://github.com/jaxver/agentic-dev-stack)
- [gh-batch-merge](https://github.com/jaxver/gh-batch-merge)
- [orca-factory](https://github.com/jaxver/orca-factory)
- [orca-chief-of-staff](https://github.com/jaxver/orca-chief-of-staff)

## License

MIT. See [LICENSE](LICENSE).
