import type { OpsService } from "../../ops/ops.js";

const STATES = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

/** Os nomes que as pessoas usam (e que o reconhecimento de voz escreve) ficam na descrição, para o modelo ligar o pedido à ferramenta. */
export const SEFAZ_DESCRIPTION = "Situação agora da nota fiscal eletrônica por estado, no monitor do AXION. Use sempre que perguntarem por SEFAZ, NF-e, NFe, NFi, nota fiscal (emissão ou autorização), disponibilidade, instabilidade, contingência ou se está fora do ar. Se last_poll for nulo ou stale for true, o dado não é atual: diga isso.";

/** "sp e mg", "SP,MG" ou "todos": fica só o que é sigla de estado; nada reconhecido = todos. */
export const parseStates = (s?: string) => [...new Set((s ?? "").toUpperCase().split(/[^A-Z]+/).filter((u) => STATES.includes(u)))].join(",");

/** Resumo curto (cabe no modelo pequeno): quem está com problema e quem está normal. */
export function sefazSummary(r: Awaited<ReturnType<OpsService["sefaz"]>>) {
  const bad = r.authorizers.filter((a) => a.overall !== "green");
  const asked = r.filterUfs.length ? r.filterUfs : STATES;
  return {
    last_poll: r.lastPoll && { at: r.lastPoll.polledAt, ok: r.lastPoll.ok }, stale: r.stale,
    with_problems: bad.map((a) => ({
      authorizer: a.code, kind: a.kind, states: a.ufs.filter((u) => asked.includes(u)), overall: a.overall,
      services: Object.entries(a.services).filter(([, s]) => s.status !== "green").map(([service, s]) => ({ service, status: s.status, since: s.since })),
    })),
    normal_states: asked.filter((u) => r.authorizers.some((a) => a.ufs.includes(u)) && !bad.some((a) => a.ufs.includes(u))),
  };
}
