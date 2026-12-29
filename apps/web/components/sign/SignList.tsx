"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { btn, card, Empty, input, Page } from "@/components/desk/ui";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";
import type { SignRow, SignStatus } from "@/lib/sign";
import { StatusPill } from "./StatusPill";

const FILTERS: SignStatus[] = ["draft", "pending", "completed", "refused", "expired", "cancelled"];

export function SignList() {
  const t = useTranslations("sign.list");
  const ts = useTranslations("sign.status");
  const format = useFormatter();
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<{ items: SignRow[]; mail: boolean } | "error" | null>(null);
  const [filter, setFilter] = useState<SignStatus | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.get<{ items: SignRow[]; mail: boolean }>("sign/documents").then((r) => alive && setData(r), () => alive && setData("error"));
    return () => { alive = false; };
  }, []);

  async function upload(f: File) {
    setBusy(true); setError(null);
    try {
      const r = await api.upload<{ id: string }>(`sign/documents?name=${encodeURIComponent(f.name.slice(0, 200))}`, f);
      router.push(`/documents/${r.id}`);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      setError(code === "invalid_pdf" ? t("invalidPdf") : code === "file_too_large" ? t("tooLarge") : t("error"));
      setBusy(false);
    }
  }

  const items = data && data !== "error" ? data.items.filter((d) => !filter || d.status === filter) : [];

  return (
    <Page title={t("title")} actions={
      <>
        <input ref={file} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
        <button type="button" className={btn} disabled={busy} onClick={() => file.current?.click()}>{busy ? t("uploading") : t("new")}</button>
      </>
    }>
      <p className="mb-4 max-w-2xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-3 text-sm text-ax-danger">{error}</p>}
      {data && data !== "error" && !data.mail && <p className={`${card} mb-4 p-3 text-sm text-ax-warning`}>{t("noMail")}</p>}
      {data === null ? <Empty>{t("loading")}</Empty> : data === "error" ? <Empty>{t("error")}</Empty> : !data.items.length ? <Empty>{t("empty")}</Empty> : (
        <>
          <select aria-label={t("filter")} className={`${input} mb-3 max-w-56`} value={filter} onChange={(e) => setFilter(e.target.value as SignStatus | "")}>
            <option value="">{t("all")}</option>
            {FILTERS.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
          </select>
          <ul className={`${card} divide-y divide-ax-border`}>
            {items.map((d) => (
              <li key={d.id}>
                <Link href={`/documents/${d.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-ax-surface-2">
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block truncate font-medium">{d.title}</span>
                    <span className="block truncate text-xs text-ax-muted">{[d.clientName, format.dateTime(new Date(d.createdAt), { dateStyle: "short" })].filter(Boolean).join(" · ")}</span>
                  </span>
                  {d.total > 0 && <span className="text-xs tabular-nums text-ax-muted">{t("progress", { signed: d.signed, total: d.total })}</span>}
                  <StatusPill status={d.status} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Page>
  );
}
