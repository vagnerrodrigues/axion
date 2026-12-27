"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { copyText } from "@/lib/copy";
import { api, ApiError, type Client, type Contact, type ContactDetail } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { TeamMembers } from "./Team";
import { UnlinkedRequesters } from "./UnlinkedRequesters";
import { btn, card, Empty, ghostBtn, input, Page, PriorityBadge, StatusBadge } from "./ui";

const LOCALES = ["pt-BR", "en", "es"] as const;

/** Lê o formulário de pessoa; campos vazios viram null na edição e somem na criação. */
function readPerson(f: FormData, forUpdate: boolean) {
  const opt = (k: string) => {
    const v = String(f.get(k) ?? "").trim();
    return v ? v : forUpdate ? null : undefined;
  };
  return {
    name: String(f.get("name")).trim(), email: opt("email"), phone: opt("phone"), jobTitle: opt("jobTitle"),
    isVip: f.get("isVip") === "on", locale: opt("locale"),
  };
}

/** Campos da pessoa, usados na criação (lista e empresa) e na edição. */
export function PersonFields({ p, companies }: { p?: Partial<Contact>; companies?: Client[] }) {
  const t = useTranslations("desk.people");
  return (
    <>
      {companies && (
        <label className="grid gap-1 text-sm">{t("company")}
          <select className={input} name="clientOrgId" required defaultValue={p?.clientOrgId ?? ""}>
            <option value="" disabled>{t("chooseCompany")}</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <label className="grid gap-1 text-sm">{t("name")}<input className={input} name="name" required maxLength={200} defaultValue={p?.name ?? ""} autoFocus /></label>
      <label className="grid gap-1 text-sm">{t("email")}<input className={input} name="email" type="email" maxLength={254} defaultValue={p?.email ?? ""} /></label>
      <label className="grid gap-1 text-sm">{t("phone")}<input className={input} name="phone" type="tel" maxLength={40} defaultValue={p?.phone ?? ""} /></label>
      <label className="grid gap-1 text-sm">{t("jobTitle")}<input className={input} name="jobTitle" maxLength={120} defaultValue={p?.jobTitle ?? ""} /></label>
      <label className="grid gap-1 text-sm">{t("locale")}
        <select className={input} name="locale" defaultValue={p?.locale ?? ""}>
          <option value="">{t("localeDefault")}</option>
          {LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="isVip" defaultChecked={p?.isVip ?? false} />{t("vip")}</label>
    </>
  );
}

const saveError = (e: unknown, t: (k: "duplicateEmail" | "error") => string) =>
  e instanceof ApiError && e.code === "duplicate" ? t("duplicateEmail") : t("error");

/** Formulário de nova pessoa. Com `clientId` fixo (ficha da empresa), não pergunta a empresa. */
export function NewPerson({ clientId, onDone, onCancel }: { clientId?: string; onDone: (id: string) => void; onCancel: () => void }) {
  const t = useTranslations("desk.people");
  const [companies, setCompanies] = useState<Client[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (clientId) return;
    let alive = true;
    api.get<Client[]>("clients").then((c) => alive && setCompanies(c.filter((x) => x.status === "active")), () => alive && setCompanies([]));
    return () => { alive = false; };
  }, [clientId]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const org = clientId ?? String(f.get("clientOrgId"));
    setBusy(true); setError(null);
    try {
      const c = await api.post<Contact>(`clients/${org}/contacts`, readPerson(f, false));
      onDone(c.id);
    } catch (err) { setError(saveError(err, t)); setBusy(false); }
  }

  return (
    <form onSubmit={submit} className={`${card} mb-6 grid gap-3 p-4 md:grid-cols-3`} aria-label={t("new")}>
      <PersonFields companies={clientId ? undefined : (companies ?? [])} />
      {error && <p role="alert" className="text-sm text-ax-danger md:col-span-3">{error}</p>}
      <div className="flex gap-2 md:col-span-3">
        <button className={btn} type="submit" disabled={busy}>{t("save")}</button>
        <button className={ghostBtn} type="button" onClick={onCancel}>{t("cancel")}</button>
      </div>
    </form>
  );
}

/** Módulo Pessoas: solicitantes das empresas clientes e, para admin e gestor, a equipe da organização. */
export function PeopleList() {
  const t = useTranslations("desk.people");
  const me = useMe();
  const [tab, setTab] = useState<"requesters" | "team">("requesters");
  const [creating, setCreating] = useState(false);
  const canSeeTeam = ["admin", "manager"].includes(me.role ?? "");

  return (
    <Page title={t("title")} actions={tab === "requesters" && <button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>}>
      {canSeeTeam && (
        <div role="tablist" aria-label={t("title")} className="mb-6 flex flex-wrap gap-1 border-b border-ax-border">
          {(["requesters", "team"] as const).map((k) => (
            <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-ax-accent font-medium" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
              {t(`tabs.${k}`)}
            </button>
          ))}
        </div>
      )}
      {tab === "team" ? <TeamMembers /> : <Requesters creating={creating} onCancel={() => setCreating(false)} />}
    </Page>
  );
}

/** Pessoas de todas as empresas, com filtro por empresa. */
function Requesters({ creating, onCancel }: { creating: boolean; onCancel: () => void }) {
  const t = useTranslations("desk.people");
  const router = useRouter();
  const [rows, setRows] = useState<Contact[] | null>(null);
  const [companies, setCompanies] = useState<Client[]>([]);
  const [q, setQ] = useState("");
  const [clientId, setClientId] = useState("");
  const [inactive, setInactive] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get<Client[]>("clients").then((c) => alive && setCompanies(c), () => {});
    return () => { alive = false; };
  }, []);
  const load = useCallback(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    if (clientId) p.set("clientId", clientId);
    if (inactive) p.set("status", "all");
    return api.get<Contact[]>(`contacts?${p}`).then(setRows, () => setRows([]));
  }, [q, clientId, inactive]);
  useEffect(() => { const id = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(id); }, [load, q]);

  return (
    <>
      <p className="mb-5 text-sm text-ax-muted">{t("lead")}</p>
      <UnlinkedRequesters companies={companies.filter((c) => c.status === "active")} onLinked={load} />
      {creating && <NewPerson onCancel={onCancel} onDone={(id) => router.push(`/contacts/${id}`)} />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input className={`${input} max-w-sm`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
        <select className={`${input} max-w-xs`} value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label={t("company")}>
          <option value="">{t("allCompanies")}</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-ax-muted"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />{t("showInactive")}</label>
      </div>
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className={`${card} overflow-hidden`}>
          <table className="w-full text-sm">
            <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{t("name")}</th>
                <th className="px-4 py-2 font-medium">{t("company")}</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">{t("email")}</th>
                <th className="hidden px-4 py-2 font-medium lg:table-cell">{t("phone")}</th>
                <th className="px-4 py-2 font-medium">{t("access")}</th>
                <th className="px-4 py-2 font-medium">{t("tickets")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="border-b border-ax-border last:border-0 hover:bg-ax-surface-2">
                  <td className="px-4 py-3">
                    <Link href={`/contacts/${p.id}`} className="font-medium hover:text-ax-accent">{p.name}</Link>
                    <PersonTags p={p} />
                    {p.jobTitle && <div className="text-xs text-ax-muted">{p.jobTitle}</div>}
                  </td>
                  <td className="px-4 py-3"><Link href={`/clients/${p.clientOrgId}`} className="hover:text-ax-accent">{p.clientName}</Link></td>
                  <td className="hidden px-4 py-3 text-ax-muted md:table-cell">{p.email ?? "—"}</td>
                  <td className="hidden px-4 py-3 text-ax-muted lg:table-cell">{p.phone ?? "—"}</td>
                  <td className={`px-4 py-3 text-xs ${p.portalAccess === "active" ? "text-ax-success" : "text-ax-muted"}`}>{t(`accessStatus.${p.portalAccess ?? "none"}`)}</td>
                  <td className={`px-4 py-3 text-xs ${p.openTickets ? "text-ax-text" : "text-ax-muted"}`}>{t("openTickets", { n: p.openTickets })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function PersonTags({ p }: { p: Pick<Contact, "isVip" | "status"> }) {
  const t = useTranslations("desk.people");
  return <>
    {p.isVip && <span className="ml-2 rounded bg-ax-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-ax-accent">{t("vip")}</span>}
    {p.status === "inactive" && <span className="ml-2 rounded bg-ax-surface-2 px-1.5 py-0.5 text-[10px] text-ax-muted">{t("inactive")}</span>}
  </>;
}

/** Ficha da pessoa: dados, empresa (com troca) e chamados. */
export function PersonDetail({ id }: { id: string }) {
  const t = useTranslations("desk.people");
  const format = useFormatter();
  const [p, setP] = useState<ContactDetail | null>(null);
  const [companies, setCompanies] = useState<Client[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(() => api.get<ContactDetail>(`contacts/${id}`).then(setP, () => setMissing(true)), [id]);
  useEffect(() => {
    let alive = true;
    api.get<ContactDetail>(`contacts/${id}`).then((r) => alive && setP(r), () => alive && setMissing(true));
    api.get<Client[]>("clients").then((c) => alive && setCompanies(c), () => {});
    return () => { alive = false; };
  }, [id]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    try {
      await api.patch(`contacts/${id}`, { ...readPerson(f, true), clientOrgId: String(f.get("clientOrgId")) });
      setEditing(false); await load();
    } catch (err) { setError(saveError(err, t)); }
  }
  async function toggleStatus() {
    if (!p) return;
    try { await api.patch(`contacts/${id}`, { status: p.status === "active" ? "inactive" : "active" }); await load(); } catch { setError(t("error")); }
  }

  if (!p) return <Page title={t("title")}><Empty>{missing ? t("notFound") : t("loading")}</Empty></Page>;

  return (
    <Page title={<span>{p.name}<PersonTags p={p} /></span>} actions={<>
      {!editing && <button className={ghostBtn} type="button" onClick={() => setEditing(true)}>{t("edit")}</button>}
      <button className={ghostBtn} type="button" onClick={toggleStatus}>{p.status === "active" ? t("deactivate") : t("reactivate")}</button>
    </>}>
      <p className="-mt-3 mb-6 text-sm text-ax-muted">
        <Link href="/clients" className="hover:text-ax-accent">{t("company")}</Link>{" › "}
        <Link href={`/clients/${p.clientOrgId}`} className="font-medium text-ax-text hover:text-ax-accent">{p.clientName}</Link>
        {p.jobTitle && <> · {p.jobTitle}</>}
      </p>
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p>}
      {editing ? (
        <form onSubmit={save} className={`${card} mb-6 grid gap-3 p-4 md:grid-cols-3`}>
          <PersonFields p={p} companies={companies} />
          <p className="text-xs text-ax-muted md:col-span-3">{t("moveHint")}</p>
          <div className="flex gap-2 md:col-span-3">
            <button className={btn} type="submit">{t("save")}</button>
            <button className={ghostBtn} type="button" onClick={() => setEditing(false)}>{t("cancel")}</button>
          </div>
        </form>
      ) : (
        <dl className={`${card} mb-6 grid gap-4 p-4 text-sm sm:grid-cols-2 lg:grid-cols-4`}>
          <div><dt className="text-xs text-ax-muted">{t("email")}</dt><dd className="truncate">{p.email ?? "—"}</dd></div>
          <div><dt className="text-xs text-ax-muted">{t("phone")}</dt><dd>{p.phone ?? "—"}</dd></div>
          <div><dt className="text-xs text-ax-muted">{t("locale")}</dt><dd>{p.locale ?? t("localeDefault")}</dd></div>
          <div><dt className="text-xs text-ax-muted">{t("tickets")}</dt><dd>{t("openTickets", { n: p.openTickets })}</dd></div>
        </dl>
      )}
      <PortalAccess p={p} onChange={load} />
      <h2 className="mb-3 font-semibold">{t("tickets")}</h2>
      {p.tickets.length === 0 ? <Empty>{t("noTickets")}</Empty> : (
        <ul className={`${card} divide-y divide-ax-border text-sm`}>
          {p.tickets.map((k) => (
            <li key={k.id}>
              <Link href={`/tickets/${k.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-ax-surface-2">
                <span className="text-ax-muted">#{k.number}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{k.subject}</span>
                <PriorityBadge p={k.priority} /><StatusBadge s={k.status} />
                <span className="text-xs text-ax-muted">{format.dateTime(new Date(k.createdAt), { dateStyle: "short" })}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

/** Acesso ao portal do cliente: convite por link (a pessoa cria a própria senha) e retirada do acesso. */
function PortalAccess({ p, onChange }: { p: ContactDetail; onChange: () => Promise<void> }) {
  const t = useTranslations("desk.people.portal");
  const format = useFormatter();
  const me = useMe();
  const canManage = ["admin", "manager", "coordinator"].includes(me.role ?? "") && !me.support;
  const [link, setLink] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function invite() {
    setBusy(true); setError(null); setCopied(false);
    try {
      const r = await api.post<{ token: string; emailed?: boolean }>(`contacts/${p.id}/portal-invite`, {});
      setEmailed(!!r.emailed);
      setLink(`${location.origin}${location.pathname.replace(/\/contacts.*$/, "")}/invite#${r.token}`);
      await onChange();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      setError(code === "email_required" || code === "already_member" || code === "contact_inactive" ? t(`errors.${code}`) : t("errors.generic"));
    } finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setError(null);
    try { await api.del(`contacts/${p.id}/portal-access`); setLink(null); await onChange(); } catch { setError(t("errors.generic")); } finally { setBusy(false); }
  }
  async function copy() {
    if (!link) return;
    if (await copyText(link)) setCopied(true); // senão o link continua visível para copiar à mão
  }

  const s = p.portal.status;
  return (
    <section className={`${card} mb-6 space-y-3 p-4 text-sm`} aria-labelledby="portal-access">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="portal-access" className="font-semibold">{t("title")}</h2>
          <p className="text-xs text-ax-muted">
            {s === "active" ? t("active") : s === "invited" ? t("invited", { date: format.dateTime(new Date(p.portal.expiresAt!), { dateStyle: "short" }) }) : t("none")}
          </p>
        </div>
        {canManage && (
          <div className="flex gap-2">
            {s !== "active" && <button className={btn} type="button" disabled={busy || !p.email || p.status !== "active"} onClick={invite}>{s === "invited" ? t("reinvite") : t("invite")}</button>}
            {s !== "none" && <button className={ghostBtn} type="button" disabled={busy} onClick={revoke}>{t("revoke")}</button>}
          </div>
        )}
      </div>
      {!p.email && <p className="text-xs text-ax-warning">{t("needsEmail")}</p>}
      {link && (
        <div className="space-y-2 rounded-ax-sm border border-ax-accent/40 bg-ax-accent/5 p-3">
          <p className="text-xs">{t(emailed ? "linkEmailed" : "linkHint", { email: p.email ?? "" })}</p>
          <div className="flex gap-2">
            <input className={`${input} font-mono text-xs`} readOnly value={link} aria-label={t("link")} onFocus={(e) => e.currentTarget.select()} />
            <button className={ghostBtn} type="button" onClick={copy}>{copied ? t("copied") : t("copy")}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-ax-danger">{error}</p>}
    </section>
  );
}
