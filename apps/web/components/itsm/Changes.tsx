"use client";

import { AlertTriangle, GitBranch } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api, type Client } from "@/lib/desk/api";
import {
  code, fromLocalInput, toLocalInput, type Approver, type Change, type ChangeRow, type ChangeType, type ProblemRow, type ReleaseRow, type Risk,
} from "@/lib/itsm";
import { ApprovalList, ChangeStatusPill, DecisionForm, RiskPill, useItsmError } from "./common";

const TYPES: ChangeType[] = ["standard", "normal", "emergency"];
const RISKS: Risk[] = ["low", "medium", "high"];
const VIEWS = ["active", "all"] as const;

/** Listas de apoio dos formulários (empresas, problemas abertos, releases abertas, aprovadores). */
function useRefs() {
  const [refs, setRefs] = useState<{ clients: Client[]; problems: ProblemRow[]; releases: ReleaseRow[]; approvers: Approver[] }>({ clients: [], problems: [], releases: [], approvers: [] });
  useEffect(() => {
    let a = true;
    Promise.all([
      api.get<Client[]>("clients").catch(() => []), api.get<ProblemRow[]>("problems?status=active").catch(() => []),
      api.get<ReleaseRow[]>("releases").catch(() => []), api.get<Approver[]>("approvals/approvers").catch(() => []),
    ]).then(([clients, problems, releases, approvers]) => a && setRefs({ clients, problems, releases: releases.filter((r) => r.status === "planned" || r.status === "in_progress"), approvers }));
    return () => { a = false; };
  }, []);
  return refs;
}

/** Lista lendo ?problem= ("abrir mudança" a partir de um problema). Precisa de <Suspense> na página. */
export function ChangeListPage() {
  const sp = useSearchParams();
  return <ChangeList fromProblem={sp.get("problem")} />;
}

