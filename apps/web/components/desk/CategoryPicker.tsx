"use client";

import { Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { highlight, pathTo, searchTree, wordsOf, type TreeNode } from "@/lib/desk/classification";

/** O que foi escolhido: o nó mais específico e, na abertura, se a pessoa disse que não sabe o resto. */
export interface Picked { categoryId: string | null; unknown: boolean }

const SEPARATOR = " › ";
const iconButton = "grid size-7 flex-none place-items-center rounded-ax-sm text-ax-muted hover:bg-ax-surface-3 hover:text-ax-text max-sm:size-10";
const option = "flex w-full items-center gap-2 rounded-ax-sm px-3 py-2 text-left text-sm max-sm:min-h-12 max-sm:text-base";

/**
 * Um campo só para a árvore de classificação (ADR-033): navega nível a nível ou busca na árvore inteira.
 * No celular o menu vira uma folha presa à base da tela.
 *
 * - `ticket` ausente: abertura de chamado, com a saída "Não sei informar" em todo nível.
 * - `ticket`: edição de um chamado existente; a saída é parar no nível atual ou ficar sem categoria.
 */
export function CategoryPicker({ nodes, value, onChange, label, labelHidden, required, disabled, ticket, compact, triggerClass }: {
  nodes: TreeNode[]; value: Picked; onChange: (v: Picked) => void; label: string; labelHidden?: boolean; required?: boolean; disabled?: boolean;
  /** `name`: caminho já gravado, mostrado se a categoria saiu de uso. */
  ticket?: { name?: string; none: string }; compact?: boolean; triggerClass?: string;
}) {
  const t = useTranslations("desk.classification");
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [cur, setCur] = useState(0);
  const [missing, setMissing] = useState(false);
  const [place, setPlace] = useState<CSSProperties>();

  function inside(n: Node) { return !!root.current?.contains(n) || !!sheet.current?.contains(n); }

  const childrenOf = (parentId: string | null) => nodes.filter((n) => n.parentId === parentId);
  const chosen = pathTo(nodes, value.categoryId);
  const names = chosen.length ? chosen.map((n) => n.name) : value.categoryId && ticket?.name ? ticket.name.split(SEPARATOR) : [];
  const answered = value.unknown || !!value.categoryId;
  const words = wordsOf(q);
  const here = pathTo(nodes, at);
  const items = words.length ? searchTree(nodes, q) : childrenOf(at).map((n) => [...here, n]);

  function show() {
    // Reabre no nível do que já está escolhido.
    const level = !value.categoryId ? null : value.unknown && childrenOf(value.categoryId).length ? value.categoryId : chosen.at(-1)?.parentId ?? null;
    setAt(level); setQ(""); setCur(Math.max(0, childrenOf(level).findIndex((n) => n.id === chosen.find((c) => c.parentId === level)?.id)));
    setOpen(true);
  }
  function close(focus = true) { setOpen(false); if (focus) trigger.current?.focus({ preventScroll: true }); }
  function choose(categoryId: string | null, unknown = false) { setMissing(false); onChange({ categoryId, unknown }); close(); }
  /** No computador o foco fica na busca; no celular fica na folha, para o teclado não subir sozinho. */
  function focusMenu() { (matchMedia("(min-width: 640px)").matches ? search : sheet).current?.focus({ preventScroll: true }); }
  function go(level: string | null) { setAt(level); setQ(""); setCur(0); focusMenu(); }
  /** Navegando, quem tem filhos abre o próximo nível; na busca, escolhe direto. */
  function pick(path: TreeNode[]) {
    const n = path.at(-1)!;
    if (!words.length && childrenOf(n.id).length) go(n.id); else choose(n.id);
  }

  useEffect(() => {
    if (!open) return;
    focusMenu();
    const outside = (e: PointerEvent) => { if (!inside(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  /** O menu vai para o body: dentro do painel lateral ele seria cortado. No computador, segue o campo. */
  useLayoutEffect(() => {
    if (!open) return;
    const move = () => {
      const r = trigger.current?.parentElement?.getBoundingClientRect();
      if (!r || !matchMedia("(min-width: 640px)").matches) return setPlace(undefined);
      const width = Math.min(384, window.innerWidth - 16);
      const left = Math.max(8, Math.min(compact ? r.right - width : r.left, window.innerWidth - width - 8));
      const below = window.innerHeight - r.bottom - 14, above = r.top - 14;
      const up = below < 360 && above > below;
      setPlace({ width, left, maxHeight: up ? above : below, ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) });
    };
    move();
    addEventListener("resize", move);
    addEventListener("scroll", move, true);
    return () => { removeEventListener("resize", move); removeEventListener("scroll", move, true); };
  }, [open, compact]);
  useEffect(() => { if (open) document.getElementById(`${id}-${cur}`)?.scrollIntoView({ block: "nearest" }); }, [open, cur, at, id]);

  function onKey(e: KeyboardEvent) {
    const item = items[cur];
    const onSearch = e.target === search.current;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setCur(Math.min(items.length - 1, cur + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCur(Math.max(0, cur - 1)); }
    else if (e.key === "Enter" && onSearch) { e.preventDefault(); if (item) pick(item); }
    else if (e.key === "ArrowRight" && !q && item && childrenOf(item.at(-1)!.id).length) { e.preventDefault(); go(item.at(-1)!.id); }
    else if ((e.key === "ArrowLeft" || e.key === "Backspace") && !q && at) { e.preventDefault(); go(here.at(-1)?.parentId ?? null); }
  }

  const marked = (text: string): ReactNode => highlight(text, words).map((part, i) => (part.hit ? <span key={i} className="font-semibold text-ax-accent">{part.text}</span> : part.text));
  const pathText = here.map((n) => n.name).join(SEPARATOR);

  return (
    <div ref={root} className="relative grid min-w-0 content-start gap-1 text-sm"
      onBlur={(e) => { if (e.relatedTarget && !inside(e.relatedTarget)) setOpen(false); }}>
      <span id={`${id}-label`} className={labelHidden ? "sr-only" : undefined}>{label}</span>
      <div className={triggerClass ?? `flex min-h-9.5 min-w-0 items-center gap-1 rounded-ax-sm border bg-ax-bg pl-3 pr-1 max-sm:min-h-12 ${missing ? "border-ax-danger" : open ? "border-ax-accent" : "border-ax-border"}`}>
        <button ref={trigger} type="button" id={`${id}-value`} disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}
          title={names.join(SEPARATOR) || undefined} onClick={() => (open ? close() : show())}
          className={`flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 py-1 text-left disabled:opacity-60 ${compact ? "" : "max-sm:flex-col max-sm:gap-x-0"}`}>
          {names.length > 0 ? (
            <>
              {names.length > 1 && <span className="text-ax-muted max-sm:text-xs">{names.slice(0, -1).join(SEPARATOR)}<span className={compact ? "" : "max-sm:hidden"}> ›</span></span>}
              <span className="font-medium">{names.at(-1)}</span>
              {value.unknown && <span className="text-xs text-ax-muted">{t("notInformed")}</span>}
            </>
          ) : <span className={value.unknown ? "font-medium" : "text-ax-muted"}>{value.unknown ? t("unknown") : ticket ? ticket.none : t("pick")}</span>}
        </button>
        {!ticket && answered && !disabled && <button type="button" className={iconButton} aria-label={t("clear")} onClick={() => choose(null)}><X aria-hidden className="size-4" /></button>}
        <ChevronDown aria-hidden className={`pointer-events-none size-4 flex-none text-ax-muted ${compact ? "" : "mr-1 max-sm:hidden"}`} />
      </div>
      {/* Resposta obrigatória: o navegador barra o envio do formulário e o campo fica marcado. */}
      {required && <input tabIndex={-1} aria-hidden required value={answered ? "ok" : ""} onChange={() => {}} onInvalid={() => setMissing(true)} onFocus={() => trigger.current?.focus()}
        className="pointer-events-none absolute bottom-0 left-1/2 size-px opacity-0" />}
      {missing && !answered && <span role="alert" className="text-xs text-ax-danger">{t("required")}</span>}

      {open && createPortal(
        <>
          <div aria-hidden className="fixed inset-0 z-[60] bg-black/60 sm:hidden" onClick={() => close()} />
          <div ref={sheet} role="dialog" aria-label={label} tabIndex={-1} onKeyDown={onKey} style={place}
            className={`fixed z-[61] flex flex-col overflow-hidden border border-ax-border-strong bg-ax-surface-2 shadow-ax-pop outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[85dvh] max-sm:rounded-t-ax-xl sm:rounded-ax-lg`}>
            <div className="flex items-center justify-between pl-4 pr-2 pt-2 font-semibold sm:hidden">
              {label}<button type="button" className={iconButton} aria-label={t("close")} onClick={() => close()}><X aria-hidden className="size-5" /></button>
            </div>
            <div className="border-b border-ax-border p-2">
              <input ref={search} type="search" role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={items[cur] ? `${id}-${cur}` : undefined}
                aria-label={t("search")} placeholder={t("search")} autoComplete="off" value={q} onChange={(e) => { setQ(e.target.value); setCur(0); }}
                className="w-full rounded-ax-sm border border-ax-border bg-ax-bg px-3 py-2 text-sm placeholder:text-ax-muted max-sm:py-2.5 max-sm:text-base" />
            </div>
            {!words.length && at && (
              <button type="button" className="flex w-full items-center gap-2 border-b border-ax-border bg-ax-surface px-3 py-2 text-left" onClick={() => go(here.at(-1)?.parentId ?? null)}>
                <ChevronLeft aria-hidden className="size-4 flex-none text-ax-accent" />
                <span className="min-w-0">
                  <span className="block font-semibold text-ax-accent">{here.at(-1)?.name}</span>
                  <span className="block truncate text-xs text-ax-muted">{[t("start"), ...here.slice(0, -1).map((n) => n.name)].join(SEPARATOR)}</span>
                </span>
              </button>
            )}
            <div id={`${id}-list`} role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1 sm:max-h-64">
              {items.map((path, i) => {
                const n = path.at(-1)!;
                const selected = n.id === value.categoryId;
                return (
                  <button key={n.id} id={`${id}-${i}`} type="button" role="option" aria-selected={selected} tabIndex={-1} onClick={() => pick(path)}
                    className={`${option} hover:bg-ax-surface-3 ${i === cur ? "sm:bg-ax-surface-3" : ""}`}>
                    <span className="min-w-0 flex-1">
                      <span className="block">{words.length ? marked(n.name) : n.name}</span>
                      {words.length > 0 && path.length > 1 && <span className="block truncate text-xs text-ax-muted">{marked(path.slice(0, -1).map((p) => p.name).join(SEPARATOR))}</span>}
                    </span>
                    {selected && <Check aria-hidden className="size-4 flex-none text-ax-accent" />}
                    {!words.length && childrenOf(n.id).length > 0 && <ChevronRight aria-hidden className="size-4 flex-none text-ax-muted" />}
                  </button>
                );
              })}
              {items.length === 0 && <p className="px-3 py-4 text-ax-muted">{t("empty")}</p>}
            </div>
            <div className="border-t border-ax-border p-1 max-sm:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
              <button type="button" className={`${option} flex-col items-start! gap-0! text-ax-muted hover:bg-ax-surface-3`}
                onClick={() => choose(words.length ? null : at, !ticket)}>
                <span>{!ticket ? t("unknown") : at && !words.length ? t("stopAt", { name: here.at(-1)?.name ?? "" }) : ticket.none}</span>
                {!ticket && at && !words.length && <span className="text-xs">{t("keptAt", { path: pathText })}</span>}
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
