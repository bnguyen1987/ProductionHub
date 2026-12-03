import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";
import { checkAccess } from "../lib/access.mjs";

// New Order Checker: saved checks. One blob per check ("c/<id>").
// GET → list (summary only), GET ?id= → one check, PUT ?id= → save, DELETE ?id= → remove.
// createdBy is set on the first save and kept; updatedBy is whoever saved last.
const store = () => getStore({ name: "order-checks", consistency: "strong" });
const s = (v: any, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : typeof v === "number" && isFinite(v) ? String(v) : "");
const okId = (id: string) => /^[A-Za-z0-9_-]{4,40}$/.test(id);
const FIELDS = ["customer", "part", "spec", "style", "L", "W", "D", "sheetW", "sheetL", "flute", "grade", "colors", "qty", "up", "rule", "handholes", "upMode"];

function clean(b: any) {
  const doc: any = {};
  for (const k of FIELDS) doc[k] = s(b[k], 120);
  doc.notes = s(b.notes, 1000);
  doc.verdict = s(b.verdict, 160);
  return doc;
}

export default async (req: Request) => {
  const denied = checkAccess(req);
  if (denied) return denied;
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || "";
  const blobs = store();
  try {
    if (req.method === "GET") {
      if (id) {
        if (!okId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
        const v = await blobs.get("c/" + id, { type: "json" });
        return v ? Response.json({ check: { id, ...v } }) : Response.json({ error: "Not found" }, { status: 404 });
      }
      const { blobs: list } = await blobs.list({ prefix: "c/" });
      const checks = (await Promise.all(list.slice(0, 500).map(async (b) => {
        const v: any = await blobs.get(b.key, { type: "json" });
        return v ? { id: b.key.slice(2), customer: v.customer, part: v.part, spec: v.spec, style: v.style, verdict: v.verdict, qty: v.qty, flute: v.flute, grade: v.grade, colors: v.colors, sheetW: v.sheetW, sheetL: v.sheetL, createdBy: v.createdBy, createdAt: v.createdAt, updatedBy: v.updatedBy, updatedAt: v.updatedAt } : null;
      }))).filter(Boolean).sort((a: any, b: any) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return Response.json({ checks });
    }
    if (req.method === "PUT") {
      if (!okId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
      const raw = await req.text();
      if (raw.length > 50_000) return Response.json({ error: "That is too big to save" }, { status: 413 });
      const b = JSON.parse(raw), updatedBy = s(b.updatedBy, 80);
      if (!updatedBy) return Response.json({ error: "Your name is required" }, { status: 400 });
      const prev: any = await blobs.get("c/" + id, { type: "json" });
      const now = new Date().toISOString();
      const doc = { ...clean(b), createdBy: s(prev?.createdBy, 80) || updatedBy, createdAt: s(prev?.createdAt, 40) || now, updatedBy, updatedAt: now };
      await blobs.setJSON("c/" + id, doc);
      return Response.json({ check: { id, ...doc } });
    }
    if (req.method === "DELETE") {
      if (!okId(id)) return Response.json({ error: "Bad id" }, { status: 400 });
      await blobs.delete("c/" + id);
      return Response.json({ ok: true });
    }
    return new Response("Method not allowed", { status: 405 });
  } catch (e: any) {
    console.error("orders error", e?.message);
    return Response.json({ error: "Could not reach storage. Try again." }, { status: 500 });
  }
};

export const config: Config = { path: "/api/orders" };
