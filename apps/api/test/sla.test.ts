import { describe, expect, it } from "vitest";
import { addBusinessMinutes, businessMinutesBetween, computeDueDates, type Calendar } from "../dist/desk/sla.js";

const comercial: Calendar = {
  timezone: "America/Sao_Paulo",
  hours: { mon: [["08:00", "12:00"], ["13:00", "18:00"]], tue: [["08:00", "18:00"]], wed: [["08:00", "18:00"]], thu: [["08:00", "18:00"]], fri: [["08:00", "18:00"]] },
  holidays: ["2026-12-25"],
};

describe("SLA em horas úteis", () => {
  it("24x7 soma direto", () => {
    expect(addBusinessMinutes(new Date("2026-12-21T10:00:00Z"), 90).toISOString()).toBe("2026-12-21T11:30:00.000Z");
  });

  it("respeita almoço e fim do expediente (São Paulo, UTC-3)", () => {
    // Segunda 11:00 local + 120 min úteis: 11-12 (60) + 13-14 (60) = 14:00 local = 17:00Z
    expect(addBusinessMinutes(new Date("2026-12-21T14:00:00Z"), 120, comercial).toISOString()).toBe("2026-12-21T17:00:00.000Z");
    // Segunda 17:30 local + 60 min: 30 hoje + 30 na terça a partir das 08:00 = terça 08:30 local
    expect(addBusinessMinutes(new Date("2026-12-21T20:30:00Z"), 60, comercial).toISOString()).toBe("2026-12-22T11:30:00.000Z");
  });

  it("pula fim de semana e feriado", () => {
    // Quinta 24/12 17:00 local + 120 min: 60 na quinta; sexta 25 é feriado; sábado e domingo fechados;
    // segunda 28 às 08:00 + 60 = 09:00 local = 12:00Z
    expect(addBusinessMinutes(new Date("2026-12-24T20:00:00Z"), 120, comercial).toISOString()).toBe("2026-12-28T12:00:00.000Z");
  });

  it("abertura fora do expediente começa a contar na próxima janela", () => {
    // Sábado 10:00 local + 30 min -> segunda 08:30 local
    expect(addBusinessMinutes(new Date("2026-12-19T13:00:00Z"), 30, comercial).toISOString()).toBe("2026-12-21T11:30:00.000Z");
  });

  it("sem meta, sem prazo", () => {
    expect(computeDueDates(new Date(), null)).toEqual({ firstResponseDueAt: null, resolutionDueAt: null });
  });

  it("minutos úteis entre dois instantes: o inverso da soma", () => {
    // Sexta 18/12 17:00 a segunda 21/12 09:00 (local): 60 na sexta + 60 na segunda
    expect(businessMinutesBetween(new Date("2026-12-18T20:00:00Z"), new Date("2026-12-21T12:00:00Z"), comercial)).toBe(120);
    // Quinta 24/12 19:00 a segunda 28/12 07:00: só feriado, fim de semana e fora de hora
    expect(businessMinutesBetween(new Date("2026-12-24T22:00:00Z"), new Date("2026-12-28T10:00:00Z"), comercial)).toBe(0);
    expect(businessMinutesBetween(new Date("2026-12-21T10:00:00Z"), new Date("2026-12-21T11:30:00Z"))).toBe(90);
    expect(businessMinutesBetween(new Date("2026-12-21T12:00:00Z"), new Date("2026-12-21T11:00:00Z"), comercial)).toBe(0);
    const start = new Date("2026-12-21T14:00:00Z");
    expect(businessMinutesBetween(start, addBusinessMinutes(start, 1234, comercial), comercial)).toBe(1234);
  });
});
