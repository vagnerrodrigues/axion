import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildReport, type PeriodRow } from "../dist/ops/report.js";
import {
  authorizersFor, contingencyAuthorizer, fetchSefazPage, parseBrasiliaDate, parseSefazPage, primaryAuthorizer, SefazParseError, ufsServedBy,
} from "../dist/ops/sefaz.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("portal da NF-e: leitura da tabela de disponibilidade", () => {
  it("lê autorizadores, serviços, estados e a hora da verificação (Brasília)", () => {
    const s = parseSefazPage(fixture("sefaz-ok.html"));
    expect(s.checkedAt?.toISOString()).toBe("2026-12-21T01:36:30.000Z");
    const authorizers = [...new Set(s.cells.map((c) => c.authorizer))];
    expect(authorizers).toEqual(["AM", "BA", "GO", "MG", "MS", "MT", "PE", "PR", "RS", "SP", "SVAN", "SVRS", "SVC-AN", "SVC-RS"]);
    expect(s.cells.filter((c) => c.authorizer === "SP").map((c) => c.service)).toEqual([
      "authorization", "authorization_result", "disablement", "protocol_query", "service_status", "registry_query", "event_reception",
    ]);
    // célula vazia = serviço não oferecido (SVC-RS não tem inutilização nem consulta cadastro)
    expect(s.cells.filter((c) => c.authorizer === "SVC-RS").map((c) => c.service)).not.toContain("disablement");
    expect(s.cells.find((c) => c.authorizer === "SVAN" && c.service === "registry_query")).toBeUndefined();
    expect(s.cells.every((c) => c.status === "green")).toBe(true);
    expect(s.avgTimes).toEqual({});
  });

  it("entende acentos escritos como entidades HTML (como o servidor do portal envia)", () => {
    const s = parseSefazPage(fixture("sefaz-entities.html"));
    expect(s.checkedAt?.toISOString()).toBe("2026-12-21T01:36:30.000Z");
    expect([...new Set(s.cells.map((c) => c.service))]).toEqual([
      "authorization", "authorization_result", "disablement", "protocol_query", "service_status", "registry_query", "event_reception",
    ]);
    expect(s.cells.every((c) => c.status === "green")).toBe(true);
    expect(s.cells).toHaveLength(14 * 7 - 4);
  });

  it("reconhece amarelo, vermelho e o tempo médio", () => {
    const s = parseSefazPage(fixture("sefaz-degraded.html"));
    const get = (a: string, sv: string) => s.cells.find((c) => c.authorizer === a && c.service === sv)?.status;
    expect(get("SP", "authorization")).toBe("yellow");
    expect(get("SVRS", "authorization")).toBe("red");
    expect(get("SVRS", "authorization_result")).toBe("red");
    expect(get("MG", "authorization")).toBe("green");
    expect(s.avgTimes).toEqual({ SP: "350" });
  });

  it("falha de forma explícita quando a página muda de formato", () => {
    expect(() => parseSefazPage("<html><body>manutenção</body></html>")).toThrow(SefazParseError);
    expect(() => parseSefazPage('<table id="gdvDisponibilidade2"><tr><th>Outra</th></tr></table>')).toThrow(SefazParseError);
  });

  it("data de Brasília", () => {
    expect(parseBrasiliaDate("Última Verificação: 01/02/2027 08:05:00")?.toISOString()).toBe("2027-02-01T11:05:00.000Z");
    expect(parseBrasiliaDate("sem data")).toBeNull();
  });
});

describe("mapa UF → autorizador", () => {
  it("autorizador normal e de contingência", () => {
    expect(primaryAuthorizer("SP")).toBe("SP");
    expect(contingencyAuthorizer("SP")).toBe("SVC-AN");
    expect(primaryAuthorizer("SC")).toBe("SVRS");
    expect(primaryAuthorizer("MA")).toBe("SVAN");
    expect(contingencyAuthorizer("MA")).toBe("SVC-RS");
    expect(contingencyAuthorizer("PR")).toBe("SVC-RS");
    expect(ufsServedBy("SVRS")).toEqual(["AC", "AL", "AP", "CE", "DF", "ES", "PA", "PB", "PI", "RJ", "RN", "RO", "RR", "SC", "SE", "TO"]);
    expect(ufsServedBy("SVC-RS")).toEqual(["AM", "BA", "GO", "MA", "MS", "MT", "PE", "PR"]);
    expect([...authorizersFor(["SP", "SC"])!].sort()).toEqual(["SP", "SVC-AN", "SVRS"]);
    expect(authorizersFor([])).toBeNull();
  });
});

