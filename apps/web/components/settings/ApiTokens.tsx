"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn, input } from "@/components/desk/ui";
import { CopyLine } from "@/components/flow/HookPanel";
import { Pending, useResource } from "@/components/flow/common";
import { api } from "@/lib/desk/api";

const SCOPES = ["tickets:read", "tickets:write", "clients:read", "flows:read", "flows:run"] as const;
type Scope = (typeof SCOPES)[number];
interface Token { id: string; name: string; hint: string; scopes: Scope[]; expiresAt: string | null; lastUsedAt: string | null; createdAt: string; createdBy: string | null; token?: string }
const VALIDITY = [30, 90, 365, 0] as const;
const slug = (s: Scope) => s.replace(":", "_") as "tickets_read";

/** Tokens para outros sistemas usarem a API do AXION. */
export function ApiTokens() {
  const t = useTranslations("settings.api");
  const me = useMe();
  const format = useFormatter();
  const now = useNow();
  const { data, error, reload } = useResource<Token[]>("api-tokens");
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(["tickets:read"]);
  const [days, setDays] = useState<number>(365);
  const [created, setCreated] = useState<Token | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const date = (s: string) => format.dateTime(new Date(s), { dateStyle: "short" });
  async function act(fn: () => Promise<void>) {
    setBusy(true); setFailed(false);
    try { await fn(); } catch { setFailed(true); }
    await reload(); setBusy(false);
  }
  const create = (e: FormEvent) => { e.preventDefault(); void act(async () => { setCreated(await api.post<Token>("api-tokens", { name: name.trim(), scopes, expiresInDays: days || null })); setName(""); }); };
  const revoke = (x: Token) => { if (confirm(t("revokeConfirm", { name: x.name }))) void act(async () => { await api.del(`api-tokens/${x.id}`); if (created?.id === x.id) setCreated(null); }); };
  return (
    <>
      <section className={`${card} mb-6 p-5 text-sm`}>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="mt-1 text-ax-muted">{t("lead")} <a className="text-ax-accent hover:underline" href={api.url("openapi.json")} target="_blank" rel="noreferrer">{t("docs")}</a></p>
        {!me.support && <form onSubmit={create} className="mt-4 grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
            <label className="grid gap-1">{t("name")}<input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder={t("namePlaceholder")} /></label>
            <label className="grid gap-1">{t("validity")}<select className={input} value={days} onChange={(e) => setDays(Number(e.target.value))}>{VALIDITY.map((d) => <option key={d} value={d}>{d ? t("days", { n: d }) : t("never")}</option>)}</select></label>
          </div>
          <fieldset><legend className="mb-1.5 font-medium">{t("scopes")}</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">{SCOPES.map((s) => <label key={s} className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-ax-accent" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />
              <span>{t(`scopeNames.${slug(s)}`)} <code className="text-xs text-ax-muted">{s}</code></span></label>)}</div></fieldset>
          <div className="flex items-center gap-3"><button type="submit" className={btn} disabled={busy || !scopes.length || !name.trim()}>{t("create")}</button>{failed && <p role="alert" className="text-ax-danger">{t("error")}</p>}</div>
        </form>}
        {created?.token && <div role="status" className="mt-5 rounded-ax border border-ax-accent/50 bg-ax-accent/10 p-4"><p className="font-medium">{t("copyNow", { name: created.name })}</p><CopyLine value={created.token} /></div>}
      </section>
      {!data ? <Pending error={error} /> : !data.length ? <p className="text-sm text-ax-muted">{t("empty")}</p> : (
        <ul className={`${card} divide-y divide-ax-border text-sm`}>
          {data.map((x) => {
            const expired = !!x.expiresAt && new Date(x.expiresAt) < now;
            return (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{x.name} <code className="font-normal text-ax-muted">axn_…{x.hint}</code></p>
                  <p className="text-ax-muted">{x.scopes.map((s) => t(`scopeNames.${slug(s)}`)).join(" · ")}</p>
                  <p className="text-xs text-ax-muted">{t("by", { name: x.createdBy ?? "—", when: date(x.createdAt) })} · {x.lastUsedAt ? t("lastUsed", { when: format.relativeTime(new Date(x.lastUsedAt), now) }) : t("neverUsed")} · <span className={expired ? "text-ax-danger" : ""}>{x.expiresAt ? t(expired ? "expired" : "expires", { when: date(x.expiresAt) }) : t("never")}</span></p>
                </div>
                {!me.support && <button type="button" className={`${ghostBtn} text-ax-danger`} disabled={busy} onClick={() => revoke(x)}>{t("revoke")}</button>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
