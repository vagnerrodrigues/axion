"use client";

import type { ReactNode } from "react";
import { card } from "@/components/desk/ui";

export type Msg = { ok?: string; err?: string };

/** Resultado de um salvamento, anunciado para leitor de tela. */
export const Feedback = ({ msg }: { msg: Msg }) =>
  msg.err ? <p role="alert" className="text-sm text-ax-danger">{msg.err}</p>
    : <p role="status" className="text-sm text-ax-success empty:hidden">{msg.ok}</p>;

export const Section = ({ id, title, lead, children }: { id?: string; title: string; lead?: string; children: ReactNode }) => (
  <section id={id} className={`${card} mb-5 scroll-mt-24 p-5`}>
    <h2 className="text-base font-semibold">{title}</h2>
    {lead && <p className="mt-1 text-sm text-ax-muted">{lead}</p>}
    <div className="mt-4">{children}</div>
  </section>
);
