// Cloud sync helpers — manual push/pull for companies + deals,
// plus document upload to the portfolio-docs bucket.
//
// Designed to fail gracefully if the migration hasn't been applied yet:
// every helper returns { ok, error?, notProvisioned? } and never throws.

import { syncSupabase as supabaseTyped } from "@/integrations/sync-supabase/client";
import {
  loadCompanies,
  saveCompanies,
  type Company,
} from "./portfolio-data";

// Tables created in a not-yet-typed migration; cast away strict typing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const supabase = supabaseTyped as any;

const BUCKET = "portfolio-docs";
const DEALS_KEY = "pipeline_deals_v1";

type Result<T = unknown> = {
  ok: boolean;
  error?: string;
  notProvisioned?: boolean;
  data?: T;
};

export type DocumentRow = {
  id: string;
  company_id: string | null;
  company_name: string | null;
  kind: string;
  filename: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  uploaded_at: string;
};

function isMissing(err: { code?: string; message?: string } | null | undefined) {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "PGRST205") return true;
  const m = (err.message || "").toLowerCase();
  return (
    m.includes("does not exist") ||
    m.includes("could not find the table") ||
    m.includes("bucket not found")
  );
}

function isUnreachable(err: { code?: string; message?: string } | null | undefined) {
  if (!err) return false;
  const m = (err.message || "").toLowerCase();
  return (
    m.includes("failed to fetch") ||
    m.includes("networkerror") ||
    m.includes("timeout") ||
    m.includes("timed out") ||
    m.includes("connection") ||
    m.includes("econnrefused") ||
    m.includes("fetch failed")
  );
}

// Shared error-shaping for every push/pull/upload call below. Distinguishes
// "tables not provisioned" (isMissing) from "can't reach the project at all"
// (isUnreachable, e.g. a Supabase free-tier project that auto-paused after
// being idle) instead of surfacing both as the same generic message.
function errorFields(err: { code?: string; message?: string } | null | undefined) {
  return {
    error: isUnreachable(err)
      ? "Can't reach the cloud database. If this Supabase project has been idle, it may have auto-paused (free tier pauses after a period of inactivity) — open supabase.com/dashboard to check and restore it, then retry."
      : err?.message,
    notProvisioned: isMissing(err),
  };
}

// ---------------- Companies ----------------
// What the cloud last held for each company (JSON). Lets pushCompanies() send only companies that actually changed
// on this device, so a stale copy of an untouched company can never overwrite a newer edit made on another laptop.
const cloudJson = new Map<string, string>();

function notifyCompaniesChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("portfolio:companies-changed"));
  }
}

