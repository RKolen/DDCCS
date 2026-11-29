/**
 * Server-only: summarise a session and refresh the campaign's story so far.
 *
 * Used by `api/store-session-summary.ts`, the route the queued
 * `dnd_session_summary` job calls after a story is saved. It used to run inline
 * in `api/create-story.ts`, which kept Accept & save waiting minutes on two
 * local-model calls; queued, saving returns as soon as the story exists.
 *
 * Imports `aiSummary.ts`, which reads LLM credentials: never import this into
 * a browser component.
 */

import {
  summarizeSession,
  synthesizeOverview,
  htmlToText,
  readProcessed,
  type SessionSummary,
} from './aiSummary';

interface SetSummaryResponse {
  data?: {
    setSessionSummary: {
      sessionSummaries?: Array<{
        storyNumber: number | null;
        text?:       Array<{ processed: string }> | { processed: string } | null;
      }> | null;
    } | null;
  };
  errors?: Array<{ message: string }>;
}

const SET_SESSION_SUMMARY_MUTATION = `
  mutation SetSessionSummary(
    $campaignId:  ID!
    $storyNumber: Int!
    $summary:     String!
    $overview:    String
  ) {
    setSessionSummary(
      campaignId:  $campaignId
      storyNumber: $storyNumber
      summary:     $summary
      overview:    $overview
    ) {
      sessionSummaries {
        ... on ParagraphSessionSummary {
          storyNumber
          text { processed }
        }
      }
    }
  }
`;

/** Where to write, and what the session was. */
export interface SessionToSummarise {
  campaignId:  string;
  storyNumber: number;
  storyBody:   string;
}

/** What was stored. */
export interface StoredSummary {
  summary:       string;
  /** Why the overview could not be refreshed, or null when it was. */
  overviewError: string | null;
}

/**
 * Upsert one session recap (and optionally the overview) on the campaign.
 *
 * @returns Every session recap the campaign now holds.
 */
async function setSessionSummary(
  drupalUrl: string,
  token: string,
  vars: { campaignId: string; storyNumber: number; summary: string; overview?: string },
): Promise<SessionSummary[]> {
  const res = await fetch(`${drupalUrl}/graphql`, {
    method:  'POST',
    headers: {
      Authorization:  `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept:         'application/json',
    },
    body: JSON.stringify({ query: SET_SESSION_SUMMARY_MUTATION, variables: vars }),
  });
  const payload = (await res.json()) as SetSummaryResponse;
  if (payload.errors && payload.errors.length > 0) {
    throw new Error(payload.errors[0].message);
  }
  const rows = payload.data?.setSessionSummary?.sessionSummaries ?? [];
  return rows
    .filter((r): r is { storyNumber: number; text?: typeof r.text } => r.storyNumber !== null)
    .map((r) => ({ storyNumber: r.storyNumber, summary: htmlToText(readProcessed(r.text)) }));
}

/**
 * Summarise the session, store the recap, then rebuild and store the campaign
 * overview from every recap.
 *
 * The recap is the part that must land, so a failure there throws. The
 * overview is rebuilt from all recaps and will be again after the next
 * session, so its failure is reported rather than thrown.
 *
 * @param drupalUrl Drupal base URL, without a trailing slash.
 * @param token     The GraphQL bearer token.
 * @param session   The campaign, story number and story text.
 * @returns The recap, and why the overview failed if it did.
 */
export async function summariseAndStore(
  drupalUrl: string,
  token: string,
  session: SessionToSummarise,
): Promise<StoredSummary> {
  const summary = await summarizeSession(session.storyBody);
  const all = await setSessionSummary(drupalUrl, token, {
    campaignId:  session.campaignId,
    storyNumber: session.storyNumber,
    summary,
  });
  try {
    const overview = await synthesizeOverview(all);
    await setSessionSummary(drupalUrl, token, {
      campaignId:  session.campaignId,
      storyNumber: session.storyNumber,
      summary,
      overview,
    });
    return { summary, overviewError: null };
  } catch (err) {
    return { summary, overviewError: err instanceof Error ? err.message : String(err) };
  }
}
