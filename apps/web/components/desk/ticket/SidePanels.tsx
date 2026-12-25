"use client";

import { Building2, CalendarClock, ChevronDown, ChevronRight, Clock3, FileText, History, Hourglass, Info, Link2, Mail, Phone, Shapes, SlidersHorizontal, Star, Tag, User, UserCheck, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { Avatar, Card, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api, PRIORITIES, STATUSES, type Category, type Contact, type Contract, type Person, type Priority, type Team, type TicketDetail, type TicketRow, type TicketType, type Usage } from "@/lib/desk/api";
import { flatOptions, inUse } from "@/lib/desk/classification";
import { SlaDue } from "../ui";
import { PRIORITY_DOT, Spinner, statusTone } from "./parts";

const selectCls =
  "w-full appearance-none rounded-ax-sm border border-transparent bg-transparent py-1.5 pl-6 pr-6 text-[13px] font-medium text-ax-text transition-colors hover:border-ax-border hover:bg-ax-bg focus:border-ax-accent/60 focus:bg-ax-bg focus:outline-none disabled:opacity-60";

function Field({ label, children, busy }: { label: string; children: ReactNode; busy?: boolean }) {
  return (
    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-2">
      <dt className="flex items-center gap-1.5 text-xs text-ax-muted">{label}{busy && <Spinner className="size-3" />}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** Gestão do chamado: status, prioridade, responsável e prazos, com alteração direta. */
export function ManagementPanel({ ticket, readOnly, onPatch }: {
  ticket: TicketDetail; readOnly?: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.manage");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const tt = useTranslations("desk.ticket.types");
  const format = useFormatter();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, change: Record<string, unknown>) => { setBusy(key); await onPatch(change, key); setBusy(null); };
  const tone = statusTone(ticket.status);
  const [cats, setCats] = useState<Category[]>([]);
  useEffect(() => {
    let alive = true;
    api.get<Category[]>("categories").then((c) => alive && setCats(c), () => {});
    return () => { alive = false; };
  }, []);
  const [types, setTypes] = useState<TicketType[]>([]);
  useEffect(() => {
    let alive = true;
    api.get<TicketType[]>("ticket-types").then((r) => alive && setTypes(r), () => {});
    return () => { alive = false; };
  }, []);
  const kinds = types.filter((x) => x.active || x.id === ticket.typeId);
  // Só as em uso, com o caminho completo. A atual aparece mesmo se tiver sido desativada.
  const options = flatOptions(inUse(cats));
  if (ticket.category && !options.some((o) => o.id === ticket.category!.id)) options.unshift(ticket.category);

  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={SlidersHorizontal} title={t("title")} />
      <dl className="mt-3 space-y-1">
        <Field label={t("status")} busy={busy === "status"}>
          <div className="relative">
            <span className={`pointer-events-none absolute left-2 top-1/2 size-2 -translate-y-1/2 rounded-full ${tone.dot}`} />
            <select aria-label={t("status")} className={selectCls} value={ticket.status} disabled={readOnly || !!busy}
              onChange={(e) => run("status", { status: e.target.value })}>
              {STATUSES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <Field label={t("priority")} busy={busy === "priority"}>
          <div className="relative">
            <span className={`pointer-events-none absolute left-2 top-1/2 size-2 -translate-y-1/2 rounded-full ${PRIORITY_DOT[ticket.priority]}`} />
            <select aria-label={t("priority")} className={selectCls} value={ticket.priority} disabled={readOnly || !!busy}
              onChange={(e) => run("priority", { priority: e.target.value as Priority })}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <Field label={t("type")} busy={busy === "type"}>
          <div className="relative">
            <Shapes aria-hidden className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-ax-muted" />
            <select aria-label={t("type")} className={selectCls} value={ticket.typeId ?? ""} disabled={readOnly || !!busy || !kinds.length}
              onChange={(e) => run("type", { typeId: e.target.value })}>
              {!ticket.typeId && <option value="" disabled hidden>{tt(ticket.type as "incident")}</option>}
              {kinds.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              {ticket.typeId && !kinds.some((o) => o.id === ticket.typeId) && <option value={ticket.typeId}>{ticket.typeName}</option>}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <Field label={t("category")} busy={busy === "category"}>
          <div className="relative">
            <Tag aria-hidden className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-ax-muted" />
            <select aria-label={t("category")} title={ticket.category?.name} className={selectCls} value={ticket.categoryId ?? ""} disabled={readOnly || !!busy}
              onChange={(e) => run("category", { categoryId: e.target.value || null })}>
              <option value="">{t("noCategory")}</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <div className="!mt-3 space-y-2.5 border-t border-ax-border pt-3">
          <Field label={t("due")}>
            <span className="flex items-center gap-2 text-sm">
              <CalendarClock aria-hidden className="size-4 text-ax-muted" />
              {ticket.resolutionDueAt ? format.dateTime(new Date(ticket.resolutionDueAt), { dateStyle: "short", timeStyle: "short" }) : <span className="text-ax-muted">{t("noSla")}</span>}
            </span>
          </Field>
          <Field label={t("sla")}>
            <span className="flex items-center gap-2"><Hourglass aria-hidden className="size-4 text-ax-muted" /><SlaDue t={ticket} /></span>
          </Field>
          <Field label={t("firstResponse")}>
            <span className="flex items-center gap-2 text-xs">
              <Clock3 aria-hidden className="size-4 text-ax-muted" />
              {ticket.firstRespondedAt
                ? <span className={ticket.firstResponseBreached ? "text-ax-danger" : "text-ax-success"}>{t("answered", { at: format.dateTime(new Date(ticket.firstRespondedAt), { dateStyle: "short", timeStyle: "short" }) })}</span>
                : ticket.firstResponseDueAt ? <span className={ticket.firstResponseBreached ? "text-ax-danger" : "text-ax-muted"}>{t("pendingUntil", { at: format.dateTime(new Date(ticket.firstResponseDueAt), { dateStyle: "short", timeStyle: "short" }) })}</span>
                : <span className="text-ax-muted">—</span>}
            </span>
          </Field>
          {ticket.slaPausedAt && <p className="text-xs text-ax-warning">{t("paused")}</p>}
        </div>
      </dl>
    </Card>
  );
}

/** Empresa, pessoa solicitante e contrato do chamado. */
export function RelationPanel({ ticket, contacts, contracts, usage, readOnly, onPatch }: {
  ticket: TicketDetail; contacts: Contact[]; contracts: Contract[]; usage: Usage | null; readOnly?: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.relation");
  const format = useFormatter();
  const [changing, setChanging] = useState(false);
  const c = ticket.contact;
  // O contrato atual aparece mesmo encerrado; os demais, só os ativos.
  const options = contracts.filter((k) => k.status === "active" || k.id === ticket.contractId);
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Building2} title={t("title")} />
      <div className="mt-3 space-y-1">
        {ticket.client ? (
          <Link href={`/clients/${ticket.client.id}`} className="group flex items-center gap-2.5 rounded-ax-sm px-1.5 py-1.5 text-sm hover:bg-ax-surface-2">
            <Building2 aria-hidden className="size-4 text-ax-muted" />
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{ticket.client.name}</span>
              {ticket.client.taxId && <span className="block text-xs tabular-nums text-ax-muted">{t("taxId", { id: formatTaxId(ticket.client.taxId) })}</span>}</span>
            <ChevronRight aria-hidden className="size-4 text-ax-subtle group-hover:text-ax-text" />
          </Link>
        ) : <p className="px-1.5 py-1.5 text-sm text-ax-muted">{t("noClient")}</p>}
        {c ? (
          <Link href={`/contacts/${c.id}`} className="group flex items-center gap-2.5 rounded-ax-sm px-1.5 py-1.5 text-sm hover:bg-ax-surface-2">
            <User aria-hidden className="size-4 text-ax-muted" /><span className="flex-1 truncate">{c.name}</span>
            {c.isVip && <Tooltip content={t("vip")}><Star aria-label={t("vip")} className="size-3.5 fill-ax-warning text-ax-warning" /></Tooltip>}
            <ChevronRight aria-hidden className="size-4 text-ax-subtle group-hover:text-ax-text" />
          </Link>
        ) : <p className="px-1.5 py-1.5 text-sm text-ax-muted">{t("noContact")}</p>}
        {c && (c.email || c.phone || c.jobTitle) && (
          <div className="space-y-1 px-1.5 pb-1 text-xs text-ax-muted">
            {c.jobTitle && <p className="pl-[26px]">{c.jobTitle}</p>}
            {c.email && <a href={`mailto:${c.email}`} className="flex items-center gap-2.5 hover:text-ax-text"><Mail aria-hidden className="size-3.5" /><span className="truncate">{c.email}</span></a>}
            {c.phone && <a href={`tel:${c.phone}`} className="flex items-center gap-2.5 hover:text-ax-text"><Phone aria-hidden className="size-3.5" />{c.phone}</a>}
          </div>
        )}
        {ticket.client && !readOnly && (changing ? (
          <select autoFocus aria-label={t("changeContact")} className="mt-1 w-full rounded-ax-sm border border-ax-border bg-ax-bg px-2 py-1.5 text-sm"
            value={ticket.contactId ?? ""} onBlur={() => setChanging(false)}
            onChange={async (e) => { if (e.target.value) { await onPatch({ contactId: e.target.value }, "contact"); setChanging(false); } }}>
            {!ticket.contactId && <option value="">{t("noContact")}</option>}
            {contacts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : contacts.length > 1 && (
          <button type="button" onClick={() => setChanging(true)} className="px-1.5 text-xs font-medium text-ax-accent hover:underline">{t("changeContact")}</button>
        ))}
      </div>
      {ticket.client && !readOnly && options.length > 0 && (
        <label className="mt-3 grid gap-1 border-t border-ax-border px-1.5 pt-3 text-xs text-ax-muted">{t("contractLabel")}
          <select value={ticket.contractId ?? ""} onChange={(e) => onPatch({ contractId: e.target.value || null }, "contract")}
            className="w-full rounded-ax-sm border border-ax-border bg-ax-bg px-2 py-1.5 text-sm text-ax-text">
            <option value="">{t("noContract")}</option>
            {options.map((k) => <option key={k.id} value={k.id}>{k.code} · {k.name}</option>)}
          </select>
        </label>
      )}
      {ticket.contract && (
        <div className="mt-3 space-y-1.5 border-t border-ax-border pt-3">
          <p className="flex items-center gap-2 text-xs text-ax-muted"><FileText aria-hidden className="size-3.5" />
            <span className="truncate">{t("contract", { code: ticket.contract.code, name: ticket.contract.name })}</span></p>
          {usage && (
            <>
              <div className="flex justify-between text-xs"><span className="text-ax-muted">{t("usage")}</span>
                <span className="tabular-nums">{format.number(usage.billableHours, { maximumFractionDigits: 1 })}{usage.hoursIncluded !== null && ` / ${usage.hoursIncluded}`} h</span></div>
              {usage.usageRatio !== null && (
                <div className="h-1.5 overflow-hidden rounded-full bg-ax-surface-3" role="progressbar" aria-label={t("usage")}
                  aria-valuenow={Math.round(usage.usageRatio * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className={`h-full rounded-full ${usage.alert === "exceeded" ? "bg-ax-danger" : usage.alert === "warning" ? "bg-ax-warning" : "bg-ax-success"}`}
                    style={{ width: `${Math.min(100, usage.usageRatio * 100)}%` }} />
                </div>
              )}
              {usage.alert && usage.alert !== "ok" && <p className="text-xs text-ax-warning">{t(`alert.${usage.alert}`)}</p>}
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** CNPJ 14 dígitos -> 00.000.000/0000-00; CPF 11 -> 000.000.000-00; outro formato fica como veio. */
export function formatTaxId(raw: string) {
  const d = raw.replace(/\D/g, "");
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return raw;
}

/** Detalhes do chamado: número, tipo, canal, categoria, abertura, etiquetas. */
export function DetailsPanel({ ticket }: { ticket: TicketDetail }) {
  const t = useTranslations("desk.workspace.details");
  const tt = useTranslations("desk.ticket.types");
  const format = useFormatter();
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Info} title={t("title")} />
      <dl className="mt-3 space-y-2 text-sm">
        <Field label={t("number")}><span className="font-medium tabular-nums">#{ticket.number}</span></Field>
        <Field label={t("type")}><span>{ticket.typeName ?? tt(ticket.type as "incident")}</span></Field>
        <Field label={t("channel")}><span>{t.has(`channels.${ticket.channel}` as "channels.portal") ? t(`channels.${ticket.channel}` as "channels.portal") : ticket.channel}</span></Field>
        <Field label={t("category")}>{ticket.category ? <span className="break-words">{ticket.category.name}</span> : <span className="text-ax-muted">{t("none")}</span>}</Field>
        {ticket.catalogItem && <Field label={t("catalog")}><span className="truncate">{ticket.catalogItem.name}</span></Field>}
        <Field label={t("opened")}><span className="tabular-nums">{format.dateTime(new Date(ticket.createdAt), { dateStyle: "short", timeStyle: "short" })}</span></Field>
        {ticket.resolvedAt && <Field label={t("resolved")}><span className="tabular-nums">{format.dateTime(new Date(ticket.resolvedAt), { dateStyle: "short", timeStyle: "short" })}</span></Field>}
        {ticket.tags.length > 0 && (
          <Field label={t("tags")}>
            <span className="flex flex-wrap gap-1">{ticket.tags.map((g) => <span key={g} className="rounded-full bg-ax-surface-3 px-2 py-0.5 text-[11px] text-ax-muted">{g}</span>)}</span>
          </Field>
        )}
      </dl>
    </Card>
  );
}

/** Responsável e equipe, com troca direta (mesma API de alteração do chamado). */
export function AssigneePanel({ ticket, people, teams, meId, readOnly, onPatch }: {
  ticket: TicketDetail; people: Person[]; teams: Team[]; meId: string; readOnly?: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.manage");
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, change: Record<string, unknown>) => { setBusy(key); await onPatch(change, key); setBusy(null); };
  const assignee = people.find((p) => p.identityId === ticket.assigneeId);
  return (
    <Card className="p-5" aria-label={t("ownerTitle")}>
      <PanelHeader icon={Users} title={t("ownerTitle")} />
      <dl className="mt-3 space-y-1">
        <Field label={t("assignee")} busy={busy === "assignee"}>
          <div className="relative">
            <span className="pointer-events-none absolute left-1 top-1/2 -translate-y-1/2">
              {assignee ? <Avatar name={assignee.name} size={18} /> : <User aria-hidden className="size-4 text-ax-muted" />}
            </span>
            <select aria-label={t("assignee")} className={selectCls} value={ticket.assigneeId ?? ""} disabled={readOnly || !!busy}
              onChange={(e) => run("assignee", { assigneeId: e.target.value || null })}>
              <option value="">{t("unassigned")}</option>
              {people.map((p) => <option key={p.identityId} value={p.identityId}>{p.identityId === meId ? t("me", { name: p.name }) : p.name}</option>)}
              {ticket.assigneeId && !assignee && <option value={ticket.assigneeId}>{t("formerMember")}</option>}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        {!readOnly && ticket.assigneeId !== meId && (
          <div className="pl-[112px]">
            <button type="button" disabled={!!busy} onClick={() => run("assignee", { assigneeId: meId })}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ax-accent hover:underline disabled:opacity-50">
              <UserCheck aria-hidden className="size-3.5" />{t("assignMe")}
            </button>
          </div>
        )}
        <Field label={t("team")} busy={busy === "team"}>
          <div className="relative">
            <Users aria-hidden className="pointer-events-none absolute left-1.5 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
            <select aria-label={t("team")} className={selectCls} value={ticket.teamId ?? ""} disabled={readOnly || !!busy}
              onChange={(e) => run("team", { teamId: e.target.value || null })}>
              <option value="">{t("noTeam")}</option>
              {teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              {ticket.team && !teams.some((x) => x.id === ticket.team!.id) && <option value={ticket.team.id}>{ticket.team.name}</option>}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
      </dl>
    </Card>
  );
}

/** Atalhos para o contexto do chamado. */
export function QuickLinks({ ticket, canManage }: { ticket: TicketDetail; canManage: boolean }) {
  const t = useTranslations("desk.workspace.links");
  const links = [
    ticket.client && { href: `/clients/${ticket.client.id}`, icon: Building2, label: t("company") },
    ticket.contact && { href: `/contacts/${ticket.contact.id}`, icon: User, label: t("person") },
    ticket.contract && canManage && { href: `/business/contracts/${ticket.contract.id}`, icon: FileText, label: t("contract") },
  ].filter(Boolean) as { href: string; icon: typeof User; label: string }[];
  if (!links.length) return null;
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Link2} title={t("title")} />
      <div className="mt-3 grid grid-cols-2 gap-2">
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="flex items-center gap-2 rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-2 text-xs font-medium transition-colors hover:border-ax-border-strong hover:text-ax-accent">
            <l.icon aria-hidden className="size-3.5 flex-none text-ax-muted" /><span className="truncate">{l.label}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

/** Últimos chamados da mesma empresa (dados reais da listagem). */
export function RelatedTickets({ ticket }: { ticket: TicketDetail }) {
  const t = useTranslations("desk.workspace.related");
  const format = useFormatter();
  const [rows, setRows] = useState<TicketRow[] | null>(null);
  useEffect(() => {
    if (!ticket.clientOrgId) return;
    let alive = true;
    api.get<{ items: TicketRow[] }>(`tickets?clientId=${ticket.clientOrgId}&limit=7`).then((r) => alive && setRows(r.items.filter((x) => x.id !== ticket.id).slice(0, 6)), () => alive && setRows([]));
    return () => { alive = false; };
  }, [ticket.clientOrgId, ticket.id]);
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={History} title={t("title")} />
      {!ticket.clientOrgId ? <p className="mt-3 text-sm text-ax-muted">{t("empty")}</p> : rows === null ? <div className="mt-3 space-y-2">{[0, 1, 2].map((i) => <div key={i} className="ax-skeleton h-9 rounded-ax-sm" />)}</div>
        : rows.length === 0 ? <p className="mt-3 text-sm text-ax-muted">{t("empty")}</p> : (
        <ul className="mt-2 divide-y divide-ax-border">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/tickets/${r.id}`} className="group flex items-center gap-2.5 py-2 text-sm">
                <span className={`size-2 flex-none rounded-full ${statusTone(r.status).dot}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate group-hover:text-ax-accent"><span className="tabular-nums text-ax-muted">#{r.number}</span> {r.subject}</span>
                  <span className="text-xs text-ax-subtle">{format.dateTime(new Date(r.createdAt), { dateStyle: "short" })}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 flex-none text-ax-subtle group-hover:text-ax-text" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