export async function pushCompanies(): Promise<Result> {
  const list = loadCompanies();
  if (list.length === 0) return { ok: true };

  // Respect tombstones before upserting -- otherwise a device with a stale
  // local copy of a since-deleted company would resurrect it here on its
  // next unrelated save. See deleted_company_ids migration for context.
  const { data: tombstones, error: tErr } = await supabase
    .from("deleted_company_ids")
    .select("id");
  if (tErr) {
    // Tombstone check failing shouldn't block a normal push entirely, but we
    // also shouldn't risk resurrecting a deleted row -- fail safe by
    // reporting the error rather than pushing blind.
    return { ok: false, ...errorFields(tErr) };
  }
  const deletedIds = new Set((tombstones || []).map((t: { id: string }) => t.id));

  const filtered = list.filter((c) => !deletedIds.has(c.id));
  if (filtered.length !== list.length) {
    // Self-heal: this device's local cache still had a company that's been
    // deleted elsewhere. Drop it locally too instead of trying again next push.
    saveCompanies(filtered);
  }
  if (filtered.length === 0) return { ok: true };

  const changed = filtered.filter((c) => cloudJson.get(c.id) !== JSON.stringify(c));
  if (changed.length === 0) return { ok: true };
  const rows = changed.map((c) => ({
    id: c.id,
    payload: c,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase
    .from("portfolio_companies")
    .upsert(rows, { onConflict: "id" });
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  changed.forEach((c) => cloudJson.set(c.id, JSON.stringify(c)));
  return { ok: true };
}

// Delete a company everywhere: removes the row from portfolio_companies
// immediately (not just by omission from a future push) and records a
// tombstone so no other device's stale local cache can resurrect it.
export async function deleteCompanyRemote(id: string): Promise<Result> {
  const { error: delErr } = await supabase.from("portfolio_companies").delete().eq("id", id);
  if (delErr) {
    return { ok: false, ...errorFields(delErr) };
  }
  cloudJson.delete(id);
  const { error: tombErr } = await supabase
    .from("deleted_company_ids")
    .upsert([{ id, deleted_at: new Date().toISOString() }], { onConflict: "id" });
  if (tombErr) {
    return { ok: false, ...errorFields(tombErr) };
  }
  return { ok: true };
}

// Debounced push, for callers that save on every keystroke (e.g. inline
// editable fields in the Monitoring Dashboard tabs). Without this, a push
// after every keystroke would re-upsert the entire company list on every
// change. Companies edited before this timer fires are still safe: they're
// already saved to localStorage synchronously by updateCompany(), this only
// delays the cloud copy by a moment.
let _pushCompaniesTimer: ReturnType<typeof setTimeout> | null = null;
export function pushCompaniesDebounced(delayMs = 1200) {
  if (_pushCompaniesTimer) clearTimeout(_pushCompaniesTimer);
  _pushCompaniesTimer = setTimeout(() => {
    _pushCompaniesTimer = null;
    pushCompanies().catch(() => {
      // best-effort; next debounced call or manual Sync will retry
    });
  }, delayMs);
}

export async function pullCompanies(): Promise<Result> {
  const { data, error } = await supabase
    .from("portfolio_companies")
    .select("payload");
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  if (!data || data.length === 0) return { ok: true };
  const local = loadCompanies();
  const merged = new Map<string, Company>();
  local.forEach((c) => merged.set(c.id, c));
  data.forEach((row: { payload: Company }) =>
    merged.set(row.payload.id, row.payload),
  );
  saveCompanies(Array.from(merged.values()));
  return { ok: true };
}

// ---------------- Live sync (companies) ----------------
// Catch up with the cloud: the cloud's copy wins for companies it has; companies only this device has are kept and
// pushed. Skipped while a local edit is waiting to be pushed, so an in-flight edit is never overwritten.
export async function refreshCompaniesFromCloud(): Promise<Result> {
  if (_pushCompaniesTimer) return { ok: true };
  const { data, error } = await supabase.from("portfolio_companies").select("payload");
  if (error) return { ok: false, ...errorFields(error) };
  const { data: tombstones } = await supabase.from("deleted_company_ids").select("id");
  if (_pushCompaniesTimer) return { ok: true };
  const deletedIds = new Set((tombstones || []).map((t: { id: string }) => t.id));
  const remote = new Map<string, Company>();
  (data || []).forEach((row: { payload: Company }) => {
    if (row.payload && !deletedIds.has(row.payload.id)) remote.set(row.payload.id, row.payload);
  });
  const local = loadCompanies();
  const next: Company[] = [];
  let changed = false;
  let localOnly = false;
  const seen = new Set<string>();
  for (const c of local) {
    if (deletedIds.has(c.id)) { changed = true; continue; }
    const r = remote.get(c.id);
    if (r) {
      if (JSON.stringify(r) !== JSON.stringify(c)) changed = true;
      next.push(r);
      seen.add(c.id);
    } else {
      next.push(c);
      localOnly = true;
    }
  }
  remote.forEach((r, id) => {
    if (!seen.has(id)) { next.push(r); changed = true; }
  });
  cloudJson.clear();
  remote.forEach((r, id) => cloudJson.set(id, JSON.stringify(r)));
  if (changed) {
    saveCompanies(next);
    notifyCompaniesChanged();
  }
  if (localOnly) pushCompaniesDebounced();
  return { ok: true };
}

// Instant updates: other laptops' edits arrive through Supabase realtime. Returns a cleanup function.
export function startCompaniesRealtime(): () => void {
  if (typeof window === "undefined") return () => {};
  const applyOne = (c: Company | undefined) => {
    if (!c || !c.id || _pushCompaniesTimer) return;
    const json = JSON.stringify(c);
    cloudJson.set(c.id, json);
    const local = loadCompanies();
    const cur = local.find((x) => x.id === c.id);
    if (cur && JSON.stringify(cur) === json) return; // our own echo
    saveCompanies(cur ? local.map((x) => (x.id === c.id ? c : x)) : [...local, c]);
    notifyCompaniesChanged();
  };
  const removeOne = (id: string | undefined) => {
    if (!id) return;
    cloudJson.delete(id);
    const local = loadCompanies();
    if (local.some((x) => x.id === id)) {
      saveCompanies(local.filter((x) => x.id !== id));
      notifyCompaniesChanged();
    }
  };
  const channel = supabase
    .channel("portfolio_companies_live")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "portfolio_companies" },
      (p: { eventType: string; new?: { payload?: Company }; old?: { id?: string } }) => {
        if (p.eventType === "DELETE") removeOne(p.old?.id);
        else applyOne(p.new?.payload);
      },
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "deleted_company_ids" },
      (p: { new?: { id?: string } }) => removeOne(p.new?.id),
    )
    .subscribe((status: string) => {
      // (Re)connected: catch up on anything missed while offline or asleep.
      if (status === "SUBSCRIBED") void refreshCompaniesFromCloud();
    });
  const onVisible = () => {
    if (!document.hidden) void refreshCompaniesFromCloud();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onVisible);
    supabase.removeChannel(channel);
  };
}

// ---------------- Deals ----------------
type Deal = { id: string; [k: string]: unknown };