export function ChangeList({ fromProblem = null }: { fromProblem?: string | null }) {
  const t = useTranslations("itsm.changes");
  const format = useFormatter();
  const router = useRouter();
  const errorText = useItsmError();
  const refs = useRefs();
  // vindo de um problema ("abrir mudança"), já abre o formulário ligado a ele
  const [creating, setCreating] = useState(!!fromProblem);
  const [view, setView] = useState<(typeof VIEWS)[number]>("active");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ChangeRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let a = true;
    const p = new URLSearchParams();
    if (view === "active") p.set("status", "active");
    if (q.trim()) p.set("q", q.trim());
    const id = setTimeout(() => api.get<ChangeRow[]>(`changes?${p}`).then((r) => a && setRows(r), () => a && setRows([])), q ? 250 : 0);
    return () => { a = false; clearTimeout(id); };
  }, [view, q]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim() || null;
    try {
      const c = await api.post<{ id: string }>("changes", {
        title: String(f.get("title")), type: f.get("type"), risk: f.get("risk"), description: s("description"),
        clientOrgId: s("clientOrgId"), problemId: s("problemId"), releaseId: s("releaseId"),
        plannedStart: fromLocalInput(String(f.get("plannedStart") ?? "")), plannedEnd: fromLocalInput(String(f.get("plannedEnd") ?? "")),
      });
      router.push(`/changes/${c.id}`);
    } catch (err) { setError(errorText(err)); }
  }
  const win = (a: string | null, b: string | null) => (a ? `${format.dateTime(new Date(a), { dateStyle: "short", timeStyle: "short" })}${b ? ` – ${format.dateTime(new Date(b), { timeStyle: "short" })}` : ""}` : "—");

  return (
    <Page title={t("title")} actions={<button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {creating && (
        <form onSubmit={create} className={`${card} mb-6 grid gap-3 p-5 md:grid-cols-3`}>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.title")}<input className={input} name="title" required maxLength={300} autoFocus /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.type")}
            <select className={input} name="type" defaultValue="normal">{TYPES.map((x) => <option key={x} value={x}>{t(`type.${x}`)}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.risk")}
            <select className={input} name="risk" defaultValue="medium">{RISKS.map((x) => <option key={x} value={x}>{t(`risk.${x}`)}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.client")}
            <select className={input} name="clientOrgId" defaultValue=""><option value="">{t("none")}</option>{refs.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedStart")}<input className={input} type="datetime-local" name="plannedStart" /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedEnd")}<input className={input} type="datetime-local" name="plannedEnd" /></label>
          <label className="grid min-w-0 gap-1 text-sm">{t("fields.release")}
            <select className={input} name="releaseId" defaultValue=""><option value="">{t("none")}</option>{refs.releases.map((r) => <option key={r.id} value={r.id}>{code("REL", r.number)} · {r.name}</option>)}</select>
          </label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.problem")}
            <select key={refs.problems.length} className={input} name="problemId" defaultValue={fromProblem ?? ""}>
              <option value="">{t("none")}</option>{refs.problems.map((p) => <option key={p.id} value={p.id}>{code("PRB", p.number)} · {p.title}</option>)}
            </select>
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
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <div className={card}><EmptyState icon={GitBranch} title={t("empty")} body={t("emptyBody")} /></div> : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
              <tr>
                <th className="px-4 py-2 font-medium">#</th><th className="px-4 py-2 font-medium">{t("fields.title")}</th>
                <th className="px-4 py-2 font-medium">{t("fields.status")}</th><th className="px-4 py-2 font-medium">{t("fields.risk")}</th>
                <th className="px-4 py-2 font-medium">{t("window")}</th>
                <th className="hidden px-4 py-2 font-medium lg:table-cell">{t("fields.client")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="border-b border-ax-border last:border-0 hover:bg-ax-surface-2">
                  <td className="whitespace-nowrap px-4 py-3 text-ax-muted">{code("CHG", c.number)}</td>
                  <td className="max-w-md px-4 py-3"><Link href={`/changes/${c.id}`} className="font-medium hover:text-ax-accent">{c.title}</Link>
                    <div className="text-xs text-ax-muted">{t(`type.${c.type}`)}{c.ownerName && ` · ${c.ownerName}`}</div></td>
                  <td className="px-4 py-3"><ChangeStatusPill s={c.status} /></td>
                  <td className="px-4 py-3"><RiskPill r={c.risk} /></td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-ax-muted">{win(c.plannedStart, c.plannedEnd)}</td>
                  <td className="hidden px-4 py-3 text-ax-muted lg:table-cell">{c.clientName ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

export function ChangeDetail({ id }: { id: string }) {
  const t = useTranslations("itsm.changes");
  const format = useFormatter();
  const me = useMe();
  const errorText = useItsmError();
  const refs = useRefs();
  const [c, setC] = useState<Change | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [approverIds, setApproverIds] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get<Change>(`changes/${id}`).then(setC, () => setMissing(true)), [id]);
  useEffect(() => {
    let a = true;
    api.get<Change>(`changes/${id}`).then((r) => a && setC(r), () => a && setMissing(true));
    return () => { a = false; };
  }, [id]);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true); setNotice(null);
    try { await fn(); await load(); if (ok) setNotice({ ok: true, text: ok }); } catch (err) { setNotice({ ok: false, text: errorText(err) }); }
    setBusy(false);
  }
  const act = (action: string, extra: Record<string, unknown> = {}) => run(() => api.post(`changes/${id}/transition`, { action, ...extra }));

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => (f.has(k) ? String(f.get(k) ?? "").trim() || null : undefined);
    const body: Record<string, unknown> = {
      plannedStart: fromLocalInput(String(f.get("plannedStart") ?? "")), plannedEnd: fromLocalInput(String(f.get("plannedEnd") ?? "")),
      releaseId: s("releaseId"), clientOrgId: s("clientOrgId"), problemId: s("problemId"),
    };
    if (editable) Object.assign(body, {
      title: String(f.get("title")), type: f.get("type"), risk: f.get("risk"), description: s("description"),
      implementationPlan: s("implementationPlan"), rollbackPlan: s("rollbackPlan"), testPlan: s("testPlan"),
    });
    void run(() => api.patch(`changes/${id}`, body), t("saved"));
  }

  if (!c) return <Page title={t("title")}><Empty>{missing ? t("notFound") : t("loading")}</Empty></Page>;
  const editable = c.status === "draft" || c.status === "rejected";
  const windowEditable = editable || ["approved", "scheduled"].includes(c.status);
  const myPending = c.status === "pending_approval" && c.approvals.some((a) => a.approverId === me.identity.id && a.status === "pending");
  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" }) : "—");

  return (
    <Page title={<span><span className="text-ax-muted">{code("CHG", c.number)}</span> {c.title}</span>} actions={<><RiskPill r={c.risk} /><ChangeStatusPill s={c.status} /></>}>
      {c.conflicts.length > 0 && (
        <div role="status" className="mb-4 flex gap-3 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-3 text-sm">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" />
          <div>
            <p className="font-medium">{t("conflicts", { n: c.conflicts.length })}</p>
            <ul className="mt-1 text-xs text-ax-muted">
              {c.conflicts.map((x) => <li key={x.id}><Link href={`/changes/${x.id}`} className="hover:text-ax-accent">{code("CHG", x.number)} · {x.title}</Link> · {when(x.plannedStart)} – {when(x.plannedEnd)}</li>)}
            </ul>
          </div>
        </div>
      )}
      {notice && <p role={notice.ok ? "status" : "alert"} className={`mb-4 text-sm ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <form key={`${c.status}-${c.plannedStart}-${c.releaseId}`} onSubmit={save} className={`${card} grid gap-4 p-5 md:grid-cols-3`}>
          {!editable && <p className="text-xs text-ax-muted md:col-span-3">{t(windowEditable ? "lockedContent" : "locked")}</p>}
          <fieldset disabled={!editable} className="contents">
            <label className="grid gap-1 text-sm md:col-span-3">{t("fields.title")}<input className={input} name="title" required maxLength={300} defaultValue={c.title} /></label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.type")}
              <select className={input} name="type" defaultValue={c.type}>{TYPES.map((x) => <option key={x} value={x}>{t(`type.${x}`)}</option>)}</select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.risk")}
              <select className={input} name="risk" defaultValue={c.risk}>{RISKS.map((x) => <option key={x} value={x}>{t(`risk.${x}`)}</option>)}</select>
            </label>
            <span className="hidden md:block" />
            <label className="grid gap-1 text-sm md:col-span-3">{t("fields.description")}<textarea className={`${input} min-h-16`} name="description" defaultValue={c.description ?? ""} /></label>
            <label className="grid gap-1 text-sm md:col-span-3">{t("fields.implementationPlan")}<textarea className={`${input} min-h-20`} name="implementationPlan" defaultValue={c.implementationPlan ?? ""} /></label>
            <label className="grid gap-1 text-sm md:col-span-3">{t("fields.rollbackPlan")}<span className="text-xs text-ax-muted">{t("plansHint")}</span>
              <textarea className={`${input} min-h-16`} name="rollbackPlan" defaultValue={c.rollbackPlan ?? ""} /></label>
            <label className="grid gap-1 text-sm md:col-span-3">{t("fields.testPlan")}<textarea className={`${input} min-h-16`} name="testPlan" defaultValue={c.testPlan ?? ""} /></label>
          </fieldset>
          <fieldset disabled={!windowEditable} className="contents">
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedStart")}<input className={input} type="datetime-local" name="plannedStart" defaultValue={toLocalInput(c.plannedStart)} /></label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.plannedEnd")}<input className={input} type="datetime-local" name="plannedEnd" defaultValue={toLocalInput(c.plannedEnd)} /></label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.release")}
              <select className={input} name="releaseId" defaultValue={c.releaseId ?? ""}>
                <option value="">{t("none")}</option>
                {refs.releases.map((r) => <option key={r.id} value={r.id}>{code("REL", r.number)} · {r.name}</option>)}
                {c.release && !refs.releases.some((r) => r.id === c.release!.id) && <option value={c.release.id}>{code("REL", c.release.number)} · {c.release.name}</option>}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">{t("fields.client")}
              <select className={input} name="clientOrgId" defaultValue={c.clientOrgId ?? ""}><option value="">{t("none")}</option>{refs.clients.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            </label>
            <label className="grid gap-1 text-sm md:col-span-2">{t("fields.problem")}
              <select className={input} name="problemId" defaultValue={c.problemId ?? ""}>
                <option value="">{t("none")}</option>
                {refs.problems.map((p) => <option key={p.id} value={p.id}>{code("PRB", p.number)} · {p.title}</option>)}
                {c.problem && !refs.problems.some((p) => p.id === c.problem!.id) && <option value={c.problem.id}>{code("PRB", c.problem.number)} · {c.problem.title}</option>}
              </select>
            </label>
            {windowEditable && <div className="md:col-span-3"><button className={btn} type="submit" disabled={busy}>{t("save")}</button></div>}
          </fieldset>
        </form>

        <aside className="space-y-4">
          <section className={`${card} space-y-3 p-4 text-sm`}>
            <h2 className="font-semibold">{t("lifecycle")}</h2>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div><dt className="text-ax-muted">{t("fields.plannedStart")}</dt><dd>{when(c.plannedStart)}</dd></div>
              <div><dt className="text-ax-muted">{t("fields.plannedEnd")}</dt><dd>{when(c.plannedEnd)}</dd></div>
              <div><dt className="text-ax-muted">{t("actualStart")}</dt><dd>{when(c.actualStart)}</dd></div>
              <div><dt className="text-ax-muted">{t("actualEnd")}</dt><dd>{when(c.actualEnd)}</dd></div>
            </dl>
            {editable && (
              <div className="space-y-2">
                {c.type !== "standard" && <>
                  <p className="text-xs text-ax-muted">{t("chooseApprovers")}</p>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {refs.approvers.map((a) => (
                      <label key={a.identityId} className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={approverIds.includes(a.identityId)}
                          onChange={(e) => setApproverIds((ids) => (e.target.checked ? [...ids, a.identityId] : ids.filter((x) => x !== a.identityId)))} />{a.name}
                      </label>
                    ))}
                  </div>
                </>}
                <button className={`${btn} w-full`} type="button" disabled={busy || (c.type !== "standard" && !approverIds.length)}
                  onClick={() => act("submit", c.type === "standard" ? {} : { approverIds })}>{t(c.type === "standard" ? "submitStandard" : "submit")}</button>
              </div>
            )}
            {c.status === "approved" && <button className={`${btn} w-full`} type="button" disabled={busy} onClick={() => act("schedule")}>{t("schedule")}</button>}
            {["approved", "scheduled"].includes(c.status) && <button className={`${ghostBtn} w-full`} type="button" disabled={busy} onClick={() => act("start")}>{t("start")}</button>}
            {c.status === "in_progress" && (
              <div className="space-y-2">
                <textarea className={`${input} min-h-16`} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t("closureNotes")} aria-label={t("closureNotes")} />
                <div className="flex gap-2">
                  <button className={btn} type="button" disabled={busy || notes.trim().length < 3} onClick={() => act("complete", { closureNotes: notes.trim() })}>{t("complete")}</button>
                  <button className={ghostBtn} type="button" disabled={busy || notes.trim().length < 3} onClick={() => act("fail", { closureNotes: notes.trim() })}>{t("fail")}</button>
                </div>
              </div>
            )}
            {!["completed", "failed", "cancelled", "in_progress"].includes(c.status) && (
              <button className="text-xs text-ax-muted underline-offset-2 hover:text-ax-danger hover:underline" type="button" disabled={busy} onClick={() => act("cancel")}>{t("cancelChange")}</button>
            )}
            {c.closureNotes && <p className="rounded-ax bg-ax-surface-2 p-2 text-xs">{c.closureNotes}</p>}
          </section>
          {c.approvals.length > 0 && (
            <section className={`${card} space-y-3 p-4`}>
              <h2 className="text-sm font-semibold">{t("approvals")}</h2>
              <ApprovalList items={c.approvals} />
              {myPending && <DecisionForm onDecide={(d, cm) => run(() => api.post(`changes/${id}/decision`, { decision: d, comment: cm }))} />}
            </section>
          )}
          {c.problem && <Link href={`/problems/${c.problem.id}`} className={`${card} block p-4 text-sm hover:text-ax-accent`}>{t("fields.problem")}: {code("PRB", c.problem.number)} · {c.problem.title}</Link>}
          {c.release && <Link href={`/releases/${c.release.id}`} className={`${card} block p-4 text-sm hover:text-ax-accent`}>{t("fields.release")}: {code("REL", c.release.number)} · {c.release.name}</Link>}
        </aside>
      </div>
    </Page>
  );
}
