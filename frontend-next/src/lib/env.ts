import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

let loaded = false;

/**
 * Load server credentials.
 *
 * The root `.env` holds Drupal, AI, and agent settings. `frontend/.env.development`
 * may set `GATSBY_DRUPAL_BASE_URL` to the HTTP Drupal URL so Node does not
 * reject DDEV's self-signed certificate. A `frontend-next/.env.development`
 * file, when present, fills in anything still unset.
 */
export function loadServerEnv(): void {
  if (loaded) {
    return;
  }
  loaded = true;
  const appDir = process.cwd();
  const root = path.resolve(appDir, '..');
  const quiet = { quiet: true };
  loadDotenv({ path: path.join(root, '.env'), ...quiet });
  loadDotenv({ path: path.join(root, 'frontend', '.env.development'), ...quiet });
  loadDotenv({ path: path.join(appDir, '.env.development'), ...quiet });
}

export interface DrupalCredentials {
  drupalUrl: string;
  token: string;
}

/**
 * Drupal GraphQL credentials, or null when either value is missing.
 *
 * `GATSBY_DRUPAL_BASE_URL` wins when it is set: that is the HTTP site URL
 * the Gatsby app uses in dev.
 */
export function drupalCredentials(): DrupalCredentials | null {
  loadServerEnv();
  const drupalUrl = (
    process.env.GATSBY_DRUPAL_BASE_URL
    ?? process.env.DRUPAL_BASE_URL
    ?? ''
  ).replace(/\/$/, '');
  const token = process.env.DRUPAL_GRAPHQL_TOKEN ?? '';
  if (!drupalUrl || !token) {
    return null;
  }
  return { drupalUrl, token };
}
