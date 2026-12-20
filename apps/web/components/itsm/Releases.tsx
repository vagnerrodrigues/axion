"use client";

import { Package } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { code, RELEASE_STATUSES, type Release, type ReleaseRow, type ReleaseStatus } from "@/lib/itsm";
import { ChangeStatusPill, ReleaseStatusPill, RiskPill, useItsmError } from "./common";

const day = (d: string) => new Date(`${d}T12:00:00Z`);

export function ReleaseList() {
  const t = useTranslations("itsm.releases");
  const format = useFormatter();
  const router = useRouter();
  const errorText = useItsmError();
  const [rows, setRows] = useState<ReleaseRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { let a = true; api.get<ReleaseRow[]>("releases").then((r) => a && setRows(r), () => a && setRows([])); return () => { a = false; }; }, []);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim() || null;
    try {
      const r = await api.post<{ id: string }>("releases", { name: String(f.get("name")), version: s("version"), plannedDate: s("plannedDate"), description: s("description") });
      router.push(`/releases/${r.id}`);
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <Page title={t("title")} actions={<button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {creating && (
        <form onSubmit={create} className={`${card} mb-6 grid gap-3 p-5 md:grid-cols-3`}>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.name")}<input className={input} name="name" required maxLength={200} autoFocus /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.version")}<input className={input} name="version" maxLength={60} placeholder="2027.01" /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedDate")}<input className={input} type="date" name="plannedDate" /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.description")}<textarea className={`${input} min-h-16`} name="description" /></label>
          {error && <p role="alert" className="text-sm text-ax-danger md:col-span-3">{error}</p>}
          <div className="flex gap-2 md:col-span-3">
            <button className={btn} type="submit">{t("create")}</button>
            <button className={ghostBtn} type="button" onClick={() => setCreating(false)}>{t("cancel")}</button>
          </div>
        </form>
      )}
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <div className={card}><EmptyState icon={Package} title={t("empty")} body={t("emptyBody")} /></div> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((r) => {
            const pct = r.changesTotal ? r.changesDone / r.changesTotal : 0;
            return (
              <Link key={r.id} href={`/releases/${r.id}`} className={`${card} block space-y-3 p-5 transition-colors hover:border-ax-border-strong`}>
                <header className="flex items-start justify-between gap-2">
                  <div><p className="text-xs text-ax-muted">{code("REL", r.number)}{r.version && ` · ${r.version}`}</p><h2 className="font-semibold">{r.name}</h2></div>
                  <ReleaseStatusPill s={r.status} />
                </header>
                <div className="flex justify-between text-xs text-ax-muted">
                  <span>{r.plannedDate ? format.dateTime(day(r.plannedDate), { dateStyle: "medium" }) : t("noDate")}</span>
                  <span className="tabular-nums">{t("progress", { done: r.changesDone, total: r.changesTotal })}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded bg-ax-surface-2" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full bg-ax-accent" style={{ width: `${pct * 100}%` }} />
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </Page>
  );
}

export function ReleaseDetail({ id }: { id: string }) {
  const t = useTranslations("itsm.releases");
  const format = useFormatter();
  const errorText = useItsmError();
  const [r, setR] = useState<Release | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => api.get<Release>(`releases/${id}`).then(setR, () => setMissing(true)), [id]);
  useEffect(() => { let a = true; api.get<Release>(`releases/${id}`).then((x) => a && setR(x), () => a && setMissing(true)); return () => { a = false; }; }, [id]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim() || null;
    setNotice(null);
    try {
      await api.patch(`releases/${id}`, { name: String(f.get("name")), version: s("version"), plannedDate: s("plannedDate"), description: s("description"), status: f.get("status") as ReleaseStatus });
      setNotice({ ok: true, text: t("saved") }); await load();
    } catch (err) { setNotice({ ok: false, text: errorText(err) }); }
  }

  if (!r) return <Page title={t("title")}><Empty>{missing ? t("notFound") : t("loading")}</Empty></Page>;
  return (
    <Page title={<span><span className="text-ax-muted">{code("REL", r.number)}</span> {r.name}</span>} actions={<ReleaseStatusPill s={r.status} />}>
      <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
        <section className={`${card} p-5`}>
          <h2 className="mb-3 font-semibold">{t("changes")} <span className="font-normal text-ax-muted">· {r.changes.length}</span></h2>
          {r.changes.length === 0 ? <p className="text-sm text-ax-muted">{t("noChanges")}</p> : (
            <ul className="divide-y divide-ax-border text-sm">
              {r.changes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <Link href={`/changes/${c.id}`} className="min-w-0 flex-1 truncate hover:text-ax-accent"><span className="text-ax-muted">{code("CHG", c.number)}</span> {c.title}</Link>
                  <span className="text-xs text-ax-muted">{c.plannedStart ? format.dateTime(new Date(c.plannedStart), { dateStyle: "short", timeStyle: "short" }) : "—"}</span>
                  <RiskPill r={c.risk} /><ChangeStatusPill s={c.status} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 text-xs text-ax-muted">{t("howToAdd")}</p>
        </section>
        <form key={`${r.status}-${r.name}`} onSubmit={save} className={`${card} grid gap-3 self-start p-5`}>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.name")}<input className={input} name="name" required maxLength={200} defaultValue={r.name} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.version")}<input className={input} name="version" maxLength={60} defaultValue={r.version ?? ""} /></label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedDate")}<input className={input} type="date" name="plannedDate" defaultValue={r.plannedDate ?? ""} /></label>
          </div>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.status")}
            <select className={input} name="status" defaultValue={r.status}>{RELEASE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.description")}<textarea className={`${input} min-h-20`} name="description" defaultValue={r.description ?? ""} /></label>
          {r.releasedAt && <p className="text-xs text-ax-success">{t("releasedAt", { date: format.dateTime(new Date(r.releasedAt), { dateStyle: "short", timeStyle: "short" }) })}</p>}
          {notice && <p role={notice.ok ? "status" : "alert"} className={`text-sm ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
          <button className={btn} type="submit">{t("save")}</button>
        </form>
      </div>
    </Page>
  );
}
