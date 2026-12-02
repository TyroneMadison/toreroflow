import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// Load the repo root .env regardless of cwd. This file lives at
// apps/api/src/env.ts, so the repo root is three levels up.
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });

const DEFAULT_JWT_SECRET = "dev-only-change-me";

/**
 * Whether this process is answering to the internet.
 *
 * NODE_ENV rather than a flag of our own, because that is what the container
 * sets and what every other tool in the stack already reads.
 */
const isProduction = process.env.NODE_ENV === "production";

/*
 * Secrets that are fine to fudge on a laptop and must never be fudged on a
 * server.
 *
 * A warning was enough while the API only ever listened on 127.0.0.1. It is
 * not enough now: the dev JWT secret is a published string in this repository,
 * so a deploy that kept it would let anyone mint a token for the workspace,
 * and the same secret signs the file links. Refusing to start is the only
 * failure mode that cannot be scrolled past.
 */
function requireInProduction(name: string, value: string, why: string): void {
  if (!isProduction || value) return;
  throw new Error(`[api] ${name} must be set in production. ${why}`);
}

if (isProduction && (process.env.JWT_SECRET ?? "") === DEFAULT_JWT_SECRET) {
  throw new Error(
    "[api] JWT_SECRET is still the dev default, which is a published string in this repository. Generate one with: openssl rand -base64 48",
  );
}
requireInProduction(
  "JWT_SECRET",
  process.env.JWT_SECRET ?? "",
  "It signs operator sessions and every file link. Generate one with: openssl rand -base64 48",
);
requireInProduction(
  "TOKEN_ENCRYPTION_KEY",
  process.env.TOKEN_ENCRYPTION_KEY ?? "",
  "It encrypts the bank credential at rest. Generate one with: openssl rand -base64 32",
);
requireInProduction(
  "ALLOWED_ORIGINS",
  process.env.ALLOWED_ORIGINS ?? "",
  "Without it the API would accept cross-site requests from anywhere.",
);

if (!isProduction && !process.env.JWT_SECRET) {
  console.warn(
    "[api] JWT_SECRET is not set; using the insecure dev default. Set JWT_SECRET in the repo root .env before any real deployment.",
  );
}

