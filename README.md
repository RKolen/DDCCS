# D&D Character Consultant System

An AI-assisted toolkit for running Dungeons & Dragons campaigns — characters,
NPCs, stories, items, monsters, sessions, and campaign tracking — with AI
consultation, story generation, character portraits, multi-voice narration,
RAG-backed lore, and semantic search. It runs entirely on local models by
default, and points at a hosted LLM endpoint if you would rather.

The project is a **three-tier application**. A user does everything from the web
frontend; the Python engine does the heavy lifting; Drupal stores the truth.

```text
  Gatsby frontend  -->  Drupal CMS (source of truth)  <--  Python engine
  (what users use)      (content database, GraphQL)        (AI, RAG, sync)
                                   ^
                DDEV hosts Drupal + Milvus + Solr; the host runs
                Ollama, ComfyUI, Piper, the sidecar, and the job queue
```

> This project began as a Python CLI (tagged `v1.0.0`). It has since moved to
> the three-tier model above; **the interactive CLI is deprecated** and likely
> no longer runs end to end. New work targets the frontend. The full story is in
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Architecture at a glance

| Tier | Lives in | Role |
| ---- | -------- | ---- |
| **Frontend** | [`frontend/`](frontend/) | Gatsby + React UI; the primary interface. Reads Drupal over GraphQL, writes and calls AI via serverless functions. |
| **Drupal CMS** | [`drupal-cms/`](drupal-cms/) | Headless content store and single source of truth; exposes content over GraphQL. |
| **Python engine** | [`src/`](src/) | AI client, RAG + Milvus semantic search, validation, calendar/timeline, spotlight, and Drupal sync; also runs the search sidecar. |

Anything the old CLI did is now reachable from the frontend — see the
[capability map][capmap] in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

[capmap]: docs/ARCHITECTURE.md#capability-map-cli-feature---where-it-lives-now

---

## Documentation map

| Doc | What it covers |
| --- | -------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The three tiers, data flow, runtime services, source-of-truth rules |
| [docs/FRONTEND_QUICKSTART.md](docs/FRONTEND_QUICKSTART.md) | **Start here** — get everything running and use it from the frontend |
| [frontend/README.md](frontend/README.md) | Frontend layout, pages, serverless functions, env vars |
| [src/README.md](src/README.md) | Python engine package structure and commands |
| [src/sidecar/README.md](src/sidecar/README.md) | The FastAPI search/spotlight sidecar |
| [docs/DRUPAL.md](docs/DRUPAL.md) | Drupal content types, GraphQL exposure, sync flow |
| [docs/HANDOFF_WORKER.md](docs/HANDOFF_WORKER.md) | Steps an agent CLI follows to work a job handed off from the console |
| [drupal-cms/AGENTS.md](drupal-cms/AGENTS.md) | Drupal/DDEV/PHP rules and the source-of-truth policy |
| [AGENTS.md](AGENTS.md) | Project-wide engineering standards (Python, tests, conventions) |
| [tests/README.md](tests/README.md) | Test suite |

---

## Quick start

The primary path is the frontend. Full instructions (prerequisites, env files,
indexing) are in [docs/FRONTEND_QUICKSTART.md](docs/FRONTEND_QUICKSTART.md).

```bash
# 1. Configure environment
cp .env.example .env                              # shared service credentials
cp frontend/.env.example frontend/.env.development # frontend site/browser settings

# 2. Start Drupal (+ Milvus, Solr), the sidecar, the AI job queue, and Gatsby
./start.sh --no-cli

# 3. Seed the semantic index, then open the app
python3 -m src.cli.dnd_consultant --reindex
#    Frontend: http://localhost:$GATSBY_PORT
```

### Legacy CLI (deprecated, `v1.0.0`)

```bash
python -m src.cli.dnd_consultant   # interactive menu; may not run end to end
```

The `--reindex` and `--milvus-status` flags are still used as engine utilities;
the interactive menu is not maintained. `--sync-drupal` was removed with the
JSON:API push path - Drupal content is written over GraphQL from the frontend.

---

## What the system does

### Content and campaign management

- **Characters & NPCs** — profiles with class, lineage, abilities, personality,
  AI and voice settings. NPCs are character records flagged by type.
- **Stories** — write or AI-generate session narratives; read them per campaign,
  with AI session recaps and a synthesized campaign overview.
- **Items, monsters, spells** — registries including homebrew content.
- **Campaigns & party** — group characters, track session history.
- **Search** — natural-language search over all content via a Milvus vector
  index and a query-parsing sidecar.

### AI features

No cloud service is required: the default setup runs every model on this
machine, and nothing heavy runs inside DDEV. The chat/story endpoint is
OpenAI-compatible, so a hosted service can stand in for the local one; portraits
and narration are local services either way.

- **Consultation & story generation** — talk to a character in voice, or
  generate a session narrative from your beats (any OpenAI-compatible model;
  local Ollama by default).
- **Character arc analysis** — read a character's whole story history into an
  arc: direction, stage, metric trend lines, relationships, and goals.
- **Portrait generation (ComfyUI)** — generate a character portrait from the
  profile, edit the prompt that drives it, enhance that prompt with a model, or
  run **image -> prompt** to describe an existing portrait back into words. The
  result is stored as a real media entity on the character, and any portrait in
  the library can be reassigned instead of regenerating.
