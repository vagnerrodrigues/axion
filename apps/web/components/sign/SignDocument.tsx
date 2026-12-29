"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";
import { signUrl, type SignAction, type SignDetail } from "@/lib/sign";
import { StatusPill } from "./StatusPill";

const ACTIONS: SignAction[] = ["sign", "approve", "witness"];
interface Row { name: string; email: string; action: SignAction }
interface LinkRow { signerId: string; token: string; emailed: boolean }

export function SignDocument({ id }: { id: string }) {
  const t = useTranslations("sign.doc");
  const ta = useTranslations("sign.action");
  const te = useTranslations("sign.event");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const [d, setDoc] = useState<SignDetail | "error" | null>(null);
  const [links, setLinks] = useState<Record<string, LinkRow>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get<SignDetail>(`sign/documents/${id}`).then(setDoc, () => setDoc("error")), [id]);
  useEffect(() => { void load(); }, [load]);

  const fail = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "";
    setError(code === "email_off" ? t("emailOff") : code === "deadline_in_past" ? t("pastDeadline") : t("error"));
  };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const keep = (list: LinkRow[]) => setLinks((l) => ({ ...l, ...Object.fromEntries(list.map((x) => [x.signerId, x])) }));

  if (d === "error") return <Page title={t("title")}><Empty>{t("notFound")}</Empty></Page>;
  if (!d) return <Page title={t("title")}><Empty>{t("loading")}</Empty></Page>;
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" });
  const file = (version: "original" | "signed") => api.url(`sign/documents/${id}/file?version=${version}`);

  const copy = async (signerId: string, token: string) => {
    await navigator.clipboard?.writeText(signUrl(locale, token));
    setCopied(signerId);
  };

  return (
    <Page title={d.title} actions={
      <>
        <Link href="/documents" className={ghostBtn}>{t("back")}</Link>
        <a className={ghostBtn} href={file("original")}>{t("original")}</a>
        {d.signedSha256 && <a className={btn} href={file("signed")}>{t("signedFile")}</a>}
        {d.status === "pending" && <button type="button" className={ghostBtn} disabled={busy} onClick={() => run(async () => { await api.post(`sign/documents/${id}/cancel`, {}); await load(); })}>{t("cancel")}</button>}
        {d.status === "draft" && <button type="button" className={ghostBtn} disabled={busy} onClick={() => run(async () => { await api.del(`sign/documents/${id}`); router.push("/documents"); })}>{t("delete")}</button>}
      </>
    }>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-ax-muted">
        <StatusPill status={d.status} />
        <span>{d.fileName} · {t("pages", { n: d.pageCount })}</span>
        {d.deadlineAt && <span>{t("deadlineAt", { date: when(d.deadlineAt) })}</span>}
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-ax-danger">{error}</p>}
      {d.status === "draft" ? <SendForm d={d} busy={busy} onSend={(body) => run(async () => { keep((await api.post<{ links: LinkRow[] }>(`sign/documents/${id}/send`, body)).links); await load(); })} /> : (
        <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
          <section className={`${card} p-4`}>
            <h2 className="mb-2 text-sm font-semibold">{t("signers")}</h2>
            <ul className="divide-y divide-ax-border">
              {d.signers.map((s) => (
                <li key={s.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{s.name} <span className="text-xs font-normal text-ax-muted">{ta(s.action)}</span></p>
                      <p className="truncate text-xs text-ax-muted">{s.email}</p>
                    </div>
                    <p className={`text-xs ${s.status === "signed" ? "text-ax-success" : s.status === "refused" ? "text-ax-danger" : "text-ax-muted"}`}>
                      {s.signedAt ? t("signedAt", { date: when(s.signedAt) }) : s.refusedAt ? t("refusedAt", { date: when(s.refusedAt) })
                        : d.status !== "pending" ? "—" : !s.turn ? t("waitingTurn") : s.viewedAt ? t("viewed", { date: when(s.viewedAt) }) : t("notViewed")}
                    </p>
                  </div>
                  {s.refuseReason && <p className="mt-1 text-xs text-ax-muted">“{s.refuseReason}”</p>}
                  {s.turn && d.status === "pending" && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {links[s.id] && <button type="button" className={ghostBtn} onClick={() => void copy(s.id, links[s.id]!.token)}>{copied === s.id ? t("copied") : t("copy")}</button>}
                      <button type="button" className={ghostBtn} disabled={busy} onClick={() => run(async () => { const r = await api.post<Omit<LinkRow, "signerId">>(`sign/documents/${id}/signers/${s.id}/link`, {}); keep([{ ...r, signerId: s.id }]); setCopied(null); await load(); })}>
                        {d.mail ? t("remind") : t("newLink")}
                      </button>
                      {links[s.id]?.emailed && <span className="text-xs text-ax-muted">{t("emailed")}</span>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {d.status === "pending" && <p className="mt-2 text-xs text-ax-muted">{t("linkHint")}</p>}
          </section>
          <section className={`${card} p-4`}>
            <h2 className="mb-2 text-sm font-semibold">{t("trail")}</h2>
            <p className={`mb-2 text-xs ${d.trailValid ? "text-ax-success" : "text-ax-danger"}`}>{d.trailValid ? t("trailOk") : t("trailBroken")}</p>
            <ol className="space-y-1.5 text-xs">
              {d.events.map((e, i) => (
                <li key={i} className="flex gap-2"><time className="w-28 flex-none text-ax-muted">{when(e.at)}</time><span className="min-w-0">{(te as unknown as (k: string) => string)(e.type)}{e.who ? ` · ${e.who}` : ""}{e.ip ? <span className="text-ax-muted"> · {e.ip}</span> : null}</span></li>
              ))}
            </ol>
            <p className="mt-3 break-all text-xs text-ax-muted">{t("verifyCode")}: <Link className="text-ax-accent hover:underline" href={`/verify#${d.verifyCode}`}>{d.verifyCode}</Link></p>
            <p className="mt-1 break-all text-xs text-ax-muted">SHA-256: {d.signedSha256 ?? d.sha256}</p>
          </section>
        </div>
      )}
    </Page>
  );
}

function SendForm({ d, busy, onSend }: { d: SignDetail; busy: boolean; onSend: (body: object) => void }) {
  const t = useTranslations("sign.send");
  const ta = useTranslations("sign.action");
  const [title, setTitle] = useState(d.title);
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<Row[]>([{ name: "", email: "", action: "sign" }]);
  const [sequential, setSequential] = useState(false);
  const [refusable, setRefusable] = useState(true);
  const [requireCode, setRequireCode] = useState(d.mail);
  const [deadline, setDeadline] = useState("");
  const [client, setClient] = useState("");
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api.get<{ items: { id: string; name: string }[] }>("sign/documents/clients").then((r) => setClients(r.items), () => {}); }, []);

  const set = (i: number, patch: Partial<Row>) => setRows((l) => l.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const duplicate = new Set(rows.map((r) => r.email.trim().toLowerCase())).size !== rows.length;

  function submit(e: FormEvent) {
    e.preventDefault();
    onSend({
      title: title.trim(), message: message.trim() || undefined, sequential, refusable, requireCode,
      deadlineAt: deadline ? new Date(`${deadline}T23:59:59`).toISOString() : null, clientOrgId: client || null,
      signers: rows.map((r) => ({ name: r.name.trim(), email: r.email.trim(), action: r.action })),
    });
  }
  const check = (label: string, value: boolean, set: (v: boolean) => void, disabled = false) => (
    <label className="flex items-center gap-2"><input type="checkbox" checked={value} disabled={disabled} onChange={(e) => set(e.target.checked)} />{label}</label>
  );

  return (
    <form onSubmit={submit} className={`${card} grid max-w-3xl gap-4 p-5 text-sm`}>
      <label className="grid gap-1">{t("title")}<input className={input} required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="grid gap-1">{t("message")}<textarea className={input} rows={3} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
      <fieldset className="grid gap-2">
        <legend className="mb-1 font-semibold">{t("signers")}</legend>
        {rows.map((r, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
            <input className={input} required maxLength={200} aria-label={t("name")} placeholder={t("name")} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
            <input className={input} required type="email" maxLength={254} aria-label={t("email")} placeholder={t("email")} value={r.email} onChange={(e) => set(i, { email: e.target.value })} />
            <select className={input} aria-label={t("role")} value={r.action} onChange={(e) => set(i, { action: e.target.value as SignAction })}>
              {ACTIONS.map((a) => <option key={a} value={a}>{ta(a)}</option>)}
            </select>
            <button type="button" className={ghostBtn} disabled={rows.length === 1} onClick={() => setRows((l) => l.filter((_, n) => n !== i))}>{t("remove")}</button>
          </div>
        ))}
        <button type="button" className={`${ghostBtn} justify-self-start`} disabled={rows.length >= 20} onClick={() => setRows((l) => [...l, { name: "", email: "", action: "sign" }])}>{t("add")}</button>
        {duplicate && <p role="alert" className="text-ax-danger">{t("duplicate")}</p>}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">{t("deadline")}<input className={input} type="date" min={new Date().toISOString().slice(0, 10)} value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
        <label className="grid gap-1">{t("client")}
          <select className={input} value={client} onChange={(e) => setClient(e.target.value)}>
            <option value="">{t("noClient")}</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="grid gap-2">
        {check(t("sequential"), sequential, setSequential)}
        {check(t("refusable"), refusable, setRefusable)}
        {check(t("requireCode"), requireCode, setRequireCode, !d.mail)}
      </div>
      <button type="submit" className={`${btn} justify-self-start`} disabled={busy || duplicate}>{t("submit")}</button>
    </form>
  );
}
