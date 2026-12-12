/**
 * ActivityContext — one activity log for the whole site.
 *
 * Polling, drawer state, and row handlers live here, mounted once by
 * GlobalLayout, so a queued job stays visible wherever you navigate rather
 * than only on the console route.
 *
 * StatelyLedger registers two console-only behaviours via `registerConsole()`
 * while mounted: resolving a character id to its screen, and opening a row in
 * place. Elsewhere the defaults deep-link back to `/`.
 */

import * as React from 'react';
import { navigate } from 'gatsby';
import {
  useJobActivity, jobResult, requeueJob, clearFinishedJobs, JOB_TYPES,
} from '../../utils/aiJobs';
import type { AiJob } from '../../utils/aiJobs';
import {
  AGENT_NAME, EVENTS_HANDOFF_CAN_OPEN, HANDOFF_CAN_OPEN, IMAGE_AGENT_NAME,
  IMAGE_HANDOFF_CAN_OPEN, IMAGE_HANDOFF_CAN_RUN, readImageRunner,
} from '../../utils/handoff';
import type { PortraitJobResult } from '../../utils/portraitProfile';
import type { StoryIllustrationJobResult } from '../../utils/storyImage';
import type { ActivityItem, ActivityTarget } from '../console/menuData';

/** What the console supplies while it is the active page. */
export interface ConsoleActivityHandlers {
  /** Resolves a character id to the screen showing that character. */
  locate: (characterId: string) => ActivityTarget | undefined;
  /** Opens a row's screen in place, without a page load. */
  open: (item: ActivityItem) => void;
}

interface ActivityApi {
  items: ActivityItem[];
  open: boolean;
  setOpen: (open: boolean) => void;
  full: boolean;
  setFull: (full: boolean) => void;
  clearing: boolean;
  openRow: (item: ActivityItem) => void;
  requeueRow: (item: ActivityItem) => void;
  clearFinished: () => void;
  registerConsole: (handlers: ConsoleActivityHandlers | null) => void;
}

const ActivityContext = React.createContext<ActivityApi | null>(null);

/**
 * Read the shared activity log.
 *
 * Returns null when called outside GlobalLayout, which lets a component opt out
 * rather than crash — the log is an aid, never load-bearing.
 */
export function useActivity(): ActivityApi | null {
  return React.useContext(ActivityContext);
}

/**
 * Register the console's row handlers for as long as the caller is mounted.
 *
 * @param handlers The console's locate/open pair, or null to use the defaults.
 */
export function useConsoleActivity(handlers: ConsoleActivityHandlers | null): void {
  const api = React.useContext(ActivityContext);
  const register = api?.registerConsole;

  /* Registering the caller's object directly made this an update loop: the
     console rebuilds locate/open whenever its roster changes identity, the
     registration then set provider state, and that re-rendered the console.
     React caps it with "Maximum update depth exceeded". Register one stable
     proxy instead and keep the live pair behind a ref, so registration happens
     once per mount however often the handlers are rebuilt. */
  const latest = React.useRef(handlers);
  latest.current = handlers;

  const active = handlers != null;
  React.useEffect(() => {
    if (register == null || !active) return undefined;
    register({
      locate: (characterId: string) => latest.current?.locate(characterId),
      open:   (item: ActivityItem) => latest.current?.open(item),
    });
    return () => register(null);
  }, [register, active]);
}

/**
 * Arc jobs review on the Story Arcs screen: a queued relation run loads its
 * suggestions into the relations tables, and a queued backfill loads its
 * proposed arc into the review form. Both are decisions the operator still
 * owes, so the row has to lead somewhere.
 */
const ARC_JOB_TYPES = new Set<string>([JOB_TYPES.relations, JOB_TYPES.backfill]);

const ARC_TARGET: ActivityTarget = { sectionId: 'stories', itemId: 'arcs' };

const STORY_IMAGE_JOB_TYPES = new Set<string>([
  JOB_TYPES.storyEvents,
  JOB_TYPES.illustration,
]);

const STORY_IMAGE_TARGET: ActivityTarget = { sectionId: 'stories', itemId: 'read' };

/**
 * A generated story reviews on the story screen it was started from, which
 * loads the job's text and saves it on accept. That is the way back to a
 * story finished after the screen was left, the page reloaded or the dev
 * server restarted - including every agent hand-off worked in another window.
 */
const STORY_REVIEW_TARGET: ActivityTarget = {
  sectionId: 'stories', itemId: 'work-series', workSeriesAction: 's-add',
};

/** Result fields of a story generation job. */
interface StoryJobResult {
  text?: string;
  review?: string;
}

/**
 * True when a finished story job's text has not been saved or discarded yet.
 * A result stored before the review marker existed counts as undecided too.
 */