export interface Env {
  /** Read by Prisma directly from process.env as well; exposed here for completeness. */
  DATABASE_URL: string;
  JWT_SECRET: string;
  API_PORT: number;
  /** Empty string means the AI suggestions endpoint returns 503 with guidance. */
  ANTHROPIC_API_KEY: string;
  /** Trello API key and token for reading the editor pipeline board. Empty
   *  means the Ready queue answers with a not-configured message. */
  TRELLO_KEY: string;
  TRELLO_TOKEN: string;
  /** Board id; empty means look it up by TRELLO_BOARD_NAME. */
  TRELLO_BOARD_ID: string;
  TRELLO_BOARD_NAME: string;
  SUGGESTIONS_MODEL: string;
  /** dryrun until a real provider (Ayrshare/Blotato/Zernio/Postiz) is chosen in M1. */
  PUBLISH_PROVIDER: string;
  PUBLISH_PROVIDER_API_KEY: string;
  /**
   * YouTube Data API v3 key. Only needed to read a channel's lifetime
   * catalogue, which the publishing provider does not expose; empty means
   * all-time YouTube rankings stay unavailable rather than failing.
   */
  YOUTUBE_API_KEY: string;
  /**
   * Google OAuth client, for the YouTube Analytics API.
   *
   * A different product from YOUTUBE_API_KEY above and not a replacement for
   * it: the key reads public catalogue data, this reads what only the channel
   * owner can see (shares, watch time, subscribers gained). Empty means the
   * connect endpoints answer 503 with guidance rather than producing a link
   * that fails on Google's side.
   */
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /**
   * Refresh token for the Toreronee@gmail.com account (Gmail API, send scope),
   * using the Google OAuth client above. Empty means the monthly report job
   * cannot send and only builds previews.
   */
  GMAIL_REFRESH_TOKEN: string;
  /**
   * The public origin OAuth redirects come back to, e.g.
   * https://api.torerone.com. Must match what is registered in each platform's
   * console character for character.
   *
   * Deliberately its own variable rather than reusing PUBLIC_API_URL, which is
   * the Tailscale Funnel address the desktop app talks to. The two are
   * different hosts for the same server, and the platforms only know about this
   * one. No default: a fallback to the production domain would mean a laptop
   * test binding a real client's credential on the live server.
   */
  OAUTH_REDIRECT_BASE: string;
  /**
   * The web app's host, e.g. app.torerone.com. Signing links go here (Caddy
   * hands /s/* and /files/* on it to this API), so a signer sees the app's
   * own address. Empty on a server without one: links then use the API's.
   */
  APP_DOMAIN: string;
  /** Local disk object storage for dev; swaps to R2/S3 for cloud deploys. */
  STORAGE_DIR: string;
  /**
   * The transcription service. The API calls it from the caption button, which
   * is where an uploaded video gets its words; the worker calls it for the
   * analyzer, the editor and knowledge files, which cannot do their job
   * without them.
   */
  CAPTIONS_URL: string;
  REPO_ROOT: string;
  /**
   * Netlify personal access token used to publish client report pages.
   * Empty means the publish endpoints answer 503 with guidance rather than
   * failing mid-deploy, and the Reports screen explains why the button is off.
   */
  NETLIFY_AUTH_TOKEN: string;
  /** Site the report pages are published into. Empty disables publishing. */
  NETLIFY_SITE_ID: string;
  /**
   * Public address report links are built from, when it is not the site they
   * are deployed to.
   *
   * Reports are published to their own Netlify site and torerone.com proxies
   * to it, so the address a client is given and the address the files live at
   * are different. Empty falls back to the deploy site's own URL, which is
   * what happens before that proxy exists.
   */
  REPORTS_PUBLIC_BASE: string;
  /**
   * Origins allowed to make cross-site requests, comma separated.
   *
   * Empty means "reflect whatever asked", which is only tolerable on a laptop.
   * In production this is required, checked above.
   */
  ALLOWED_ORIGINS: string[];
  /**
   * Cloudflare Turnstile for the public request form. Both empty (the
   * default) means the captcha is off; with the secret set, every submission
   * must carry a token Cloudflare accepts. The site key is handed to the form.
   */
  TURNSTILE_SECRET_KEY: string;
  TURNSTILE_SITE_KEY: string;
  /** True when this process is answering to the internet. */
  IS_PRODUCTION: boolean;
  /** The commit this server is running, for the deploy card. Empty off a server. */
  GIT_COMMIT: string;
  /** Sunra multimodal API key. Empty keeps the observed model list and generate answers 503. */
  SUNRA_API_KEY: string;
  /** Empty means https://api.sunra.ai. */
  SUNRA_API_BASE: string;
  /** Optional free stock b-roll search; empty hides the Stock button. */
  PEXELS_API_KEY: string;
  /** Phase 8: Pexels API root (overridable for the local stub in e2e). */
  PEXELS_API_BASE: string;
  /**
   * Phase 8: Drive API v3 key for listing publicly shared folders. Falls
   * back to YOUTUBE_API_KEY (same Google project); empty means folder
   * listing is off and single shared files still import keylessly.
   */
  GOOGLE_DRIVE_API_KEY: string;
  /** Phase 8: Drive roots (overridable for the local stub in e2e). */
  DRIVE_API_BASE: string;
  DRIVE_DOWNLOAD_BASE: string;
  /** The business's own day, for the Drive daily limit. The worker reads the same setting. */
  BUSINESS_TIMEZONE: string;
  /**
   * Instagram DMs through Torerone's own Meta app (Instagram API with
   * Instagram Login). The Instagram app id and secret from Meta's dashboard
   * (Instagram > API setup with Instagram login), NOT the Facebook Login app's
   * META_APP_ID/META_APP_SECRET. All of these plus OAUTH_REDIRECT_BASE, or the
   * native inbox stays dark: connect and webhooks answer 503 and the inbox
   * keeps reading through Zernio. See docs/meta-instagram-setup.md.
   */
  META_IG_APP_ID: string;
  META_IG_APP_SECRET: string;
  /** The webhook handshake token typed into Meta's dashboard. Random, server-only. */
  META_VERIFY_TOKEN: string;
  /**
   * The Facebook Login app's secret, already on the server for insights.
   * Accepted as a second webhook signing key, because Meta's docs disagree on
   * which secret signs Instagram Login webhooks. Never required.
   */
  META_APP_SECRET: string;
  /** "1" once Meta approved the Human Agent feature: replies up to 7 days after a message. */
  META_IG_HUMAN_AGENT: boolean;
  /**
   * Landing pages (K1). Where the per-video form lives: DM links are
   * <LANDING_PAGE_BASE_URL>/v/<slug>. Empty means https://torerone.com.
   */
  LANDING_PAGE_BASE_URL: string;
  /** This API's own public origin (https://<API_DOMAIN>, else PUBLIC_API_URL), for absolute file links in public JSON. */
  PUBLIC_API_URL: string;
  /** Resend, the sender the worker uses. Read here only to tell a form submit whether an email can go. */
  RESEND_API_KEY: string;
  /** L2: the signing secret (whsec_...) of the Resend webhook. Empty: /webhooks/resend answers 503 (dark launch). */
  RESEND_WEBHOOK_SECRET: string;
}

