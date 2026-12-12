import type { GatsbyConfig } from 'gatsby';
import dotenv from 'dotenv';
import path from 'node:path';

// Load shared service credentials from the project root first, then let
// frontend-specific env files fill in browser/site settings.
// dotenv does not override variables already in process.env.
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
dotenv.config({ path: `.env.${process.env.NODE_ENV ?? 'development'}` });
dotenv.config({ path: '.env.development' });

// Bridge server-only AI vars to browser context (no GATSBY_ prefix in root .env).
// dotenv does not override, so only set if not already present.
process.env.GATSBY_AI_MODEL = process.env.GATSBY_AI_MODEL ?? process.env.AI_CREATIVE_MODEL;
process.env.GATSBY_AI_BASE_URL = process.env.GATSBY_AI_BASE_URL ?? process.env.AI_CREATIVE_BASE_URL;

// Hidden agent sessions: the browser only learns whether they are set up
// (AGENT_CLI in the root .env); what runs stays server-side. Image jobs
// have their own CLI (AGENT_IMAGE_CLI) so a story session and a picture
// session are not the same program.
process.env.GATSBY_AGENT_RUN = process.env.AGENT_CLI?.trim() ? 'true' : '';
process.env.GATSBY_AGENT_IMAGE_RUN = process.env.AGENT_IMAGE_CLI?.trim() ? 'true' : '';

// Bridge RAG vars from the root .env (RAG_WIKI_BASE_URL / RAG_RULES_BASE_URL)
// to the GATSBY_ prefix so they are available in the browser bundle.
process.env.GATSBY_RAG_WIKI_URL = process.env.GATSBY_RAG_WIKI_URL ?? process.env.RAG_WIKI_BASE_URL;
process.env.GATSBY_RAG_RULES_URL = process.env.GATSBY_RAG_RULES_URL ?? process.env.RAG_RULES_BASE_URL;

// Prefer GATSBY_DRUPAL_BASE_URL (set in .env.development as HTTP to avoid
// Node.js rejecting DDEV's self-signed cert) over the shared DRUPAL_BASE_URL.
const DRUPAL_URL = process.env.GATSBY_DRUPAL_BASE_URL ?? process.env.DRUPAL_BASE_URL;
const DRUPAL_TOKEN = process.env.DRUPAL_GRAPHQL_TOKEN;
const SITE_URL = process.env.SITE_URL;
const SITE_TITLE = process.env.SITE_TITLE;

if (!DRUPAL_URL) {
  throw new Error('DRUPAL_BASE_URL is required but not set in the environment.');
}
if (!SITE_URL) {
  throw new Error('SITE_URL is required but not set in the environment.');
}

const authHeader = DRUPAL_TOKEN
  ? `Bearer ${DRUPAL_TOKEN}`
  : undefined;

/**
 * Seconds between dev-mode re-fetches of the Drupal schema, from
 * DRUPAL_REFETCH_INTERVAL; 0 turns polling off. /__refresh already pushes
 * content changes immediately, so this is only the fallback, and every
 * re-fetch rebuilds the stitched schema: on a 16 GB machine the 30 s default
 * grew the dev server to its 4 GB heap limit in about an hour. Unset or
 * invalid keeps the 30 s default.
 */
function refetchInterval(): number | undefined {
  const raw = process.env.DRUPAL_REFETCH_INTERVAL?.trim();
  if (!raw) return 30;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return 30;
  return seconds === 0 ? undefined : seconds;
}

const config: GatsbyConfig = {
  siteMetadata: {
    title: SITE_TITLE ?? 'D&D Campaign Console',
    siteUrl: SITE_URL,
  },
  plugins: [
    {
      resolve: 'gatsby-source-graphql',
      options: {
        typeName: 'Drupal',
        fieldName: 'drupal',
        url: `${DRUPAL_URL}/graphql`,
        headers: authHeader ? { Authorization: authHeader } : {},
        // Poll Drupal in dev so content changes propagate without a manual
        // restart. /__refresh provides the immediate push; refetchInterval
        // is the fallback safety net (DRUPAL_REFETCH_INTERVAL, see above).
        refetchInterval: refetchInterval(),
      },
    },
    'gatsby-plugin-image',
    'gatsby-plugin-sharp',
    'gatsby-transformer-sharp',
  ],
};

export default config;
