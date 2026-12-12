import type { NextConfig } from 'next';
import path from 'node:path';

/**
 * Pages stay on the App Router. The ported Gatsby functions stay on
 * pages/api, which still accepts the same req/res streaming shape.
 *
 * Stylesheets stay in frontend/ so tokens.css remains the one palette.
 * Turbopack otherwise refuses to resolve files outside this folder.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The repo already has its own AGENTS.md. Next's generated block would
  // land in this folder and fight that file.
  agentRules: false,
  experimental: {
    externalDir: true,
    agentUpgrade: false,
  },
  turbopack: {
    root: path.join(__dirname, '..'),
  },
};

export default nextConfig;
