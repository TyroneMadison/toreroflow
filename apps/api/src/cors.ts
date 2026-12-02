import type { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { env } from "./env";

/** torerone.com, where the landing page form lives (K1). The hero-app dev server too, off a server. */
export const LANDING_ORIGINS = ["https://torerone.com", "https://www.torerone.com"];
export const landingOrigins = (): string[] => (env.IS_PRODUCTION ? LANDING_ORIGINS : [...LANDING_ORIGINS, "http://localhost:5173"]);
export const isLandingPublicPath = (url: string): boolean => url === "/public/landing-pages" || url.startsWith("/public/landing-pages/");

type OriginCb = (err: Error | null, allow: boolean) => void;

/*
 * Who may make a cross-site request.
 *
 * This used to reflect whatever origin asked, which on 127.0.0.1 is a
 * shrug and on a public domain means any website a browser visits can call
 * this API with the operator's cookies and credentials attached.
 *
 * The desktop's own origin is not a fixed string: Tauri serves the webview
 * from tauri.localhost on Windows and from localhost:1420 in dev, and a
 * request from the webview may carry no Origin header at all. A request with
 * no origin is not a cross-site request, so it is allowed; a request that
 * names an origin has to be on the list.
 *
 * The landing page JSON (K1) is the exception: it is called from
 * torerone.com's own pages and only from there, with no cookies or
 * credentials, GET and POST. Every other route keeps the app's list.
 */
export async function registerCors(app: FastifyInstance): Promise<void> {
  const appCors = {
    origin(origin: string | undefined, cb: OriginCb) {
      if (!origin) return cb(null, true);
      if (!env.IS_PRODUCTION) return cb(null, true);
      cb(null, env.ALLOWED_ORIGINS.includes(origin.replace(/\/+$/, "")));
    },
    credentials: true,
  };
  const landingCors = {
    origin(origin: string | undefined, cb: OriginCb) {
      cb(null, !!origin && landingOrigins().includes(origin.replace(/\/+$/, "")));
    },
    credentials: false,
    methods: ["GET", "POST", "OPTIONS"],
    maxAge: 600,
  };
  await app.register(cors, {
    delegator: (req, cb) => cb(null, isLandingPublicPath(req.url ?? "") ? landingCors : appCors),
  });
}