function loadDealsLocal(): Deal[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(DEALS_KEY) || "[]") as Deal[];
  } catch {
    return [];
  }
}
function saveDealsLocal(deals: Deal[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(DEALS_KEY, JSON.stringify(deals));
}

export async function pushDeals(): Promise<Result> {
  const list = loadDealsLocal();
  if (list.length === 0) return { ok: true };
  const rows = list.map((d) => ({
    id: d.id,
    payload: d,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase
    .from("pipeline_deals")
    .upsert(rows, { onConflict: "id" });
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  return { ok: true };
}

export async function pullDeals(): Promise<Result> {
  const { data, error } = await supabase
    .from("pipeline_deals")
    .select("payload");
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  if (!data) return { ok: true };
  const local = loadDealsLocal();
  const merged = new Map<string, Deal>();
  local.forEach((d) => merged.set(d.id, d));
  data.forEach((row: { payload: Deal }) => merged.set(row.payload.id, row.payload));
  saveDealsLocal(Array.from(merged.values()));
  return { ok: true };
}

// Pull and OVERWRITE local cache for companies.
export async function pullCompaniesOverwrite(): Promise<Result<Company[]>> {
  const { data, error } = await supabase
    .from("portfolio_companies")
    .select("payload");
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  const { data: tombstones } = await supabase.from("deleted_company_ids").select("id");
  const deletedIds = new Set((tombstones || []).map((t: { id: string }) => t.id));
  const list = (data || [])
    .map((row: { payload: Company }) => row.payload)
    .filter((c: Company) => !deletedIds.has(c.id));
  saveCompanies(list);
  cloudJson.clear();
  list.forEach((c: Company) => cloudJson.set(c.id, JSON.stringify(c)));
  return { ok: true, data: list };
}

// Pull and OVERWRITE local cache for deals.
export async function pullDealsOverwrite(): Promise<Result<Deal[]>> {
  const { data, error } = await supabase
    .from("pipeline_deals")
    .select("payload");
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  const list = (data || []).map((row: { payload: Deal }) => row.payload);
  saveDealsLocal(list);
  return { ok: true, data: list };
}

// ---------------- Sync orchestration ----------------
export async function syncAll(): Promise<Result> {
  const results = await Promise.all([
    pushCompanies(),
    pushDeals(),
    pullCompanies(),
    pullDeals(),
  ]);
  const firstNotProv = results.find((r) => r.notProvisioned);
  if (firstNotProv) {
    return {
      ok: false,
      notProvisioned: true,
      error: "Cloud sync not provisioned yet — please retry later.",
    };
  }
  const firstErr = results.find((r) => !r.ok);
  if (firstErr) return { ok: false, error: firstErr.error };
  return { ok: true };
}

export async function syncPipelineOnly(): Promise<Result> {
  const results = await Promise.all([pushDeals(), pullDeals()]);
  const firstNotProv = results.find((r) => r.notProvisioned);
  if (firstNotProv) {
    return {
      ok: false,
      notProvisioned: true,
      error: "Cloud sync not provisioned yet — please retry later.",
    };
  }
  const firstErr = results.find((r) => !r.ok);
  if (firstErr) return { ok: false, error: firstErr.error };
  return { ok: true };
}

// ---------------- Documents ----------------
export async function uploadDocument(
  file: File,
  meta: { kind: "quarterly_review" | "termsheet" | "mis" | "predd"; companyId?: string; companyName?: string },
): Promise<Result<DocumentRow>> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${meta.companyId || "_unknown"}/${meta.kind}/${Date.now()}-${safeName}`;
  const up = await supabase.storage.from(BUCKET).upload(path, file, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (up.error) {
    return { ok: false, ...errorFields(up.error) };
  }
  const row = {
    company_id: meta.companyId ?? null,
    company_name: meta.companyName ?? null,
    kind: meta.kind,
    filename: file.name,
    storage_path: path,
    mime_type: file.type || null,
    size_bytes: file.size,
  };
  const ins = await supabase
    .from("portfolio_documents")
    .insert(row)
    .select()
    .single();
  if (ins.error) {
    return { ok: false, ...errorFields(ins.error) };
  }
  return { ok: true, data: ins.data as DocumentRow };
}

export async function listDocuments(): Promise<Result<DocumentRow[]>> {
  const { data, error } = await supabase
    .from("portfolio_documents")
    .select("*")
    .order("uploaded_at", { ascending: false });
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  return { ok: true, data: (data || []) as DocumentRow[] };
}

// Bucket is private — generate a short-lived signed URL on demand rather
// than a public URL, since this bucket holds term sheets, MIS, and pre-DD
// notes that shouldn't be reachable by anyone who has the file path.
export async function getDocumentSignedUrl(
  storagePath: string,
  expiresInSeconds = 3600,
): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);
  if (error || !data) {
    console.error("getDocumentSignedUrl error:", error);
    return null;
  }
  return data.signedUrl;
}

export async function deleteDocument(row: Pick<DocumentRow, "id" | "storage_path">): Promise<Result> {
  const storageRes = await supabase.storage.from(BUCKET).remove([row.storage_path]);
  if (storageRes.error) {
    return { ok: false, ...errorFields(storageRes.error) };
  }
  const { error } = await supabase.from("portfolio_documents").delete().eq("id", row.id);
  if (error) {
    return { ok: false, ...errorFields(error) };
  }
  return { ok: true };
}