- **Voice narration (Piper TTS)** — read a story aloud with **multiple voices**:
  dialogue is segmented by speaker and each character narrates in their own
  configured voice, pitch, and speed.
- **RAG, spotlight, calendar/timeline** — rules- and lore-aware retrieval,
  spotlight scoring, and in-world date tracking from the Python engine. Each
  campaign reads its own world's wiki, and your own world notes win over it
  where your table's world departs from the published lore.

Because a CPU model run takes minutes, the long jobs (portraits, arc analysis,
story generation, session summaries) are **queued and run one at a time** on the
host, tracked in the console's activity rail — start several and walk away. What
a job generates is never applied behind your back: the activity row links back
to the screen where you accept or discard the result.

### Local or an agent

Local-first is the default and stays the default: every model runs on this
machine and nothing leaves it. On a machine where you opt in
(`GATSBY_AGENT_HANDOFF=true`), a **Write with ...** switch lets a job be
**handed off to an agent CLI** running on your own plan instead.

This is a workflow you drive, not a cloud backend. With `AGENT_CLI` set, the
console asks first - a popup naming the session it is about to start, the
action, campaign and characters - and on **Agree** starts the agent CLI
itself, in the background with no window, allowed only to run the hand-off
commands and write its result to a temp folder; its progress shows in the
console. Without it, the console queues the job and gives you the command
(and, if the agent has one, opens it with the command typed in); nothing
happens until you start it. Either way the agent works
the job from the same prompt the local model would get and hands the result
back to the console's usual review screen. The app holds no API key and does
not turn a subscription into API access.

Which agent is a per-machine setting: its name, the command that works a job,
and the link that opens it (`GATSBY_AGENT_NAME`, `GATSBY_AGENT_COMMAND`,
`GATSBY_AGENT_OPEN_URL`). The steps are in an agent-neutral guide,
[docs/HANDOFF_WORKER.md](docs/HANDOFF_WORKER.md). **Only Claude Code has been
tested**; another agent CLI that can run shell commands should work with small
changes.

Both runners share one job system: the same queue entity, payload, result
shape, and review flow, and a failed hand-off can be retried on the local
models with one click. Story generation is wired through it, and portraits
and scene illustrations can be handed to an image-capable agent on a machine
that sets that up. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (channel 5).

### What it looks like

Characters in the console, with portraits generated locally through ComfyUI:

![The console's character list showing three characters with locally generated
portraits](docs/images/console-character-portraits.png)

It does **not** automate gameplay, roll dice, or run sessions for you — it
assists your storytelling and bookkeeping.

---

## Repository layout

```text
frontend/      # Gatsby + React frontend (primary UI)
drupal-cms/    # Headless Drupal CMS (source of truth)
src/           # Python engine (AI, RAG, validation, sync, sidecar, CLI)
game_data/     # Local JSON content (characters, campaigns, npcs, items)
docs/          # Project documentation (this map)
plans/         # Implemented feature design docs (historical)
tests/         # Engine test suite
start.sh       # Brings up Drupal + sidecar + Gatsby + AI job queue (+ ComfyUI when enabled)
```

---

## Prerequisites

- DDEV (Drupal + Milvus + Solr), Node.js 18+, Python 3.8+, mkcert.
- `pip install -r requirements.txt` for the engine and sidecar. This also
  installs **Piper TTS**, whose `.onnx` voices live in
  `game_data/piper/voices/`.
- **An OpenAI-compatible LLM endpoint** (`AI_CREATIVE_BASE_URL` + a key) for
  chat, story generation, and arc analysis — a cloud service works. The default
  is **Ollama on the host**, which is what keeps everything local and free; run
  it on the host, never in DDEV, where heavy models double-load and crash the
  box.

Optional, per feature:

- **`sox`** — pitch control for narration; Piper itself has none, so without it
  voices still play, just without a pitch offset.
- **ComfyUI** — portrait generation, installed at `COMFYUI_DIR` in its own venv
  with a Stable Diffusion checkpoint. Off unless `COMFYUI_ENABLED=true`; the
  console shows the reason rather than breaking when it is missing.
- **An agent CLI on a plan that includes it** — only for handing jobs off to
  an agent ([Local or an agent](#local-or-an-agent)). Tested with **Claude
  Code** (with a Claude plan that includes it; `AGENT_CLI=claude` in `.env`
  lets the console start its sessions in the background, and the VS Code
  extension is only needed for the one-click open fallback); other agent CLIs
  should work with small changes. Off unless `GATSBY_AGENT_HANDOFF=true` is
  set in `frontend/.env.development`; without it every job runs on the local
  models and no agent is needed.

Two features do assume **Ollama's native API** rather than the OpenAI-compatible
one: image-to-prompt vision (`/api/generate` with a `num_ctx` cap) and unloading
a resident model before ComfyUI loads its checkpoint. Both are optional — the
rest of the system runs against any compatible endpoint.

Piper and ComfyUI are reached over HTTP through the sidecar (`/tts/speak`,
`/character/portrait`), so a different voice or image engine means a new client
behind those endpoints — the frontend, Drupal, and the job queue never name the
engine. The clients themselves are engine-specific, so it is a seam, not a
drop-in switch.

See [docs/FRONTEND_QUICKSTART.md](docs/FRONTEND_QUICKSTART.md) for details.