export function storyAwaitsReview(job: AiJob): boolean {
  if (job.type !== JOB_TYPES.story || job.state !== 'success') return false;
  const result = jobResult<StoryJobResult>(job);
  if (!result?.text?.trim()) return false;
  return result.review !== 'accepted' && result.review !== 'discarded';
}

/**
 * Render one queued AI job as an activity-drawer row.
 *
 * A job waiting for the processor reads as `queued`, not `running`: it is in
 * flight from the operator's point of view, but nothing is working on it yet and
 * showing it as busy has misled us before.
 *
 * Every portrait job gets a target - the screen its output lands on - so the row
 * is a way back to the work from the moment it is queued, not only once it has
 * finished. `subjectId` is what makes that possible before there is a result. A
 * finished job whose result is still `pending` additionally gets `needsReview`,
 * which is what turns the link into the accept/discard decision; without it a
 * render would sit in the media library with nothing pointing at it.
 *
 * @param job    The job as the queue reports it.
 * @param locate Resolves a character id to the screen showing that character.
 */
function jobToActivityItem(
  job: AiJob,
  locate: (characterId: string) => ActivityTarget | undefined,
): ActivityItem {
  const stalled = Boolean(job.stalled);
  const status: ActivityItem['status'] =
    job.state === 'success' ? 'done'
      : job.state === 'failure' ? 'failed'
        : job.state === 'queued' ? 'queued'
        // A claimed job whose lease lapsed is not running, whatever the state
        // column says; drawing it as busy is what left us watching a spinner.
          : stalled ? 'failed' : 'running';
  const elapsed = job.processed && job.created && job.processed > job.created
    ? `${job.processed - job.created}s`
    : undefined;

  const isPortrait = job.type === JOB_TYPES.portrait;
  const portrait = isPortrait ? jobResult<PortraitJobResult>(job) : null;
  const illustration = job.type === JOB_TYPES.illustration
    ? jobResult<StoryIllustrationJobResult>(job)
    : null;
  const storyReview = storyAwaitsReview(job);
  const needsReview = portrait?.review === 'pending' || illustration?.review === 'pending'
    || storyReview;
  const subject = portrait?.characterId ?? job.subjectId;
  /* An arc job's output is reviewed on the arc screen, which is addressed by
     name rather than by roster index - there is no character to locate. Story
     scene jobs review on the story reader, keyed by storyId as subjectId. */
  const target = isPortrait && subject
    ? locate(subject)
    : storyReview
      ? STORY_REVIEW_TARGET
    : ARC_JOB_TYPES.has(job.type)
      ? ARC_TARGET
      : STORY_IMAGE_JOB_TYPES.has(job.type)
        ? STORY_IMAGE_TARGET
        : undefined;

  const handedOff = job.runner === 'agent';
  const openableHandoff = job.state === 'queued' || job.state === 'processing';
  const imageJob = usesImageAgent(job);
  const eventsHandoff = !IMAGE_HANDOFF_CAN_RUN && EVENTS_HANDOFF_CAN_OPEN
    && handedOff && openableHandoff
    && job.type === JOB_TYPES.storyEvents && imageJob;
  const imageHandoff = !IMAGE_HANDOFF_CAN_RUN && IMAGE_HANDOFF_CAN_OPEN
    && handedOff && imageJob && openableHandoff && !eventsHandoff;
  const handoffOpen = HANDOFF_CAN_OPEN && handedOff && !imageJob && openableHandoff;
  const retryLocally = handedOff && job.state === 'failure';

  const detail = storyReview
    ? 'Story ready - open it to review and save'
    : needsReview
    ? 'Rendered - not attached until you accept it'
    : stalled && !handedOff
      ? 'Stalled - the host stopped responding; requeue to run it again'
      : handoffDetail(job) ?? (job.state === 'queued'
        ? 'Waiting for the host queue'
        : job.message ?? (job.state === 'processing' ? 'Running on the host' : ''));

  return {
    kind: 'ai',
    status,
    label: job.label,
    detail,
    elapsed,
    jobId: job.id,
    target,
    subjectId: subject ?? undefined,
    needsReview,
    stalled,
    handoffOpen,
    imageHandoff,
    eventsHandoff,
    retryLocally,
  };
}

/**
 * Whether a hand-off should open the image agent.
 *
 * Portraits and scenes always do. Finding events does when the image switch
 * is on, including a job queued before that choice was stored on the payload.
 *
 * @param job The job as the queue reports it.
 * @returns True when the row should name and open the image agent.
 */
