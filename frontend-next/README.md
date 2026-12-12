# Next.js spike

Side-by-side with the Gatsby app in `frontend/`. Gatsby keeps running on
`GATSBY_PORT`. This folder is phase 0 of the Next.js migration: one page,
one detail route, and three API routes, on the current Next.js major.

## Run

Set `NEXT_PORT` in the root `.env` to a free port. Then:

```bash
cd frontend-next
npm install
npm run dev
```

Credentials are read from the root `.env`, then from
`frontend/.env.development`. `GATSBY_DRUPAL_BASE_URL` still wins when it
is set. `npm run dev` trusts the mkcert CA (`MKCERT_CA`, or `mkcert
-CAROOT`) so Node can call Drupal over HTTPS, the same way `start.ps1`
does.

Open `/stories`. Each session title links to that story's Drupal path.
`app/[...slug]` asks `route(path:)` which entity the path is and renders
a story. That only works for bundles with `routes_enabled`; `story` has
it set in the compose config. A path with no alias (`/stories/<id>`)
falls back to `node(id:)`.

## Included

- Chronicle index, grouped by campaign, fetched on each request.
- Story reader: processed body, hooks, party portraits, previous and next.
  Previous and next follow session number across the first 100 stories,
  the same cap the Gatsby pages use.
- `GET /api/job-status`
- `GET` and `POST /api/handoff-run` (live run ids sit on `globalThis`)
- `POST /api/generate-story`, streamed with `res.write`

## Left on Gatsby for later phases

- The campaign switcher. This index lists every campaign.
- Narration and the story image wizard.
- The rest of the console and the public pages.

## Versions

Pinned in `package.json`: Next.js 16.5.1 and React 19.3.1.
