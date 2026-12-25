"use client";

import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useUpdateMe } from "@/components/desk/AppShell";
import { btn, input } from "@/components/desk/ui";
import { Skeleton } from "@/components/ui/primitives";
import { PHONE, type Account } from "@/lib/account";
import { api } from "@/lib/desk/api";
import { AvatarEditor } from "./AvatarEditor";
import { Feedback, Section, type Msg } from "./Feedback";

export function useAccount() {
  const [account, setAccount] = useState<Account | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.get<Account>("account").then((a) => alive && setAccount(a), () => alive && setFailed(true));
    return () => { alive = false; };
  }, []);
  return { account, setAccount, failed };
}

/** Minha conta: o que a pessoa muda (foto, nome, telefone) e o que é da empresa, só para ler. */
export function MyAccount() {
  const t = useTranslations("account.profile");
  const tp = useTranslations("account.photo");
  const { account, failed } = useAccount();
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="mb-5 mt-1 text-sm text-ax-muted">{t("lead")}</p>
      <Section title={tp("title")}><AvatarEditor /></Section>
      {failed ? <p role="alert" className="text-sm text-ax-danger">{t("loadError")}</p>
        : account ? <Details account={account} /> : <Skeleton className="h-64 w-full" />}
    </>
  );
}

function Details({ account }: { account: Account }) {
  const t = useTranslations("account.profile");
  const update = useUpdateMe();
  const contact = account.contact;
  const [name, setName] = useState(account.name);
  const [phone, setPhone] = useState(contact?.phone ?? "");
  const [msg, setMsg] = useState<Msg>({});
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault(); setMsg({});
    if (name.trim().length < 2) return setMsg({ err: t("invalidName") });
    if (contact && phone.trim() && !PHONE.test(phone.trim())) return setMsg({ err: t("invalidPhone") });
    setBusy(true);
    try {
      await api.patch("account", { name: name.trim(), ...(contact ? { phone: phone.trim() } : {}) });
      update({ name: name.trim() });
      setMsg({ ok: t("saved") });
    } catch { setMsg({ err: t("error") }); }
    setBusy(false);
  }

  const locked = (label: string, value: string | null | undefined, hint: string): ReactNode => (
    <div className="grid content-start gap-1 text-sm">
      <span className="flex items-center gap-1.5">{label}<Lock aria-hidden className="size-3 text-ax-subtle" /></span>
      <input className={`${input} text-ax-muted`} readOnly aria-label={label} value={value || t("notInformed")} />
      <span className="text-xs text-ax-muted">{hint}</span>
    </div>
  );
  return (
    <Section title={t("title")}>
      <form onSubmit={save} noValidate className="grid gap-4 sm:grid-cols-2">
        <label className="grid content-start gap-1 text-sm">{t("name")}
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" required />
        </label>
        <label className="grid content-start gap-1 text-sm">{t("phone")}
          <input className={input} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} autoComplete="tel" disabled={!contact} />
          <span className="text-xs text-ax-muted">{contact ? t("phoneHint") : t("phoneUnavailable")}</span>
        </label>
        {locked(t("email"), account.email, t("emailLocked"))}
        {contact && locked(t("company"), contact.clientName, t("locked"))}
        {contact && locked(t("jobTitle"), contact.jobTitle, t("locked"))}
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button className={btn} type="submit" disabled={busy}>{busy ? t("saving") : t("save")}</button>
          <Feedback msg={msg} />
        </div>
      </form>
    </Section>
  );
}
