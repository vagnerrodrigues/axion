"use client";

import { Activity, ExternalLink } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { ApiError, api } from "@/lib/desk/api";
import { UFS, type InternalReport, type StatusPage } from "@/lib/ops";
import { useMe } from "@/components/desk/AppShell";
import { SefazGrid, SefazIncidents, SefazLegend, SefazSummary, UfCards } from "./SefazBoard";

const REFRESH_MS = 60_000;

/** AXION Ops › Observabilidade: disponibilidade da NF-e por autorizador (dado do portal nacional, coletado a cada 5 min). */
export function Observability() {
  const t = useTranslations("ops");
  const me = useMe();
  const managers = ["admin", "manager"].includes(me?.role ?? "");
  // null = usar as UFs da página de status (padrão da organização); [] = todas
  const [ufs, setUfs] = useState<string[] | null>(null);
  const [r, setR] = useState<InternalReport | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const q = ufs === null ? "" : `?ufs=${ufs.join(",")}`;
    try { setR(await api.get<InternalReport>(`ops/sefaz${q}`)); setFailed(false); } catch { setFailed(true); }
  }, [ufs]);
  useEffect(() => {
    let alive = true;
    const run = () => { if (alive) void load(); };
    run();
    const id = setInterval(run, REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, [load]);

  const active = ufs ?? r?.filterUfs ?? [];
  const toggle = (uf: string) => setUfs(active.includes(uf) ? active.filter((u) => u !== uf) : [...active, uf].sort());

  return (
    <Page title={<span className="inline-flex items-center gap-2"><Activity aria-hidden className="size-6 text-ax-accent" />{t("title")}</span>}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("filter.label")}>
        <button type="button" aria-pressed={active.length === 0} onClick={() => setUfs([])}
          className={`h-7 rounded-ax-sm px-2.5 text-xs font-medium ${active.length === 0 ? "bg-ax-accent text-ax-accent-contrast" : "bg-ax-surface-2 text-ax-muted hover:text-ax-text"}`}>
          {t("filter.all")}
        </button>
        {UFS.map((uf) => (
          <button key={uf} type="button" aria-pressed={active.includes(uf)} onClick={() => toggle(uf)}
            className={`h-7 min-w-9 rounded-ax-sm px-2 text-xs font-medium tabular-nums ${active.includes(uf) ? "bg-ax-accent/20 text-ax-accent ring-1 ring-ax-accent/50" : "bg-ax-surface-2 text-ax-muted hover:text-ax-text"}`}>
            {uf}
          </button>
        ))}
        {r && r.watchedUfs.length > 0 && ufs !== null && (
          <button type="button" className="ml-1 text-xs text-ax-muted underline-offset-2 hover:underline" onClick={() => setUfs(null)}>{t("filter.mine")}</button>
        )}
      </div>
      {!r ? <Empty>{failed ? t("loadError") : t("loading")}</Empty> : (
        <div className="space-y-5">
          <SefazSummary r={r} />
          <UfCards r={r} ufs={active} />
          <SefazGrid r={r} />
          <SefazLegend />
          <div className="grid gap-5 lg:grid-cols-[1fr_26rem]">
            <SefazIncidents r={r} />
            <StatusPageSettings canEdit={managers} onSaved={() => { setUfs(null); void load(); }} />
          </div>
        </div>
      )}
    </Page>
  );
}

/** Página pública de status: endereço, título e UFs que o cliente final acompanha sem login. */
function StatusPageSettings({ canEdit, onSaved }: { canEdit: boolean; onSaved: () => void }) {
  const t = useTranslations("ops.page");
  const locale = useLocale();
  const [p, setP] = useState<StatusPage | null | undefined>(undefined);
  const [sel, setSel] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let a = true;
    api.get<StatusPage | null>("ops/status-page").then((x) => {
      if (!a) return;
      const page = x && "slug" in x ? x : null;
      setP(page); setSel(page?.ufs ?? []);
    }, () => a && setP(null));
    return () => { a = false; };
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setNotice(null);
    try {
      const saved = await api.put<StatusPage>("ops/status-page", {
        slug: String(f.get("slug") ?? "").trim().toLowerCase(), enabled: f.get("enabled") === "on",
        title: String(f.get("title") ?? "").trim() || null, ufs: sel,
      });
      setP(saved); setSel(saved.ufs);
      setNotice({ ok: true, text: t("saved") });
      onSaved();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setNotice({ ok: false, text: code === "duplicate" ? t("errors.duplicate") : code === "validation_failed" ? t("errors.invalid") : t("errors.generic") });
    }
  }

  if (p === undefined) return <section className={`${card} p-5`}><Empty>{t("loading")}</Empty></section>;
  const url = p ? `${typeof window === "undefined" ? "" : window.location.origin}/${locale}/status/${p.slug}` : null;
  return (
    <form onSubmit={save} className={`${card} grid gap-3 self-start p-5`}>
      <div>
        <h2 className="font-semibold">{t("title")}</h2>
        <p className="mt-1 text-xs text-ax-muted">{t("lead")}</p>
      </div>
      {p?.enabled && url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 break-all text-sm text-ax-accent hover:underline">
          <ExternalLink aria-hidden className="size-3.5 shrink-0" />{url}
        </a>
      )}
      <fieldset disabled={!canEdit} className="grid gap-3">
        <label className="grid gap-1 text-sm">{t("slug")}
          <input className={input} name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" defaultValue={p?.slug ?? ""} placeholder="minha-consultoria" />
          <span className="text-xs text-ax-muted">{t("slugHint")}</span>
        </label>
        <label className="grid gap-1 text-sm">{t("pageTitle")}
          <input className={input} name="title" maxLength={120} defaultValue={p?.title ?? ""} placeholder={t("pageTitlePlaceholder")} />
        </label>
        <div className="grid gap-1 text-sm">
          <span>{t("ufs")}</span>
          <div className="flex flex-wrap gap-1">
            {UFS.map((uf) => (
              <button key={uf} type="button" aria-pressed={sel.includes(uf)} onClick={() => setSel(sel.includes(uf) ? sel.filter((u) => u !== uf) : [...sel, uf].sort())}
                className={`h-7 min-w-9 rounded-ax-sm px-2 text-xs font-medium ${sel.includes(uf) ? "bg-ax-accent/20 text-ax-accent ring-1 ring-ax-accent/50" : "bg-ax-surface-2 text-ax-muted hover:text-ax-text"}`}>
                {uf}
              </button>
            ))}
          </div>
          <span className="text-xs text-ax-muted">{t("ufsHint")}</span>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={p?.enabled ?? false} />{t("enabled")}</label>
      </fieldset>
      {!canEdit && <p className="text-xs text-ax-muted">{t("managersOnly")}</p>}
      {notice && <p role={notice.ok ? "status" : "alert"} className={`text-sm ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
      {canEdit && <div><button className={btn} type="submit">{t("save")}</button> {p && <button className={ghostBtn} type="reset" onClick={() => setSel(p.ufs)}>{t("reset")}</button>}</div>}
    </form>
  );
}
