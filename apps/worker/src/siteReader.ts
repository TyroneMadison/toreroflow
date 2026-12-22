import path from "node:path";
import { dmAiBrandOf, fetchDmKnowledge, htmlToText, knowledgeLinks, skipAsLive, transcriptFromSegments, type DmAiSourceKind } from "@toreroflow/core";
import { decryptSecret, enqueue, getPrisma, KB_NEVER_HOSTS, KB_SCOPE, Prisma } from "@toreroflow/db";
import { env } from "./env";
import { extractKnowledgeFile, MAX_EXTRACTED_CHARS } from "./knowledge";
import { assertPublicUrl } from "./publicHost";
import { transcribe, type Transcript } from "./transcribe";

/**
 * The links of the AI Responder's knowledge base: one page, or a whole site,
 * read into `page` rows the AI answers from, and the daily read that keeps
 * them current. Posted videos come in here too, as their transcripts.
 *
 * A link is something a person typed and a page is someone else's server, so
 * every read is untrusted from end to end:
 *  - https only, the default port, no login in the link;
 *  - never a host of KB_NEVER_HOSTS, never off the site the link names;
 *  - the host must be a public address after DNS (publicHost), checked again
 *    for every redirect, and redirects are followed by hand, 4 at most;
 *  - one request has 6 seconds and one page 1 MB, counted as it streams;
 *  - a whole site is 150 pages, 4 links deep, with no query strings, HTML
 *    only, 250 ms between pages, and what robots.txt disallows is left alone;
 *  - nothing is sent but a generic user agent: no key, no cookie.
 * What comes back is text for the model to read as knowledge. It is never run,
 * and no link in it is followed beyond the rules above.
 */
const prisma = getPrisma();

export const SITE_LIMITS = {
  /** Pages tried in one read of a site. */
  pages: 150,
  /** Links away from the start page. */
  depth: 4,
  /** Redirects followed for one page. */
  hops: 4,
  /** One page, as it streams. */
  bytes: 1_000_000,
  /** One request, headers and body. */
  pageMs: 6_000,
  /** Between two pages of a site. */
  pauseMs: 250,
  /** One whole read. The queue gives a job 15 minutes. */
  runMs: 8 * 60_000,
} as const;
const AGENT = "Mozilla/5.0 (compatible; site-reader/1.0)";

type Hear = (sourcePath: string) => Promise<Transcript | null>;
const seams = {
  fetch: ((input, init) => fetch(input, init)) as typeof fetch,
  pause: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
  /** The links the brand's live sources give: the pages that are read live at reply time and never stored. */
  live: liveLinksOf,
  hear: transcribe as Hear,
  enqueue,
  now: (): number => Date.now(),
};
/** The check swaps the network, the clock, the live sources, the transcription and the queue. */
export const setSiteSeams = (s: Partial<typeof seams>): void => void Object.assign(seams, s);

/** A read that was refused or found nothing, in words for the person who added the link: it becomes the row's note. Never the address. */
class Refused extends Error {}
const NOTE_LIVE = "This page is read live each time the AI answers, so it is not stored.";
const NOTE_ROBOTS = "This site asks programs not to read it (robots.txt), so it was not read.";

/** A host as the site it belongs to: lower case, no "www.". */
const bare = (host: string): string => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

/** The rules a link passes before it is called at all. The same for the link a person typed, every link found and every redirect. */
function mayCall(u: URL, site: string): void {
  if (u.protocol !== "https:") throw new Refused("Only https links are read.");
  if (u.username || u.password) throw new Refused("A link with a login in it is not read.");
  if (u.port) throw new Refused("A link that names a port is not read.");
  const host = bare(u.hostname);
  if (KB_NEVER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) throw new Refused("That site is private, so the AI never reads it.");
  if (host !== site) throw new Refused("The page leads to another site, so it was not read.");
}

