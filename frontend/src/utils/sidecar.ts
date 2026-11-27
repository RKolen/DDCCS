/**
 * Resolve the Python sidecar base URL from the environment.
 *
 * Host and port are configuration and must come from SIDECAR_HOST /
 * SIDECAR_PORT (set authoritatively in the root .env) — there are no
 * hardcoded fallbacks. Returns null when either is missing so callers can
 * fail loudly instead of silently targeting a wrong address.
 */
export function sidecarBaseUrl(): string | null {
  const host = process.env.SIDECAR_HOST;
  const port = process.env.SIDECAR_PORT;
  if (!host || !port) return null;
  return `http://${host}:${port}`;
}

/**
 * JSON request headers for a sidecar call, plus X-Sidecar-Secret when
 * SIDECAR_SECRET is set. Server-side only: the secret must never reach the
 * browser, so never expose it under a GATSBY_ name.
 */
export function sidecarHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const secret = process.env.SIDECAR_SECRET;
  if (secret) headers['X-Sidecar-Secret'] = secret;
  return headers;
}
