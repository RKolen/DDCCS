# Frontend — D&D Campaign Console

The Gatsby frontend is the primary interface to the system. A user manages
characters, NPCs, stories, items, monsters, party, and search from here without
ever logging into Drupal. It reads content from Drupal over GraphQL and performs
writes and live AI through its own serverless functions.

- **Get it running:**
  [docs/FRONTEND_QUICKSTART.md](../docs/FRONTEND_QUICKSTART.md)
- **Architecture context:** [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- **Agent coding rules:** [CLAUDE.md](CLAUDE.md)
- **Design system:** [DESIGN.md](DESIGN.md)

---

## Stack

| Tool | Version | Purpose |
| ---- | ------- | ------- |
| Gatsby | 5.x | Static site generator, dev server, serverless functions |
| React | 18.x | Component rendering |
| TypeScript | 6.x | Strict type safety |
| gatsby-source-graphql | 5.x | Stitches the remote Drupal `graphql_compose` schema into Gatsby |
| gatsby-plugin-image / sharp | 3.x / 5.x | Optimised images |
| lucide-react | 1.x | Icon set |

### Security overrides

Gatsby 5 pins vulnerable versions of several transitive dependencies and has no
newer release that drops them. `overrides` in `package.json` forces patched
versions instead. Each one was checked against a full `gatsby build` (identical
page data) and `gatsby develop`.

Left alone on purpose, because their only fixed versions are ESM-only and
Gatsby `require()`s them: `decode-uri-component` and `file-type`. Also left
alone: `@parcel/reporter-dev-server`, since overriding it would split Gatsby's
Parcel versions. Ignore `npm audit fix --force`: it "fixes" Gatsby by
downgrading `gatsby-source-graphql` to 2.x.

When Gatsby is updated, try deleting each override and re-run `npm audit`.

### Patched Gatsby (`patches/`)

`patches/gatsby+5.16.1.patch` (applied by `patch-package` on `npm install`)
fixes a memory leak in `gatsby develop`: the functions middleware cleared each
function from Node's `require` cache and re-required it on every request, and
the parent module kept every old copy alive. The console polls
`/api/job-status`, so the dev server ran out of memory in about two hours.
Patched, a function is reloaded only when its compiled file changes, and the
stale copy is unhooked so it can be collected; 600 calls now leave memory
flat. When Gatsby is upgraded, check whether upstream fixed this, then
re-create or drop the patch.

The activity drawer also polls every 15 seconds instead of every 3 while no
job is queued or running.

---

## Project layout

```text
frontend/
|-- gatsby-config.ts      # Plugins; bridges root .env vars; sets the GraphQL URL
|-- gatsby-node.ts        # createPages for character/story/item/monster/spell templates
|-- gatsby-browser.ts / gatsby-ssr.ts
`-- src/
    |-- api/              # Gatsby serverless functions (writes + live AI)
    |-- components/
    |   |-- atoms/        # Smallest UI units
    |   |-- molecules/    # Atoms combined
    |   |-- organisms/    # Self-contained sections
    |   |-- templates/    # Page layout shells (no data)
    |   |-- console/      # Admin/console screens (create, edit, validate, forge)
    |   `-- layout/       # Global chrome: topbar, campaign state, activity log
    |-- pages/            # Gatsby pages (run GraphQL page queries)
    |-- templates/        # Per-node detail templates (built by gatsby-node.ts)
    |-- types/            # Shared TS interfaces (Drupal shapes, query results)
    |-- utils/            # Helpers
    `-- styles/           # tokens.css + global / module CSS
```

### Pages (`src/pages/`)

| Page | Purpose |
| ---- | ------- |
| `index.tsx` | Campaign dashboard / landing |
| `characters.tsx` | Character roster |
| `npcs.tsx` | NPC roster (character nodes filtered by type) |
| `stories.tsx` | Story list |
| `campaign-reader.tsx` | Continuous campaign story reader |
| `items.tsx` | Item registry |
| `spells.tsx` | Spell compendium (level-grouped index over `taxonomy_term.spells`) |
| `monsters.tsx` | Monster list |
| `party.tsx` | Party / campaign membership management |
| `search.tsx` | Search (backed by the sidecar) |
| `404.tsx` | Not found |

### Templates (`src/templates/`)

Per-node detail pages generated in `gatsby-node.ts`: `character.tsx`,
`story.tsx`, `item.tsx`, `monster.tsx`, `spell.tsx` (each with a
co-located `.module.css`).

### Editing a character

`characters/edit` (and its NPC twin `npcs/n-edit`) is the one place a character
record is edited — `CharacterEditScreen.tsx`, built from the field primitives in
`components/console/FieldEditors.tsx` and writing through
`api/update-character-profile.ts`.

Three field groups are **not** editable there; the screen shows a card with a
button to the screen that owns them:

| Group | Owner screen |
| ----- | ------------ |
| Portrait | `characters/ascii` — Portrait Studio |
| Voice | `characters/consult` — voice picker with live preview |
| Arc analysis | `characters/arc` — Character Arc Analysis |

Notes on behaviour worth knowing before changing this screen:

- **The player roster is scoped to the active campaign; the NPC roster is not.**
  `rosterForScreen()` in `ConsoleContext.tsx` skips campaign scoping entirely in
  `npcMode`, because an NPC carries no `field_campaign` and never joins a
  campaign's `currentParty` — scoping NPCs by campaign empties the roster
  outright. NPCs are shared across campaigns by design, and there is
  deliberately no `npcsForCampaign()`. `CharacterListScreen` and
  `CharacterDetailScreen` make the same carve-out inline.
- **The deep-link pin escapes campaign scope but not PC/NPC scope.**
  `rosterForScreen()` resolves `pinnedId` against the roster the screen asked
  for, so a `?char=` link to a player character cannot surface in the NPC editor
  after a section switch.
- **The route sets `npcMode`, not the inherited context.** `npcMode` persists in
  `ctx` across section switches, so every `characters/*` screen pins it to
  `false` and every `npcs/*` screen to `true`. A screen that just forwards `ctx`
  renders whichever roster the operator happened to visit last. Switching
  sections in the sidebar also resets `charIdx` and drops the deep-link pin,
  because an index into one roster means nothing in the other.
- **Jumps translate the index.** The handoff buttons compute the target's index
  in *that screen's* roster, because this screen's roster is campaign-scoped and
  the Portrait Studio's is not.
- **NPCs use the same screens** with `npcMode` set. `field_recurring` gates how
  much of the form an NPC gets: off, the stat-oriented groups are hidden; on, it
  gets the full character profile.
- **The Antagonist group is the NPC-only one** — Recurring, encounter tactics,
  defeat conditions, lair actions, legendary actions and regional effects. It is
  shown whenever the form's record type reads NPC, and starts expanded when the
  record was already saved as one, since it is what the NPC editor is for.
- **Faction and Key traits sit together in Roleplay** — taxonomy fields backed
  by the `factions` and `traits` vocabularies, offered to player characters and
  NPCs alike. Both are ungated by `field_recurring`, matching the group they sit
  in.
- **Multi-value text fields are one row per Drupal delta.** Values arrive
  normalised by `utils/richTextToLines.ts`, which strips legacy HTML and splits
  a delta holding several entries into several rows.
- **Campaign, record type and source flag are editable** in the Identity group.
  The campaign select is built from the same `termCampaigns` list the campaign
  switcher uses. Switching the record type between Player character and NPC
  moves the record between the Characters and NPCs rosters on the next build;
  the form reveals or hides the NPC-only groups straight away, while the handoff
  buttons keep pointing at the roster the record was last built into.
- **Ability scores are editable in Vitals**, sent as a partial map of only the
  abilities that changed. A blank box means "leave that score as it is" — the
  write path cannot clear a score.

### The character list card

`characters/list` (and `npcs/n-list`) shows each record as a `.char-card`:
portrait, name, nickname, then class — with subclass in brackets, and each
class's own level when the character is multiclassed — followed by species and
heritage, background, and pronouns, with AC and HP in the card footer.

Classes come from the `characterClasses` paragraphs, mapped in
`utils/buildConsoleData.ts` into `DrupalCharacter.classes`, with the first one
also flattened onto `characterClass` for the many one-line summaries that show a
single class. Only `index.tsx` queries them; the narrower console routes
(`/party`, `/characters`, `/npcs`) leave the list empty.

### Deep links into the console

`/?section=<id>&item=<id>&char=<uuid>` opens the console on a given screen with
a character selected — this is how the "Edit character" button on
`/character/pc/...` and `/character/npc/...` works. `index.tsx` validates the
section and item against `MENU_DATA` and falls back to the default landing
screen if they do not match.

Valid `section` ids are `characters`, `stories`, `npcs`, `items`, `spells`,
`monsters`, `config`, `model`, and `tools`; the console lands on `stories` when
no section is named. There is no longer a `read` section — it held four menu items backed
by one unique screen, with `r-story`/`r-session` pointing at the same component
and `r-char` duplicating `characters/view`. Its two real destinations moved to
`stories/read` (story reader) and `characters/development` (development log).
This is console IA only: the public reader at `/stories/` and
`src/templates/story.tsx` is a separate surface and is unchanged.

`stories/read` now renders the story itself, in the same unfurling chronicle
scroll the story page uses — the markup moved into
`src/components/molecules/StoryScroll.tsx` and both surfaces render it, so the
console cannot drift from the public page. The scroll stays **furled by
default** on both: the unfurl is a deliberate flourish, not friction. Its
`onUnfurl` fires on the opening edge only, which is where a scroll sound goes
when there is one. The body is fetched per story through `story-body.ts`
rather than carried in the console's page data, and the old "Read full story"
link is gone — there is nothing left to go elsewhere for.

`stories/world` (`CampaignWorldScreen`, "Campaign World & Lore") sets up the
world the active campaign plays in, read and written live through
`campaign-world.ts`. Lore is looked up per campaign, most specific first: the
table's **world notes** (its own version of a place, faction or topic, which
wins over the wiki), then the campaign's **lore wiki** (or none, for a homebrew
world), then the `.env` default (`RAG_WIKI_BASE_URL`). A campaign can also set
its own **rules wiki**; character creation and the spell lookup pass the active
campaign so it is used. "Try a lookup" runs the same lookup a hand-off session
does.

`spells` was promoted out of `stories/spells` into a top-level section
with its own `/spells/` topbar link — a compendium is not a property of a
story. Console actions: `sp-list` (filterable vault), `sp-read` (the same
parchment sheet as `/spells/{title}`), `sp-search` (rules-wiki lookup +
import, AI), `sp-create` (homebrew form). Writes go through
`create-spell.ts` (`createSpell`, a `taxonomy_term.spells` upsert) and
`lookup-spell.ts` (sidecar `/spells/lookup`).

---

## Data layer

### Reads — GraphQL (Drupal)

`gatsby-source-graphql` stitches Drupal's `graphql_compose` schema into Gatsby
under the `drupal` field. The endpoint is `${DRUPAL_BASE_URL}/graphql`, set in
`gatsby-config.ts` — **not** the Gatsby dev server at `localhost:$GATSBY_PORT`,
whose GraphQL explorer (`/___graphql`) views the stitched schema for local
development only.

```tsx
export const query = graphql`
  query StoryPage($id: ID!) {
    drupal {
      node(id: $id) {
        ... on Drupal_NodeStory { title storyNumber body { processed } }
      }
    }
  }
`;
```

GraphQL field names are camelCase without the `field_` prefix (`storyNumber`,
not `fieldStoryNumber`). NPCs are **character** nodes filtered by
`field_character_type` — there is no `nodeNpcs` type (deprecated). See
[docs/DRUPAL.md](../docs/DRUPAL.md).

### Writes and live AI — serverless functions (`src/api/`)

Each file under `src/api/` is a Gatsby Function (an HTTP endpoint). These handle
everything that mutates state or calls the LLM, so the browser never holds
Drupal credentials.

| Function | Method | Talks to | Purpose |
| -------- | ------ | -------- | ------- |
| `campaigns.ts` | POST | Drupal (`createCampaign`) | Create a campaign |
| `create-character.ts` | POST | Sidecar + Drupal (`createCharacter`, `addCharacterToCampaign`) | Derive a sheet via the sidecar, enrich equipment with descriptions/types (`/character/equipment/describe`), persist a source character, clone into the active campaign |
| `resolve-background.ts` | POST | Sidecar | Resolve a background's granted data (skills/feat/abilities/gold/equipment) from the rules wiki: the active campaign's own (`campaign`), else `RAG_RULES_BASE_URL` |
| `skill-plan.ts` | POST | Sidecar | Class + species/subspecies plan for the skills step: granted + skill/tool choice groups, class equipment A/B choices (items vs gold), and the subclass choice (from the `class`/`subclasses` taxonomy, template/RAG fallback) |
| `campaign-party.ts` | POST | Drupal (`addCharacterToCampaign`) | Add a character to a campaign |
| `create-story.ts` | POST | Drupal (`createStory`, `enqueueAiJob`) | Persist a finished story (with the hooks kept in review, `hooks: string[]`), then queue a `dnd_session_summary` job for the recap and campaign overview and return at once (`summaryJobId`, or `summaryWarning` when queueing failed) |
| `create-story-arc.ts` | POST | Drupal (`createStoryArc`) | Create a story arc for a campaign (`{ campaignId, title, fields? }`). Only campaign + title are required |
| `update-story-arc.ts` | POST | Drupal (`updateStoryArc`) | PATCH an arc's fields (`{ id, fields }`); only the keys sent are written |
| `save-arc-relations.ts` | POST | Drupal (`saveStoryArcRelations`) | Replace an arc's party and/or NPC relations; returns the counts Drupal actually saved, since unresolvable pairs are skipped |
| `suggest-arc-relations.ts` | POST | Sidecar (`/relations/suggest`) | Suggest one subject's relationships (one model call) |
| `merge-arc-relations.ts` | POST | Sidecar (`/relations/merge`) | Collapse the per-subject batches into one deduplicated set |
| `run-arc-relations.ts` | POST | Self (loops the two above) | Whole-side run for the queued job, which has no browser to loop in |
| `campaign-recaps.ts` | POST | Drupal (read `TermCampaign`) | Read a campaign's stored session recaps and overview (`{ campaignId }` -> `{ campaignName, recaps, overview }`); no AI. The arc backfill starts here so it only pays to summarise what has never been summarised |
| `summarize-story.ts` | POST | Drupal (read one story) + LLM (fast model) + Drupal (`setSessionSummary`) | Summarise one stored story by id and persist the recap on its campaign (`{ campaignId, storyId }` -> `{ storyNumber, summary }`). Unlike `store-session-summary.ts` the body is fetched, not supplied, which is what a backfill has; persisting per story is what makes the run resumable |
| `draft-arc.ts` | POST | Sidecar (`/arc-draft/propose`) | Propose the story arc a campaign's played sessions add up to (`{ campaignName, recaps, party, npcs }` -> `{ draft }`). One model call over the **recaps**, never the story bodies |
| `run-arc-backfill.ts` | POST | Self (loops the three above) | Whole backfill for the queued job, which has no browser to loop in |
| `extract-story-npcs.ts` | POST | Sidecar (`/arc-draft/npcs`) | Read the NPC cast a campaign's sessions name (`{ campaignName, recaps, party, known }` -> `{ npcs: [{ name, role, known }] }`). A separate call from `draft-arc`: the NPC roster is not the cast |
| `create-npc.ts` | POST | Drupal (`createNpcStub`) | Create a minimal NPC for a campaign (name + one-line role + provenance). Returns the existing NPC when the campaign already has that name, so a rerun cannot duplicate |
| `create-spell.ts` | POST | Drupal (`createSpell`) | Create a spells-vocabulary term (homebrew or wiki import). Returns the existing term when the name already exists; fills empty stub fields only |
| `lookup-spell.ts` | POST | Sidecar (`/spells/lookup`) | Resolve an official spell's stat block from the rules wiki (the active campaign's own, when it has one) |
| `story-body.ts` | POST | Drupal (read one story) | One story's processed HTML (`{ storyId }` -> `{ title, storyNumber, body }`); no AI. Backs the console reader, which fetches per story rather than carrying every body in page data |
| `summarize-session.ts` | POST | Ollama-compatible LLM (fast model) | Summarise one story body into a concise recap (`{ storyBody }` -> `{ summary }`) |
| `campaign-overview.ts` | POST | Ollama-compatible LLM (fast model) | Synthesize per-session recaps into one "story so far" (`{ summaries }` -> `{ overview }`) |
| `update-character.ts` | POST | Drupal (`updateCharacter`) | PATCH voice settings and the image prompt |
| `update-character-profile.ts` | POST | Drupal (`updateCharacterProfile`) | PATCH the character editor's profile fields |
| `arc-story-chunks.ts` | POST | Drupal (read one story) | Split one story's body into small analysis chunks (`{ storyId }` -> `{ title, storyNumber, chunks }`); no AI. The console analyses each chunk separately so no request runs long |
| `arc-analyze-story.ts` | POST | Sidecar (`/character/arc/story`) | Analyse one story chunk into one arc data point (one model call). The console loops this per chunk with a progress counter |
| `arc-aggregate.ts` | POST | Sidecar (`/character/arc/aggregate`) | Aggregate the collected per-story data points into the full arc (fallback path when there is no `character_analysis` node to persist to) |
| `upsert-analysis.ts` | POST | Drupal (`upsertCharacterAnalysis`) | Persist one story's analysis prose and/or the synthesized summary onto the `character_analysis` node (crash-safe, per story as each completes) |
| `get-analysis.ts` | POST | Drupal (read `character_analysis`) | Read one character's stored record (`{ storyNumbers, storyAnalyses, summary }`): `storyNumbers` is the resume signal (skip already-analysed stories); the rest backs the arc screen's stored-analysis display |
| `list-analyses.ts` | POST | Drupal (read `character_analysis`) | List every stored record (`{ analyses: [{ characterId, storyCount, hasSummary }] }`) in one call so the arc hub can show a "Synthesize summary" affordance per character card |
| `synthesize-analysis.ts` | POST | Drupal (read node) + Sidecar (`/character/arc/aggregate`) + Drupal (`saveCharacterArc` + `upsertCharacterAnalysis`) | Read the node's stored per-story **data points**, aggregate them into a full arc (real metric trend lines, direction, relationships, goals, summary), save it onto the character so the sparkline display renders, and return it — the resume-safe finish for a run |
| `delete-analysis.ts` | POST | Drupal (`deleteCharacterAnalysis`) | Discard a character's `character_analysis` node (the arc screen's Discard action) |
| `save-arc.ts` | POST | Drupal (`saveCharacterArc`) | Persist an accepted arc (direction/stage/summary + metric/relationship/goal paragraphs) |
| `generate-story.ts` | POST | Ollama-compatible LLM | Stream an AI-generated story (SSE) |
| `consult.ts` | POST | Ollama-compatible LLM | Stream an in-character chat reply for the character consultation (SSE) |
| `tts.ts` | POST | Sidecar (`/tts/speak`) | Synthesise a reply or story segment to speech (Piper, using the character's voice + speed/pitch), returns `audio/wav` |
| `tts-segment.ts` | POST | Sidecar (`/tts/segment`) | Split story text into multi-voice segments (`{ text, speaker, voiceId, speed, pitch }[]`) for sequential playback; used by the story page Narrate medallion |
| `list-character-voices.ts` | GET | Drupal (`nodeCharacters`) | Page through every character's voice id / pitch / speed (cursor loop past the graphql_compose 100-cap); used when the story Narrate button starts |
| `update-voice.ts` | POST | Drupal (`updateCharacter`) | Save a character's voice id / pitch / speed (consultation voice mini-wizard) |
| `spotlight.ts` | POST | Sidecar (`localhost:$SIDECAR_PORT`) | Spotlight scores for a party |
| `handoff-run.ts` | POST / GET | Local agent CLI (`utils/agentRun.ts`) | POST `{ jobId }` starts one hidden agent session on a queued hand-off job (only after the operator agreed in the console's popup); POST `{ jobId, notes }` resumes the session that wrote a result in review and asks it for those changes (notes: 1-2000 characters); GET `?id=` returns its progress `{ started, running, exitCode, events, resumable }`; GET with no id returns `{ available }`. Only a job id and the notes cross the route, never a command |
| `campaign-world.ts` | POST | Drupal (`campaignWorld`, `updateCampaignWorld`, `saveWorldNote`, `clearWorldNote`) + Sidecar (`/lore/lookup`) | A campaign's world, for the Campaign World & Lore screen: `read` (its lore and rules wiki, "no wiki" flag and world notes, plus the `.env` defaults an empty field falls back to), `settings`, `save-note`, `clear-note`, and `lookup` (what the world says about a page: the note, then the wiki) |
| `fgu-import.ts` | POST | Sidecar (`/fgu/sessions`, `/fgu/beat-sheet`) | "Import from FGU": `{ action: 'sessions', campaign }` lists the campaign's FGU sessions; `{ action: 'beat-sheet', campaign, date, fight?, party? }` returns one session's or fight's beat sheet (never whispers) |
| `generate-portrait.ts` | POST | Sidecar (`/character/portrait`) + Drupal (`setCharacterPortrait`) | Generate a character portrait with local ComfyUI (long, timeout-free call), then persist it onto the character's `field_image`; returns the new `imageUrl`. Accepts an explicit `positive` / `negative` prompt (blank falls back to the profile-built prompt and the standard negative), and an optional `referenceImageUrl` / `identityWeight` that keeps the character's likeness across a regeneration (IPAdapter); the response's `usedReference` says whether that was actually applied. Requires `COMFYUI_ENABLED=true` on the sidecar (503 otherwise) |
| `list-portrait-media.ts` | GET | Drupal (`mediaImages`) | List image media from the library (`{ media: [{ id, name, url, alt }] }`) for the portrait picker; `?type=character_portrait` filters by `mediaType` so the browser only receives the relevant subset (pages through the 100-cap connection) |
| `set-portrait-media.ts` | POST | Drupal (`setCharacterImage`) | Point a character's `field_image` at an existing media (no new file); returns the new `imageUrl` |
| `portrait-prompt.ts` | POST | Sidecar (`/character/portrait/prompt`) | Build a portrait prompt from the profile, or (with `enhance`) enrich the edited text via the fast model; returns `{ positive, negative }` |
| `describe-image.ts` | POST | Sidecar (`/character/describe-image`) | Image→prompt: run the local Ollama vision model (`IMAGE_TO_PROMPT_MODEL`) over an image URL, returns `{ positive }`. Slow on CPU |
| `save-image-prompt.ts` | POST | Drupal (`updateCharacter`) | Persist a character's reusable image prompt (`field_image_prompt`) |
| `enqueue-job.ts` | POST | Drupal (`enqueueAiJob`) | Queue a heavy AI job (`{ type, payload, label, runner? }`) and return its id immediately; nothing runs during the call. `runner: "agent"` hands it to an agent CLI instead of the local job loop |
| `handoff-prompt.ts` | POST | none (pure) | Build the prompt a handed-off job should be worked from (`{ type, request }` -> `{ prompt, targetWords, result, references }`). Stories use the same helper as the local runner. Portraits and scenes use `utils/imageBrief.ts` and list likeness portrait URLs in `references`. Called by `src/handoff/` from the agent |
| `job-status.ts` | GET | Drupal (`aiJob` / `aiJobs`) | Poll one job (`?id=`) or list recent ones (`?states=queued,processing&limit=`) for the activity drawer |
| `resolve-job.ts` | POST | Drupal (`resolveAiJob`) | Accept (`{ id, accepted: true }`) or discard a finished job's result. Accepting a portrait job is what points `field_image` at the render; discarding leaves the character alone and keeps the media in the library. For a story job it is bookkeeping only: the console saves the story itself |
| `requeue-job.ts` | POST | Drupal (`requeueAiJob`) | Put a stalled job back on the queue (`{ id, runner? }`); for a job whose worker died mid-run. Drupal cron does this automatically once a lease expires. With `runner` it also moves the job: **Retry locally** on a failed hand-off sends `runner: "local"` |
| `clear-jobs.ts` | POST | Drupal (`clearAiJobs`) | Delete finished jobs, clearing the activity drawer (`{ states? }` -> `{ cleared, kept }`). Terminal states only; a result still awaiting a decision is kept back |
| `run-arc-analysis.ts` | POST | own API routes + Drupal | Run a character's whole arc analysis server-side (chunk -> analyse -> persist -> synthesize); called by the queued `dnd_arc_analysis` job, which has no browser to loop in |
| `generate-story-text.ts` | POST | Ollama-compatible LLM | Non-streaming twin of `generate-story.ts` (same prompt via `utils/storyPrompt.ts`), for the queued story job |
| `store-session-summary.ts` | POST | Ollama-compatible LLM + Drupal (`setSessionSummary`) | Summarise a session, save it, and refresh the campaign overview (`utils/campaignSummary.ts`), for the summary job `create-story.ts` queues. An overview failure is reported as `overviewError`, not thrown |

`generate-story.ts` streams Server-Sent Events from
`AI_CREATIVE_BASE_URL/chat/completions`. `spotlight.ts` calls the Python sidecar
(see [src/sidecar/README.md](../src/sidecar/README.md)).

The creation wizard's class, species, and background dropdowns are a build-time
`useStaticQuery` over `termClasses` / `termSpeciesItems` / `termBackgrounds`, so
they show exactly what those Drupal vocabularies contain. Adding options from a
new sourcebook is a Drupal-side seed followed by `npm run clean` here — see
[docs/DRUPAL.md](../docs/DRUPAL.md). A background typed in by hand rather than
picked from the list is treated as homebrew and opens the definition modal.

### Story arcs

A **story arc** (`story_arc` node) is the multi-story plan a run of stories is
written against — premise, act spine, antagonist faction, party, and the
relationship web. `stories/new-series` builds one through a five-step wizard
(`NewSeriesScreen`). The arc is created in Drupal at the end of step 1 and
patched as the user advances, so a refresh costs one step rather than the whole
arc.

Supporting modules:

| Module | Role |
| ------ | ---- |
| `src/utils/arcPayload.ts` | The payload contract shared by the console and the API functions; mirrors what Drupal's `StoryArcWriter` accepts |
| `src/utils/arcMarkdown.ts` | Parses an existing arc document into fields + relations (see below) |
| `src/utils/arcRoster.ts` | Builds the PC and NPC pickers, which cannot share a filter |
| `src/utils/arcRelationsEdit.ts` | `useArcRelations()` — editing state and the single save path for both relation editors |
| `src/utils/drupalMutation.ts` | Shared credentials + mutation transport for the arc endpoints |
| `src/components/console/ArcRelationsTable.tsx` | The editable relation rows, shared by both editors |
| `src/utils/arcBackfill.ts` | Drives the backfill run for a campaign with no arc, and maps an accepted draft onto the arc payload |
| `src/components/console/ArcBackfillPanel.tsx` | The empty state's run/queue controls and progress |
| `src/components/console/ArcDraftReview.tsx` | The editable accept/discard form a drafted arc lands in |
| `src/components/molecules/StoryScroll.tsx` | The unfurling chronicle scroll, shared by the story page and the console reader. After `cleanHtml()` it wraps exact-case vault spell names as links with a hover tooltip. `SpellSheet` turns highlighting off |

**Where relations are edited.** Two surfaces, one save path:

- `stories/arcs` (`StoryArcScreen`) is the authoring surface — one campaign's
  arcs, what each is made of, the stories attached to it, and the full
  relationship web with inline add/edit/delete.
- The **Relations** tab on a character sheet (`CharacterRelationsTab`) is the
  same data from one character's side. It reads across *every* arc, so a
  recurring NPC shows their whole web rather than one arc's slice, and filters
  to the rows that character is an end of.

Editing is scoped to one arc because that is the unit `saveStoryArcRelations`
replaces. `useArcRelations()` therefore holds **both sides of the arc in full**
even when the character tab is showing a filtered subset — saving from a
character sheet must not drop the bonds that sheet never displayed. After a
save the hook keeps its own state as the truth: the page's Drupal data comes
from a build-time query and would visibly revert the write until the next
source.

**The two rosters differ.** A player character exists twice — a canonical
template with no campaign, and a clone belonging to the campaign — and the arc
must point at the clone, so `partyRoster()` keeps only clones. NPCs have no
clones yet, so the same filter would return nothing; `npcRoster()` prefers a
campaign clone when one exists and falls back to canon, which keeps working once
NPCs are cloned too.

**Markdown import.** Step 1 accepts a pasted arc document and maps it onto
fields rather than dumping it into one box. It reads the shapes the DM's notes
already use: `ACT I, ... (Levels 6-8)` as a plain line (everything before the
first ACT line is the premise, everything after is the spine), `### TIER n`
setting the tier for the `####` pairs beneath it, `#### A <-> The Epithet (Real
Name) & The Other (Other Name)` as one source against two targets, the
party-internal `### A & B - description` heading, and pair tables written as
`| A & B | description |`. Names are resolved against the campaign roster;
anything unresolved is **listed in the preview, not guessed at**, and the
operator applies the import only after seeing what matched.

### Suggesting relations

One model call per party member, not one for the whole web: a large cast is
hundreds of possible connections, too many for a single local inference pass.
The console loops `suggest-arc-relations` per subject (showing progress), then
posts the batches to `merge-arc-relations`, which collapses the reciprocal
pairs — A->B and B->A are one bond.

Two ways to run it, both ending in the same accept/reject review:

- **Interactive** (`arcSuggest.ts`, driven by `ArcSuggestButtons`) loops in the
  browser so progress is visible. A failing subject is skipped rather than
  aborting the run.
- **Queued** (`dnd_arc_relations` -> `run-arc-relations.ts`) loops on the host,
  so the tab can be closed. Its suggestions are stored as the **job's result**
  and are not written to the arc: saving replaces a whole relation side, so an
  unattended job must never overwrite bonds written by hand. Opening the job
  from the activity bar loads them into `StoryArcScreen` for review.

The suggestion model must be an **instruct** model, not a "thinking" one — see
`RELATIONS_PROFILE` in `.env.example`.

### Drafting an arc for a campaign that predates arcs

A campaign played before story arcs existed has stories but no arc, so
`StoryArcScreen` had nothing to show and relationship suggestion had nothing to
hang on — its roster and context both come from an arc. The empty state is now
the way in rather than a dead end.

`ArcBackfillPanel` runs `arcBackfill.ts`, which:

1. reads the campaign's stored recaps (`campaign-recaps`),
2. summarises every session that has none, one call each
   (`summarize-story`, which persists as it goes so a rerun resumes),
3. asks for the arc they add up to (`draft-arc` -> sidecar), and
4. asks, separately, which NPCs those sessions name
   (`extract-story-npcs` -> sidecar).

**The cast is a second question, not a second job for the same prompt.** The
NPC roster is not the cast: a campaign ported from elsewhere has stories full
of people who have no character node at all, so offering the arc only the NPCs
already on record offers it people who never appear in the story. Names that
match something on record come back `known` and are ticked into the arc; the
rest are offered for creation as stubs — a name and one line, nothing invented
— through `create-npc`. Drupal returns the existing NPC for a name the campaign
already has, so a rerun cannot duplicate them.

**Level range and target-story count are deliberately not drafted.** Both stay
fluid for the life of an arc — a campaign can plan twenty-seven stories and
write fourteen — so a model reading the past has nothing to say about them.
They are set in the arc editor, where planning decisions belong.

The draft is read from the **recaps, not the story bodies**: a campaign's
bodies run to hundreds of thousands of characters and will not fit a local
context, while its recaps fit in one call.

Two ways to run it, both ending in the same review:

- **Interactive** (`arcBackfill.ts`, driven by `ArcBackfillPanel`) loops in the
  browser so the session being read is visible. A story with no body, or one
  call the model fumbles, is skipped rather than aborting the run.
- **Queued** (`dnd_arc_backfill` -> `run-arc-backfill.ts`) loops on the host, so
  the tab can be closed. The proposal is stored as the **job's result** and
  never written: an arc is the plan a campaign's stories hang off, so an
  unattended job must not create one nobody has read. Opening the job from the
  activity bar loads it into `StoryArcScreen`'s review form.

Nothing reaches Drupal until the operator accepts. `ArcDraftReview` makes every
field editable — title, premise, act spine, antagonist faction — and the party
and cast are ticked by hand, so the arc that gets created is the one that was
read and agreed to. Discarding leaves the campaign
untouched; the recaps the run produced are kept either way, since they are
useful on their own.

Like relationship suggestion, drafting needs an **instruct** model, not a
"thinking" one — see `ARC_DRAFT_PROFILE` in `.env.example`.

### Queued AI actions

Anything that takes minutes is queued rather than held open in a request. The
console calls `enqueueJob()` (`src/utils/aiJobs.ts`), gets a job id back
instantly, and polls with `useJobPolling()`; the work runs on the host one job
at a time, so navigating away no longer loses it. Portrait generation runs this
way today (`CharacterDetailScreen`, `PortraitStudioScreen`); the arc, story, and
session-summary job types exist and are callable, but their console screens
still run those actions inline.

The right-rail activity drawer is mounted **once by `GlobalLayout`**, as a
sibling of the page content, so it is on every route rather than only the
console. `ActivityProvider` (`src/components/layout/ActivityContext.tsx`) owns
the `useJobActivity()` polling, the open/full-screen state, and the row
handlers. Two things still need the console, which has the character roster:
resolving a character id to the screen showing it, and opening a row in place
without a page load. `StatelyLedger` registers both through
`useConsoleActivity()` while it is mounted; on any other page a row instead
deep-links to `/?section=…&item=…&char=…`, which the console route resolves
against its roster.

#### Writing with an agent (hand-off)

Where `GATSBY_AGENT_HANDOFF=true` is set in `.env.development`, Settings > AI
shows a **Write with `<agent>`** switch (`src/utils/handoff.ts`; remembered per
browser). While it is on, `HandoffBanner` shows under the topbar on every
page, and the story screen's Run button reads **Hand off to `<agent>`**.

The agent is described by three settings, so no vendor is named in the code
(see `.env.example`):

| Variable | Meaning | Claude Code (tested) |
| -------- | ------- | -------------------- |
| `GATSBY_AGENT_NAME` | Name shown in the console | `Claude` |
| `GATSBY_AGENT_COMMAND` | Command that works one job; `{job}` is the id. Empty: an instruction to follow `docs/HANDOFF_WORKER.md` | `/ddccs-inbox {job}` |
| `GATSBY_AGENT_OPEN_URL` | Link that opens the agent with the command filled in; `{prompt}` is the encoded command. Empty: the command is only shown to copy | `vscode://anthropic.claude-code/open?prompt={prompt}` |

Only Claude Code has been tested; other agent CLIs should work with small
changes.

With the switch on, the story screen also drops the local cast limits: the
spotlight picker (4 pinned + 1 random, weighted by spotlight scores) becomes a
plain **party picker** with every party member ticked, no cap, and no spotlight
request. Those limits keep a small local model's prompt manageable; an agent
does not need them. Untick anyone to leave them out.

Whichever runner writes it, the story prompt (`utils/storyPrompt.ts`) carries
the records of NPCs the beats name - matched by title, first name or nickname
against the console's character list in `utils/npcMentions.ts`, limited to the
story's campaign - and rules against invention: no made-up family, history or
relationships for named characters, no made-up named places or officials, and
no one knowing what they could not know. A character with **Cryptic insight**
ticked (`field_cryptic_insight`, in the editor's Roleplay section) is the one
exception: they may drop cryptic hints, never stated facts.

**Combat to narrative** runs the same pipeline as Add new story: its combat
log is the story's beats, its style (Tight, Cinematic, Pulpy) is a line in the
prompt, and the result is reviewed and saved as a story. Both screens offer
**Import from FGU** under their beats box: it lists the sessions in the chat
log of the FGU campaign folder named like the console campaign
(`FGU_CAMPAIGNS_DIR`), and the chosen session or fight's beat sheet replaces
the box's text, with the campaign's party passed along so the player
characters are recognised even when the GM rolled all initiative. When the
beats are such a beat sheet, the prompt adds that the outcomes are fixed: how
things happen may be invented, never whether. A run with empty beats is
refused instead of queued.

Where the beats leave a plot gap the writer may fill it, but it lists each
such decision (and any lore a cryptic hint implies) after the story under a
`PROPOSED HOOKS:` line. `utils/storyHooks.ts` splits that section off; review
shows the story without it and each hook with a checkbox, unticked by default.
Accept & save sends the story and the ticked hooks to `api/create-story`,
which stores them in the story's `field_story_hooks`, one value per hook.

1. With `AGENT_CLI` set in the root `.env` (bridged as `GATSBY_AGENT_RUN`),
   **Hand off** first opens a popup saying what is about to start: one
   background session, the action, campaign and story number, length and
   characters, on the operator's own plan. **Decline** queues nothing.
2. On **Agree** the story request - built by `buildStoryRequest()`, the same
   body the local stream sends - is queued as a `dnd_story_generation` job
   with `runner: "agent"`, and `api/handoff-run.ts` starts one hidden session
   on it (`utils/agentRun.ts`): the CLI runs in the project root with no
   window, told to follow `docs/HANDOFF_WORKER.md`. Its permissions are
   passed on the command line, not read from anyone's settings: the hand-off
   CLI through Bash, and writing the result file in the run folder under the
   OS temp directory - nothing else, so it cannot edit the repository. The
   console removes the result file when the session ends.
3. The waiting view polls `GET /api/handoff-run?id=` and shows the session's
   progress (claimed the job, looked up lore, wrote the result, sent it
   back), rebuilt from its streamed output, so it survives a reload. If the
   session ends without finishing, the view says so and offers the command.
4. The agent completes the job; the screen's poll drops the text into the
   same result view a local stream fills, so review and **Accept & save** work
   exactly as before.
5. **Ask for changes**, under the hooks, appears when the result came from a
   hidden session this machine still has the id of (kept as
   `job-<id>.session` in the run folder). The notes go to
   `POST /api/handoff-run { jobId, notes }`, which resumes that session
   (`--resume`), so it remembers the prompt and its own text. It rewrites the
   story and sends it back with `src.handoff revise`; when the session ends
   the screen re-reads the job and replaces the text in review (edits made in
   the review box are lost). Accept and Regenerate wait while it runs.

Without `AGENT_CLI`, the console falls back to opening the agent's link when
one is set (for Claude Code: VS Code, with the command typed in, nothing
running until you press Enter) and always shows the command to copy.

| Variable (root `.env`) | Meaning |
| ---------------------- | ------- |
| `AGENT_CLI` | Adapter for the CLI the console starts; only `claude` exists (tested). Empty: no hidden sessions |
| `AGENT_CLI_PATH` | Full path to the CLI when it is not on PATH |
| `AGENT_MODEL` | Model for those sessions; empty uses the CLI's default |

In the fallback mode nothing works the job until you start the agent. Cancelling only stops the
screen waiting; the job stays in the activity drawer, which offers **Open
`<agent>`** while a hand-off is open (when the agent has a link) and **Retry
locally** when one failed. A story job finished while the screen was closed
(left, reloaded, or the dev server restarted) shows **Review result** in the
activity drawer: it opens the story screen with the job's text in review, and
Accept & save writes it to the campaign and story number it was written for.
Story results carry `review: pending` like the other reviewable jobs; saving
marks the job accepted and **Discard** marks it discarded, so the row goes away
and clearing finished jobs keeps an undecided story until then.

#### Rendering with an agent (image hand-off)

Where `GATSBY_AGENT_IMAGE_HANDOFF=true` is set, Settings > AI shows a second
switch, **Render with `<agent>`** (`src/utils/handoff.ts`,
`ImageHandoffToggleRow`). It is remembered on its own (`ddccs.imageRunner`)
and starts on local, so it does not move with **Write with `<agent>`**.

| Variable | Meaning |
| -------- | ------- |
| `GATSBY_AGENT_IMAGE_NAME` | Name on the switch. Empty: "agent" |
| `GATSBY_AGENT_IMAGE_COMMAND` | Command that works one image job; `{job}` is the id. Empty: follow `docs/HANDOFF_WORKER.md` |
| `GATSBY_AGENT_IMAGE_OPEN_URL` | Link that prefills the agent for a portrait or a scene; `{prompt}` is the encoded command. Cursor: `cursor://anysphere.cursor-deeplink/prompt?text={prompt}&workspace=ddccs-images` |
| `GATSBY_AGENT_EVENTS_OPEN_URL` | The same kind of link for finding events. Empty: events use the image link. Cursor: `cursor://anysphere.cursor-deeplink/prompt?text={prompt}&workspace=ddccs-pick` |

With the switch on, the portrait studio (characters and NPCs) and the story
image wizard enqueue `dnd_portrait` or `dnd_story_illustration` with
`runner: "agent"`. When `AGENT_IMAGE_CLI` is set in the root `.env`, the
console starts a hidden session and does not open Cursor. Scene pick uses
`AGENT_EVENTS_MODEL`; a portrait or a scene uses `AGENT_IMAGE_MODEL`.
Those values are Cursor CLI model ids (`grok-4.7-high`). A bracket form
such as `grok-4.7[effort=high,fast=false]` is rewritten to that id before
the session starts. The session works in the DDCCS checkout. With no image CLI, the console
opens the image link, and finding events opens the events link when one
is set. A link only prefills the chat: Cursor asks before it creates the
chat, and nothing runs until the operator sends the prompt. `workspace`
is the folder name of a Cursor window that is already open, and the
Agents window ignores it. The model on a link is whichever model that
window is set to.

The brief is prose (`utils/imageBrief.ts`): one picture, aspect 3:4 or 16:9,
who is in frame, and staging as sentences (place, pose name, facing). The
story title and its opening go on a scene prompt, because the excerpt
often does not repeat the place. It does not send a skeleton, a region
mask, a seed, or an IPAdapter weight. The
regions toggle is hidden and the payload stores `regions: false`. Dragged
joints stay on the staging canvas and are not copied into the brief. Listed
portraits are the faces. The session that claimed the job downloads them
with `python -m src.handoff references`, which shrinks each one and prints
at most five files so a sixth is not rejected. Any further faces share the
last file. A human, an elf, and a tiefling each keep their own file when
there is room, so one is not drawn as the other. It passes every printed
file, including sex, and does not draw
without those files when any were printed. A file does not change
species or height. A short species is a short adult, and a human's ears stay
round. Someone who addresses the group faces them. The image prompt
is not sent. Species and lineage are read from Drupal when the job
is claimed, so a stale console copy cannot rename them. Skin and hair
in the prompt are sampled from that portrait. Each portrait
file is that person's head, with the name printed on it, so a
creature that stood beside them is not copied into the scene. The
prompt's negative bans a subtitle, a title, and a caption. A line
about lingering behind is rewritten so that person stays in the group. Review
says whose portraits were the faces, or that
the picture was drawn from the character record when no portrait was listed.

`complete --image-file` stores the PNG through `storeHandoffImage` (media,
not attached) and completes the job in the same result shape a local render
uses. Accept and discard stay on `resolveAiJob`. With the switch off, the
ComfyUI processors render as before.

#### Results are reviewed, never auto-applied

A queued job can finish while you are on another screen, so it does not write
what it generated onto the content. A finished `dnd_portrait` job leaves the
render in the media library with `review: pending`, and the console decides:

- The activity row shows **Review result** and links to the character's screen
  (Portrait Studio for a party member, the NPC sheet for an NPC), carrying the
  job id in `ctx.reviewJobId`.
- That screen previews the render, amber-framed and labelled *not attached yet*,
  next to the portrait it would replace.
- **Accept** calls `resolveJob(id, true)` -> `api/resolve-job.ts`, which is what
  finally sets `field_image`. **Discard** changes nothing on the character; the
  render stays in the media library and can still be picked later.

`usePortraitReview()` (`src/utils/portraitProfile.ts`) owns that whole cycle -
queue, follow, pick a job back up by id, accept, discard - and both portrait
screens drive it, so neither can grow a path that attaches without asking.

#### Serverless function error handling

Every function guards **both** the `fetch` and the body read. A dropped
connection while reading a response rejects outside the fetch's `catch`, and
in `gatsby develop` an unhandled rejection kills the dev server outright -
`job-status` is polled every few seconds, so any Drupal restart used to take
the frontend down with it. Helpers that read a body inside a function the
handler already wraps in `try` are covered by that wrapper.

#### Story scene illustrations

**Generate image** on the story reader (`ReadStoryFileScreen`) and the public
story page is a queued wizard, not a fake timeout. Stories are too large for one
prompt, so the work is two jobs:

1. `dnd_story_events` posts the body to sidecar `/story/events`, which chunks
   it and returns selectable moments. With **Render with `<agent>`** on,
   this step is handed to that agent. With `AGENT_IMAGE_CLI` set, the
   console starts a hidden session on `AGENT_EVENTS_MODEL` and does not
   open Cursor. Otherwise it opens the events link when one is set, and
   the image link otherwise. The agent skims the story and returns a
   short list. With that switch off and **Write with `<agent>`** on,
   the console starts the hidden story session instead. The operator
   picks one. A later Generate image reuses moments already found for
   that story instead of extracting them again.

   Returning nothing is an empty result, never a failure. The wizard then
   offers the story's own paragraphs, plus a free-text box, so which moment
   gets drawn is always the operator's call and not the model's. The same
   passage picker is reachable from the proposal list at any time.
2. `dnd_story_illustration` posts that excerpt plus the checked cast to
   `/story/scene`. People named in the passage start ticked; the rest of
   the story's cast stays unticked. With **Render with `<agent>`** on, the
   brief tells the agent to look each named place up in that campaign's
   lore and to follow the excerpt for who is walking, who approaches, and
   who looks at whom. ComfyUI renders 768x512 DreamShaper with at most two
   IPAdapter leads, then staggered ReActor swaps. With **Render with
   `<agent>`** on, this step does not call ComfyUI: the wizard queues one
   picture from the brief, hides the regions toggle, and describes the
   staging in words. Dragged joints stay on the canvas and are not sent.
   Either way the PNG is stored pending review; **Accept** appends it to
   `field_illustrations`. Click the review
   preview to open it in `ImageLightbox`: scroll or double-click zooms (up
   to 8x, about the cursor), dragging anywhere pans, `0` resets. Zoomed, a
   backdrop click does not close it - Escape or the Close button does. It is
   portalled to `<body>`, because the wizard dialog's centring transform
   would otherwise trap a `position: fixed` overlay inside the dialog.

The activity bar links both job types to `stories / read` (`?story=` + `?job=`
off-console). Minutes-to-tens-of-minutes is expected; the browser never holds
the ComfyUI request.

Helpers live in `src/utils/storyImage.ts` and
`src/components/console/StoryImageWizard.tsx`.

Two shortcuts sit under the button, because tuning a scene means queueing the
same passage over and over:

- **Pick a passage** opens straight at the passage list, skipping step 1. The
  extraction job takes minutes of CPU inference and an operator who already
  knows the paragraph discards its answer anyway.
- **Repeat last setup** reinstates the passage, cast, likeness, per-character
  facing and action, framing, staging and placements that the last render on
  this story was queued with, landing on the cast step ready to queue again.
  **Forget** drops it.

The setup is saved per story in `localStorage` by
`src/utils/storyImageSetup.ts` when a render is queued, and every field is
validated on read so a setup written by an older build is treated as absent
rather than trusted.

#### Staging a scene

Framing (shot and camera) decides how much of the figures you see. **Staging**
decides what they are doing and where:

- **Setting** and **Mood** are single selects over
  `SETTING_OPTIONS` / `MOOD_OPTIONS`. These mirror `src/story_images/staging.py`
  and `tests/story_images/test_staging.py` fails if the two drift apart, so add
  a setting in the Python table first. **Time** is a separate select
  (`TIME_OPTIONS`): dawn through night, or from the story. An events result
  can fill it when the skim noticed the hour. **Gaze**, per person, is
  where the eyes go. "Past the others" is not eye contact, and it is
  independent of which way the body is turned.
The **staging canvas** above the cast list is the pre-render skeleton.
**Click a figure and use the arrow keys**: left and right move across the
frame, up moves further back, down brings them towards the camera, and Shift
takes bigger steps. The selected figure's exact numbers are printed under the
canvas as you go. Dragging works too, but it is the coarse tool.

**The selected figure shows its joints** - shoulders, elbows, wrists, hips,
knees and ankles. Drag a dot, or focus it and use the arrow keys (Shift for
bigger steps), to move that limb; moved joints are ringed in gold and
**Reset limbs** puts the stance back. Moves are stored on the placement as
`limbs` in the figure's own units, so they survive walking the figure further
back. They were made on one skeleton, so changing that character's pose,
facing or direction clears them. `LIMB_REACH` / `LIMB_TOP` / `LIMB_BOTTOM`
mirror `src/story_images/pose.py`, and `tests/story_images/test_staging.py`
fails if they drift.

The drag used to set a figure to the pointer's own position rather than
moving it by how far the pointer went, so grabbing a tall handle near the top
threw that character to the back of the scene on contact, and every wobble
during a sideways drag resized them. It moves by the delta now, which is also
why the keyboard had to exist: a whole figure's height of travel mapped onto
the full depth range is never going to be precise.

Further back is smaller and stands higher, which is what makes depth read as
depth rather than as a short person at your feet. The client's vertical
mapping is approximate on purpose - the sidecar owns the perspective maths and
returns the real boxes with every preview, so the editor cannot drift from the
renderer. It talks to `src/api/stage-preview.ts`, which proxies
`/story/stage`. Moves redraw once the input goes idle rather than once per
pixel, since each redraw is a round trip.

- **In front** is a number per cast member, 1 to the size of the cast. It is
  the paint order: 1 is laid down last, so a 1 comes out whole wherever two
  figures overlap. Typing a number reorders the rest rather than assigning a
  duplicate. It is separate from depth because apparent size is not distance
  here - a halfling at the front of the scene is still smaller than an orc at
  the back, so dragging the small character forward to stop them being
  swallowed made everyone else's distance wrong. The staging canvas shows the
  same number on each handle, and warns when a figure ends up more than 60%
  covered by the ones in front of it, which a skeleton preview cannot show.
- **Pose** is a select per cast member over `POSE_OPTIONS`, mirroring
  `POSE_VARIANTS` in `src/story_images/pose.py`. It is the stance the skeleton
  is drawn in, and it is the only thing that decides one: ControlNet obeys
  geometry, so a figure drawn standing to attention beats the word "walking"
  in the prompt every time. Left on "Choose for me" the renderer deals a
  stance from its rotating default, so a cast nobody posed is still not six
  identical statues.
- **Facing** is a select per cast member. The Camera control above says where
  the lens is; this says which way that one person is turned, which is the
  half that was missing - the renderer passed no angle at all, so every figure
  was painted alone on grey facing the camera and the cast came out as a row.
  Left on "From the pose" it adds nothing.
- **Turned** appears beside Facing for the two turns that have a left and a
  right. Facing says how far round someone is; it cannot say which way, so a
  cast all set to side profile faced the same way and a group being walked up
  to was drawn in single file. Front and away read the same either way, so the
  control is hidden for those.
- **Doing** is a text box per cast member, shown once they are in the shot.
  It is *what they do in this scene*, kept apart from the appearance that comes
  from their Drupal image prompt - the same elf in a tavern should not be
  holding a drawn blade because their portrait had one. It reaches the prompt
  only; use **Pose** to change the body.

Every one of these is optional. Left blank, the shot analysis fills it, so an
operator types only where they disagree with the model. Anything not in the
setting or mood list is passed through as free text and used as the place or
the tone.

**Paint each character separately** is the other control that matters, and it
defaults on above two people. Without it everyone shares one prompt and at
most two get a likeness, so a large cast loses both ways: the shared prompt
leaves about a name's worth of description each, and everyone past the second
is a face swap rather than part of the composition. A six-person scene
rendered as one character in a forest. With it, each character gets their own
prompt and their own pass - slower, and the only way they all appear.

#### Reading the drawer

- **Queued** and **Running** are separate states with separate dots. A job
  waiting for the host processor is not being worked on, and drawing it as busy
  made us chase a render that had never started.
- **Stalled** rows (`AiJob.stalled`) are jobs whose worker died. They show red
  with a **Requeue** button rather than a spinner that will never resolve.
- **Clear completed** deletes the rows in Drupal - the drawer holds no state of
  its own. It reports how many it kept back for review, and disables itself when
  there is nothing to clear.
- `useJobActivity()` returns a `refresh()` so an action that changes the list
  (clear, requeue) updates at once instead of waiting out the 3s poll.

Session-summary prompt logic (fast-model, non-streaming) lives in the
server-only helper `src/utils/aiSummary.ts`, shared by `summarize-session.ts`,
`campaign-overview.ts`, and `create-story.ts`. A gitignored one-off,
`scripts/backfill-summaries.mjs`, backfills summaries + overviews for existing
campaigns by reusing those endpoints (requires the dev server running).

---

## Environment variables

Two files load, root first:

1. **`../.env`** (project root) — shared service credentials. `gatsby-config.ts`
   loads it and bridges some values to the browser. Server-side / function use:
   `DRUPAL_BASE_URL`, `DRUPAL_GRAPHQL_TOKEN`, `AI_CREATIVE_BASE_URL`,
   `AI_CREATIVE_MODEL`, `OLLAMA_API_KEY`, `SIDECAR_HOST`, `SIDECAR_PORT`,
   `SIDECAR_SECRET`, `RAG_WIKI_BASE_URL`, `RAG_RULES_BASE_URL`. Every sidecar
   call builds its headers with `sidecarHeaders()` (`src/utils/sidecar.ts`),
   which adds `X-Sidecar-Secret`; never expose the secret under a `GATSBY_`
   name.
2. **`.env.development`** (this folder, gitignored — copy from `.env.example`):
   `SITE_URL`, `SITE_TITLE`, `GATSBY_DRUPAL_BASE_URL`, `GATSBY_AI_MODEL`,
   `GATSBY_AI_MODELS`, `GATSBY_AI_BASE_URL`, `GATSBY_AI_TEMPERATURE`,
   `GATSBY_AI_MAX_TOKENS`, `GATSBY_RAG_WIKI_URL`, `GATSBY_RAG_RULES_URL`,
   and optionally `GATSBY_AGENT_HANDOFF=true` with `GATSBY_AGENT_NAME`,
   `GATSBY_AGENT_COMMAND` and `GATSBY_AGENT_OPEN_URL` to offer the story
   hand-off switch on this machine. `GATSBY_AGENT_IMAGE_HANDOFF=true` with
   `GATSBY_AGENT_IMAGE_NAME`, `GATSBY_AGENT_IMAGE_COMMAND` and
   `GATSBY_AGENT_IMAGE_OPEN_URL` offers the separate **Render with** switch
   for portraits and scenes. `GATSBY_AGENT_EVENTS_OPEN_URL` is the open
   link for finding events when that step should use a different window.

**Critical rule:** only variables prefixed `GATSBY_` are exposed to browser-side
code. Non-prefixed values are available only at build time and inside serverless
functions. `gatsby-config.ts` bridges `AI_CREATIVE_*` and `RAG_*` from the root
`.env` to their `GATSBY_` equivalents for display screens.

---

## Commands

```bash
npm run develop      # dev server, localhost only
npm run type-check   # tsc --noEmit
npm run build        # production build
npm run serve        # preview production build
npm run clean        # clear Gatsby cache (fixes most schema/build oddities)
```

For the full first-time setup (DDEV, sidecar, env files, mkcert), follow
[docs/FRONTEND_QUICKSTART.md](../docs/FRONTEND_QUICKSTART.md).

---

## Conventions

See [CLAUDE.md](CLAUDE.md) for the enforced rules: strict TypeScript (no `any`,
no `@ts-ignore`), no emojis, hex-only colours via `tokens.css`, page queries in
`pages/`/`templates/` only, and named exports everywhere except Gatsby pages and
templates.

**The palette is `src/styles/tokens.css` and nothing else defines a colour.**
Feature stylesheets consume tokens; they never write a raw hex the palette
already holds, never redefine a token it declares (they load after it, so the
copy would silently win), and never write `--x: var(--x)`, which is invalid and
drops the colour. Where one value carries several token names, use the more
universal one - `tokens.css` runs from raw palette to semantic roles, so
`#c9a96e` is `--color-gold-mid` before it is `--color-partial`. A genuinely new
colour belongs in `tokens.css`, not in the sheet that needed it.

Enforced by `src/validation/css_palette.py`, which runs as a gate in
`./check.sh`. See AGENTS.md rule 0.6.
