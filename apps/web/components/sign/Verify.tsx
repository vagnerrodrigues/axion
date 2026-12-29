"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { btn, card, input } from "@/components/desk/ui";
import { publicApi } from "@/lib/desk/api";
import { sha256Hex, type Verification } from "@/lib/sign";
import { PublicFrame } from "./PublicFrame";
import { StatusPill } from "./StatusPill";

/** Qualquer pessoa confere um documento pelo código impresso; o arquivo comparado não sai do computador. */
export function Verify() {
  const t = useTranslations("sign.verify");
  const ta = useTranslations("sign.action");
  const format = useFormatter();
  const [code, setCode] = useState("");
  const [data, setData] = useState<Verification | "none" | null>(null);
  const [match, setMatch] = useState<"signed" | "original" | "no" | null>(null);

  const search = (value: string) =>
    publicApi.get<Verification>(`public/sign/verify/${encodeURIComponent(value)}`).then(setData, () => setData("none"));
  useEffect(() => {
    const value = decodeURIComponent(location.hash.slice(1));
    if (!value) return;
    void Promise.resolve().then(() => { setCode(value); return search(value); });
  }, []);

  async function compare(f: File) {
    if (!data || data === "none") return;
    const hash = await sha256Hex(await f.arrayBuffer());
    setMatch(hash === data.signedSha256 ? "signed" : hash === data.sha256 ? "original" : "no");
  }

  return (
    <PublicFrame title={t("title")}>
      <form className={`${card} flex flex-wrap gap-2 p-5`} onSubmit={(e: FormEvent) => { e.preventDefault(); if (!code.trim()) return; setData(null); setMatch(null); void search(code.trim()); }}>
        <input className={`${input} max-w-80 uppercase`} required maxLength={40} aria-label={t("code")} placeholder={t("code")} value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className={btn}>{t("search")}</button>
      </form>
      {data === "none" && <section className={`${card} p-5 text-sm`} role="status">{t("notFound")}</section>}
      {data && data !== "none" && (
        <section className={`${card} space-y-3 p-5 text-sm`}>
          <div className="flex flex-wrap items-center gap-3"><h1 className="text-lg font-semibold">{data.title}</h1><StatusPill status={data.status} /></div>
          <p className="text-ax-muted">{data.organization}</p>
          <ul className="space-y-1">
            {data.signers.map((s, i) => <li key={i}>{s.name} · {ta(s.action)} · {s.signedAt ? format.dateTime(new Date(s.signedAt), { dateStyle: "short", timeStyle: "medium" }) : t("notSigned")}</li>)}
          </ul>
          <p className={data.trailValid ? "text-ax-success" : "text-ax-danger"}>{data.trailValid ? t("trailOk") : t("trailBroken")}</p>
          <label className="grid gap-1">{t("compare")}
            <input type="file" accept="application/pdf,.pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) void compare(f); }} />
          </label>
          {match && <p role="status" className={match === "no" ? "text-ax-danger" : "text-ax-success"}>{t(`match.${match}`)}</p>}
          <p className="break-all text-xs text-ax-muted">SHA-256: {data.signedSha256 ?? data.sha256}</p>
        </section>
      )}
    </PublicFrame>
  );
}
