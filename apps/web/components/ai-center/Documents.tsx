"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import type { DocumentDetail, DocumentRow, Documents as Data } from "@/lib/ai-center/api";
import { api, ApiError, type Category, type Client } from "@/lib/desk/api";

const ACCEPT = ".pdf,.docx,.xlsx,.txt,.md,.csv,.html";
const ERRORS = ["unsupported_type", "no_text", "corrupt_file", "too_large", "timeout", "private_address", "https_required", "invalid_url",
  "duplicate_document", "file_too_large", "empty_file", "url_credentials", "too_many_redirects", "nothing_to_refresh", "not_ready"] as const;

/** Documentos e endereços que viram conhecimento: envio, processamento, publicação e versões. */
export function Documents({ onChange }: { onChange: () => void }) {
  const t = useTranslations("aiCenter.documents");
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [mode, setMode] = useState<"file" | "url" | null>(null);
  const [busy, setBusy] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [q, setQ] = useState("");

  const load = useCallback(() => api.get<Data>("kb/documents").then((d) => { setData(d); setFailed(false); }, () => setFailed(true)), []);
  useEffect(() => {
    void load();
    api.get<Category[]>("categories").then(setCategories, () => {});
    api.get<Client[]>("clients").then(setClients, () => {});
  }, [load]);
  // Enquanto algo processa, a lista se atualiza sozinha.
  const pending = !!data?.items.some((d) => d.status === "queued" || d.status === "processing");
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => void load(), 3_000);
    return () => clearInterval(id);
  }, [pending, load]);

  const message = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "";
    return (ERRORS as readonly string[]).includes(code) ? t(`errors.${code as "no_text"}`) : t("errors.generic");
  };
  async function run(action: () => Promise<unknown>) {
    setError(null); setBusy(true);
    try { await action(); await load(); onChange(); return true; }
    catch (e) { setError(message(e)); return false; }
    finally { setBusy(false); }
  }

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const value = (k: string) => String(f.get(k) ?? "").trim();
    const meta = Object.fromEntries((["title", "collection", "categoryId", "clientOrgId", "visibility", "locale", "validUntil"] as const).map((k) => [k, value(k)]).filter(([, v]) => v));
    const file = f.get("file");
    const ok = await run(() => mode === "url"
      ? api.post("kb/documents/url", { ...meta, url: value("url") })
      : api.upload(`kb/documents/upload?${new URLSearchParams({ ...meta, name: (file as File).name })}`, file as File));
    if (ok) setMode(null);
  }

  const shown = data?.items.filter((d) => !q || `${d.title} ${d.collection ?? ""} ${d.categoryName ?? ""} ${d.fileName ?? d.url ?? ""}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <section aria-label={t("title")} className="mt-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{t("title")}</h2>
        <button type="button" className={btn} onClick={() => setMode("file")}>{t("upload")}</button>
        <button type="button" className={ghostBtn} onClick={() => setMode("url")}>{t("addUrl")}</button>
      </div>
      <p className="mb-3 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-3 text-sm text-ax-danger">{error}</p>}
      {mode && (
        <Card className="mb-4 p-5">
          <form key={mode} onSubmit={add} className="grid gap-4 md:grid-cols-3">
            {mode === "url" ? <label className="grid gap-1 text-sm md:col-span-3">{t("fields.url")}<input className={input} name="url" type="url" required placeholder="https://" maxLength={2000} /></label>
              : <label className="grid gap-1 text-sm md:col-span-3">{t("fields.file")}<input className={input} name="file" type="file" required accept={ACCEPT} /><span className="text-xs text-ax-muted">{t("fileHint", { mb: Math.round((data?.maxBytes ?? 0) / 1048576) })}</span></label>}
            <Fields categories={categories} clients={clients} />
            <div className="flex gap-2 md:col-span-3">
              <button className={btn} disabled={busy}>{t(busy ? "sending" : "send")}</button>
              <button type="button" className={ghostBtn} onClick={() => setMode(null)}>{t("cancel")}</button>
            </div>
          </form>
        </Card>
      )}
      {failed ? <Empty>{t("errors.load")}</Empty> : !shown ? <Skeleton className="h-32 w-full rounded-ax-xl" /> : (
        <>
          {!!data!.items.length && <input type="search" className={`${input} mb-3 max-w-sm`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />}
          {!shown.length ? <Empty>{t("empty")}</Empty> : (
            <ul className="space-y-3">
              {shown.map((d) => (
                <li key={d.id}>
                  <Card className="p-4">
                    <Summary d={d} />
                    <div className="mt-3 flex flex-wrap gap-2">
                      {d.status === "ready" && (d.articleStatus !== "published" || d.publishedVersion !== d.version) && (
                        <button type="button" className={btn} disabled={busy} onClick={() => void run(() => api.post(`kb/documents/${d.id}/publish`, {}))}>{t(d.articleStatus === "published" ? "publishVersion" : "publish")}</button>
                      )}
                      <button type="button" className={ghostBtn} aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>{t(open === d.id ? "close" : "details")}</button>
                      {d.articleStatus === "published" && <button type="button" className={ghostBtn} disabled={busy} onClick={() => void run(() => api.post(`kb/documents/${d.id}/unpublish`, {}))}>{t("unpublish")}</button>}
                      {(d.source === "url" || d.status === "failed") && d.status !== "queued" && d.status !== "processing" && (
                        <button type="button" className={ghostBtn} disabled={busy} onClick={() => void run(() => api.post(`kb/documents/${d.id}/refresh`, {}))}>{t(d.status === "failed" ? "retry" : "refetch")}</button>
                      )}
                      <button type="button" className={ghostBtn} disabled={busy} onClick={() => { if (window.confirm(t("confirmDelete", { title: d.title }))) void run(() => api.del(`kb/documents/${d.id}`)); }}>{t("delete")}</button>
                    </div>
                    {open === d.id && <Detail key={`${d.id}:${d.version}:${d.status}`} d={d} categories={categories} clients={clients} busy={busy} run={run} />}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function Summary({ d }: { d: DocumentRow }) {
  const t = useTranslations("aiCenter.documents");
  const format = useFormatter();
  const state = d.status === "queued" || d.status === "processing" ? d.status : d.status === "failed" ? "failed"
    : d.articleStatus === "published" ? (d.publishedVersion === d.version ? "published" : "outdated") : "review";
  const tone = { queued: "text-ax-info", processing: "text-ax-info", failed: "text-ax-danger", published: "text-ax-success", outdated: "text-ax-warning", review: "text-ax-warning" }[state];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 break-words text-[15px] font-semibold">{d.title}</h3>
        <span role="status" className={`rounded bg-ax-surface-3 px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>{t(`status.${state}`)}</span>
        <span className="rounded bg-ax-surface-3 px-1.5 py-0.5 text-[11px] text-ax-muted">{t(`visibility.${d.visibility}`)}</span>
      </div>
      <p className="mt-1 break-all text-xs text-ax-muted">
        {[d.fileName ?? d.url, d.collection, d.categoryName, d.clientName, d.version ? t("version", { n: d.version }) : null,
          d.validUntil ? t("until", { date: format.dateTime(new Date(`${d.validUntil}T12:00:00`), { dateStyle: "short" }) }) : null].filter(Boolean).join(" · ")}
      </p>
      {d.status === "failed" && d.error && <p className="mt-1 text-xs text-ax-danger">{(ERRORS as readonly string[]).includes(d.error) ? t(`errors.${d.error as "no_text"}`) : t("errors.failed", { code: d.error })}</p>}
      {d.expired && <p className="mt-1 text-xs text-ax-danger">{t("expired")}</p>}
      {d.truncated && <p className="mt-1 text-xs text-ax-warning">{t("truncated")}</p>}
      {d.duplicateOf && <p className="mt-1 text-xs text-ax-warning">{t("duplicate", { title: d.duplicateOf })}</p>}
    </>
  );
}

