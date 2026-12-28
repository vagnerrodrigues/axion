"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "@/i18n/navigation";
import { api, ApiError, type Client, type ClientDetail as CD, type SlaPolicy, type Usage } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { NewPerson, PersonTags } from "./People";
import { btn, card, Empty, ghostBtn, input, Page } from "./ui";

export function ClientList() {
  const t = useTranslations("desk.clients");
  const me = useMe();
  const [rows, setRows] = useState<Client[] | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = ["admin", "manager", "coordinator"].includes(me.role ?? "");

  const load = useCallback(() => api.get<Client[]>(`clients${q ? `?q=${encodeURIComponent(q)}` : ""}`).then(setRows, () => setRows([])), [q]);
  useEffect(() => { const id = setTimeout(() => void load(), 200); return () => clearTimeout(id); }, [load]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    try {
      await api.post("clients", {
        name: String(f.get("name")), domain: String(f.get("domain") || "") || undefined, taxId: String(f.get("taxId") || "") || undefined,
      });
      setCreating(false); await load();
    } catch (err) { setError(err instanceof ApiError && err.code === "duplicate" ? t("duplicate") : t("error")); }
  }

  return (
    <Page title={t("title")} actions={canCreate && <button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>}>
      {creating && (
        <form onSubmit={submit} className={`${card} mb-6 grid gap-3 p-4 md:grid-cols-3`}>
          <label className="grid gap-1 text-sm">{t("name")}<input className={input} name="name" required autoFocus /></label>
          <label className="grid gap-1 text-sm">{t("domain")}<input className={input} name="domain" placeholder="cliente.com.br" /></label>
          <label className="grid gap-1 text-sm">{t("taxId")}<input className={input} name="taxId" /></label>
          {error && <p role="alert" className="text-sm text-ax-danger md:col-span-3">{error}</p>}
          <div className="flex gap-2 md:col-span-3">
            <button className={btn} type="submit">{t("save")}</button>
            <button className={ghostBtn} type="button" onClick={() => setCreating(false)}>{t("cancel")}</button>
          </div>
        </form>
      )}
      <input className={`${input} mb-4 max-w-xs`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <ul className={`${card} divide-y divide-ax-border`}>
          {rows.map((c) => (
            <li key={c.id}>
              <Link href={`/clients/${c.id}`} className="flex items-center justify-between px-4 py-3 hover:bg-ax-surface-2">
                <span className="font-medium">{c.name}</span>
                <span className="text-xs text-ax-muted">{c.domain ?? c.taxId ?? ""}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

export function ClientDetail({ id }: { id: string }) {
  const t = useTranslations("desk.clients");
  const tc = useTranslations("desk.contracts");
  const format = useFormatter();
  const me = useMe();
  const [client, setClient] = useState<CD | null>(null);
  const [usage, setUsage] = useState<Record<string, Usage>>({});
  const [adding, setAdding] = useState(false);
  const [policies, setPolicies] = useState<SlaPolicy[]>([]);
  const [addingPerson, setAddingPerson] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tp = useTranslations("desk.people");
  const isManager = ["admin", "manager"].includes(me.role ?? "");

  const load = useCallback(
    () => fetchClient(id).then(({ c, u }) => { setClient(c); setUsage(u); }, () => setError(t("notFound"))),
    [id, t],
  );
  useEffect(() => {
    let alive = true;
    fetchClient(id).then(({ c, u }) => { if (alive) { setClient(c); setUsage(u); } }, () => alive && setError(t("notFound")));
    return () => { alive = false; };
  }, [id, t]);

  useEffect(() => {
    let alive = true;
    api.get<SlaPolicy[]>("sla-policies").then((r) => alive && setPolicies(r), () => {});
    return () => { alive = false; };
  }, []);

  async function setSla(path: string, value: string) {
    try {
      await api.patch(path, { slaPolicyId: value || null });
      setError(null); await load();
    } catch { setError(t("slaError")); }
  }

  async function addContract(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const num = (k: string) => (f.get(k) ? Number(f.get(k)) : undefined);
    try {
      await api.post("contracts", {
        clientOrgId: id, code: String(f.get("code")), name: String(f.get("name")), type: String(f.get("type")),
        startsOn: String(f.get("startsOn")), hoursIncluded: num("hoursIncluded"), recurringFee: num("recurringFee"),
        hourlyRate: num("hourlyRate"), overageRate: num("overageRate"),
        slaPolicyId: String(f.get("slaPolicyId") || "") || undefined,
      });
      setAdding(false); setError(null); await load();
    } catch (err) { setError(err instanceof ApiError && err.code === "duplicate" ? tc("duplicate") : tc("error")); }
  }

  if (!client) return <Page title={t("title")}><Empty>{error ?? t("loading")}</Empty></Page>;
  const money = (v: string | undefined | null, cur: string) => (v == null ? "—" : format.number(Number(v), { style: "currency", currency: cur }));

  return (
    <Page title={client.name} actions={<>
      <Link href={`/tickets`} className={ghostBtn}>{t("tickets")}</Link>
      {isManager && <button className={btn} type="button" onClick={() => setAdding(true)}>{tc("new")}</button>}
    </>}>
      <p className="mb-6 text-sm text-ax-muted">{[client.domain, client.taxId].filter(Boolean).join(" · ")}</p>

      <section className={`${card} mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm`}>
        <label className="flex items-center gap-2 font-medium">{t("sla")}
          <select className={`${input} w-auto font-normal`} value={client.slaPolicyId ?? ""} disabled={!isManager} onChange={(e) => void setSla(`clients/${id}`, e.target.value)}>
            <option value="">{t("slaDefault", { name: policies.find((p) => p.isDefault)?.name ?? "—" })}</option>
            {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <span className="text-xs text-ax-muted">{t("slaHint")}</span>
        <Link href="/sla" className="text-xs text-ax-accent hover:underline">{t("slaManage")}</Link>
        {error && !adding && <p role="alert" className="w-full text-ax-danger">{error}</p>}
      </section>

      {adding && (
        <form onSubmit={addContract} className={`${card} mb-6 grid gap-3 p-4 md:grid-cols-4`}>
          <label className="grid gap-1 text-sm">{tc("code")}<input className={input} name="code" required /></label>
          <label className="grid gap-1 text-sm md:col-span-2">{tc("name")}<input className={input} name="name" required /></label>
          <label className="grid gap-1 text-sm">{tc("type")}
            <select className={input} name="type" defaultValue="hours_bank">
              {(["hours_bank", "fixed_fee", "time_and_materials", "support_plan"] as const).map((k) => <option key={k} value={k}>{tc(`types.${k}`)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{tc("startsOn")}<input className={input} name="startsOn" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} /></label>
          <label className="grid gap-1 text-sm">{tc("hoursIncluded")}<input className={input} name="hoursIncluded" type="number" step="0.5" min="0" /></label>
          <label className="grid gap-1 text-sm">{tc("recurringFee")}<input className={input} name="recurringFee" type="number" step="0.01" min="0" /></label>
          <label className="grid gap-1 text-sm">{tc("hourlyRate")}<input className={input} name="hourlyRate" type="number" step="0.01" min="0" /></label>
          <label className="grid gap-1 text-sm">{tc("overageRate")}<input className={input} name="overageRate" type="number" step="0.01" min="0" /></label>
          <label className="grid gap-1 text-sm md:col-span-2">{tc("sla")}
            <select className={input} name="slaPolicyId" defaultValue="">
              <option value="">{tc("slaInherit")}</option>
              {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {error && <p role="alert" className="text-sm text-ax-danger md:col-span-4">{error}</p>}
          <div className="flex gap-2 md:col-span-4">
            <button className={btn} type="submit">{tc("save")}</button>
            <button className={ghostBtn} type="button" onClick={() => setAdding(false)}>{tc("cancel")}</button>
          </div>
        </form>
      )}

      <h2 className="mb-3 font-semibold">{tc("title")}</h2>
      {client.contracts.length === 0 ? <Empty>{tc("empty")}</Empty> : (
        <div className="grid gap-4 md:grid-cols-2">
          {client.contracts.map((k) => {
            const u = usage[k.id];
            return (
              <article key={k.id} className={`${card} space-y-2 p-4 text-sm`}>
                <header className="flex justify-between"><b>{k.code} · {k.name}</b><span className="text-xs text-ax-muted">{tc(`types.${k.type as "hours_bank"}`)}</span></header>
                <label className="flex items-center gap-2 text-xs text-ax-muted">{tc("sla")}
                  <select className={`${input} w-auto py-1 text-xs text-ax-text`} value={k.slaPolicyId ?? ""} disabled={!isManager} onChange={(e) => void setSla(`contracts/${k.id}`, e.target.value)}>
                    <option value="">{tc("slaInherit")}</option>
                    {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                {u && <>
                  <div className="flex justify-between text-xs text-ax-muted">
                    <span>{tc("period", { from: format.dateTime(new Date(`${u.period.from}T12:00:00Z`), { dateStyle: "short" }), to: format.dateTime(new Date(`${u.period.to}T12:00:00Z`), { dateStyle: "short" }) })}</span>
                    <span>{format.number(u.billableHours, { maximumFractionDigits: 1 })}{u.hoursIncluded !== null && ` / ${u.hoursIncluded}`} h</span>
                  </div>
                  {u.usageRatio !== null && (
                    <div className="h-2 overflow-hidden rounded bg-ax-surface-2"><div className={`h-full ${u.alert === "exceeded" ? "bg-ax-danger" : u.alert === "warning" ? "bg-ax-warning" : "bg-ax-success"}`} style={{ width: `${Math.min(100, u.usageRatio * 100)}%` }} /></div>
                  )}
                  {u.margin !== undefined && (
                    <dl className="grid grid-cols-3 gap-2 pt-2 text-xs">
                      <div><dt className="text-ax-muted">{tc("revenue")}</dt><dd>{money(u.revenue, u.currency ?? k.currency)}</dd></div>
                      <div><dt className="text-ax-muted">{tc("cost")}</dt><dd>{money(u.cost, u.currency ?? k.currency)}</dd></div>
                      <div><dt className="text-ax-muted">{tc("margin")}</dt><dd className={Number(u.margin) < 0 ? "text-ax-danger" : "text-ax-success"}>{money(u.margin, u.currency ?? k.currency)}</dd></div>
                    </dl>
                  )}
                </>}
              </article>
            );
          })}
        </div>
      )}

      <div className="mb-3 mt-8 flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t("contacts")} <span className="text-sm font-normal text-ax-muted">· {t("people", { n: client.contacts.length })}</span></h2>
        {!addingPerson && <button className={ghostBtn} type="button" onClick={() => setAddingPerson(true)}>{t("addPerson")}</button>}
      </div>
      {addingPerson && <NewPerson clientId={id} onCancel={() => setAddingPerson(false)} onDone={() => { setAddingPerson(false); void load(); }} />}
      {client.contacts.length === 0 ? <Empty>{t("noContacts")}</Empty> : (
        <ul className={`${card} divide-y divide-ax-border text-sm`}>
          {client.contacts.map((c) => (
            <li key={c.id}>
              <Link href={`/contacts/${c.id}`} className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-ax-surface-2 ${c.status === "inactive" ? "opacity-60" : ""}`}>
                <span><span className="font-medium">{c.name}</span><PersonTags p={c} />{c.jobTitle && <span className="ml-2 text-xs text-ax-muted">{c.jobTitle}</span>}</span>
                <span className="flex gap-4 text-xs text-ax-muted"><span>{c.email ?? ""}</span><span>{tp("openTickets", { n: c.openTickets })}</span></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

async function fetchClient(id: string) {
  const c = await api.get<CD>(`clients/${id}`);
  const entries = await Promise.all(c.contracts.map((k) => api.get<Usage>(`contracts/${k.id}/usage`).then((u) => [k.id, u] as const).catch(() => null)));
  return { c, u: Object.fromEntries(entries.filter((e): e is readonly [string, Usage] => !!e)) as Record<string, Usage> };
}
