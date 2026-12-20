"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "@/i18n/navigation";
import { api, ApiError, PRIORITIES, STATUSES, type Contact, type Person, type TicketDetail as T, type Usage } from "@/lib/desk/api";
import { ApprovalList, DecisionForm, ProblemStatusPill, useItsmError } from "@/components/itsm/common";
import { code, type ProblemStatus } from "@/lib/itsm";
import { AiPanel } from "./AiPanel";
import { useMe } from "./AppShell";
import { btn, card, Empty, ghostBtn, input, Page, PriorityBadge, SlaDue } from "./ui";

export function TicketDetail({ id }: { id: string }) {
  const t = useTranslations("desk.ticket");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const me = useMe();
  const [ticket, setTicket] = useState<T | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [people, setPeople] = useState<Person[]>([]);

  const apply = useCallback((tk: T) => {
    setTicket(tk);
    if (tk.clientOrgId) api.get<Contact[]>(`contacts?clientId=${tk.clientOrgId}`).then(setContacts, () => {});
    if (tk.contractId) api.get<Usage>(`contracts/${tk.contractId}/usage`).then(setUsage, () => {});
  }, []);
  const fail = useCallback((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? t("notFound") : t("loadError")), [t]);
  const load = useCallback(() => api.get<T>(`tickets/${id}`).then(apply, fail), [id, apply, fail]);
  useEffect(() => {
    let alive = true;
    api.get<Person[]>("people").then((p) => alive && setPeople(p.filter((x) => x.role !== "requester")), () => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    let alive = true;
    api.get<T>(`tickets/${id}`).then((tk) => alive && apply(tk), (e) => alive && fail(e));
    return () => { alive = false; };
  }, [id, apply, fail]);

  async function patch(change: Record<string, unknown>) {
    if (!ticket) return;
    try {
      await api.patch(`tickets/${id}`, { version: ticket.version, ...change });
      setNotice(null);
    } catch (e) {
      setNotice(e instanceof ApiError && e.code === "version_conflict" ? t("conflict") : t("saveError"));
    }
    await load();
  }

  if (error) return <Page title={t("title")}><Empty>{error}</Empty></Page>;
  if (!ticket) return <Page title={t("title")}><Empty>{t("loading")}</Empty></Page>;

  const minutes = ticket.timeEntries.reduce((s, e) => s + e.minutes, 0);

  return (
    <Page title={<span><span className="text-ax-muted">#{ticket.number}</span> {ticket.subject}</span>}
      actions={<Link href="/tickets" className={ghostBtn}>{t("back")}</Link>}>
      {notice && <p role="status" className="mb-4 rounded-ax bg-ax-warning/15 px-3 py-2 text-sm text-ax-warning">{notice}</p>}
      <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
        <section className="space-y-4" aria-label={t("conversation")}>
          {ticket.description && <article className={`${card} whitespace-pre-wrap p-4 text-sm`}>{ticket.description}</article>}
          {ticket.messages.map((m) => (
            <article key={m.id} className={`${card} p-4 text-sm ${m.visibility === "internal" ? "border-ax-warning/40 bg-ax-warning/5" : ""}`}>
              <header className="mb-2 flex justify-between text-xs text-ax-muted">
                <span>{m.authorId === me.identity.id ? t("you") : t(`author.${m.authorType as "user"}`)}{m.visibility === "internal" && ` · ${t("internal")}`}</span>
                <time dateTime={m.createdAt}>{format.dateTime(new Date(m.createdAt), { dateStyle: "short", timeStyle: "short" })}</time>
              </header>
              <p className="whitespace-pre-wrap">{m.body}</p>
            </article>
          ))}
          <Reply id={id} onDone={load} draft={draft} setDraft={setDraft} />
        </section>

        <aside className="space-y-4">
          <AiPanel ticketId={id} onApplied={load} onUseDraft={setDraft} />
          <ItsmPanels ticket={ticket} onDone={load} />
          <div className={`${card} space-y-3 p-4 text-sm`}>
            <label className="grid gap-1">{t("status")}
              <select className={input} value={ticket.status} onChange={(e) => patch({ status: e.target.value })}>
                {STATUSES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
              </select>
            </label>
            <label className="grid gap-1">{t("priority")}
              <select className={input} value={ticket.priority} onChange={(e) => patch({ priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
              </select>
            </label>
            <label className="grid gap-1">
              <span className="flex items-center justify-between">{t("assignee")}
                {ticket.assigneeId !== me.identity.id && <button className="text-xs text-ax-accent hover:underline" type="button" onClick={() => patch({ assigneeId: me.identity.id })}>{t("assignMe")}</button>}
              </span>
              <select className={input} value={ticket.assigneeId ?? ""} onChange={(e) => patch({ assigneeId: e.target.value || null })}>
                <option value="">{t("unassigned")}</option>
                {people.map((p) => <option key={p.identityId} value={p.identityId}>{p.identityId === me.identity.id ? `${p.name} (${t("you")})` : p.name}</option>)}
                {ticket.assigneeId && !people.some((p) => p.identityId === ticket.assigneeId) && <option value={ticket.assigneeId}>{t("formerMember")}</option>}
              </select>
            </label>
            <div className="flex items-center justify-between"><span className="text-ax-muted">{t("sla")}</span><SlaDue t={ticket} /></div>
            {ticket.slaPausedAt && <p className="text-xs text-ax-muted">{t("paused")}</p>}
            <div className="flex items-center justify-between"><span className="text-ax-muted">{t("priorityNow")}</span><PriorityBadge p={ticket.priority} /></div>
          </div>

          <div className={`${card} space-y-2 p-4 text-sm`}>
            <h2 className="font-semibold">{t("client")}</h2>
            {ticket.client ? <Link href={`/clients/${ticket.client.id}`} className="font-medium hover:text-ax-accent">{ticket.client.name}</Link> : <p className="text-ax-muted">{t("noClient")}</p>}
            {ticket.client && (
              <label className="grid gap-1 pt-1">
                <span className="text-xs text-ax-muted">{t("contact")}</span>
                <select className={input} value={ticket.contactId ?? ""} onChange={(e) => e.target.value && patch({ contactId: e.target.value })}>
                  {!ticket.contactId && <option value="">{t("noContact")}</option>}
                  {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  {ticket.contact && !contacts.some((c) => c.id === ticket.contact!.id) && <option value={ticket.contact.id}>{ticket.contact.name}</option>}
                </select>
              </label>
            )}
            {ticket.contact && (
              <div className="space-y-0.5 text-xs text-ax-muted">
                <Link href={`/contacts/${ticket.contact.id}`} className="hover:text-ax-accent">{[ticket.contact.jobTitle, ticket.contact.email, ticket.contact.phone].filter(Boolean).join(" · ") || ticket.contact.name}</Link>
              </div>
            )}
            {usage && (
              <div className="space-y-1 pt-2">
                <div className="flex justify-between text-xs text-ax-muted"><span>{t("usage")}</span>
                  <span>{format.number(usage.billableHours, { maximumFractionDigits: 1 })}{usage.hoursIncluded !== null && ` / ${usage.hoursIncluded}`} h</span></div>
                {usage.usageRatio !== null && (
                  <div className="h-2 overflow-hidden rounded bg-ax-surface-2" role="progressbar" aria-valuenow={Math.round(usage.usageRatio * 100)} aria-valuemin={0} aria-valuemax={100}>
                    <div className={`h-full ${usage.alert === "exceeded" ? "bg-ax-danger" : usage.alert === "warning" ? "bg-ax-warning" : "bg-ax-success"}`}
                      style={{ width: `${Math.min(100, usage.usageRatio * 100)}%` }} />
                  </div>
                )}
                {usage.alert && usage.alert !== "ok" && <p className="text-xs text-ax-warning">{t(`alert.${usage.alert}`)}</p>}
              </div>
            )}
          </div>

          <TimeBox id={id} minutes={minutes} onDone={load} />
        </aside>
      </div>
    </Page>
  );
}

/** Requisição do catálogo: respostas do formulário, aprovação e problemas ligados. */
function ItsmPanels({ ticket, onDone }: { ticket: T; onDone: () => Promise<void> }) {
  const t = useTranslations("itsm.ticket");
  const me = useMe();
  const errorText = useItsmError();
  const [err, setErr] = useState<string | null>(null);
  const answers = ticket.customFields?.answers ?? {};
  const mine = ticket.approvals.find((a) => a.approverId === me.identity.id && a.status === "pending");
  const show = (v: unknown) => (typeof v === "boolean" ? (v ? t("yes") : t("no")) : String(v ?? "—"));
  if (!ticket.catalogItem && ticket.approvals.length === 0 && ticket.problems.length === 0) return null;
  return (
    <>
      {ticket.catalogItem && (
        <div className={`${card} space-y-2 p-4 text-sm`}>
          <h2 className="font-semibold">{t("request", { name: ticket.catalogItem.name })}</h2>
          {ticket.catalogItem.fields.length === 0 ? <p className="text-ax-muted">{t("noAnswers")}</p> : (
            <dl className="space-y-1.5">
              {ticket.catalogItem.fields.map((f) => (
                <div key={f.key}><dt className="text-xs text-ax-muted">{f.label}</dt><dd className="whitespace-pre-wrap">{show(answers[f.key])}</dd></div>
              ))}
            </dl>
          )}
        </div>
      )}
      {ticket.approvals.length > 0 && (
        <div className={`${card} space-y-3 p-4 text-sm`}>
          <h2 className="font-semibold">{t("approval")}</h2>
          {ticket.approvalStatus === "pending" && <p className="text-xs text-ax-warning">{t("pendingHint")}</p>}
          <ApprovalList items={ticket.approvals} />
          {mine && (
            <DecisionForm onDecide={async (decision, comment) => {
              try { await api.post(`approvals/tickets/${ticket.id}`, { decision, comment }); setErr(null); } catch (e) { setErr(errorText(e)); }
              await onDone();
            }} />
          )}
          {err && <p role="alert" className="text-xs text-ax-danger">{err}</p>}
        </div>
      )}
      {ticket.problems.length > 0 && (
        <div className={`${card} space-y-2 p-4 text-sm`}>
          <h2 className="font-semibold">{t("problems")}</h2>
          <ul className="space-y-1.5">
            {ticket.problems.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <Link href={`/problems/${p.id}`} className="truncate hover:text-ax-accent"><span className="text-ax-muted">{code("PRB", p.number)}</span> {p.title}</Link>
                <ProblemStatusPill s={p.status as ProblemStatus} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Reply({ id, onDone, draft, setDraft }: { id: string; onDone: () => Promise<void>; draft: string; setDraft: (v: string) => void }) {
  const t = useTranslations("desk.ticket");
  const [busy, setBusy] = useState(false);
  const [internal, setInternal] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setBusy(true);
    try { await api.post(`tickets/${id}/messages`, { body, visibility: internal ? "internal" : "public" }); setDraft(""); await onDone(); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className={`${card} space-y-3 p-4`}>
      <textarea name="body" value={draft} onChange={(e) => setDraft(e.target.value)} className={`${input} min-h-28`} placeholder={internal ? t("notePlaceholder") : t("replyPlaceholder")} aria-label={t("reply")} required />
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />{t("internalNote")}</label>
        <button className={btn} disabled={busy} type="submit">{internal ? t("addNote") : t("send")}</button>
      </div>
    </form>
  );
}

function TimeBox({ id, minutes, onDone }: { id: string; minutes: number; onDone: () => Promise<void> }) {
  const t = useTranslations("desk.ticket");
  const format = useFormatter();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const m = Number(f.get("minutes"));
    if (!m) return;
    setBusy(true);
    try { await api.post(`tickets/${id}/time-entries`, { minutes: m, description: String(f.get("description") || "") || undefined, billable: f.get("billable") === "on" }); form.reset(); await onDone(); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className={`${card} space-y-2 p-4 text-sm`}>
      <h2 className="flex justify-between font-semibold">{t("time")}<span className="font-normal text-ax-muted">{format.number(minutes / 60, { maximumFractionDigits: 2 })} h</span></h2>
      <input className={input} name="minutes" type="number" min={1} max={1440} placeholder={t("minutes")} aria-label={t("minutes")} required />
      <input className={input} name="description" placeholder={t("timeDescription")} aria-label={t("timeDescription")} />
      <label className="flex items-center gap-2"><input type="checkbox" name="billable" defaultChecked />{t("billable")}</label>
      <button className={ghostBtn} disabled={busy} type="submit">{t("logTime")}</button>
    </form>
  );
}
