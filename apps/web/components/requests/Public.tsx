"use client";

import { CircleCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { input } from "@/components/desk/ui";
import { CopyLine } from "@/components/flow/HookPanel";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { Skeleton } from "@/components/ui/primitives";
import { useRouter } from "@/i18n/navigation";
import { ApiError } from "@/lib/desk/api";
import { publicRequests, trackedCase, type RequestForm } from "@/lib/requests";
import { CaseScreen, RequestFormBody, Unavailable } from "./Requests";

/** Moldura das páginas sem login: o nome da organização em cima, sem nada da área da equipe. */
function Frame({ organization, children, wide }: { organization?: string; children: ReactNode; wide?: boolean }) {
  const t = useTranslations("requests.public");
  const width = wide ? "max-w-4xl" : "max-w-3xl";
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-ax-border"><div className={`mx-auto flex ${width} items-center gap-4 px-4 py-4`}><p className="min-w-0 flex-1 truncate font-semibold">{organization}</p><LocaleSwitcher /></div></header>
      <main className={`mx-auto w-full ${width} flex-1 px-4 py-8`}>{children}</main>
      <footer className={`mx-auto flex w-full ${width} items-center justify-end gap-2 px-4 pb-6 text-xs text-ax-subtle opacity-70`}>{t("poweredBy")} <AxionLogo size={18} /></footer>
    </div>
  );
}

/** Pedido por link público: quem abre se identifica e preenche o formulário do processo. */
export function PublicRequest() {
  const { key } = useParams<{ key: string }>();
  const t = useTranslations("requests");
  const router = useRouter();
  const http = useMemo(() => publicRequests(key), [key]);
  const [state, setState] = useState<{ f?: RequestForm; error?: string }>({});
  useEffect(() => { let a = true; http.form().then((f) => a && setState({ f }), (e) => a && setState({ error: e instanceof ApiError ? e.code : "error" })); return () => { a = false; }; }, [http]);
  const { f, error } = state;
  const star = <span aria-hidden className="text-ax-accent"> *</span>;
  const who = (
    <fieldset className="grid gap-4 border-b border-ax-border pb-6 text-sm sm:grid-cols-2"><legend className="mb-3 font-semibold">{t("public.who")}</legend>
      <label className="grid gap-1.5"><span className="font-medium">{t("public.name")}{star}</span><input className={input} name="name" required minLength={2} maxLength={160} autoComplete="name" /></label>
      <label className="grid gap-1.5"><span className="font-medium">{t("public.email")}{star}</span><input className={input} name="email" type="email" required maxLength={320} autoComplete="email" /></label>
      <label className="grid gap-1.5 sm:col-span-2"><span className="font-medium">{t("public.company")}</span><input className={input} name="company" maxLength={200} autoComplete="organization" /></label>
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" />
    </fieldset>
  );
  return (
    <Frame organization={f?.organization}>
      {error ? <Unavailable code={error} /> : !f ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : <>
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">{f.name}</h1>
        {f.description && <p className="mb-5 whitespace-pre-wrap text-sm text-ax-muted">{f.description}</p>}
        <RequestFormBody f={f} files={http.files} extra={who} send={async (data, form) => {
          const v = (k: string) => String(form.get(k) ?? "").trim();
          const r = await http.start({ name: v("name"), email: v("email"), company: v("company") || undefined, website: v("website") || undefined, data });
          router.replace(`/track/${r.token}?new=1`);
        }} /></>}
    </Frame>
  );
}

/** Acompanhamento sem conta: o endereço é a credencial. */
export function PublicTrack() {
  const { token } = useParams<{ token: string }>();
  const fresh = useSearchParams().get("new") === "1";
  const locale = useLocale();
  const t = useTranslations("requests.public");
  const source = useMemo(() => trackedCase(token), [token]);
  const [organization, setOrganization] = useState<string>();
  // O nome da organização vem junto com o caso.
  const named = useMemo(() => ({ ...source, get: async () => { const c = await source.get(); setOrganization(c.organization); return c; } }), [source]);
  return (
    <Frame organization={organization} wide>
      <CaseScreen source={named} banner={(c) => fresh && (
        <section role="status" className="mb-6 rounded-ax-xl border border-ax-success/40 bg-ax-success/10 p-5 text-sm">
          <h2 className="flex items-center gap-2 text-base font-semibold"><CircleCheck aria-hidden className="size-5 text-ax-success" />{t("sent")}</h2>
          {c.message && <p className="mt-2 whitespace-pre-wrap">{c.message}</p>}
          <p className="mt-2">{t("keep")}</p><CopyLine value={`${location.origin}/${locale}/track/${token}`} />
        </section>)} />
    </Frame>
  );
}
