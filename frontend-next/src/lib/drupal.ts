import 'server-only';
import { drupalCredentials } from './env';

interface GraphQlPayload<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

/**
 * Run one GraphQL query against Drupal and return its `data`.
 *
 * The query is the compose schema itself: no `drupal { }` wrapper and no
 * `Drupal_` type prefix. Nothing is cached; a save should show up on the
 * next request.
 */
export async function drupalQuery<T>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const creds = drupalCredentials();
  if (!creds) {
    throw new Error('Drupal credentials not configured');
  }

  const res = await fetch(`${creds.drupalUrl}/graphql`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    cache: 'no-store',
  });

  if (!res.ok) {
    throw new Error(`Drupal returned ${res.status}: ${await res.text()}`);
  }

  const payload = (await res.json()) as GraphQlPayload<T>;
  if (payload.errors && payload.errors.length > 0) {
    const first = payload.errors[0];
    throw new Error(first?.message ?? 'Drupal returned a GraphQL error.');
  }
  if (!payload.data) {
    throw new Error('Drupal returned no data.');
  }
  return payload.data;
}

/** Prefix a site-relative media URL with the Drupal origin. */
export function mediaUrl(drupalUrl: string, url: string): string {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return url;
  }
  return `${drupalUrl}${url.startsWith('/') ? url : `/${url}`}`;
}
