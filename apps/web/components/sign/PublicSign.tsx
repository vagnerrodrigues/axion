"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, ghostBtn, input } from "@/components/desk/ui";
import { Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { ApiError, publicApi } from "@/lib/desk/api";
import type { PublicDocument } from "@/lib/sign";
import { PdfView } from "./PdfView";
import { PublicFrame } from "./PublicFrame";
import { SignaturePad } from "./SignaturePad";

const KEY = "axion:sign";
const ERRORS = ["wrong_code", "code_required", "code_too_soon", "not_your_turn", "expired", "already_done", "not_pending", "signature_required", "email_off"] as const;

/** Assinatura sem login. O segredo vem no fragmento (#): não vai para o servidor da página nem para o histórico de acesso. */
export function PublicSign() {
  const t = useTranslations("sign.public");
  const ta = useTranslations("sign.action");
  const format = useFormatter();
  const [token, setToken] = useState("");
  const [info, setInfo] = useState<PublicDocument | "invalid" | null>(null);
  const [file, setFile] = useState<ArrayBuffer | null>(null);

  const load = useCallback(async (value: string) => {
    if (!value) throw new Error("no token");
    const path = `public/sign/${encodeURIComponent(value)}`;
    const i = await publicApi.get<PublicDocument>(path);
    setInfo(i);
    if (i.status !== "cancelled") {
      const res = await fetch(publicApi.url(`${path}/file`), { credentials: "omit" });
      if (res.ok) setFile(await res.arrayBuffer());
    }
  }, []);

  useEffect(() => {
    // A troca de idioma recarrega a tela sem o fragmento: o segredo fica só nesta aba.
    const value = decodeURIComponent(location.hash.slice(1)) || sessionStorage.getItem(KEY) || "";
    if (value) sessionStorage.setItem(KEY, value);
    void Promise.resolve().then(() => load(value)).then(() => setToken(value), () => setInfo("invalid"));
  }, [load]);

  if (!info) return <PublicFrame title=""><Skeleton className="h-64 w-full rounded-ax-xl" /></PublicFrame>;
  if (info === "invalid") return <PublicFrame title=""><section className={`${card} p-6 text-sm`}>{t("invalid")}</section></PublicFrame>;

  const download = () => {
    const url = URL.createObjectURL(new Blob([file!], { type: "application/pdf" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: info.status === "completed" ? info.fileName.replace(/(\.pdf)?$/i, "-assinado.pdf") : info.fileName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const state = info.status === "completed" ? "completed" : info.status === "refused" ? "refused" : info.status === "cancelled" ? "cancelled"
    : info.status === "expired" ? "expired" : info.signer.status === "signed" ? "youSigned" : !info.turn ? "waiting" : null;

  return (
    <PublicFrame title={info.organization}>
      <section className={`${card} p-5`}>
        <h1 className="text-xl font-semibold tracking-tight">{info.title}</h1>
        <p className="mt-1 text-sm text-ax-muted">{t("to", { name: info.signer.name })} · {ta(info.signer.action)}{info.deadlineAt ? ` · ${t("deadline", { date: format.dateTime(new Date(info.deadlineAt), { dateStyle: "short" }) })}` : ""}</p>
        {info.message && <p className="mt-3 whitespace-pre-line text-sm">{info.message}</p>}
        {info.others.length > 0 && <p className="mt-3 text-xs text-ax-muted">{t("others")}: {info.others.map((o) => `${o.name} (${o.status === "signed" ? t("done") : t("open")})`).join(", ")}</p>}
      </section>
      {file && (
        <section className={`${card} p-3`}>
          <PdfView data={file} label={info.fileName} errorText={t("pdfError")} />
          <button type="button" className={`${ghostBtn} mt-2`} onClick={download}>{t("download")}</button>
        </section>
      )}
      {state ? (
        <section className={`${card} p-5 text-sm`}>
          <p role="status">{t(`state.${state}`)}</p>
          {state === "completed" && <p className="mt-2 text-ax-muted"><Link className="text-ax-accent underline" href={`/verify#${info.verifyCode}`}>{t("verify", { code: info.verifyCode })}</Link></p>}
        </section>
      ) : <Actions info={info} token={token} done={() => load(token)} />}
    </PublicFrame>
  );
}

function Actions({ info, token, done }: { info: PublicDocument; token: string; done: () => Promise<void> }) {
  const t = useTranslations("sign.public");
  const [name, setName] = useState(info.signer.name);
  const [taxId, setTaxId] = useState("");
  const [type, setType] = useState<"drawn" | "typed">("drawn");
  const [drawn, setDrawn] = useState<string | null>(null);
  const [typed, setTyped] = useState(info.signer.name);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [accept, setAccept] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `public/sign/${encodeURIComponent(token)}`;
  const approve = info.signer.action === "approve";
  const signature = type === "drawn" ? drawn : typed.trim() || null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) {
      const c = e instanceof ApiError ? ERRORS.find((x) => x === e.code) : undefined;
      setError(c ? t(`errors.${c}`) : t("errors.generic"));
    } finally { setBusy(false); }
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!approve && !signature) return setError(t("errors.signature_required"));
    void run(async () => {
      await publicApi.post(path, { name: name.trim(), taxId: taxId.trim() || undefined, accept, code: info.requireCode ? code : undefined,
        ...(approve ? {} : { signatureType: type, signatureData: signature }) });
      await done();
    });
  }

  if (refusing) {
    return (
      <form className={`${card} grid gap-3 p-5 text-sm`} onSubmit={(e) => { e.preventDefault(); void run(async () => { await publicApi.post(`${path}/refuse`, { reason }); await done(); }); }}>
        <label className="grid gap-1">{t("reason")}<textarea className={input} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {error && <p role="alert" className="text-ax-danger">{error}</p>}
        <div className="flex gap-2"><button type="submit" className={btn} disabled={busy}>{t("confirmRefuse")}</button><button type="button" className={ghostBtn} onClick={() => setRefusing(false)}>{t("back")}</button></div>
      </form>
    );
  }

  return (
    <form className={`${card} grid gap-4 p-5 text-sm`} onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">{t("name")}<input className={input} required minLength={3} maxLength={200} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="grid gap-1">{t("taxId")}<input className={input} maxLength={20} inputMode="numeric" pattern="[0-9./\-]*" value={taxId} onChange={(e) => setTaxId(e.target.value)} /></label>
      </div>
      {!approve && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 font-semibold">{t("signature")}</legend>
          <div className="flex gap-4">
            {(["drawn", "typed"] as const).map((v) => <label key={v} className="flex items-center gap-2"><input type="radio" checked={type === v} onChange={() => { setType(v); setDrawn(null); }} />{t(v)}</label>)}
          </div>
          {type === "drawn" ? <SignaturePad label={t("drawArea")} clearLabel={t("clear")} onChange={setDrawn} />
            : <input className={`${input} font-serif text-2xl italic`} maxLength={200} aria-label={t("typed")} value={typed} onChange={(e) => setTyped(e.target.value)} />}
        </fieldset>
      )}
      {info.requireCode && (
        <div className="grid gap-2">
          <p className="text-ax-muted">{t("codeHint", { email: info.signer.email })}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={ghostBtn} disabled={busy} onClick={() => run(async () => { await publicApi.post(`${path}/code`, {}); setSent(true); })}>{sent ? t("resendCode") : t("sendCode")}</button>
            <input className={`${input} max-w-40 tracking-[0.3em]`} required inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} aria-label={t("code")} placeholder={t("code")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </div>
        </div>
      )}
      <label className="flex items-start gap-2"><input type="checkbox" required className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />{t("accept")}</label>
      {error && <p role="alert" className="text-ax-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btn} disabled={busy}>{approve ? t("approve") : t("sign")}</button>
        {info.refusable && <button type="button" className={ghostBtn} onClick={() => { setError(null); setRefusing(true); }}>{t("refuse")}</button>}
      </div>
    </form>
  );
}