export const env: Env = {
  DATABASE_URL: process.env.DATABASE_URL ?? "",
  JWT_SECRET: process.env.JWT_SECRET ?? DEFAULT_JWT_SECRET,
  API_PORT: Number.parseInt(process.env.API_PORT ?? "", 10) || 4700,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "",
  PEXELS_API_KEY: process.env.PEXELS_API_KEY ?? "",
  PEXELS_API_BASE: process.env.PEXELS_API_BASE || "https://api.pexels.com",
  GOOGLE_DRIVE_API_KEY: process.env.GOOGLE_DRIVE_API_KEY || process.env.YOUTUBE_API_KEY || "",
  DRIVE_API_BASE: process.env.DRIVE_API_BASE || "https://www.googleapis.com/drive/v3",
  DRIVE_DOWNLOAD_BASE: process.env.DRIVE_DOWNLOAD_BASE || "https://drive.usercontent.google.com",
  BUSINESS_TIMEZONE: process.env.BUSINESS_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  TRELLO_KEY: process.env.TRELLO_KEY ?? "",
  TRELLO_TOKEN: process.env.TRELLO_TOKEN ?? "",
  TRELLO_BOARD_ID: process.env.TRELLO_BOARD_ID ?? "",
  TRELLO_BOARD_NAME: process.env.TRELLO_BOARD_NAME ?? "Torone Editor Pipeline",
  SUGGESTIONS_MODEL: process.env.SUGGESTIONS_MODEL ?? "claude-opus-4-8",
  PUBLISH_PROVIDER: process.env.PUBLISH_PROVIDER ?? "dryrun",
  PUBLISH_PROVIDER_API_KEY: process.env.PUBLISH_PROVIDER_API_KEY ?? "",
  YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY ?? "",
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET ?? "",
  GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN ?? "",
  OAUTH_REDIRECT_BASE: (process.env.OAUTH_REDIRECT_BASE ?? "").replace(/\/+$/, ""),
  // app.localhost is compose's placeholder for "no app domain yet", never a real address.
  APP_DOMAIN: /^[a-z0-9.-]+$/i.test(process.env.APP_DOMAIN ?? "") && process.env.APP_DOMAIN !== "app.localhost" ? process.env.APP_DOMAIN! : "",
  STORAGE_DIR: process.env.STORAGE_DIR ?? path.join(repoRoot, "storage"),
  CAPTIONS_URL: process.env.CAPTIONS_URL ?? "http://localhost:4710",
  REPO_ROOT: repoRoot,
  NETLIFY_AUTH_TOKEN: process.env.NETLIFY_AUTH_TOKEN ?? "",
  NETLIFY_SITE_ID: process.env.NETLIFY_SITE_ID ?? "",
  REPORTS_PUBLIC_BASE: (process.env.REPORTS_PUBLIC_BASE ?? "").replace(/\/+$/, ""),
  ALLOWED_ORIGINS: (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY ?? "",
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY ?? "",
  IS_PRODUCTION: isProduction,
  GIT_COMMIT: process.env.GIT_COMMIT ?? "",
  SUNRA_API_KEY: process.env.SUNRA_API_KEY ?? "",
  SUNRA_API_BASE: process.env.SUNRA_API_BASE ?? "",
  META_IG_APP_ID: (process.env.META_IG_APP_ID ?? "").trim(),
  META_IG_APP_SECRET: (process.env.META_IG_APP_SECRET ?? "").trim(),
  META_VERIFY_TOKEN: (process.env.META_VERIFY_TOKEN ?? "").trim(),
  META_APP_SECRET: (process.env.META_APP_SECRET ?? "").trim(),
  META_IG_HUMAN_AGENT: process.env.META_IG_HUMAN_AGENT === "1",
  LANDING_PAGE_BASE_URL: (process.env.LANDING_PAGE_BASE_URL ?? "").trim().replace(/\/+$/, "") || "https://torerone.com",
  // The API's own domain (api.torerone.com) first: PUBLIC_API_URL on the server is the Tailscale name.
  PUBLIC_API_URL: /^[a-z0-9.-]+$/i.test(process.env.API_DOMAIN ?? "") ? `https://${process.env.API_DOMAIN}` : (process.env.PUBLIC_API_URL ?? "").trim().replace(/\/+$/, ""),
  RESEND_API_KEY: (process.env.RESEND_API_KEY ?? "").trim(),
  RESEND_WEBHOOK_SECRET: (process.env.RESEND_WEBHOOK_SECRET ?? "").trim(),
};

/**
 * Which native Instagram settings are missing, by name. Empty means the
 * native inbox is on. Names only: this is shown on /dm/status.
 */
export function missingMetaConfig(): string[] {
  const missing: string[] = [];
  if (!env.META_IG_APP_ID) missing.push("META_IG_APP_ID");
  if (!env.META_IG_APP_SECRET) missing.push("META_IG_APP_SECRET");
  if (!env.META_VERIFY_TOKEN) missing.push("META_VERIFY_TOKEN");
  if (!env.OAUTH_REDIRECT_BASE) missing.push("OAUTH_REDIRECT_BASE");
  return missing;
}