/** The body as text, counted as it arrives: past the cap the read stops, whatever the server said the size was. */
async function bodyOf(res: Response): Promise<string> {
  const tooBig = () => new Refused("The page is over 1 MB, so it was not read.");
  if (Number(res.headers.get("content-length") ?? 0) > SITE_LIMITS.bytes) {
    await res.body?.cancel().catch(() => {});
    throw tooBig();
  }
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > SITE_LIMITS.bytes) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * One safe GET. Redirects are followed by hand so that each stop is checked
 * like the first link: the rules, then its address after DNS. html: a web
 * page (anything else is refused); otherwise a text file of the site
 * (robots.txt, llms.txt, a sitemap). Throws Refused for what will never be
 * read, and any other error for a site that did not answer.
 */
async function get(start: URL, site: string, html: boolean): Promise<{ url: URL; body: string }> {
  let url = start;
  for (let hop = 0; ; hop++) {
    mayCall(url, site);
    try {
      await assertPublicUrl(url.href);
    } catch (e) {
      // DNS itself failing has an error code and may pass. A private address has none and never will.
      if ((e as { code?: unknown } | null)?.code) throw e;
      throw new Refused("That address is not on the public internet, so it was not read.");
    }
    const res = await seams.fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(SITE_LIMITS.pageMs),
      headers: { "user-agent": AGENT, accept: html ? "text/html,application/xhtml+xml" : "text/plain,text/xml,application/xml" },
    });
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!to || hop >= SITE_LIMITS.hops) throw new Refused("The page redirects too many times, so it was not read.");
      try {
        url = new URL(to, url);
      } catch {
        throw new Refused("The page redirects to a link that cannot be read.");
      }
      continue;
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok || !(html ? /^(text\/html|application\/xhtml\+xml)\b/ : /^(text\/|application\/xml\b)/).test(type)) {
      await res.body?.cancel().catch(() => {});
      // The site having trouble (or asking for a pause) may pass, so the queue tries again. Any other answer stands.
      if (res.status >= 500 || res.status === 429 || res.status === 408) throw new Error(`the site answered ${res.status}`);
      throw new Refused(res.ok ? "That link is not a web page, so it was not read." : res.status === 404 || res.status === 410 ? "That page was not found." : `The site would not show that page (${res.status}).`);
    }
    return { url, body: await bodyOf(res) };
  }
}

// --- robots.txt ------------------------------------------------------------

export type RobotsRule = { allow: boolean; path: string };

/** The Allow and Disallow lines that apply to every program ("User-agent: *"). The reader names no program of its own. */
export function robotsRules(text: string): RobotsRule[] {
  const rules: RobotsRule[] = [];
  let agents: string[] = [];
  let inRules = false;
  for (const raw of text.split(/\r?\n/).slice(0, 5000)) {
    const line = raw.replace(/#.*/, "");
    const at = line.indexOf(":");
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value);
    } else if (key === "allow" || key === "disallow") {
      inRules = true;
      if (value && agents.includes("*") && rules.length < 500) rules.push({ allow: key === "allow", path: value });
    }
  }
  return rules;
}

/** One robots.txt path pattern against a path: "*" is any run of characters, a closing "$" the end. One pass, no regex, so a hostile pattern cannot make it slow. */
function robotsMatch(pattern: string, target: string): boolean {
  const toEnd = pattern.endsWith("$");
  const parts = (toEnd ? pattern.slice(0, -1) : pattern).split("*");
  if (!target.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (toEnd && i === parts.length - 1) return target.length - part.length >= at && target.endsWith(part);
    const found = target.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !toEnd || at === target.length;
}

/** May this path be read? The longest rule that matches decides, and Allow wins a tie. */
export function robotsAllow(rules: RobotsRule[], target: string): boolean {
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!robotsMatch(r.path, target)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

/** The site's robots.txt rules. A site with none, or one that cannot be read, has no rules. */
async function robotsOf(origin: URL, site: string): Promise<RobotsRule[]> {
  try {
    return robotsRules((await get(new URL("/robots.txt", origin), site, false)).body);
  } catch {
    return [];
  }
}

// --- which pages -----------------------------------------------------------

const NOT_A_PAGE = /\.(?:pdf|jpe?g|png|gif|webp|avif|svg|ico|css|m?js|json|xml|txt|md|zip|gz|rar|mp[34]|mov|webm|wav|woff2?|ttf|eot|docx?|xlsx?|pptx?|csv|rss|atom|apk|dmg|exe)$/i;

/** A link found on the site as a page that may be read, or null: https, this site, the default port, no login, no query string, not a file. */
function pageUrl(raw: string, base: URL, site: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw.replace(/&amp;/g, "&"), base);
  } catch {
    return null;
  }
  u.hash = "";
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || bare(u.hostname) !== site || NOT_A_PAGE.test(u.pathname) || u.href.length > 500) return null;
  return u;
}

