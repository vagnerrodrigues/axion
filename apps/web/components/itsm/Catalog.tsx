"use client";

import { LayoutGrid, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page, PriorityBadge } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { useRouter } from "@/i18n/navigation";
import { api, ApiError, PRIORITIES, type Category, type Client, type Contact, type Priority } from "@/lib/desk/api";
import { flatOptions, inUse } from "@/lib/desk/classification";
import type { Approver, CatalogField, CatalogItem, FieldType } from "@/lib/itsm";
import { Pill, useItsmError } from "./common";

const FIELD_TYPES: FieldType[] = ["text", "textarea", "number", "date", "select", "checkbox"];

/** Catálogo de serviços: a equipe abre requisições padronizadas; gestores mantêm os itens. */
export function CatalogPage() {
  const t = useTranslations("itsm.catalog");
  const me = useMe();
  const manager = ["admin", "manager"].includes(me.role ?? "");
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [manage, setManage] = useState(false);
  const [editing, setEditing] = useState<CatalogItem | "new" | null>(null);
  const [requesting, setRequesting] = useState<CatalogItem | null>(null);

  const load = useCallback(() => api.get<CatalogItem[]>(`catalog${manage ? "?all=1" : ""}`).then(setItems, () => setItems([])), [manage]);
  useEffect(() => {
    let alive = true;
    api.get<CatalogItem[]>(`catalog${manage ? "?all=1" : ""}`).then((r) => alive && setItems(r), () => alive && setItems([]));
    return () => { alive = false; };
  }, [manage]);

  return (
    <Page title={t("title")} actions={manager && <>
      <button className={ghostBtn} type="button" aria-pressed={manage} onClick={() => { setManage((v) => !v); setEditing(null); }}>{manage ? t("done") : t("manage")}</button>
      {manage && <button className={btn} type="button" onClick={() => setEditing("new")}><Plus aria-hidden className="mr-1 inline size-4" />{t("new")}</button>}
    </>}>
      <p className="-mt-3 mb-6 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {editing && <ItemEditor item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {requesting && <RequestForm item={requesting} onClose={() => setRequesting(null)} />}
      {items === null ? <Empty>{t("loading")}</Empty> : items.length === 0 ? (
        <div className={card}><EmptyState icon={LayoutGrid} title={t("empty")} body={manager ? t("emptyManager") : undefined} /></div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((it) => (
            <article key={it.id} className={`${card} flex flex-col gap-3 p-5 ${it.status === "inactive" ? "opacity-60" : ""}`}>
              <header className="flex items-start justify-between gap-2">
                <h2 className="font-semibold">{it.name}</h2>
                <PriorityBadge p={it.defaultPriority} />
              </header>
              {it.description && <p className="line-clamp-3 text-sm text-ax-muted">{it.description}</p>}
              <div className="mt-auto flex flex-wrap items-center gap-2 text-xs text-ax-muted">
                {it.requiresApproval && <Pill k="warn"><ShieldCheck aria-hidden className="mr-1 size-3.5" />{t("needsApproval", { name: it.approverName ?? "" })}</Pill>}
                <span>{t("fieldsCount", { n: it.fields.length })}</span>
                {it.status === "inactive" && <Pill k="neutral">{t("inactive")}</Pill>}
              </div>
              <div className="flex gap-2">
                {it.status === "active" && <button className={btn} type="button" onClick={() => { setEditing(null); setRequesting(it); }}>{t("request")}</button>}
                {manage && <button className={ghostBtn} type="button" onClick={() => { setRequesting(null); setEditing(it); }}>{t("edit")}</button>}
              </div>
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}

/** Formulário da requisição: campos do item + empresa/pessoa opcionais. */
function RequestForm({ item, onClose }: { item: CatalogItem; onClose: () => void }) {
  const t = useTranslations("itsm.catalog");
  const errorText = useItsmError();
  const router = useRouter();
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { let a = true; api.get<Client[]>("clients").then((c) => a && setClients(c), () => {}); return () => { a = false; }; }, []);
  useEffect(() => {
    if (!clientId) return;
    let a = true; api.get<Contact[]>(`contacts?clientId=${clientId}`).then((c) => a && setContacts(c), () => {}); return () => { a = false; };
  }, [clientId]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const answers = readAnswers(item.fields, f);
    setBusy(true); setError(null); setFieldErrors({});
    try {
      const r = await api.post<{ id: string }>(`catalog/${item.id}/requests`, {
        answers, details: String(f.get("details") || "") || undefined,
        clientOrgId: clientId || undefined, contactId: String(f.get("contactId") || "") || undefined,
      });
      router.push(`/tickets/${r.id}`);
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { errors?: { key: string; code: string }[] }) : null;
      if (body?.errors) setFieldErrors(Object.fromEntries(body.errors.map((x) => [x.key, x.code])));
      setError(errorText(err)); setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={`${card} mb-6 grid gap-4 p-5 md:grid-cols-2`} aria-label={item.name}>
      <header className="md:col-span-2">
        <h2 className="text-lg font-semibold">{t("requestTitle", { name: item.name })}</h2>
        {item.requiresApproval && <p className="mt-1 text-xs text-ax-warning">{t("approvalNotice", { name: item.approverName ?? "" })}</p>}
      </header>
      {item.fields.map((fd) => <FieldInput key={fd.key} field={fd} error={fieldErrors[fd.key]} />)}
      <label className="grid gap-1 text-sm md:col-span-2">{t("details")}<textarea className={`${input} min-h-20`} name="details" maxLength={10_000} /></label>
      <label className="grid min-w-0 gap-1 text-sm">{t("company")}
        <select className={input} value={clientId} onChange={(e) => { setContacts([]); setClientId(e.target.value); }}>
          <option value="">{t("noCompany")}</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-sm">{t("person")}
        <select className={input} name="contactId" disabled={!contacts.length}>
          <option value="">{t("noPerson")}</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-ax-danger md:col-span-2">{error}</p>}
      <div className="flex gap-2 md:col-span-2">
        <button className={btn} type="submit" disabled={busy}>{t("send")}</button>
        <button className={ghostBtn} type="button" onClick={onClose}>{t("cancel")}</button>
      </div>
    </form>
  );
}

/** Respostas do formulário do item (campos f_<key>). */
export function readAnswers(fields: CatalogField[], f: FormData) {
  const answers: Record<string, unknown> = {};
  for (const fd of fields) {
    if (fd.type === "checkbox") answers[fd.key] = f.get(`f_${fd.key}`) === "on";
    else {
      const v = String(f.get(`f_${fd.key}`) ?? "").trim();
      if (v) answers[fd.key] = fd.type === "number" ? Number(v) : v;
    }
  }
  return answers;
}

export function FieldInput({ field: f, error }: { field: CatalogField; error?: string }) {
  const t = useTranslations("itsm.catalog");
  const name = `f_${f.key}`;
  const label = <>{f.label}{f.required && <span className="text-ax-accent"> *</span>}</>;
  const err = error && <span className="text-xs text-ax-danger">{t(`fieldError.${error as "required"}`)}</span>;
  if (f.type === "checkbox")
    return <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name={name} />{label}{err}</label>;
  return (
    <label className={`grid gap-1 text-sm ${f.type === "textarea" ? "md:col-span-2" : ""}`}>{label}
      {f.type === "textarea" ? <textarea className={`${input} min-h-20`} name={name} required={f.required} maxLength={10_000} />
        : f.type === "select" ? (
          <select className={input} name={name} required={f.required} defaultValue="">
            <option value="" disabled={f.required}>{t("choose")}</option>
            {f.options?.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : <input className={input} name={name} required={f.required} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} step="any" maxLength={2000} />}
      {err}
    </label>
  );
}

type DraftField = CatalogField & { optionsText: string };
const slug = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1").slice(0, 40) || "campo";

/** Cadastro do item: dados, aprovação e construtor de formulário. */
function ItemEditor({ item, onClose, onSaved }: { item: CatalogItem | null; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("itsm.catalog");
  const tp = useTranslations("desk.priority");
  const errorText = useItsmError();
  const [approvers, setApprovers] = useState<Approver[]>([]);
  const [cats, setCats] = useState<Category[] | null>(null);
  useEffect(() => { let a = true; api.get<Category[]>("categories").then((r) => a && setCats(r), () => a && setCats([])); return () => { a = false; }; }, []);
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? "");
  const [requires, setRequires] = useState(item?.requiresApproval ?? false);
  const [fields, setFields] = useState<DraftField[]>(() => (item?.fields ?? []).map((f) => ({ ...f, optionsText: (f.options ?? []).join(", ") })));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { let a = true; api.get<Approver[]>("approvals/approvers").then((r) => a && setApprovers(r), () => {}); return () => { a = false; }; }, []);

  const setField = (i: number, patch: Partial<DraftField>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const used = new Set<string>();
    const out: CatalogField[] = fields.filter((x) => x.label.trim()).map((x) => {
      let key = x.key || slug(x.label);
      while (used.has(key)) key = `${key.slice(0, 37)}_${used.size}`;
      used.add(key);
      const options = x.type === "select" ? x.optionsText.split(",").map((o) => o.trim()).filter(Boolean) : undefined;
      return { key, label: x.label.trim(), type: x.type, required: !!x.required, ...(options ? { options } : {}) };
    });
    const body = {
      name: String(f.get("name")), description: String(f.get("description") || "") || null,
      defaultPriority: f.get("defaultPriority") as Priority, requiresApproval: requires, categoryId: categoryId || null,
      approverId: requires ? String(f.get("approverId") || "") || null : null,
      status: f.get("active") === "on" ? "active" : "inactive", fields: out,
    };
    setError(null);
    try {
      if (item) await api.patch(`catalog/${item.id}`, body); else await api.post("catalog", body);
      onSaved();
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <form onSubmit={submit} className={`${card} mb-6 grid gap-4 p-5 md:grid-cols-3`}>
      <h2 className="text-lg font-semibold md:col-span-3">{item ? t("editTitle", { name: item.name }) : t("new")}</h2>
      <label className="grid gap-1 text-sm md:col-span-2">{t("name")}<input className={input} name="name" required maxLength={200} defaultValue={item?.name ?? ""} autoFocus /></label>
      <label className="grid min-w-0 gap-1 text-sm">{t("priority")}
        <select className={input} name="defaultPriority" defaultValue={item?.defaultPriority ?? "medium"}>{PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}</select>
      </label>
      <label className="grid min-w-0 gap-1 text-sm md:col-span-3">{t("category")}
        <select className={input} value={categoryId} disabled={!cats} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">{t("noCategory")}</option>
          {flatOptions(cats ?? []).filter((o) => o.id === categoryId || inUse(cats ?? []).some((c) => c.id === o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <span className="text-xs text-ax-muted">{t("categoryHint")}</span>
      </label>
      <label className="grid gap-1 text-sm md:col-span-3">{t("description")}<textarea className={`${input} min-h-16`} name="description" maxLength={5000} defaultValue={item?.description ?? ""} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={requires} onChange={(e) => setRequires(e.target.checked)} />{t("requiresApproval")}</label>
      <label className="grid min-w-0 gap-1 text-sm">{t("approver")}
        <select className={input} name="approverId" required={requires} disabled={!requires} defaultValue={item?.approverId ?? ""}>
          <option value="">{t("choose")}</option>
          {approvers.map((a) => <option key={a.identityId} value={a.identityId}>{a.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={item ? item.status === "active" : true} />{t("active")}</label>

      <fieldset className="grid gap-2 md:col-span-3">
        <legend className="mb-2 text-sm font-semibold">{t("formFields")}</legend>
        {fields.length === 0 && <p className="text-xs text-ax-muted">{t("noFields")}</p>}
        {fields.map((fd, i) => (
          <div key={i} className="grid items-center gap-2 rounded-ax border border-ax-border p-2 md:grid-cols-[2fr_1fr_2fr_auto_auto]">
            <input className={input} value={fd.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder={t("fieldLabel")} aria-label={t("fieldLabel")} maxLength={120} />
            <select className={input} value={fd.type} onChange={(e) => setField(i, { type: e.target.value as FieldType })} aria-label={t("fieldType")}>
              {FIELD_TYPES.map((ft) => <option key={ft} value={ft}>{t(`types.${ft}`)}</option>)}
            </select>
            <input className={input} value={fd.optionsText} disabled={fd.type !== "select"} onChange={(e) => setField(i, { optionsText: e.target.value })} placeholder={t("fieldOptions")} aria-label={t("fieldOptions")} />
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!fd.required} onChange={(e) => setField(i, { required: e.target.checked })} />{t("required")}</label>
            <button type="button" className="grid size-8 place-items-center rounded-ax-sm text-ax-muted hover:text-ax-danger" aria-label={t("removeField")} onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}><Trash2 aria-hidden className="size-4" /></button>
          </div>
        ))}
        <button type="button" className={`${ghostBtn} justify-self-start`} disabled={fields.length >= 30}
          onClick={() => setFields((fs) => [...fs, { key: "", label: "", type: "text", required: false, optionsText: "" }])}>{t("addField")}</button>
      </fieldset>
      {error && <p role="alert" className="text-sm text-ax-danger md:col-span-3">{error}</p>}
      <div className="flex gap-2 md:col-span-3">
        <button className={btn} type="submit">{t("save")}</button>
        <button className={ghostBtn} type="button" onClick={onClose}>{t("cancel")}</button>
      </div>
    </form>
  );
}