function Detail({ d, categories, clients, busy, run }: { d: DocumentRow; categories: Category[]; clients: Client[]; busy: boolean; run: (a: () => Promise<unknown>) => Promise<boolean> }) {
  const t = useTranslations("aiCenter.documents");
  const format = useFormatter();
  const [full, setFull] = useState<DocumentDetail | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { let alive = true; api.get<DocumentDetail>(`kb/documents/${d.id}`).then((r) => alive && setFull(r), () => {}); return () => { alive = false; }; }, [d.id, d.updatedAt]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const nullable = (k: string) => String(f.get(k) ?? "").trim() || null;
    await run(() => api.patch(`kb/documents/${d.id}`, { title: String(f.get("title")), collection: nullable("collection"), categoryId: nullable("categoryId"), clientOrgId: nullable("clientOrgId"), visibility: f.get("visibility"), locale: f.get("locale"), validUntil: nullable("validUntil") }));
  }
  if (!full) return <Skeleton className="mt-3 h-24 w-full" />;
  return (
    <div className="mt-4 space-y-4 border-t border-ax-border pt-4">
      <form onSubmit={save} className="grid gap-4 md:grid-cols-3">
        <Fields categories={categories} clients={clients} initial={d} />
        <div className="md:col-span-3"><button className={ghostBtn} disabled={busy}>{t("saveMeta")}</button></div>
      </form>
      {d.source === "file" && (
        <div className="text-sm">
          <input ref={file} type="file" accept={ACCEPT} className="sr-only" aria-label={t("newVersion")} onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void run(() => api.upload(`kb/documents/${d.id}/file?${new URLSearchParams({ name: f.name })}`, f));
          }} />
          <button type="button" className={ghostBtn} disabled={busy} onClick={() => file.current?.click()}>{t("newVersion")}</button>
        </div>
      )}
      {full.content && (
        <details>
          <summary className="cursor-pointer text-sm text-ax-accent">{t("preview", { n: full.chars })}</summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-ax bg-ax-bg p-3 font-sans text-xs text-ax-muted">{full.content}</pre>
        </details>
      )}
      {full.versions.length > 0 && (
        <div>
          <h4 className="text-xs font-medium uppercase tracking-wider text-ax-subtle">{t("versions")}</h4>
          <ul className="mt-2 divide-y divide-ax-border text-sm">
            {full.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-medium">{t("version", { n: v.version })}</span>
                <span className="text-xs text-ax-muted">{[v.person, format.dateTime(new Date(v.createdAt), { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}</span>
                {d.publishedVersion === v.version && <span className="text-[11px] text-ax-success">{t("status.published")}</span>}
                {v.version !== d.version && <button type="button" className={`${ghostBtn} ml-auto`} disabled={busy} onClick={() => void run(() => api.post(`kb/documents/${d.id}/versions/${v.version}/restore`, {}))}>{t("restore")}</button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Fields({ categories, clients, initial }: { categories: Category[]; clients: Client[]; initial?: DocumentRow }) {
  const t = useTranslations("aiCenter.documents");
  const tc = useTranslations("common.languages");
  const label = "grid min-w-0 content-start gap-1 text-sm";
  return (
    <>
      <label className={`${label} md:col-span-2`}>{t("fields.title")}<input className={input} name="title" minLength={3} maxLength={200} required={!!initial} defaultValue={initial?.title} placeholder={initial ? undefined : t("fields.titleHint")} /></label>
      <label className={label}>{t("fields.collection")}<input className={input} name="collection" maxLength={80} defaultValue={initial?.collection ?? ""} /></label>
      <label className={label}>{t("fields.category")}
        <select key={categories.length} className={input} name="categoryId" defaultValue={initial?.categoryId ?? ""}>
          <option value="">{t("fields.none")}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className={label}>{t("fields.client")}
        <select key={clients.length} className={input} name="clientOrgId" defaultValue={initial?.clientOrgId ?? ""}>
          <option value="">{t("fields.allClients")}</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className={label}>{t("fields.visibility")}
        <select className={input} name="visibility" defaultValue={initial?.visibility ?? "internal"}>{(["internal", "public"] as const).map((v) => <option key={v} value={v}>{t(`visibility.${v}`)}</option>)}</select>
      </label>
      <label className={label}>{t("fields.locale")}
        <select className={input} name="locale" defaultValue={initial?.locale ?? "pt-BR"}>{(["pt-BR", "en", "es"] as const).map((l) => <option key={l} value={l}>{tc(l)}</option>)}</select>
      </label>
      <label className={label}>{t("fields.validUntil")}<input className={input} type="date" name="validUntil" defaultValue={initial?.validUntil ?? ""} /></label>
    </>
  );
}