/** The address a page is stored under: no query string, no "#", no closing slash. A site's own row keeps its closing slash, so its front page never takes its place. */
const storedUrl = (u: URL): string => `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
/** The title over a page's text in a prompt: "dudrents.com/faq". */
const titleOf = (sourceUrl: string): string => sourceUrl.replace(/^https:\/\//, "").slice(0, 200);

const HREF = /<a\b[^<>]*?\bhref\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|([^\s"'<>]+))/gi;
const hrefsOf = (html: string): string[] => [...html.matchAll(HREF)].slice(0, 2000).map((m) => m[1] ?? m[2] ?? m[3] ?? "");
const locsOf = (xml: string): string[] => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].slice(0, 5000).map((m) => m[1]!);

/** The pages the site lists itself: /llms.txt and /sitemap.xml (and the sitemaps a sitemap index names, 5 at most). A site with neither lists nothing. */
async function listedUrls(origin: URL, site: string): Promise<URL[]> {
  const out: Array<URL | null> = [];
  const read = (u: URL) => get(u, site, false).then((r) => r.body, () => "");
  // One pass over the text, however it is written: a link is 500 characters at most (pageUrl takes none longer),
  // so a file of "](" with no closing bracket cannot make every one of them scan to its end.
  const llms = (await read(new URL("/llms.txt", origin))).slice(0, 200_000);
  for (const m of llms.matchAll(/\]\(([^)\s]{1,500})\)|\bhttps:\/\/[^\s<>"')\]]+/g)) out.push(pageUrl(m[1] ?? m[0], origin, site));
  const sitemap = await read(new URL("/sitemap.xml", origin));
  const maps = /<sitemapindex\b/i.test(sitemap) ? locsOf(sitemap).slice(0, 5) : [];
  for (const loc of maps.length ? [] : locsOf(sitemap)) out.push(pageUrl(loc, origin, site));
  for (const map of maps) {
    let u: URL;
    try {
      u = new URL(map.replace(/&amp;/g, "&"));
    } catch {
      continue;
    }
    for (const loc of locsOf(await read(u))) out.push(pageUrl(loc, origin, site));
  }
  return out.filter((u): u is URL => !!u);
}

/**
 * The sources whose facts are live: availability, rates, deposits and promo
 * codes are read at reply time, so the pages they link to (a car's booking
 * page) are never stored. Every other source only names pages of the site
 * (the tolls source its FAQ, the articles source the blog and each article),
 * and those are read and stored like the rest of it.
 */
const LIVE_KINDS: readonly DmAiSourceKind[] = ["fleet", "chauffeur", "yachts", "promos"];

/**
 * The links the brand's live sources give. One that cannot be read refuses
 * the whole read: the live pages cannot be told from the rest, and a rate page
 * must never be stored. The note says the real reason, so the person knows
 * what to fix: no website key saved, a key the website refused, or a source
 * that did not answer.
 */
async function liveLinksOf(clientId: string): Promise<string[]> {
  const row = await prisma.dmAiBrand.findUnique({ where: { clientId } });
  const brand = dmAiBrandOf(row as unknown as Record<string, unknown> | null, decryptSecret);
  if (!brand.sources.length) return [];
  // Nobody waits for this read, so a slow source gets more time than in a reply.
  const { results } = await fetchDmKnowledge(clientId, brand, { fetchImpl: seams.fetch, timeoutMs: 15_000 });
  const live = results.filter((r) => LIVE_KINDS.includes(r.kind));
  const down = live.find((r) => !r.ok);
  if (down) {
    const keyRefused = /^HTTP 40[13]$/.test(down.error ?? "");
    throw new Refused(
      keyRefused && !brand.sourceKey
        ? "The website key is not saved yet, so the live sources could not be read and the website was not read. Save it in Keys and live sources, then press Read now."
        : keyRefused
          ? "The website refused the saved website key, so the live sources could not be read and the website was not read. Check it in Keys and live sources, then press Read now."
          : `The live sources could not be read just now (${down.label}: ${down.error ?? "no answer"}), so the website was not read. Press Read now to try again.`,
    );
  }
  return knowledgeLinks(live);
}

// --- rows ------------------------------------------------------------------

type Kept = { clientId: string; sourceUrl: string; kind: "page" | "transcript"; name: string; parentId: string | null };

/**
 * One read text as its row, by the key that makes a second read an update and
 * never a second row: [clientId, scope, sourceUrl]. Text that did not change
 * only moves fetchedAt. False when the address belongs to another row (a page
 * a person added on its own is read by its own job, and stays theirs).
 */
async function keep(k: Kept, text: string, now: Date): Promise<boolean> {
  const where = { clientId_scope_sourceUrl: { clientId: k.clientId, scope: KB_SCOPE, sourceUrl: k.sourceUrl } };
  const had = await prisma.knowledgeFile.findUnique({ where, select: { kind: true, parentId: true, extractedText: true, status: true } });
  if (had && (had.parentId !== k.parentId || had.kind !== k.kind)) return false;
  if (had && had.extractedText === text && had.status === "ready") {
    await prisma.knowledgeFile.update({ where, data: { fetchedAt: now } });
    return true;
  }
  const data = { extractedText: text, status: "ready", note: null, fetchedAt: now };
  if (had) await prisma.knowledgeFile.update({ where, data });
  else await prisma.knowledgeFile.create({ data: { ...where.clientId_scope_sourceUrl, kind: k.kind, name: k.name, storageKey: "", parentId: k.parentId, ...data } });
  return true;
}

type LinkRow = { id: string; clientId: string; sourceUrl: string };

/** One page a person added by its link, into its own row. */
async function readPage(row: LinkRow, now: Date): Promise<void> {
  const start = new URL(row.sourceUrl);
  const site = bare(start.hostname);
  mayCall(start, site);
  const live = await seams.live(row.clientId);
  if (skipAsLive(start.href, live)) throw new Refused(NOTE_LIVE);
  if (!robotsAllow(await robotsOf(start, site), start.pathname + start.search)) throw new Refused(NOTE_ROBOTS);
  const page = await get(start, site, true);
  if (skipAsLive(page.url.href, live)) throw new Refused(NOTE_LIVE);
  const text = htmlToText(page.body).slice(0, MAX_EXTRACTED_CHARS);
  if (!text) throw new Refused("No text could be read from this page. It may only show in a browser.");
  await prisma.knowledgeFile.update({ where: { id: row.id }, data: { extractedText: text, status: "ready", note: null, fetchedAt: now } });
}

/**
 * A whole site into `page` rows under its own row. The pages come from what
 * the site lists (llms.txt, sitemap.xml) and from the links on its pages,
 * nearest first. A page that fails is skipped; the start page failing fails
 * the read, and nothing stored is touched.
 */
async function readSite(row: LinkRow, now: Date): Promise<void> {
  const start = new URL(row.sourceUrl);
  const site = bare(start.hostname);
  mayCall(start, site);
  const live = await seams.live(row.clientId);
  if (skipAsLive(start.href, live)) throw new Refused(NOTE_LIVE);
  const robots = await robotsOf(start, site);
  if (!robotsAllow(robots, start.pathname)) throw new Refused(NOTE_ROBOTS);

  const before = await prisma.knowledgeFile.findMany({ where: { parentId: row.id }, select: { id: true, sourceUrl: true } });
  const deadline = seams.now() + SITE_LIMITS.runMs;
  const lined = new Set<string>();
  const queue: Array<{ url: URL; depth: number }> = [];
  const line = (url: URL | null, depth: number): void => {
    if (!url || depth > SITE_LIMITS.depth || queue.length >= 2000) return;
    const k = `${bare(url.hostname)}${url.pathname.replace(/\/+$/, "")}`;
    if (lined.has(k)) return;
    lined.add(k);
    queue.push({ url, depth });
  };
  line(start, 0);
  for (const u of await listedUrls(start, site)) line(u, 1);

  const seen = new Set<string>();
  let tried = 0;
  let cut = false;
  while (queue.length && tried < SITE_LIMITS.pages) {
    if (seams.now() > deadline) {
      cut = true;
      break;
    }
    const { url, depth } = queue.shift()!;
    if (!robotsAllow(robots, url.pathname) || skipAsLive(url.href, live)) continue;
    if (tried) await seams.pause(SITE_LIMITS.pauseMs);
    if (tried++ % 5 === 0) {
      await prisma.knowledgeFile.update({ where: { id: row.id }, data: { note: `Reading ${tried} of ${Math.min(SITE_LIMITS.pages, tried + queue.length)}` } });
    }
    let page: { url: URL; body: string };
    try {
      page = await get(url, site, true);
    } catch (error) {
      // The first page tried is the start page: without it the read has failed, for the reason it gave.
      if (tried === 1) throw error;
      continue;
    }
    for (const href of hrefsOf(page.body)) line(pageUrl(href, page.url, site), depth + 1);
    // A redirect can end on a page that may not be kept: the same rules again for where it ended.
    if (!pageUrl(page.url.href, page.url, site) || !robotsAllow(robots, page.url.pathname) || skipAsLive(page.url.href, live)) continue;
    const sourceUrl = storedUrl(page.url);
    const text = htmlToText(page.body).slice(0, MAX_EXTRACTED_CHARS);
    if (text && !seen.has(sourceUrl) && (await keep({ clientId: row.clientId, sourceUrl, kind: "page", name: titleOf(sourceUrl), parentId: row.id }, text, now))) seen.add(sourceUrl);
  }

  // C28: stored pages are dropped only by a read that worked. The start page was read (or this line is never
  // reached), the read was not cut short, and at least half of the pages stored before it were seen again.
  const gone = before.filter((p) => !seen.has(p.sourceUrl ?? ""));
  if (!cut && gone.length && (before.length - gone.length) * 2 >= before.length) {
    await prisma.knowledgeFile.deleteMany({ where: { id: { in: gone.map((p) => p.id) }, parentId: row.id } });
  }
  const pages = await prisma.knowledgeFile.count({ where: { parentId: row.id } });
  if (!pages) throw new Refused("No text could be read from this site. Its pages may only show in a browser.");
  await prisma.knowledgeFile.update({ where: { id: row.id }, data: { status: "ready", note: `${pages} ${pages === 1 ? "page" : "pages"}`, fetchedAt: now } });
}

/**
 * Job "responder-read": read one link of the knowledge base again, a page or
 * a whole site. Ends on ready, or on failed with the reason in the note. A
 * site that did not answer also fails the job, so the queue tries again.
 */
export async function readSource(knowledgeFileId: string, now = new Date()): Promise<void> {
  const row = await prisma.knowledgeFile.findUnique({ where: { id: knowledgeFileId }, select: { id: true, clientId: true, scope: true, kind: true, sourceUrl: true, parentId: true } });
  // Only a link of the knowledge base that a person added. A page of a site is read with its site.
  if (!row || row.scope !== KB_SCOPE || row.parentId || (row.kind !== "site" && row.kind !== "page") || !row.sourceUrl) return;
  const link = { id: row.id, clientId: row.clientId, sourceUrl: row.sourceUrl };
  await prisma.knowledgeFile.update({ where: { id: row.id }, data: { status: "processing", note: null } });
  try {
    await (row.kind === "site" ? readSite(link, now) : readPage(link, now));
  } catch (error) {
    // A link that is not a link at all (new URL throws a TypeError with a code) is refused like any other.
    const refused = error instanceof Refused || (error as { code?: unknown } | null)?.code === "ERR_INVALID_URL";
    if (!refused) console.error(`[worker] knowledge link ${row.id} could not be read:`, error instanceof Error ? error.message : error);
    const note = error instanceof Refused ? error.message : refused ? "That is not a link that can be read." : "The site could not be reached just now. Press Read now to try again.";
    await prisma.knowledgeFile.update({ where: { id: row.id }, data: { status: "failed", note } });
    if (!refused) throw error;
  }
}

// --- posted videos ---------------------------------------------------------

/**
 * One `transcript` row for each posted video of the brand that has a
 * transcript (sourceUrl "media:<assetId>"), and none for a video that is no
 * longer posted. A posted video nobody transcribed yet, whose file is still on
 * disk, is sent to the existing transcription first. Returns the rows kept.
 */
// ponytail: only videos up to 5 minutes are transcribed here, 3 minutes each, until the run is 8 minutes old.
// A longer video gets its transcript from Generate caption. One job per video if long videos matter.
export async function syncTranscripts(clientId: string, now = new Date()): Promise<number> {
  const posted = { clientId, kind: "video", posts: { some: { deletedAt: null, targets: { some: { status: "posted" as const } } } } };
  const deadline = seams.now() + SITE_LIMITS.runMs;
  const silent = await prisma.mediaAsset.findMany({
    where: { ...posted, transcript: { equals: Prisma.DbNull }, sourceDeletedAt: null, durationSec: { lte: 300 } },
    select: { id: true, storageKey: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  for (const v of silent) {
    if (seams.now() > deadline) break;
    const heard = await Promise.race([seams.hear(path.join(env.STORAGE_DIR, v.storageKey)), new Promise<null>((r) => void setTimeout(() => r(null), 180_000).unref())]);
    if (heard?.segments.length) await prisma.mediaAsset.update({ where: { id: v.id }, data: { transcript: heard.segments as unknown as Prisma.InputJsonValue } });
  }

  const videos = await prisma.mediaAsset.findMany({
    where: { ...posted, transcript: { not: Prisma.DbNull } },
    select: { id: true, originalName: true, transcript: true },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  const kept: string[] = [];
  for (const v of videos) {
    const text = transcriptFromSegments(v.transcript).slice(0, MAX_EXTRACTED_CHARS);
    const sourceUrl = `media:${v.id}`;
    const name = (v.originalName ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 200) || "Video";
    if (text && (await keep({ clientId, sourceUrl, kind: "transcript", name, parentId: null }, text, now))) kept.push(sourceUrl);
  }
  await prisma.knowledgeFile.deleteMany({ where: { clientId, scope: KB_SCOPE, kind: "transcript", sourceUrl: { notIn: kept } } });
  return kept.length;
}

// --- the queue -------------------------------------------------------------

/**
 * Job "responder-refresh", every day at 6:00: every link a person added is
 * read again, and every brand with a knowledge base gets its video
 * transcripts brought up to date. Each is its own job, so one slow site holds
 * up nothing else.
 */
export async function refreshResponder(): Promise<void> {
  const links = await prisma.knowledgeFile.findMany({
    where: { scope: KB_SCOPE, parentId: null, kind: { in: ["site", "page"] }, sourceUrl: { startsWith: "https://" } },
    select: { id: true },
    take: 5000,
  });
  for (const l of links) await seams.enqueue("knowledge", { kind: "responder-read", knowledgeFileId: l.id }, { key: `responder-read:${l.id}` });
  const brands = await prisma.knowledgeFile.findMany({ where: { scope: KB_SCOPE }, distinct: ["clientId"], select: { clientId: true } });
  for (const b of brands) await seams.enqueue("knowledge", { kind: "responder-transcripts", clientId: b.clientId }, { key: `responder-transcripts:${b.clientId}` });
}

/** Every job of the "knowledge" queue. A job with no kind is a dropped file (Ideas, Studio and the AI Responder alike). */
export type KnowledgeJob =
  | { kind?: undefined; knowledgeFileId: string }
  | { kind: "responder-read"; knowledgeFileId: string }
  | { kind: "responder-refresh" }
  | { kind: "responder-transcripts"; clientId: string };

export async function runKnowledgeJob(job: KnowledgeJob): Promise<void> {
  const j = job as { kind?: unknown; knowledgeFileId?: unknown; clientId?: unknown };
  if (j.kind === "responder-refresh") return refreshResponder();
  if (j.kind === "responder-transcripts") return typeof j.clientId === "string" ? void (await syncTranscripts(j.clientId)) : undefined;
  if (typeof j.knowledgeFileId !== "string") return;
  if (j.kind === "responder-read") return readSource(j.knowledgeFileId);
  if (j.kind === undefined) return extractKnowledgeFile(j.knowledgeFileId);
}
