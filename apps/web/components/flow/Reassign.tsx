"use client";

import { Hand, UserRoundPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { card } from "@/components/desk/ui";
import { fieldCls, secondaryBtn } from "@/components/desk/ticket/parts";
import type { Person, Team } from "@/lib/desk/api";
import { flowApi, type FlowTask } from "@/lib/flow";
import { TASK_ROLES } from "@/lib/flow-editor";
import { useResource } from "./common";

/** Assumir a tarefa ou passar para pessoa, equipe ou papel. `left` = saiu das minhas mãos. */
export function Reassign({ x, onDone, onError }: { x: FlowTask; onDone: (left: boolean) => Promise<unknown>; onError: (e: unknown) => void }) {
  const t = useTranslations("flow.tasks");
  const tr = useTranslations("app.roles");
  const me = useMe();
  const people = (useResource<Person[]>("people").data ?? []).filter((p) => p.role !== "requester" && p.identityId !== x.assigneeId && p.identityId !== me.identity.id);
  const teams = (useResource<Team[]>("teams").data ?? []).filter((g) => g.id !== x.assigneeTeamId);
  const [to, setTo] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(target: string) {
    setBusy(true);
    try { await flowApi.reassign(x.id, target, target === "me" ? undefined : comment); setTo(""); setComment(""); await onDone(target !== "me"); } catch (e) { onError(e); }
    setBusy(false);
  }
  return (
    <section className={`${card} p-5 text-sm`}>
      <h2 className="font-semibold">{t("reassign")}</h2>
      {x.assigneeId !== me.identity.id && !x.ownRequest && <button type="button" disabled={busy} className={`${secondaryBtn} mt-3 w-full justify-center`} onClick={() => send("me")}><Hand aria-hidden className="size-4" />{t("take")}</button>}
      <div className="mt-3 grid gap-2">
        <select className={fieldCls} aria-label={t("reassignTo")} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{t("reassignTo")}</option>
          {people.length > 0 && <optgroup label={t("people")}>{people.map((p) => <option key={p.identityId} value={p.identityId}>{p.name}</option>)}</optgroup>}
          {teams.length > 0 && <optgroup label={t("teams")}>{teams.map((g) => <option key={g.id} value={`team:${g.id}`}>{g.name}</option>)}</optgroup>}
          <optgroup label={t("roles")}>{TASK_ROLES.filter((r) => r !== x.assigneeRole).map((r) => <option key={r} value={r}>{tr(r)}</option>)}</optgroup>
        </select>
        {to && <><textarea className={`${fieldCls} min-h-16`} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("reassignWhy")} aria-label={t("reassignWhy")} />
          <button type="button" disabled={busy} className={`${secondaryBtn} justify-self-start`} onClick={() => send(to)}><UserRoundPlus aria-hidden className="size-4" />{t("reassignSend")}</button></>}
      </div>
    </section>
  );
}
