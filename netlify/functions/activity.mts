import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";
import { checkAccess } from "../lib/access.mjs";

// Recent activity across the site for the Home page: who saved what, newest first.
// GET ?days=3 (1–14). Read-only: it looks at what the other tabs already save.
const st = (name: string) => getStore({ name, consistency: "strong" });
const s = (v: any, n = 120) => (typeof v === "string" ? v.trim().slice(0, n) : "");
type Item = { at: string; who: string; what: string; tab: string };

// stores whose keys start with the save time: "entry/2026-12-02T…", so old ones are skipped without reading them
async function timed(name: string, prefix: string, since: string, max = 80) {
  const b = st(name);
  const { blobs } = await b.list({ prefix });
  const keys = blobs.map((x) => x.key).filter((k) => k.slice(prefix.length, prefix.length + 24) >= since).sort().slice(-max);
  return (await Promise.all(keys.map((k) => b.get(k, { type: "json" }).catch(() => null)))).filter(Boolean) as any[];
}
// small stores: read everything and keep what changed since then
async function all(name: string, prefix: string, max = 500) {
  const b = st(name);
  const { blobs } = await b.list({ prefix });
  return (await Promise.all(blobs.slice(0, max).map((x) => b.get(x.key, { type: "json" }).catch(() => null)))).filter(Boolean) as any[];
}

export default async (req: Request) => {
  const denied = checkAccess(req);
  if (denied) return denied;
  const days = Math.max(1, Math.min(14, parseInt(new URL(req.url).searchParams.get("days") || "3", 10) || 3));
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const earlier = new Date(Date.now() - (days + 45) * 864e5).toISOString(); // reviews / sign-offs of things sent in the weeks before
  const out: Item[] = [];
  const add = (at: any, who: any, what: string, tab: string) => { if (typeof at === "string" && at >= since) out.push({ at, who: s(who, 80) || "Someone", what, tab }); };
  const tasks: Promise<void>[] = [
    all("print-layouts", "l/").then((xs) => xs.forEach((d) => {
      const name = [d.specNo && "Spec # " + s(d.specNo, 40), s(d.customer)].filter(Boolean).join(" · ") || "a print layout";
      add(d.updatedAt, d.updatedBy, `${d.createdAt && d.createdAt === d.updatedAt ? "created" : "saved"} print layout ${name}`, "layouts");
    })),
    all("order-checks", "c/").then((xs) => xs.forEach((d) => {
      const name = [d.spec && "Spec # " + s(d.spec, 40), s(d.customer)].filter(Boolean).join(" · ") || "an order";
      add(d.updatedAt, d.updatedBy, `${d.createdAt === d.updatedAt ? "saved a new" : "updated the"} order check for ${name}${d.verdict ? ` (${s(d.verdict, 60)})` : ""}`, "order");
    })),
    all("plate-library", "p/").then((xs) => xs.forEach((d) => add(d.savedAt, d.savedBy, `saved plate "${s(d.name, 60) || "plate"}" to the ${s(d.customer)} library`, "layouts"))),
    timed("shift-handoffs", "entry/", since).then((xs) => xs.forEach((e) => add(e.savedAt, e.supervisor, `logged the ${s(e.shift, 20) || ""} shift handoff`.replace("  ", " "), "handoff"))),
    timed("change-requests", "req/", since).then((xs) => xs.forEach((r) => add(r.savedAt, r.name, `sent a change request${r.type ? ": " + s(r.type, 60) : ""}${r.machine ? " · " + s(r.machine, 60) : ""}`, "requests"))),
    timed("change-requests", "req/", earlier, 200).then((xs) => xs.forEach((r) => { if (r.reviewedAt && r.status && r.status !== "New") add(r.reviewedAt, r.reviewedBy, `marked a change request ${s(r.status, 20).toLowerCase()}${r.machine ? " · " + s(r.machine, 60) : ""}`, "requests"); })),
    timed("machine-cleanups", "log/", since).then((xs) => xs.forEach((c) => add(c.savedAt, (c.crew || [])[0], `signed off clean-up on ${s(c.machineName) || s(c.machine) || "a machine"}`, "cleanup"))),
    timed("machine-cleanups", "log/", earlier, 200).then((xs) => xs.forEach((c) => { if (c.verifiedAt && c.supervisor) add(c.verifiedAt, c.supervisor, `${c.status === "Rejected" ? "sent back" : "verified"} clean-up on ${s(c.machineName) || s(c.machine) || "a machine"}`, "cleanup"); })),
  ];
  // one store failing (or not made yet) never blanks the whole list
  await Promise.all(tasks.map((t) => t.catch((e: any) => console.error("activity part failed", e?.message))));
  out.sort((a, b) => b.at.localeCompare(a.at));
  return Response.json({ items: out.slice(0, 40), since, days });
};

export const config: Config = { path: "/api/activity" };
