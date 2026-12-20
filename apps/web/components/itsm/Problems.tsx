"use client";

import { Bug, Unlink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, Empty, ghostBtn, input, Page, PriorityBadge, StatusBadge } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api, PRIORITIES, type Person, type Priority } from "@/lib/desk/api";
import { code, PROBLEM_STATUSES, type Problem, type ProblemRow, type ProblemStatus } from "@/lib/itsm";
import { ChangeStatusPill, ProblemStatusPill, useItsmError } from "./common";

const VIEWS = ["active", "all"] as const;

export function ProblemList() {
  const t = useTranslations("itsm.problems");
  const format = useFormatter();
  const router = useRouter();
  const errorText = useItsmError();
  const [view, setView] = useState<(typeof VIEWS)[number]>("active");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ProblemRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let a = true;
    const p = new URLSearchParams();
    if (view === "active") p.set("status", "active");
    if (q.trim()) p.set("q", q.trim());
    const id = setTimeout(() => api.get<ProblemRow[]>(`problems?${p}`).then((r) => a && setRows(r), () => a && setRows([])), q ? 250 : 0);
    return () => { a = false; clearTimeout(id); };
  }, [view, q]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const p = await api.post<{ id: string }>("problems", { title: String(f.get("title")), description: String(f.get("description") || "") || null, priority: f.get("priority") });
      router.push(`/problems/${p.id}`);
    } catch (err) { setError(errorText(err)); }
  }
  const tp = useTranslations("desk.priority");

  return (
    <Page title={t("title")} actions={<button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {creating && (
        <form onSubmit={create} className={`${card} mb-6 grid gap-3 p-5 md:grid-cols-3`}>
          <label className="grid gap-1 text-sm md:col-span-2">{t("fields.title")}<input className={input} name="title" required maxLength={300} autoFocus /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.priority")}
            <select className={input} name="priority" defaultValue="medium">{PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}</select>
          </label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.description")}<textarea className={`${input} min-h-20`} name="description" /></label>
          {error && <p role="alert" className="text-sm text-ax-danger md:col-span-3">{error}</p>}
          <div className="flex gap-2 md:col-span-3">
            <button className={btn} type="submit">{t("create")}</button>
            <button className={ghostBtn} type="button" onClick={() => setCreating(false)}>{t("cancel")}</button>
          </div>
        </form>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex gap-1 rounded-ax bg-ax-surface p-1">
          {VIEWS.map((v) => (
            <button key={v} role="tab" aria-selected={view === v} type="button" onClick={() => setView(v)}
              className={`rounded-ax-sm px-3 py-1.5 text-sm ${view === v ? "bg-ax-surface-2 font-medium" : "text-ax-muted hover:text-ax-text"}`}>{t(`views.${v}`)}</button>
          ))}
        </div>
        <input className={`${input} max-w-xs`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
      </div>
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <div className={card}><EmptyState icon={Bug} title={t("empty")} body={t("emptyBody")} /></div> : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
              <tr>
                <th className="px-4 py-2 font-medium">#</th><th className="px-4 py-2 font-medium">{t("fields.title")}</th>
                <th className="px-4 py-2 font-medium">{t("fields.status")}</th><th className="px-4 py-2 font-medium">{t("fields.priority")}</th>
                <th className="px-4 py-2 text-right font-medium">{t("incidents")}</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">{t("fields.owner")}</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">{t("updated")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="border-b border-ax-border last:border-0 hover:bg-ax-surface-2">
                  <td className="whitespace-nowrap px-4 py-3 text-ax-muted">{code("PRB", p.number)}</td>
                  <td className="max-w-md truncate px-4 py-3"><Link href={`/problems/${p.id}`} className="font-medium hover:text-ax-accent">{p.title}</Link></td>
                  <td className="px-4 py-3"><ProblemStatusPill s={p.status} /></td>
                  <td className="px-4 py-3"><PriorityBadge p={p.priority} /></td>
                  <td className="px-4 py-3 text-right tabular-nums">{p.incidents}</td>
                  <td className="hidden px-4 py-3 text-ax-muted md:table-cell">{p.ownerName ?? "—"}</td>
                  <td className="hidden px-4 py-3 text-xs text-ax-muted md:table-cell">{format.dateTime(new Date(p.updatedAt), { dateStyle: "short" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

export function ProblemDetail({ id }: { id: string }) {
  const t = useTranslations("itsm.problems");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const errorText = useItsmError();
  const [p, setP] = useState<Problem | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => api.get<Problem>(`problems/${id}`).then(setP, () => setMissing(true)), [id]);
  useEffect(() => {
    let a = true;
    api.get<Problem>(`problems/${id}`).then((r) => a && setP(r), () => a && setMissing(true));
    api.get<Person[]>("people").then((r) => a && setPeople(r.filter((x) => x.role !== "requester")), () => {});
    return () => { a = false; };
  }, [id]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim() || null;
    setNotice(null);
    try {
      await api.patch(`problems/${id}`, {
        title: String(f.get("title")), description: s("description"), status: f.get("status") as ProblemStatus, priority: f.get("priority") as Priority,
        ownerId: s("ownerId"), rootCause: s("rootCause"), workaround: s("workaround"),
      });
      setNotice({ ok: true, text: t("saved") }); await load();
    } catch (err) { setNotice({ ok: false, text: errorText(err) }); }
  }
  async function link(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const n = Number(String(new FormData(form).get("number")).replace(/\D/g, ""));
    setNotice(null);
    try { await api.post(`problems/${id}/tickets`, { ticketNumber: n }); form.reset(); await load(); } catch (err) { setNotice({ ok: false, text: errorText(err) }); }
  }
  async function unlink(ticketId: string) {
    try { await api.del(`problems/${id}/tickets/${ticketId}`); await load(); } catch (err) { setNotice({ ok: false, text: errorText(err) }); }
  }

  if (!p) return <Page title={t("title")}><Empty>{missing ? t("notFound") : t("loading")}</Empty></Page>;
  return (
    <Page title={<span><span className="text-ax-muted">{code("PRB", p.number)}</span> {p.title}</span>} actions={<ProblemStatusPill s={p.status} />}>
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <form key={`${p.status}-${p.rootCause}-${p.workaround}`} onSubmit={save} className={`${card} grid gap-4 p-5 md:grid-cols-3`}>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.title")}<input className={input} name="title" required maxLength={300} defaultValue={p.title} /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.status")}
            <select className={input} name="status" defaultValue={p.status}>{PROBLEM_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.priority")}
            <select className={input} name="priority" defaultValue={p.priority}>{PRIORITIES.map((x) => <option key={x} value={x}>{tp(x)}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.owner")}
            <select className={input} name="ownerId" defaultValue={p.ownerId ?? ""}>
              <option value="">{t("noOwner")}</option>{people.map((x) => <option key={x.identityId} value={x.identityId}>{x.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.description")}<textarea className={`${input} min-h-20`} name="description" defaultValue={p.description ?? ""} /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.workaround")}<span className="text-xs text-ax-muted">{t("workaroundHint")}</span>
            <textarea className={`${input} min-h-20`} name="workaround" defaultValue={p.workaround ?? ""} /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.rootCause")}<span className="text-xs text-ax-muted">{t("rootCauseHint")}</span>
            <textarea className={`${input} min-h-20`} name="rootCause" defaultValue={p.rootCause ?? ""} /></label>
          {notice && <p role={notice.ok ? "status" : "alert"} className={`text-sm md:col-span-3 ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
          <div className="md:col-span-3"><button className={btn} type="submit">{t("save")}</button></div>
        </form>

        <aside className="space-y-4">
          <section className={`${card} space-y-3 p-4 text-sm`}>
            <h2 className="font-semibold">{t("incidents")} <span className="font-normal text-ax-muted">· {p.incidents.length}</span></h2>
            <form onSubmit={link} className="flex gap-2">
              <input className={input} name="number" inputMode="numeric" required placeholder={t("linkPlaceholder")} aria-label={t("linkPlaceholder")} />
              <button className={ghostBtn} type="submit">{t("link")}</button>
            </form>
            {p.incidents.length === 0 ? <p className="text-xs text-ax-muted">{t("noIncidents")}</p> : (
              <ul className="divide-y divide-ax-border">
                {p.incidents.map((i) => (
                  <li key={i.id} className="flex items-center gap-2 py-2">
                    <Link href={`/tickets/${i.id}`} className="min-w-0 flex-1 truncate hover:text-ax-accent"><span className="text-ax-muted">#{i.number}</span> {i.subject}</Link>
                    <StatusBadge s={i.status} />
                    <button type="button" className="text-ax-muted hover:text-ax-danger" aria-label={t("unlink")} title={t("unlink")} onClick={() => unlink(i.id)}><Unlink aria-hidden className="size-4" /></button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={`${card} space-y-2 p-4 text-sm`}>
            <h2 className="font-semibold">{t("changes")}</h2>
            {p.changes.length === 0 ? <p className="text-xs text-ax-muted">{t("noChanges")}</p> : p.changes.map((c) => (
              <Link key={c.id} href={`/changes/${c.id}`} className="flex items-center justify-between gap-2 hover:text-ax-accent">
                <span className="truncate"><span className="text-ax-muted">{code("CHG", c.number)}</span> {c.title}</span><ChangeStatusPill s={c.status} />
              </Link>
            ))}
            <Link href={`/changes?problem=${p.id}`} className="inline-block pt-1 text-xs text-ax-accent hover:underline">{t("newChange")}</Link>
          </section>
          <p className="px-1 text-xs text-ax-muted">{t("createdAt", { date: format.dateTime(new Date(p.createdAt), { dateStyle: "short" }) })}</p>
        </aside>
      </div>
    </Page>
  );
}
