"use client";

import { ArrowLeft, ArrowRight, Copy, Pencil, Plus, Share2, SquarePen, Star, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { api, type Client, type Team } from "@/lib/desk/api";
import { PERIODS, type Dashboard, type Filters, type MetricInfo, type PeriodKey, type Widget } from "@/lib/insights";
import { ShareDialog, WidgetForm, type Sharing } from "./Editor";
import { WidgetBody } from "./Widget";

const SPAN = ["", "", "sm:col-span-2", "sm:col-span-2 lg:col-span-3", "sm:col-span-2 lg:col-span-4"];
const PRIORITIES = ["critical", "high", "medium", "low"];
interface List { items: Dashboard[]; defaultId: string }
interface Draft { name: string; widgets: Widget[] }

/** Painéis do time: escolher, filtrar, montar, compartilhar. */
export function Dashboards() {
  const t = useTranslations("insights");
  const tp = useTranslations("desk.priority");
  const me = useMe();
  const [list, setList] = useState<List | null>(null);
  const [metrics, setMetrics] = useState<MetricInfo[]>([]);
  const [own, setOwn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<Widget | "new" | null>(null);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<{ teams: Team[]; clients: Client[]; types: { id: string; name: string }[] }>({ teams: [], clients: [], types: [] });

  const open = useCallback((d: Dashboard) => {
    setSelected(d.id); setFilters(d.filters); setDraft(null); setError(false);
    history.replaceState(null, "", `?d=${encodeURIComponent(d.id)}`);
  }, []);

  const load = useCallback((id?: string | null) => api.get<List>("dashboards").then((l) => {
    setList(l);
    open(l.items.find((d) => d.id === id) ?? l.items.find((d) => d.id === l.defaultId) ?? l.items[0]!);
  }), [open]);

  useEffect(() => {
    load(new URLSearchParams(location.search).get("d")).catch(() => setFailed(true));
    api.get<{ metrics: MetricInfo[]; scope: "own" | "all" }>("dashboards/catalog").then((c) => { setMetrics(c.metrics); setOwn(c.scope === "own"); }, () => setFailed(true));
    api.get<Team[]>("teams").then((teams) => setOptions((o) => ({ ...o, teams })), () => {});
    api.get<Client[]>("clients").then((clients) => setOptions((o) => ({ ...o, clients })), () => {});
    api.get<{ id: string; name: string }[]>("ticket-types").then((types) => setOptions((o) => ({ ...o, types })), () => {});
  }, [load]);

  if (failed) return <Page title={t("title")}><Empty>{t("loadError")}</Empty></Page>;
  const current = list?.items.find((d) => d.id === selected);
  if (!list || !current || !filters || !metrics.length) return <Page title={t("title")}><div className="ax-skeleton h-72 rounded-ax-xl" /></Page>;

  const nameOf = (d: Dashboard) => (d.template ? t(`templates.${d.template}` as never) : d.name);
  const widgets = draft ? draft.widgets : current.widgets;
  const run = async (fn: () => Promise<void>) => {
    setError(false); setBusy(true);
    try { await fn(); } catch { setError(true); } finally { setBusy(false); }
  };
  const body = (d: Dashboard, patch: Partial<Dashboard>) => {
    const x = { ...d, ...patch };
    return { name: x.name, description: x.description, visibility: x.visibility, teamIds: x.teamIds, roles: x.roles, widgets: x.widgets, filters: x.filters };
  };
  const blank = () => run(async () => {
    const d = await api.post<Dashboard>("dashboards", { name: t("newName"), widgets: [], filters: { period: "30d" } });
    await load(d.id); setDraft({ name: d.name, widgets: [] });
  });
  const duplicate = () => run(async () => {
    const d = await api.post<Dashboard>(`dashboards/${current.id}/duplicate`, { name: t("copyOf", { name: nameOf(current) }).slice(0, 80) });
    await load(d.id);
  });
  const remove = () => confirm(t("confirmDelete", { name: nameOf(current) })) && run(async () => { await api.del(`dashboards/${current.id}`); await load(); });
  // Salvar grava também os filtros atuais como padrão do painel.
  const save = () => run(async () => { await api.put(`dashboards/${current.id}`, body(current, { name: draft!.name.trim() || current.name, widgets: draft!.widgets, filters })); await load(current.id); });
  const share = (s: Sharing) => run(async () => {
    const { defaultFor, ...rest } = s;
    if (current.canEdit) await api.put(`dashboards/${current.id}`, body(current, rest));
    if (["admin", "manager"].includes(me.role ?? "") && defaultFor.join() !== current.defaultFor.join()) await api.put(`dashboards/${current.id}/default`, { roles: defaultFor });
    setSharing(false); await load(current.id);
  });
  const move = (i: number, by: number) => setDraft((d) => {
    if (!d) return d;
    const w = [...d.widgets], j = i + by;
    if (j < 0 || j >= w.length) return d;
    [w[i], w[j]] = [w[j]!, w[i]!];
    return { ...d, widgets: w };
  });
  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });
  const select = `${input} w-auto max-w-52 text-ax-text`;
  const action = `${ghostBtn} inline-flex items-center gap-1.5`;
  const icon = "grid size-7 place-items-center rounded-ax-sm text-ax-muted hover:bg-ax-surface-3 hover:text-ax-text disabled:opacity-30";

  return (
    <Page title={t("title")} actions={draft ? (
      <>
        <button type="button" className={action} onClick={() => setEditing("new")} disabled={draft.widgets.length >= 24}><Plus aria-hidden className="size-4" />{t("addWidget")}</button>
        <button type="button" className={ghostBtn} onClick={() => setDraft(null)}>{t("cancel")}</button>
        <button type="button" className={btn} onClick={save} disabled={busy}>{t("save")}</button>
      </>
    ) : (
      <>
        {current.canEdit && <button type="button" className={action} onClick={() => setDraft({ name: current.name, widgets: current.widgets })}><Pencil aria-hidden className="size-4" />{t("edit")}</button>}
        {!current.template && (current.canEdit || ["admin", "manager"].includes(me.role ?? "")) && !me.support && <button type="button" className={action} onClick={() => setSharing(true)}><Share2 aria-hidden className="size-4" />{t("share")}</button>}
        {!me.support && <button type="button" className={action} onClick={duplicate} disabled={busy}><Copy aria-hidden className="size-4" />{t("duplicate")}</button>}
        {current.canEdit && <button type="button" className={action} onClick={remove} disabled={busy} aria-label={t("delete")} title={t("delete")}><Trash2 aria-hidden className="size-4" /></button>}
        {!me.support && <button type="button" className={`${btn} inline-flex items-center gap-1.5`} onClick={blank} disabled={busy}><Plus aria-hidden className="size-4" />{t("new")}</button>}
      </>
    )}>
      {draft ? (
        <label className="mb-4 grid max-w-md gap-1 text-xs text-ax-muted">{t("name")}<input className={`${input} text-ax-text`} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
      ) : (
        <nav aria-label={t("title")} className="-mt-2 mb-4 flex gap-2 overflow-x-auto pb-1">
          {list.items.map((d) => (
            <button key={d.id} type="button" aria-current={d.id === current.id ? "page" : undefined} onClick={() => open(d)}
              className={`inline-flex flex-none items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors ${d.id === current.id ? "border-ax-accent bg-ax-accent/10 font-medium" : "border-ax-border text-ax-muted hover:text-ax-text"}`}>
              {d.id === list.defaultId && <Star aria-label={t("isDefault")} className="size-3.5 text-ax-accent" />}{nameOf(d)}
            </button>
          ))}
        </nav>
      )}

      <div role="group" aria-label={t("filters")} className="mb-4 flex flex-wrap items-center gap-2">
        <select aria-label={t("period")} className={select} value={filters.period} onChange={(e) => set({ period: e.target.value as PeriodKey })}>
          {PERIODS.map((p) => <option key={p} value={p}>{t(`periods.${p}` as never)}</option>)}</select>
        {filters.period === "custom" && (["from", "to"] as const).map((k) => (
          <input key={k} type="date" aria-label={t(k)} className={`${select} scheme-dark`} value={filters[k] ?? ""} onChange={(e) => set({ [k]: e.target.value })} />
        ))}
        {([["teamId", "allTeams", options.teams], ["clientId", "allClients", options.clients], ["typeId", "allTypes", options.types]] as const).map(([k, all, items]) => items.length > 0 && (
          <select key={k} aria-label={t(all)} className={select} value={filters[k] ?? ""} onChange={(e) => set({ [k]: e.target.value || undefined })}>
            <option value="">{t(all)}</option>{items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        ))}
        <select aria-label={t("allPriorities")} className={select} value={filters.priority ?? ""} onChange={(e) => set({ priority: e.target.value || undefined })}>
          <option value="">{t("allPriorities")}</option>{PRIORITIES.map((p) => <option key={p} value={p}>{tp(p as never)}</option>)}</select>
      </div>
      {own && <p className="mb-4 text-xs text-ax-subtle">{t("ownScope")}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{t("saveError")}</p>}

      {widgets.length === 0 ? <Empty>{t(current.canEdit ? "emptyEditable" : "empty")}</Empty> : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {widgets.map((w, i) => {
            const metric = metrics.find((m) => m.key === w.metric);
            const title = w.title || (metric ? (w.type === "number" || !w.groupBy ? t(`metrics.${w.metric}` as never) : t("by", { metric: t(`metrics.${w.metric}` as never), dim: t(`dims.${w.groupBy}` as never).toLowerCase() })) : t("restricted"));
            return (
              <section key={w.id} aria-label={title} className={`${card} flex min-w-0 flex-col gap-3 p-4 ${SPAN[w.width]}`}>
                <header className="flex items-start gap-2">
                  <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-ax-muted" title={metric ? t(`help.${w.metric}` as never) : undefined}>{title}</h2>
                  {draft && (
                    <span className="-m-1 flex flex-none">
                      <button type="button" className={icon} aria-label={t("moveBack")} disabled={i === 0} onClick={() => move(i, -1)}><ArrowLeft aria-hidden className="size-4" /></button>
                      <button type="button" className={icon} aria-label={t("moveForward")} disabled={i === widgets.length - 1} onClick={() => move(i, 1)}><ArrowRight aria-hidden className="size-4" /></button>
                      {metric && <button type="button" className={icon} aria-label={t("editWidget")} onClick={() => setEditing(w)}><SquarePen aria-hidden className="size-4" /></button>}
                      <button type="button" className={icon} aria-label={t("removeWidget")} onClick={() => setDraft({ ...draft, widgets: draft.widgets.filter((x) => x.id !== w.id) })}><X aria-hidden className="size-4" /></button>
                    </span>
                  )}
                </header>
                {metric ? <WidgetBody widget={w} metric={metric} filters={filters} title={title} /> : <p className="text-xs text-ax-subtle">{t("restrictedBody")}</p>}
              </section>
            );
          })}
        </div>
      )}

      {editing && draft && (
        <WidgetForm initial={editing === "new" ? null : editing} metrics={metrics} onClose={() => setEditing(null)}
          onSave={(w) => { setDraft({ ...draft, widgets: editing === "new" ? [...draft.widgets, w] : draft.widgets.map((x) => (x.id === w.id ? w : x)) }); setEditing(null); }} />
      )}
      {sharing && <ShareDialog dashboard={current} teams={options.teams} role={me.role ?? ""} onSave={share} onClose={() => setSharing(false)} />}
    </Page>
  );
}
