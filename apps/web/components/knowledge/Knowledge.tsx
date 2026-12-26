"use client";

import { BookOpen } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError, type Category } from "@/lib/desk/api";
import { flatOptions, inUse } from "@/lib/desk/classification";

const STATUSES = ["draft", "published", "archived"] as const;
type ArticleStatus = (typeof STATUSES)[number];
type Visibility = "public" | "internal";
interface Row { id: string; title: string; status: ArticleStatus; visibility: Visibility; locale: string; categoryName: string | null; authorName: string | null; updatedAt: string; index: "indexed" | "queued" | "retrying" | null }
interface Hit { id: string; title: string; visibility: Visibility; similarity: number | null; passage: string }
/** Campos do conteúdo e a altura de cada um. */
const SECTIONS = { symptom: "min-h-28", cause: "min-h-28", solution: "min-h-28", steps: "min-h-48", notes: "min-h-20" } as const;
type Section = keyof typeof SECTIONS;
const SECTION_KEYS = Object.keys(SECTIONS) as Section[];
const MAX: Record<Section, number> = { symptom: 5_000, cause: 5_000, solution: 10_000, steps: 10_000, notes: 30_000 };
interface Article extends Record<Section, string | null> { id: string; title: string; status: ArticleStatus; visibility: Visibility; locale: string; categoryId: string | null; documentId?: string | null }

const PUBLISHERS = ["admin", "manager", "coordinator"];
const TONE: Record<ArticleStatus, string> = { draft: "bg-ax-warning/15 text-ax-warning", published: "bg-ax-success/15 text-ax-success", archived: "bg-ax-surface-2 text-ax-muted" };

function StatusPill({ s }: { s: ArticleStatus }) {
  const t = useTranslations("knowledge.status");
  return <span className={`whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${TONE[s]}`}>{t(s)}</span>;
}

