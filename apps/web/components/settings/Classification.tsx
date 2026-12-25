"use client";

import { ChevronRight, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent, type ReactNode } from "react";
import { btn, card, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Pending, useResource } from "@/components/flow/common";
import { api, ApiError, BASE_TYPES, PRIORITIES, type Category, type Team, type TicketType } from "@/lib/desk/api";
import { LEVELS, linesOf } from "@/lib/desk/classification";

const field = "grid min-w-0 content-start gap-1 text-sm";
const link = "text-xs text-ax-accent hover:underline";
const badge = "rounded bg-ax-danger/15 px-2 py-0.5 text-xs font-medium text-ax-danger";

function Section({ title, lead, action, children }: { title: string; lead: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={`${card} mb-6 p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl"><h2 className="text-base font-semibold">{title}</h2><p className="mt-1 text-sm text-ax-muted">{lead}</p></div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

const errorKey = (x: unknown) => (x instanceof ApiError && x.code === "duplicate" ? "duplicate" as const : "error" as const);

/** Classificação dos chamados (ADR-033): tipos e a árvore Categoria › Serviço › Item › … usados na abertura. */
export function Classification({ canEdit }: { canEdit: boolean }) {
  return <><Types canEdit={canEdit} /><Tree canEdit={canEdit} /></>;
}

// ---------------- Tipos ----------------
type TypeDraft = Omit<TicketType, "id" | "description"> & { id?: string; description: string };

function Types({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("settings.classification");
  const tt = useTranslations("desk.ticket.types");
  const { data, error, reload } = useResource<TicketType[]>("ticket-types");
  const [edit, setEdit] = useState<TypeDraft | null>(null);
  const [failed, setFailed] = useState<"duplicate" | "error" | null>(null);
  const [busy, setBusy] = useState(false);
  const open = (d: TypeDraft) => { setFailed(null); setEdit(d); };

  async function save(e: FormEvent) {
    e.preventDefault(); if (!edit) return;
    setBusy(true); setFailed(null);
    const { id, ...d } = edit;
    const body = { name: d.name.trim(), description: d.description.trim() || null, baseType: d.baseType, portal: d.portal, active: d.active };
    try {
      if (id) await api.put(`ticket-types/${id}`, body); else await api.post("ticket-types", body);
      setEdit(null); await reload();
    } catch (x) { setFailed(errorKey(x)); }
    setBusy(false);
  }

  return (
    <Section title={t("types.title")} lead={t("types.lead")} action={canEdit && !edit && (
      <button className={btn} type="button" onClick={() => open({ name: "", description: "", baseType: "incident", portal: true, active: true })}>{t("types.new")}</button>)}>
      {edit && (
        <form onSubmit={save} className="mb-5 grid gap-4 rounded-ax border border-ax-border p-4 sm:grid-cols-2" aria-label={edit.id ? t("edit", { name: edit.name }) : t("types.new")}>
          <label className={field}>{t("name")}<input className={input} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={80} autoFocus /></label>
          <label className={field}>{t("types.base")}
            <select className={input} value={edit.baseType} onChange={(e) => setEdit({ ...edit, baseType: e.target.value as TicketType["baseType"] })}>
              {BASE_TYPES.map((b) => <option key={b} value={b}>{tt(b)}</option>)}
            </select>
            <span className="text-xs text-ax-muted">{t("types.baseHint")}</span>
          </label>
          <label className={`${field} sm:col-span-2`}>{t("types.description")}<input className={input} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={300} placeholder={t("types.descriptionHint")} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-ax-accent" checked={edit.portal} onChange={(e) => setEdit({ ...edit, portal: e.target.checked })} />{t("types.portal")}</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-ax-accent" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />{t("active")}</label>
          {failed && <p role="alert" className="text-sm text-ax-danger sm:col-span-2">{t(failed)}</p>}
          <div className="flex gap-2 sm:col-span-2"><button className={btn} type="submit" disabled={busy}>{t("save")}</button><button className={ghostBtn} type="button" onClick={() => setEdit(null)}>{t("cancel")}</button></div>
        </form>
      )}
      {!data ? <Pending error={error} /> : data.length === 0 ? <Empty>{t("types.empty")}</Empty> : (
        <ul className="divide-y divide-ax-border">
          {data.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
              <span className={`font-medium ${x.active ? "" : "text-ax-muted"}`}>{x.name}</span>
              {!x.active && <span className={badge}>{t("inactive")}</span>}
              <span className="text-xs text-ax-muted">{[t("types.treatedAs", { type: tt(x.baseType) }), !x.portal && t("types.teamOnly")].filter(Boolean).join(" · ")}</span>
              {canEdit && <button className={`${link} ml-auto`} type="button" aria-label={t("edit", { name: x.name })} onClick={() => open({ ...x, description: x.description ?? "" })}>{t("editShort")}</button>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------- Categoria › Serviço › Item › … ----------------
/** Novo aceita vários nomes, um por linha; editar trata um nó por vez. */
interface NodeDraft { id?: string; parentId: string | null; level: number; name: string; defaultTeamId: string; defaultPriority: string; active: boolean }

function Tree({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("settings.classification");
  const tp = useTranslations("desk.priority");
  const { data: cats, error, reload } = useResource<Category[]>("categories");
  const teams = useResource<Team[]>("teams").data ?? [];
  const [opened, setOpened] = useState<string[]>([]);
  const [edit, setEdit] = useState<NodeDraft | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const start = (d: NodeDraft) => { setFailed(null); setEdit(d); };
  const add = (parentId: string | null, level: number) => {
    if (parentId) setOpened((o) => (o.includes(parentId) ? o : [...o, parentId]));
    start({ parentId, level, name: "", defaultTeamId: "", defaultPriority: "", active: true });
  };

  async function save(e: FormEvent) {
    e.preventDefault(); if (!edit) return;
    setBusy(true); setFailed(null);
    const body = { parentId: edit.parentId, defaultTeamId: edit.defaultTeamId || null, defaultPriority: edit.defaultPriority || null, active: edit.active };
    if (edit.id) {
      const cur = cats?.find((c) => c.id === edit.id);
      try { await api.put(`categories/${edit.id}`, { ...body, name: edit.name.trim(), description: cur?.description ?? null }); setEdit(null); }
      catch (x) { setFailed(t(errorKey(x))); }
    } else {
      // Um pedido por nome, na ordem digitada. O que falhar fica no campo para a pessoa corrigir.
      const left: string[] = [];
      let why: "duplicate" | "error" = "duplicate";
      for (const name of linesOf(edit.name)) {
        try { await api.post("categories", { ...body, name }); } catch (x) { left.push(name); if (errorKey(x) === "error") why = "error"; }
      }
      if (left.length) { setEdit({ ...edit, name: left.join("\n") }); setFailed(t(why === "duplicate" ? "duplicates" : "notSaved", { names: left.join(", ") })); } else setEdit(null);
    }
    await reload(); setBusy(false);
  }

  const form = edit && (
    <form onSubmit={save} className="my-2 grid gap-4 rounded-ax border border-ax-border bg-ax-surface p-4 sm:grid-cols-2" aria-label={edit.id ? t("edit", { name: edit.name }) : t(`levels.${LEVELS[edit.level]!}.new`)}>
      {edit.id
        ? <label className={`${field} sm:col-span-2`}>{t("name")}<input className={input} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={120} autoFocus /></label>
        : <label className={`${field} sm:col-span-2`}>{t(`levels.${LEVELS[edit.level]!}.names`)}
          <textarea className={`${input} min-h-24`} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required autoFocus placeholder={t(`levels.${LEVELS[edit.level]!}.example`)} />
          <span className="text-xs text-ax-muted">{t("onePerLine")}</span></label>}
      <label className={field}>{t("team")}
        <select className={input} value={edit.defaultTeamId} onChange={(e) => setEdit({ ...edit, defaultTeamId: e.target.value })}>
          <option value="">{t(edit.level ? "inherit" : "none")}</option>
          {teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <span className="text-xs text-ax-muted">{t("teamHint")}</span>
      </label>
      <label className={field}>{t("priority")}
        <select className={input} value={edit.defaultPriority} onChange={(e) => setEdit({ ...edit, defaultPriority: e.target.value })}>
          <option value="">{t(edit.level ? "inherit" : "none")}</option>
          {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
        </select>
        <span className="text-xs text-ax-muted">{t("priorityHint")}</span>
      </label>
      {edit.id && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="accent-ax-accent" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />{t("activeNode")}</label>}
      {failed && <p role="alert" className="text-sm text-ax-danger sm:col-span-2">{failed}</p>}
      <div className="flex gap-2 sm:col-span-2"><button className={btn} type="submit" disabled={busy}>{t("save")}</button><button className={ghostBtn} type="button" onClick={() => setEdit(null)}>{t("cancel")}</button></div>
    </form>
  );

  const branch = (parentId: string | null, level: number): ReactNode => (
    <ul className={level ? "ml-4 border-l border-ax-border pl-3" : "divide-y divide-ax-border"}>
      {cats?.filter((c) => c.parentId === parentId).map((c) => {
        const count = cats.filter((x) => x.parentId === c.id).length;
        const open = opened.includes(c.id);
        const next = LEVELS[level + 1] as Exclude<(typeof LEVELS)[number], "category"> | undefined;
        const team = teams.find((x) => x.id === c.defaultTeamId)?.name;
        return (
          <li key={c.id} className="py-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              {count > 0 ? (
                <button type="button" aria-expanded={open} className="flex items-center gap-2 text-left" onClick={() => setOpened(open ? opened.filter((x) => x !== c.id) : [...opened, c.id])}>
                  <ChevronRight aria-hidden className={`size-4 flex-none text-ax-muted transition-transform ${open ? "rotate-90" : ""}`} />
                  <span className={`${level ? "" : "font-semibold"} ${c.active ? "" : "text-ax-muted"}`}>{c.name}</span>
                  {next && <span className="text-xs text-ax-muted">{t(`levels.${next}.count`, { n: count })}</span>}
                </button>
              ) : <span className={`pl-6 ${level ? "" : "font-semibold"} ${c.active ? "" : "text-ax-muted"}`}>{c.name}</span>}
              {!c.active && <span className={badge}>{t("inactive")}</span>}
              {(team || c.defaultPriority) && <span className="text-xs text-ax-muted">{[team, c.defaultPriority && tp(c.defaultPriority)].filter(Boolean).join(" · ")}</span>}
              {canEdit && (
                <span className="ml-auto flex items-center gap-4">
                  {next && <button type="button" className={`${link} inline-flex items-center gap-1`} aria-label={t("addTo", { what: t(`levels.${next}.name`), name: c.name })} onClick={() => add(c.id, level + 1)}><Plus aria-hidden className="size-3.5" />{t(`levels.${next}.name`)}</button>}
                  <button type="button" className={link} aria-label={t("edit", { name: c.name })}
                    onClick={() => start({ id: c.id, parentId: c.parentId, level, name: c.name, defaultTeamId: c.defaultTeamId ?? "", defaultPriority: c.defaultPriority ?? "", active: c.active })}>{t("editShort")}</button>
                </span>
              )}
            </div>
            {edit?.id === c.id && form}
            {edit && !edit.id && edit.parentId === c.id && form}
            {open && count > 0 && branch(c.id, level + 1)}
          </li>
        );
      })}
    </ul>
  );

  return (
    <Section title={t("tree.title")} lead={t("tree.lead")} action={canEdit && <button className={btn} type="button" onClick={() => add(null, 0)}>{t("levels.category.new")}</button>}>
      {edit && !edit.id && !edit.parentId && form}
      {!cats ? <Pending error={error} /> : cats.length === 0 ? !edit && <Empty>{t("tree.empty")}</Empty> : branch(null, 0)}
    </Section>
  );
}
