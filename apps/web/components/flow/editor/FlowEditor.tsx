"use client";

import "bpmn-js/dist/assets/diagram-js.css";
import "bpmn-js/dist/assets/bpmn-js.css";
import "bpmn-js/dist/assets/bpmn-font/css/bpmn-embedded.css";
import "../flow-canvas.css";
import type Modeler from "bpmn-js/lib/Modeler";
import {
  ArrowLeft, BookMarked, Bell, Circle, CircleDot, Clock3, Download, Ellipsis, GitFork, Rows3, Maximize, MessageSquare, PenLine, Radio, Redo2, Rocket, Save, Sparkles, Split, TicketPlus, ThumbsUp, TriangleAlert, Undo2, Upload, Workflow,
  UserRound, UserRoundPlus, Webhook, type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Empty, Page } from "@/components/desk/ui";
import { iconBtn, Menu, primaryBtn, secondaryBtn, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";
import { canManageFlows, flowBase, type Flow, type FlowIssue } from "@/lib/flow";
import { ITEM_KEYS, PALETTE, PROCESS_PALETTE, type ItemKey } from "@/lib/flow-editor";
import { FlowStatusPill, IssueText, Pending, useActionError, useResource } from "../common";
import { addItem, addLane, createModeler, fit, makeShape, svc, type El, type Labels } from "./modeler";
import { Properties, useDirectory } from "./Properties";

const ICONS: Record<ItemKey, { icon: LucideIcon; tone: string }> = {
  start: { icon: Circle, tone: "text-ax-success" }, end: { icon: CircleDot, tone: "text-ax-danger" },
  task: { icon: UserRound, tone: "text-ax-info" }, approval: { icon: ThumbsUp, tone: "text-ax-info" },
  xor: { icon: Split, tone: "text-ax-warning" }, and: { icon: GitFork, tone: "text-ax-warning" }, timer: { icon: Clock3, tone: "text-ax-muted" }, event: { icon: Radio, tone: "text-ax-muted" },
  notify: { icon: Bell, tone: "text-ax-accent" }, create: { icon: TicketPlus, tone: "text-ax-accent" }, update: { icon: PenLine, tone: "text-ax-accent" }, assign: { icon: UserRoundPlus, tone: "text-ax-accent" }, comment: { icon: MessageSquare, tone: "text-ax-accent" },
  call: { icon: Workflow, tone: "text-ax-accent" }, record: { icon: BookMarked, tone: "text-ax-accent" }, ai: { icon: Sparkles, tone: "text-ax-accent" }, webhook: { icon: Webhook, tone: "text-ax-accent" },
};

export function FlowEditor({ id }: { id: string }) {
  const t = useTranslations("flow.editor");
  const me = useMe();
  const { data, error } = useResource<Flow>(`flows/${id}`);
  if (!canManageFlows(me.role) || me.support || data?.formId) return <Page title={t("title")}><Empty>{t("forbidden")}</Empty></Page>;
  if (!data) return <Page title={t("title")}><Pending error={error} /></Page>;
  return <Editor key={id} flow={data} />;
}

function Editor({ flow }: { flow: Flow }) {
  const t = useTranslations("flow.editor");
  const ti = useTranslations("flow.editor.items");
  const actionError = useActionError();
  const { toasts, push } = useToasts();
  const dir = useDirectory(flow);
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [modeler, setModeler] = useState<Modeler | null>(null);
  const [selected, setSelected] = useState<El | null>(null);
  const [change, setChange] = useState(0); // cada mudança no desenho relê propriedades e validação
  const [saved, setSaved] = useState({ rev: flow.rev, at: 0, status: flow.status, pending: flow.hasUnpublishedChanges || flow.status === "draft" });
  const [issues, setIssues] = useState<FlowIssue[]>(flow.issues);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const labels = useMemo<Labels>(() => ({ ...(Object.fromEntries(ITEM_KEYS.map((k) => [k, ti(`${k}.name`)])) as Record<ItemKey, string>), yes: t("approveOption"), no: t("rejectOption"), giveBack: t("returnOption"), fix: t("fixStep"), lane: t("lane.name"), above: t("lane.above"), below: t("lane.below"), append: t("append"), connect: t("connect"), remove: t("remove") }), [t, ti]);
  const dirty = change !== saved.at;

  useEffect(() => {
    let alive = true;
    let m: Modeler | null = null;
    (async () => {
      m = await createModeler(box.current!, labels, flow.kind === "process");
      if (!alive) return m.destroy();
      await m.importXML(flow.draftXml);
      if (!alive) return;
      const bus = svc(m, "eventBus");
      const current = () => { const s = svc(m!, "selection").get(); return s.length === 1 ? (s[0]!.labelTarget ?? s[0]!) : null; };
      bus.on("selection.changed", () => setSelected(current()));
      bus.on("commandStack.changed", () => { setChange((n) => n + 1); setSelected(current()); });
      fit(m);
      setModeler(m);
    })().catch(() => alive && setFailed(true));
    return () => { alive = false; setModeler(null); m?.destroy(); };
  }, [flow.draftXml, flow.kind, labels]);

  // Confere o desenho pouco depois da última mudança, com as mesmas regras da publicação.
  useEffect(() => {
    if (!modeler || !change) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const { xml } = await modeler.saveXML();
        const r = await api.post<{ issues: FlowIssue[] }>("flows/validate", { xml, kind: flow.kind });
        if (alive) setIssues(r.issues);
      } catch { /* sem conexão: a próxima mudança tenta de novo e o salvar avisa */ }
    }, 600);
    return () => { alive = false; clearTimeout(timer); };
  }, [modeler, change, flow.kind]);

  useEffect(() => {
    if (!modeler) return;
    const ids = [...new Set(issues.map((i) => i.nodeId).filter((x): x is string => !!x && !!svc(modeler, "elementRegistry").get(x)))];
    const canvas = svc(modeler, "canvas");
    for (const i of ids) canvas.addMarker(i, "ax-issue");
    return () => { for (const i of ids) if (svc(modeler, "elementRegistry").get(i)) canvas.removeMarker(i, "ax-issue"); };
  }, [modeler, issues]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = useCallback(async (publish: boolean) => {
    if (!modeler || busy) return;
    (document.activeElement as HTMLElement | null)?.blur(); // campo aberto grava antes
    setBusy(true);
    try {
      const count = await new Promise<number>((r) => setChange((n) => { r(n); return n; }));
      let { rev } = saved;
      if (count !== saved.at) {
        const { xml } = await modeler.saveXML({ format: true });
        const r = await api.patch<{ rev: number; issues: FlowIssue[] }>(`flows/${flow.id}`, { rev, xml });
        rev = r.rev; setIssues(r.issues);
        setSaved((s) => ({ ...s, rev, at: count, pending: true }));
      }
      if (publish) {
        const r = await api.post<{ rev: number; version: number }>(`flows/${flow.id}/publish`, { rev });
        setSaved({ rev: r.rev, at: count, status: "active", pending: false });
        push("success", t("published", { n: r.version }));
      } else push("success", t("saved"));
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { issues?: FlowIssue[] } | null) : null;
      if (body?.issues) { setIssues(body.issues); svc(modeler, "selection").select(null); }
      push("error", e instanceof ApiError && e.code === "version_conflict" ? t("conflict") : actionError(e));
    }
    setBusy(false);
  }, [modeler, busy, saved, flow.id, push, t, actionError]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(false); } };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [save]);

  async function exportXml() {
    const { xml } = await modeler!.saveXML({ format: true });
    const url = URL.createObjectURL(new Blob([xml!], { type: "application/bpmn+xml" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${flow.name.replace(/[^\p{L}\p{N}]+/gu, "-") || "fluxo"}.bpmn` });
    a.click(); URL.revokeObjectURL(url);
  }
  async function importXml(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !modeler) return;
    const before = (await modeler.saveXML()).xml!;
    try { await modeler.importXML(await f.text()); } catch { await modeler.importXML(before); push("error", t("importError")); return; }
    setSelected(null); setChange((n) => n + 1);
    fit(modeler);
  }
  function focusNode(nodeId: string) {
    const el = modeler && svc(modeler, "elementRegistry").get(nodeId);
    if (!el) return;
    svc(modeler, "selection").select(el); svc(modeler, "canvas").scrollToElement(el, 120);
  }

  /** Caminho sem nome aparece pelas pontas, senão a lista teria vários "Sem nome" iguais. */
  function nameOf(nodeId: string) {
    const bo = modeler && svc(modeler, "elementRegistry").get(nodeId)?.businessObject;
    if (!bo?.name && bo?.sourceRef) return `${bo.sourceRef.name || t("unnamed")} → ${bo.targetRef?.name || t("unnamed")}`;
    return bo?.name || t("unnamed");
  }

  const stack = modeler && svc(modeler, "commandStack");
  const canPublish = issues.length === 0 && (dirty || saved.pending);
  return (
    <main className="flex h-[calc(100dvh-3.5rem)] min-h-[560px] flex-col md:h-dvh">
      <header className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-ax-border bg-ax-surface/60 px-3 py-2.5 sm:px-5">
        <Link href={`${flowBase(flow.kind)}/${flow.id}`} aria-label={t("back")} title={t("back")} onNavigate={(e) => { if (dirty && !confirm(t("leaveConfirm"))) e.preventDefault(); }} className={iconBtn}><ArrowLeft aria-hidden className="size-4" /></Link>
        <h1 className="min-w-0 truncate font-semibold">{flow.name}</h1><FlowStatusPill s={saved.status} />
        <span role="status" className="text-xs text-ax-muted">{t(dirty ? "unsaved" : saved.pending ? "draftSaved" : "live")}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" className={iconBtn} disabled={!stack?.canUndo()} onClick={() => stack?.undo()} aria-label={t("undo")} title={t("undo")}><Undo2 aria-hidden className="size-4" /></button>
          <button type="button" className={iconBtn} disabled={!stack?.canRedo()} onClick={() => stack?.redo()} aria-label={t("redo")} title={t("redo")}><Redo2 aria-hidden className="size-4" /></button>
          <button type="button" className={iconBtn} disabled={!modeler} onClick={() => fit(modeler!)} aria-label={t("fit")} title={t("fit")}><Maximize aria-hidden className="size-4" /></button>
          <Menu label={t("more")} buttonClass={iconBtn} trigger={<Ellipsis aria-hidden className="size-4" />} items={[
            { key: "in", label: t("import"), icon: Upload, onSelect: () => file.current?.click() }, { key: "out", label: t("export"), icon: Download, onSelect: () => { void exportXml(); } }]} />
          <input ref={file} type="file" accept=".bpmn,.xml" className="hidden" onChange={importXml} aria-hidden tabIndex={-1} />
          <button type="button" className={secondaryBtn} disabled={busy || !dirty} onClick={() => save(false)}><Save aria-hidden className="size-4" />{t("save")}</button>
          <button type="button" className={primaryBtn} disabled={busy || !modeler || !canPublish} title={issues.length ? t("fixFirst") : undefined} onClick={() => save(true)}><Rocket aria-hidden className="size-4" />{t("publish")}</button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Palette groups={flow.kind === "process" ? PROCESS_PALETTE : PALETTE} disabled={!modeler} onDrag={(e, k) => svc(modeler!, "create").start(e, makeShape(modeler!, k, labels))} onAdd={(k) => addItem(modeler!, k, labels)} onLane={flow.kind === "process" ? () => addLane(modeler!, labels, flow.name) : undefined} />
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={box} className="ax-canvas absolute inset-0" aria-label={t("canvas")} />
          {failed && <div className="absolute inset-0 grid place-items-center p-6"><Empty>{t("drawError")}</Empty></div>}
        </div>
        <aside aria-label={t("properties")} className="max-h-[45%] flex-none overflow-y-auto border-t border-ax-border bg-ax-surface/60 p-4 lg:max-h-none lg:w-[340px] lg:border-l lg:border-t-0">
          {modeler && selected
            ? <Properties key={selected.id} modeler={modeler} kind={flow.kind} el={selected} dir={dir} labels={labels} issues={issues.filter((i) => i.nodeId === selected.id)} onFocus={focusNode} />
            : <Overview issues={issues} nameOf={nameOf} onFocus={focusNode} />}
        </aside>
      </div>
      <Toasts toasts={toasts} />
    </main>
  );
}

/** Itens para arrastar até o desenho. Clicar (ou Enter) também adiciona, para quem não usa o mouse. */
function Palette({ groups, disabled, onDrag, onAdd, onLane }: { groups: typeof PALETTE; disabled: boolean; onDrag: (e: Event, k: ItemKey) => void; onAdd: (k: ItemKey) => void; onLane?: () => void }) {
  const t = useTranslations("flow.editor");
  const box = useRef<HTMLElement>(null);
  const latest = useRef(onDrag);
  useEffect(() => { latest.current = onDrag; });
  // Ouvinte nativo: o bpmn-js assume o arraste e precisa do evento original.
  useEffect(() => {
    const el = box.current!;
    const start = (e: DragEvent) => {
      const k = (e.target as HTMLElement).closest<HTMLElement>("[data-item]")?.dataset.item as ItemKey | undefined;
      if (k) { e.preventDefault(); latest.current(e, k); }
    };
    el.addEventListener("dragstart", start);
    return () => el.removeEventListener("dragstart", start);
  }, []);
  return (
    <aside ref={box} aria-label={t("palette")} className="flex flex-none gap-4 overflow-x-auto border-b border-ax-border bg-ax-surface/60 p-3 [scrollbar-width:thin] lg:w-56 lg:flex-col lg:gap-4 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <p className="hidden text-xs text-ax-muted lg:block">{t("paletteHint")}</p>
      {onLane && (
        <section className="flex-none">
          <h2 className="mb-1.5 text-xs font-medium text-ax-muted">{t("lane.group")}</h2>
          <button type="button" disabled={disabled} title={t("lane.hint")} onClick={onLane} className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-2 text-left text-sm transition-colors hover:border-ax-accent/60 disabled:opacity-50">
            <Rows3 aria-hidden className="size-4 flex-none text-ax-info" />{t("lane.add")}</button>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.key} className="flex-none">
          <h2 className="mb-1.5 text-xs font-medium text-ax-muted">{t(`groups.${g.key}`)}</h2>
          <ul className="flex gap-1.5 lg:grid">
            {g.items.map((k) => {
              const { icon: Icon, tone } = ICONS[k];
              return (
                <li key={k}>
                  <button type="button" draggable={!disabled} data-item={k} disabled={disabled} title={t(`items.${k}.hint`)} onClick={() => onAdd(k)}
                    className="flex w-full cursor-grab items-center gap-2.5 whitespace-nowrap rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-2 text-left text-sm transition-colors hover:border-ax-accent/60 active:cursor-grabbing disabled:opacity-50">
                    <Icon aria-hidden className={`size-4 flex-none ${tone}`} />{t(`items.${k}.name`)}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </aside>
  );
}

/** Sem nada selecionado: o que falta para publicar. */
function Overview({ issues, nameOf, onFocus }: { issues: FlowIssue[]; nameOf: (id: string) => string; onFocus: (id: string) => void }) {
  const t = useTranslations("flow.editor");
  return (
    <div className="text-sm">
      <h2 className="font-semibold">{t(issues.length ? "missing" : "ready")}</h2>
      <p className="mt-1 text-ax-muted">{t(issues.length ? "missingLead" : "readyLead")}</p>
      {issues.length > 0 && (
        <ul className="mt-4 space-y-2">
          {issues.map((i, n) => (
            <li key={n}><button type="button" disabled={!i.nodeId} onClick={() => onFocus(i.nodeId!)} className="flex w-full gap-2.5 rounded-ax-sm border border-ax-warning/40 bg-ax-warning/10 px-3 py-2 text-left enabled:hover:border-ax-warning">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" /><span>{i.nodeId && <strong className="block font-medium">{nameOf(i.nodeId)}</strong>}<IssueText i={i} /></span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