/** Mostra o que a busca entrega à IA, para a equipe ajustar os artigos. */
function SearchTest() {
  const t = useTranslations("knowledge.try");
  const tv = useTranslations("knowledge.visibility");
  const [audience, setAudience] = useState<"team" | "client">("team");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ semantic: boolean; items: Hit[] } | "error" | null>(null);

  async function run(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q")).trim();
    setBusy(true);
    setResult(await api.get<{ semantic: boolean; items: Hit[] }>(`kb/search?${new URLSearchParams({ q, audience })}`).catch(() => "error" as const));
    setBusy(false);
  }

  return (
    <section className={`${card} mb-5 p-4`} aria-labelledby="kb-try">
      <h2 id="kb-try" className="font-medium">{t("title")}</h2>
      <p className="mb-3 text-sm text-ax-muted">{t("lead")}</p>
      <form onSubmit={run} className="flex flex-wrap gap-2">
        <input className={`${input} min-w-[14rem] flex-1`} name="q" required minLength={3} maxLength={300} placeholder={t("placeholder")} aria-label={t("label")} />
        <select className={`${input} sm:max-w-[12rem]`} value={audience} onChange={(e) => { setAudience(e.target.value as "team" | "client"); setResult(null); }} aria-label={t("audience")}>
          <option value="team">{t("team")}</option>
          <option value="client">{t("client")}</option>
        </select>
        <button className={ghostBtn} type="submit" disabled={busy}>{t(busy ? "running" : "run")}</button>
      </form>
      <div aria-live="polite">
        {result === "error" ? <p className="mt-3 text-sm text-ax-danger">{t("error")}</p> : result && (
          <>
            {!result.semantic && <p className="mt-3 text-xs text-ax-muted">{t("wordsOnly")}</p>}
            {result.items.length === 0 ? <p className="mt-3 text-sm text-ax-muted">{t("none")}</p> : (
              <ol className="mt-3 divide-y divide-ax-border">
                {result.items.map((h) => (
                  <li key={h.id} className="py-3 last:pb-0">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <Link href={`/knowledge/${h.id}`} className="font-medium hover:underline">{h.title}</Link>
                      <span className="text-xs text-ax-muted">{h.similarity === null ? t("byWords") : t("similarity", { pct: Math.round(h.similarity * 100) })} · {tv(h.visibility)}</span>
                    </div>
                    <p className="mt-1 line-clamp-3 whitespace-pre-line text-sm text-ax-muted">{h.passage}</p>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function ArticleList() {
  const t = useTranslations("knowledge");
  const format = useFormatter();
  const me = useMe();
  const [status, setStatus] = useState<ArticleStatus | "all">("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const p = new URLSearchParams();
    if (status !== "all") p.set("status", status);
    if (q.trim()) p.set("q", q.trim());
    const id = setTimeout(() => api.get<Row[]>(`kb/articles?${p}`).then((r) => { if (alive) { setRows(r); setFailed(false); } }, () => alive && setFailed(true)), q ? 250 : 0);
    return () => { alive = false; clearTimeout(id); };
  }, [status, q]);

  return (
    <Page title={t("title")} actions={!me.support && <Link className={btn} href="/knowledge/new">{t("new")}</Link>}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <SearchTest />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex max-w-full gap-1 overflow-x-auto rounded-ax bg-ax-surface p-1">
          {(["all", ...STATUSES] as const).map((s) => (
            <button key={s} role="tab" aria-selected={status === s} type="button" onClick={() => setStatus(s)}
              className={`rounded-ax-sm px-3 py-1.5 text-sm ${status === s ? "bg-ax-surface-2 font-medium" : "text-ax-muted hover:text-ax-text"}`}>{t(s === "all" ? "all" : `filter.${s}`)}</button>
          ))}
        </div>
        <input className={`${input} max-w-xs`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
      </div>
      {failed ? <Empty>{t("loadError")}</Empty> : rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <div className={card}><EmptyState icon={BookOpen} title={t("empty")} body={t("emptyBody")} /></div> : (
        <ul className={`${card} divide-y divide-ax-border`}>
          {rows.map((a) => (
            <li key={a.id}>
              <Link href={`/knowledge/${a.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-ax-surface-2">
                <span className="min-w-[14rem] flex-1">
                  <span className="block font-medium">{a.title}</span>
                  <span className="text-xs text-ax-muted">{[a.categoryName, a.authorName, format.dateTime(new Date(a.updatedAt), { dateStyle: "short" })].filter(Boolean).join(" · ")}</span>
                </span>
                {a.index && <span className={`text-xs ${a.index === "retrying" ? "text-ax-warning" : "text-ax-muted"}`}>{t(`index.${a.index}`)}</span>}
                <span className="text-xs text-ax-muted">{t(`visibility.${a.visibility}`)}</span>
                <StatusPill s={a.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

/** `id` = "new" cria um rascunho. Quem não publica edita só rascunho. */
export function ArticleEditor({ id }: { id: string }) {
  const t = useTranslations("knowledge");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const me = useMe();
  const creating = id === "new";
  const [a, setA] = useState<Article | null>(creating ? { id, title: "", symptom: null, cause: null, solution: null, steps: null, notes: null, status: "draft", visibility: "internal", locale, categoryId: null } : null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let alive = true;
    if (!creating) api.get<Article>(`kb/articles/${id}`).then((r) => alive && setA(r), () => alive && setMissing(true));
    api.get<Category[]>("categories").then((r) => alive && setCategories(r), () => alive && setCategories([]));
    return () => { alive = false; };
  }, [id, creating]);

  if (!a || !categories) return <Page title={t("title")}><Empty>{missing ? t("notFound") : t("loading")}</Empty></Page>;
  const publisher = PUBLISHERS.includes(me.role ?? "");
  const readOnly = !!me.support || !!a.documentId || (a.status !== "draft" && !publisher);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const next = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    const body = { title: String(f.get("title")), ...Object.fromEntries(SECTION_KEYS.map((k) => [k, String(f.get(k))])), locale: f.get("locale"), visibility: f.get("visibility"), categoryId: String(f.get("categoryId")) || null };
    setBusy(true); setNotice(null);
    try {
      if (creating) {
        const r = await api.post<{ id: string }>("kb/articles", body);
        router.replace(`/knowledge/${r.id}`);
        return;
      }
      const r = await api.patch<Article>(`kb/articles/${id}`, { ...body, ...(next ? { status: next } : {}) });
      setA(r);
      setNotice({ ok: true, text: t(next === "published" ? "published" : "saved") });
    } catch (err) { setNotice({ ok: false, text: t(!(err instanceof ApiError) ? "saveError" : err.code === "publisher_required" ? "publisherOnly" : err.code === "content_required" ? "contentRequired" : "saveError") }); }
    setBusy(false);
  }

  return (
    <Page title={creating ? t("new") : a.title} actions={!creating && <StatusPill s={a.status} />}>
      {a.documentId && <p role="note" className="mb-4 text-sm text-ax-muted">{t("fromDocument")} <Link href="/ai/knowledge" className="text-ax-accent hover:underline">{t("openDocument")}</Link></p>}
      <form key={a.id} onSubmit={save} className={`${card} p-5`}>
        <fieldset disabled={readOnly || busy} className="grid gap-4 md:grid-cols-3">
          <label className="grid gap-1 text-sm md:col-span-3">{t("fields.title")}<input className={input} name="title" required minLength={3} maxLength={200} defaultValue={a.title} placeholder={t("fields.titleHint")} /></label>
          {SECTION_KEYS.map((k) => (
            <label key={k} className="grid gap-1 text-sm md:col-span-3">{t(`fields.${k}`)}<textarea className={`${input} ${SECTIONS[k]} leading-relaxed`} name={k} maxLength={MAX[k]} defaultValue={a[k] ?? ""} placeholder={t(`fields.${k}Hint`)} /></label>
          ))}
          <label className="grid min-w-0 content-start gap-1 text-sm">{t("fields.visibility")}
            <select className={input} name="visibility" defaultValue={a.visibility}>{(["internal", "public"] as const).map((v) => <option key={v} value={v}>{t(`visibility.${v}`)}</option>)}</select>
            <span className="text-xs text-ax-muted">{t("fields.visibilityHint")}</span>
          </label>
          <label className="grid min-w-0 content-start gap-1 text-sm">{t("fields.category")}
            <select className={input} name="categoryId" defaultValue={a.categoryId ?? ""}>
              <option value="">{t("fields.noCategory")}</option>
              {flatOptions(categories).filter((o) => o.id === a.categoryId || inUse(categories).some((c) => c.id === o.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 content-start gap-1 text-sm">{t("fields.locale")}
            <select className={input} name="locale" defaultValue={a.locale}>{(["pt-BR", "en", "es"] as const).map((l) => <option key={l} value={l}>{tc(`languages.${l}`)}</option>)}</select>
          </label>
          {!readOnly && (
            <div className="flex flex-wrap gap-2 md:col-span-3">
              <button className={creating || a.status === "published" || !publisher ? btn : ghostBtn} type="submit">{t(creating ? "createDraft" : "save")}</button>
              {!creating && publisher && a.status !== "published" && <button className={btn} type="submit" value="published">{t("publish")}</button>}
              {!creating && publisher && a.status === "published" && <button className={ghostBtn} type="submit" value="archived">{t("archive")}</button>}
            </div>
          )}
        </fieldset>
        {!a.documentId && (readOnly || !publisher) && <p className="mt-4 text-xs text-ax-muted">{t("publisherOnly")}</p>}
        {notice && <p role={notice.ok ? "status" : "alert"} className={`mt-4 text-sm ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
      </form>
    </Page>
  );
}
