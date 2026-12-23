import { createHash } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import type { PrismaClient } from "@prisma/client";
import { KB_SCOPE } from "./responderKnowledge";

/**
 * What Dud Rents needs in the database before the AI Responder can answer as
 * Dud, loaded by an operator once, and again whenever the two study files
 * change or an Instagram account was connected since the last run:
 *
 *   pnpm --filter @toreroflow/db exec dotenv -e ../../.env -- tsx src/seedAiResponder.ts <clientId>
 *
 * 1. The DM study as the two pinned study documents: answers.md and style.md
 *    under prisma/seed/ai-responder/dud-rents. A document a person changed by
 *    hand since the last run is left alone: each row keeps the fingerprint of
 *    the text this loader put in (storageKey, these rows have no stored file),
 *    and a row whose text no longer matches its fingerprint is not this
 *    loader's to overwrite.
 * 2. The automated-assistant line, switched off (owner decision Q4), once: on
 *    the run that makes the brand's first study rows. See below why once.
 * 3. The links the AI may send (owner decision Q5, and the 1 on 1 since 22 Dec
 *    2026), on each Instagram account of the brand that has no links saved. An
 *    account that still has the first two gets the 1 on 1 put in front.
 *
 * Running it twice changes nothing, and it turns nothing on: it never touches
 * `enabled` or `mode`, and an account it makes a settings row for gets the
 * safe defaults (off, drafts).
 */
const SEED_DIR = new URL("../prisma/seed/ai-responder/dud-rents/", import.meta.url);
const SEED_FILES = [
  { file: "answers.md", name: "DM study: answers" },
  { file: "style.md", name: "DM study: style" },
] as const;

/** The page to book a 1 on 1 (core knows it by the word "call"), the investor page and the ebook page, in the shape DmAiSettings.links holds: [{ label, url }]. */
export const SEED_LINKS = [
  { label: "Book a 1 on 1 call", url: "https://dudrents.com/book/book-a-1-on-1" },
  { label: "Investor page", url: "https://dudrents.com/invest" },
  { label: "Ebook", url: "https://stan.store/dudthecarguy" },
] as const;

const print = (text: string): string => `seed:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
const readSeed = (file: string): string => fs.readFileSync(new URL(file, SEED_DIR), "utf8").replace(/\r/g, "");

/** created, updated (the file changed since the last run), same, or kept (a person edited the row, so it stays). */
export type SeedResult = "created" | "updated" | "same" | "kept";

export interface SeedReport {
  files: Record<string, SeedResult>;
  /** off: this run switched the automated-assistant line off. left: this run did not touch it. */
  assistantLine: "off" | "left";
  /** Each Instagram account of the brand, by handle: saved (it had no links, now it has them all), added (it had the first two, now the 1 on 1 too) or kept (its own links stay). */
  links: Record<string, "saved" | "added" | "kept">;
}

export async function seedAiResponder(
  prisma: Pick<PrismaClient, "client" | "knowledgeFile" | "dmAiBrand" | "dmAccount" | "dmAiSettings">,
  clientId: string,
  read: (file: string) => string = readSeed,
  now = new Date(),
): Promise<SeedReport> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
  if (!client) throw new Error("No brand has that id.");
  // The two files are one brand's own answers and voice: on any other brand they would be wrong, phone number included.
  if (!/dud\s*rents/i.test(client.name)) throw new Error("These study documents are for Dud Rents, and that brand is not Dud Rents.");

  const seeds = await Promise.all(
    SEED_FILES.map(async ({ file, name }) => {
      const where = { clientId_scope_sourceUrl: { clientId, scope: KB_SCOPE, sourceUrl: `seed:dud-rents/${file}` } };
      return { file, name, where, text: read(file), had: await prisma.knowledgeFile.findUnique({ where, select: { extractedText: true, storageKey: true } }) };
    }),
  );

  // Decision Q4: Dud Rents answers as Dud, with no automated-assistant line, and the line is on by default.
  // The database cannot say whether a person chose the value it holds: DmAiBrand has one updatedById for the whole
  // row, stamped by every save of the brand (the Claude key, the sources, the email), and nothing records who last
  // set `disclose`. So the line is switched off on one run only, the one that finds no study row of this brand, and
  // before any row is made: a run that stops halfway has either done it already or is still the first run next time.
  // Every later run leaves the line alone, so a person who turns it back on keeps it on.
  const first = seeds.every((s) => !s.had);
  if (first) await prisma.dmAiBrand.upsert({ where: { clientId }, create: { clientId, disclose: false }, update: { disclose: false } });

  const files: Record<string, SeedResult> = {};
  for (const { file, name, where, text, had } of seeds) {
    if (!had) {
      await prisma.knowledgeFile.create({
        data: { ...where.clientId_scope_sourceUrl, kind: "study", name, storageKey: print(text), extractedText: text, status: "ready", fetchedAt: now },
      });
      files[file] = "created";
    } else if (had.storageKey !== print(had.extractedText)) {
      files[file] = "kept";
    } else if (had.extractedText === text) {
      files[file] = "same";
    } else {
      await prisma.knowledgeFile.update({ where, data: { extractedText: text, storageKey: print(text), fetchedAt: now } });
      files[file] = "updated";
    }
  }

  // Decision Q5: a reply keeps only the links saved for its account, and no live source holds these.
  // ponytail: "no links saved" is an empty list, so an account whose links a person removed gets them back on the
  // next run, and so does the 1 on 1 beside the first two. Nothing in the row tells the two apart. Keep a marker (as the study rows do) if that ever matters.
  const links: SeedReport["links"] = {};
  const accounts = await prisma.dmAccount.findMany({
    where: { clientId, platform: "instagram" },
    select: { id: true, username: true, aiSettings: { select: { links: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const a of accounts) {
    const saved = a.aiSettings?.links;
    const own = Array.isArray(saved) ? (saved as Array<{ label: string; url: string }>) : [];
    const [call, ...firstTwo] = SEED_LINKS;
    const has = (url: string) => own.some((l) => l?.url === url);
    const adds = own.length > 0 && own.length < 5 && !has(call.url) && firstTwo.every((l) => has(l.url));
    if (!own.length || adds) {
      const data = { links: [...(adds ? [call, ...own] : SEED_LINKS)].map((l) => ({ ...l })) };
      await prisma.dmAiSettings.upsert({ where: { dmAccountId: a.id }, create: { dmAccountId: a.id, ...data }, update: data });
    }
    links[a.username ?? a.id] = adds ? "added" : own.length ? "kept" : "saved";
  }
  return { files, assistantLine: first ? "off" : "left", links };
}

// Run as a script: the brand's id is the one argument.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const clientId = process.argv[2];
  if (!clientId) {
    console.error("Usage: tsx src/seedAiResponder.ts <clientId>");
    process.exit(1);
  }
  const { getPrisma } = await import("./index");
  const prisma = getPrisma();
  try {
    const report = await seedAiResponder(prisma, clientId);
    console.log(report);
    if (!Object.keys(report.links).length) console.log("No Instagram account of this brand is connected yet, so no links were saved. Run this again after both are connected.");
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