function usesImageAgent(job: AiJob): boolean {
  if (job.type === JOB_TYPES.portrait || job.type === JOB_TYPES.illustration) return true;
  if (job.type !== JOB_TYPES.storyEvents || job.runner !== 'agent') return false;
  if (requestedImageAgent(job.request)) return true;
  return IMAGE_HANDOFF_CAN_OPEN && readImageRunner() === 'agent';
}

/**
 * Read the image-agent marker stored on an events job.
 *
 * @param request The job's JSON request, when the poll included it.
 * @returns True when the wizard queued this events job for the image agent.
 */
function requestedImageAgent(request: string | null | undefined): boolean {
  if (!request) return false;
  try {
    const parsed = JSON.parse(request) as { imageAgent?: unknown };
    return parsed.imageAgent === true;
  } catch {
    return false;
  }
}

/**
 * Describe a hand-off job that has not finished yet.
 *
 * A hand-off waits on the agent rather than on the host, so the host wording
 * ("waiting for the host queue") would point at the wrong place.
 *
 * @param job The job as the queue reports it.
 * @returns The row detail, or null when the job is not an open hand-off.
 */
function handoffDetail(job: AiJob): string | null {
  if (job.runner !== 'agent') return null;
  const name = usesImageAgent(job) ? IMAGE_AGENT_NAME : AGENT_NAME;
  if (job.state === 'queued') return `Waiting for ${name} to start it`;
  if (job.state === 'processing') return `${name} is working on it`;
  if (job.state === 'failure') return `${name}: ${job.message ?? 'failed'}`;
  return null;
}

/**
 * Where a portrait row points when the console is not mounted to resolve it.
 *
 * The console addresses a character by roster index, which only it can compute.
 * Off-console the id is all we have, so the row targets the same screen and
 * leaves the id for the deep link to resolve.
 */
const OFF_CONSOLE_TARGET: ActivityTarget = { sectionId: 'characters', itemId: 'ascii' };

export function ActivityProvider(
  { children }: { children: React.ReactNode },
): React.ReactElement {
  const { running, recent, refresh } = useJobActivity();
  const [open, setOpen] = React.useState(true);
  const [full, setFull] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [console_, setConsole] = React.useState<ConsoleActivityHandlers | null>(null);

  const registerConsole = React.useCallback(
    (handlers: ConsoleActivityHandlers | null) => setConsole(handlers),
    [],
  );

  const locate = React.useCallback(
    (characterId: string): ActivityTarget | undefined => (
      console_ != null ? console_.locate(characterId) : OFF_CONSOLE_TARGET
    ),
    [console_],
  );

  const items = React.useMemo(
    () => [...running, ...recent].map(job => jobToActivityItem(job, locate)),
    [running, recent, locate],
  );

  /* On the console, open the row's screen in place. Anywhere else, deep-link
     to `/?section=…&item=…` with `char=` for a portrait, `story=` for a scene,
     and `job=` so the landing screen can pick the pending review back up. */
  const openRow = React.useCallback((item: ActivityItem): void => {
    if (item.target == null) return;
    setFull(false);
    if (console_ != null) {
      console_.open(item);
      return;
    }
    const query = new URLSearchParams({
      section: item.target.sectionId,
      item:    item.target.itemId,
    });
    if (item.jobId != null) query.set('job', item.jobId);
    if (item.target.workSeriesAction != null) query.set('action', item.target.workSeriesAction);
    if (item.target.sectionId === 'stories' && item.target.itemId === 'read' && item.subjectId != null) {
      query.set('story', item.subjectId);
    } else if (item.subjectId != null) {
      query.set('char', item.subjectId);
    }
    void navigate(`/?${query.toString()}`);
  }, [console_]);

  /* Put a stalled job back on the queue, then re-read so the row updates now
     rather than on the next tick. A failed hand-off is retried on the local
     models, which moves it to the local queue. */
  const requeueRow = React.useCallback((item: ActivityItem): void => {
    if (item.jobId == null) return;
    void requeueJob(item.jobId, item.retryLocally ? 'local' : undefined)
      .catch(() => {
        /* The refresh below re-reads the truth either way. */
      })
      .finally(() => refresh());
  }, [refresh]);

  /* Clear the finished jobs. Drupal decides what is safe to delete; anything it
     keeps back (a result still awaiting a decision) reappears on the refresh. */
  const clearFinished = React.useCallback((): void => {
    setClearing(true);
    void clearFinishedJobs()
      .catch(() => {
        /* Nothing was deleted; the refresh shows the list unchanged. */
      })
      .finally(() => {
        setClearing(false);
        refresh();
      });
  }, [refresh]);

  const value = React.useMemo<ActivityApi>(() => ({
    items, open, setOpen, full, setFull, clearing,
    openRow, requeueRow, clearFinished, registerConsole,
  }), [items, open, full, clearing, openRow, requeueRow, clearFinished, registerConsole]);

  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}
