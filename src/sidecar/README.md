# Sidecar — Search & Spotlight Service

A small FastAPI microservice that imports the Python engine in-process and
exposes a couple of HTTP endpoints the
[Gatsby frontend](../../frontend/README.md) calls. It exists so the frontend can
use engine logic (query normalisation, spotlight scoring) without bundling
Python into the browser.

See [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) for where the sidecar
sits in the three-tier system.

---

## Run it

```bash
python3 run_sidecar.py        # from the project root
```

Host, port, log level, and reload come from config (`src/config/`) /
environment — `SIDECAR_HOST` and `SIDECAR_PORT`. `start.sh` launches it in the
background (logs to `.sidecar.log`).

`SIDECAR_BIND_HOST` (a launch knob read in `run_sidecar.py`, like
`SIDECAR_WORKERS`) overrides the interface uvicorn listens on without changing
the address clients dial. Bind every interface so the DDEV web container can
reach the sidecar over its host gateway for queued AI jobs; set
`SIDECAR_SECRET` alongside it, since the service is then reachable beyond
loopback (every route except `/health` then requires `X-Sidecar-Secret`).

---

## Endpoints

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET | `/health` | Readiness probe (no auth) |
| POST | `/search/parse-query` | Normalise a natural-language search query for the Milvus index |
| POST | `/eval/spotlight` | Compute spotlight scores for a campaign's characters |
| POST | `/character/build-from-template` | Derive a full character sheet (HP, proficiency, saves, class features, spell slots) from class + level + ability scores |
| POST | `/character/resolve-background` | Resolve a background's granted data (ability options, origin feat, skills, fixed tools, gold, equipment) from the rules wiki (`RAG_RULES_BASE_URL`). A "choose one kind of Musical Instrument / Gaming Set / Artisan's Tools" proficiency is returned as a `tool_choices` group (category sublist), not a literal tool |
| POST | `/spells/lookup` | Resolve a spell's stat block (level, school, casting, range, components, duration, concentration, ritual, description) from `spell:{slug}` pages at `RAG_RULES_BASE_URL` |
| POST | `/character/skill-plan` | Derive the class + species/subspecies plan for the skills step: granted skills/tools + skill/tool choice groups, **granted languages** (Common, plus any class feature named after a language such as Druidic / Thieves' Cant) + a language choice (2), the class **equipment** A/B choices (items vs gold), and the **subclass** choice (level + options). The class portion comes from the `class` taxonomy (`class_grant` paragraphs) and falls back to the JSON template + rules wiki; `source` reports which was used |
| POST | `/character/equipment/describe` | Resolve prose descriptions and item types (weapon/armor/item) for equipment names from the rules-wiki (`RAG_RULES_BASE_URL`) equipment catalogue, so created item nodes get an accurate description and type |
| POST | `/character/arc/story` | Analyse a single story into one arc data point (one model call). The frontend loops this once per story so no request runs long enough to trip the fetch timeout |
| POST | `/character/arc/aggregate` | Aggregate the per-story data points into the full arc (direction, stage, summary, metric series, relationships, goals) via `aggregate_arc` over the distilled per-story summaries |
| POST | `/character/arc/synthesize` | Synthesize an arc summary, relationships, and goals from the per-story analysis **texts already stored** on the `character_analysis` node (not raw stories), on the creative model profile. This backs crash-safe resume: a re-run skips stories already persisted and this reads their stored prose instead of holding every story in memory |
| POST | `/character/arc` | Single-shot arc analysis (all stories then aggregate) via `analyze_character_arc` on the `fast` model profile; `disable_thinking` keeps qwen3 from leaving the JSON content empty. Prefer the two-step `/story` + `/aggregate` path for many stories |
| POST | `/relations/suggest` | Suggest one subject's story-arc relationships (one model call). Needs an **instruct** model (`RELATIONS_PROFILE`, default `creative`): a local "thinking" model spends its whole budget reasoning and returns empty content |
| POST | `/relations/merge` | Merge the per-subject batches into one set, collapsing reciprocal pairs (A->B and B->A are one bond); stronger tier wins, then the longer note |
| POST | `/arc-draft/propose` | Propose the story arc a campaign's played sessions add up to, from its stored session recaps (never the story bodies, which will not fit a local context). One model call; returns `{ draft: null }` rather than failing when nothing usable comes back. Needs an **instruct** model (`ARC_DRAFT_PROFILE`, default `creative`) for the same reason `/relations/suggest` does |
| POST | `/arc-draft/npcs` | Read the NPC cast a campaign's played sessions name, each with a one-line role and a `known` flag saying whether a character already carries that name. A separate call from `/arc-draft/propose`: asking one prompt to both write an arc and enumerate a cast gets a worse answer at both |
| POST | `/character/portrait` | Generate a character portrait with local **ComfyUI** (Stable Diffusion) from the character profile, returning a base64 PNG plus the seed, prompt, and `alt` text. Disabled unless `COMFYUI_ENABLED=true`; returns 503 when disabled, unconfigured (`COMFYUI_CHECKPOINT`), or unreachable, and 500 when generation fails. Optional `seed` reproduces a render; optional `width`/`height` suit an SD 1.5-class checkpoint (the defaults are SDXL-sized). Optional `reference_image_url` (+ `identity_weight`, 0-1.5, default 0.8) conditions the render on an existing portrait via IPAdapter so it stays recognisably the same character - requires the ComfyUI-IPAdapter-plus nodes plus `COMFYUI_IPADAPTER_MODEL` and `COMFYUI_CLIP_VISION`, and degrades to text-to-image (never an error) when any of that is missing or the reference cannot be fetched; the response's `used_reference` reports which path ran. ComfyUI models are unloaded (`/free`) after every run because this box is CPU-only and a resident checkpoint is the top OOM risk |
| GET | `/story/staging` | List the named settings and moods a scene can be staged with, each with the caption it composes to. Served rather than hardcoded in the console so a name the console offers and the renderer does not know cannot fall through to free text and quietly render something else |
| POST | `/story/stage` | Draw the staging as a skeleton before any render is paid for. Takes the cast, the shot and any placements; returns the openpose PNG plus each placement with the box it produced, so the console can hit-test a drag without reimplementing the layout. The same placements ride on `/story/scene`, so what was previewed is what gets painted - including each figure's stance, facing and turn direction, which the preview used to ignore, and an unposed character is dealt the same default stance the renderer would deal it. A placement's `limbs` (`[{joint, x, y}]`, a list so it survives Drupal's job payload) moves individual joints after the turn; each response placement carries a `skeleton` with every draggable joint as drawn, which the console places its joint handles from |
| POST | `/story/events` | Chunk a story body and extract 6-12 selectable visual moments (`title`, `one_line`, `excerpt`). Never sends the whole story in one prompt. Optional `roster` names help the model stay on people Drupal already knows. Needs an **instruct** model (`STORY_IMAGE_PROFILE`, default `creative`) for the same reason `/relations/suggest` does; the same client backs `/story/scene`'s shot analysis |
| POST | `/story/scene` | Analyse one picked excerpt (setting, action, mood, named people), then render a **768x512** DreamShaper scene. Up to two IPAdapter leads, then staggered ReActor face swaps for remaining likenesses, with `POST /free` between ComfyUI steps. ReActor is optional: if `COMFYUI_REACTOR_SWAP_MODEL` is unset the scene still ships, and `used_ipadapter` / `swapped_faces` report what actually ran. Timeout is `COMFYUI_SCENE_TIMEOUT` (default 1800s). Accepts `shot` (wide/full/medium/close) and `angle` (front/three_quarter/side/behind); anything but `behind` bans rear views in the negative, without which every render came back as backs walking away. Likeness needs `COMFYUI_SCENE_IPADAPTER_MODEL` (a **face** adapter); the full-image `COMFYUI_IPADAPTER_MODEL` is never used here because it redraws the reference portrait instead of composing a scene. Also accepts `setting` and `mood` (a name from `/story/staging` or free text) and a per-person `action`; each overrides what the shot analysis wrote and is ignored when blank, so an unstaged scene renders exactly as before. With `COMFYUI_RESTART_AFTER_SCENE=true` the sidecar restarts ComfyUI once the render is off it, before returning: ComfyUI keeps the memory a render grew until the process ends, so the next job would otherwise start with none. Only ever applies to a ComfyUI this host started (`COMFYUI_DIR` set); a shared or remote instance is never touched, and a failed restart is logged rather than turning a finished render into an error. Returns base64 PNG plus seed, prompt, alt |
| POST | `/fgu/sessions` | List the played sessions in an FGU campaign's chat log (`{ campaign }` -> dates with fight, scene and event counts, newest first). The log is `chatlog.html` in the FGU campaign folder of that name under `FGU_CAMPAIGNS_DIR`; a name that is not a plain folder there is refused. 404 when the folder or log is missing |
| POST | `/fgu/beat-sheet` | One session (or `fight` N) of that log as a beat sheet: outcomes in words, no dice, never DM whispers or table talk (`src/fgu/`). `party` names the player characters for logs where the GM rolled all initiative. 404 for a missing log or date, 400 for a fight number the session does not have |
| POST | `/lore/lookup` | What one campaign's world says about a page (`{ campaign, page }`): the table's world note, if any, then the opening section of the campaign's lore wiki page (`src/ai/campaign_world.py`). The console's campaign screen uses it to try a lookup. 404 when the campaign cannot be read or nothing covers the page |
| POST | `/tts/speak` | Synthesise text to speech with a Piper voice + speed, returning `audio/wav` (used by the character consultation's speak button and story narration clips; requires the `piper-tts` package). An optional `pitch` (semitones) is applied as a post-process with `sox` (Piper has no pitch control); pitch is skipped when `sox` is not on `PATH` |
| POST | `/tts/segment` | Split story text into multi-voice TTS segments (dialogue detector + character voice map). Returns ordered `{ text, speaker, voice_id, speed, pitch }` clips for the frontend to synthesise sequentially via `/tts/speak`. Narrator clips use British `en_GB-alan-medium` at speed `0.88` / pitch `0` (see `get_narrator_*` in `src/utils/piper_tts_client.py`). Does not run Piper itself |

Request/response shapes are defined as Pydantic models in
[models.py](models.py). Query normalisation logic is in
[query_parser.py](query_parser.py); spotlight scoring delegates to
`src.stories.spotlight_engine.SpotlightEngine`. The character build endpoint
reuses `src.characters.character_template.build_character_data_from_template`
and resolves class, species, and subspecies abilities (name, rules text, level,
source type) via the reusable `src.ai.abilities_rag` service, which scrapes the
rules wiki at `RAG_RULES_BASE_URL`.

The rules routes (`/character/build-from-template`, `/character/resolve-background`,
`/character/skill-plan`, `/character/equipment/describe`, `/spells/lookup`)
take an optional `campaign`: a campaign with its own rules wiki is resolved
against that wiki instead of `RAG_RULES_BASE_URL`.

### Authentication

If `SIDECAR_SECRET` is set, every request except `/health` must send a matching
`X-Sidecar-Secret` header. When `SIDECAR_SECRET` is unset, all requests are
allowed.

Always set it. The sidecar binds every interface (`SIDECAR_BIND_HOST`) so the
DDEV container can reach it, so an unset secret leaves it open to the whole
network. Put the same value in the root `.env` and in the DDEV web container
environment. Both clients send it: Drupal's `SidecarClient` and every Gatsby
`/api` function, via `sidecarHeaders()` in `frontend/src/utils/sidecar.ts`.

### Model profile API keys

Profile calls (`ai_profiles.build_profile_client`) send the first key that is
set: the profile's own `AI_CREATIVE_API_KEY` / `AI_FAST_API_KEY`, then
`OPENAI_API_KEY`, then `OLLAMA_API_KEY`. The Ollama key is only a placeholder,
so it comes last and never replaces a real hosted key. Separate profile keys let
the creative and fast profiles use different hosted providers.

Every AI call in the sidecar goes through a profile, including the search
query parser (`/search/parse-query`, fast profile). A profile with no base URL
or model gives no client at all, and the caller degrades: the parser returns
the query unchanged. Nothing falls back to the OpenAI SDK's default endpoint,
so an unset `OPENAI_BASE_URL` can never send a query to the hosted API.

Queued jobs (arcs, relations, story images) get `ARC_AI_TIMEOUT`, because local
inference takes minutes. The parser answers a waiting request, so it keeps the
client's default timeout instead.

---

## Consumers

- `frontend/src/pages/search.tsx` — search, via `/search/parse-query`.
- `frontend/src/api/spotlight.ts` — spotlight scoring, via the sidecar.
- `frontend/src/api/create-character.ts` — character creation wizard, via
  `/character/build-from-template`.
- `frontend/src/api/tts.ts` — single-clip Piper synthesis, via `/tts/speak`.
- `frontend/src/api/tts-segment.ts` — multi-voice story segmentation, via
  `/tts/segment` (used by `templates/story.tsx` Narrate).

---

## Files

| File | Purpose |
| ---- | ------- |
| `app.py` | FastAPI app, middleware, routers |
| `tts_routes.py` | Piper `/tts/speak` and `/tts/segment` routes |
| `story_image_routes.py` | `/story/staging`, `/story/events` and `/story/scene` |
| `comfyui_guard.py` | Shared ComfyUI 503 checks for portrait and scene routes |
| `models.py` | Pydantic request/response models |
| `query_parser.py` | AI query normalisation |

The runner lives at the project root: `run_sidecar.py`.