describe("painel: disponibilidade, linha do tempo e incidentes", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  const h = (n: number) => new Date(now.getTime() - n * 3_600_000);
  const p = (authorizer: string, service: string, status: PeriodRow["status"], from: number, to: number | null, seen = 0): PeriodRow =>
    ({ authorizer, service, status, startedAt: h(from), endedAt: to === null ? null : h(to), lastSeenAt: to === null ? h(seen) : h(to) });

  it("calcula disponibilidade só sobre o tempo com coleta e marca o estado atual", () => {
    const periods = [
      p("SP", "authorization", "green", 30, 6), p("SP", "authorization", "red", 6, 5), p("SP", "authorization", "green", 5, null),
      p("SP", "service_status", "yellow", 1, null),
      p("MG", "authorization", "green", 30, null, 2), // coletor parado há 2 h
    ];
    const poll = { polledAt: h(0), sourceCheckedAt: h(0), ok: true, error: null, avgTimes: { SP: "120" } };
    const r = buildReport(periods, poll, poll, now);
    const sp = r.authorizers.find((a) => a.code === "SP")!;
    expect(sp.overall).toBe("yellow");
    expect(sp.services.authorization).toEqual({ status: "green", since: h(5).toISOString() });
    expect(sp.uptime.h24.red).toBeCloseTo(1 / 24, 5);
    expect(sp.uptime.h24.coveredMinutes).toBe(24 * 60);
    expect(sp.avgTime).toBe("120");
    expect(sp.timeline).toHaveLength(48);
    expect(sp.timeline[47]).toBe("yellow");
    expect(sp.timeline.filter((b) => b === "red").length).toBeGreaterThanOrEqual(2);
    const mg = r.authorizers.find((a) => a.code === "MG")!;
    expect(mg.uptime.h24.coveredMinutes).toBe(22 * 60);
    expect(mg.timeline.slice(-3)).toEqual(["none", "none", "none"]);
    expect(r.incidents.map((i) => [i.authorizer, i.status, i.minutes, i.services])).toEqual([
      ["SP", "yellow", 60, ["service_status"]], ["SP", "red", 60, ["authorization"]],
    ]);
    expect(r.stale).toBe(false);
  });

  it("agrupa serviços que caíram juntos numa ocorrência só", () => {
    const periods = [p("BA", "authorization", "red", 3, 2), p("BA", "disablement", "red", 3, 1), p("BA", "authorization_result", "red", 3, null)];
    const r = buildReport(periods, null, null, now);
    expect(r.incidents).toEqual([{
      authorizer: "BA", status: "red", services: ["authorization", "authorization_result", "disablement"],
      startedAt: h(3).toISOString(), endedAt: null, minutes: 180,
    }]);
  });

  it("filtra por UF (normal + contingência) e avisa coleta parada", () => {
    const periods = [p("SP", "authorization", "green", 2, null), p("SVRS", "authorization", "red", 2, null), p("SVC-AN", "authorization", "green", 2, null)];
    const old = { polledAt: h(1), sourceCheckedAt: null, ok: true, error: null, avgTimes: {} };
    const r = buildReport(periods, old, old, now, ["SP"]);
    expect(r.authorizers.map((a) => a.code)).toEqual(["SP", "SVC-AN"]);
    expect(r.incidents).toEqual([]);
    expect(r.stale).toBe(true);
  });
});

describe("download do portal", () => {
  it("segue o redirecionamento de detecção de cookie devolvendo o cookie", async () => {
    const calls: { url: string; cookie: string | null }[] = [];
    const fake = async (url: string, headers: Record<string, string>) => {
      const cookie = headers.Cookie ?? null;
      calls.push({ url, cookie });
      if (!cookie) return { status: 302, headers: { location: "/portal/disponibilidade.aspx?AspxAutoDetectCookieSupport=1", "set-cookie": ["AspxAutoDetectCookieSupport=1; path=/"] }, body: "" };
      return { status: 200, headers: {}, body: "<html>ok</html>" };
    };
    const html = await fetchSefazPage("https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx", 5000, fake);
    expect(html).toBe("<html>ok</html>");
    expect(calls).toEqual([
      { url: "https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx", cookie: null },
      { url: "https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx?AspxAutoDetectCookieSupport=1", cookie: "AspxAutoDetectCookieSupport=1" },
    ]);
  });

  it("não segue redirecionamento para http nem aceita erro HTTP", async () => {
    await expect(fetchSefazPage("https://x.test/", 5000, async () => ({ status: 302, headers: { location: "http://x.test/" }, body: "" }))).rejects.toThrow("non-https");
    await expect(fetchSefazPage("https://x.test/", 5000, async () => ({ status: 503, headers: {}, body: "" }))).rejects.toThrow("HTTP 503");
  });
});
