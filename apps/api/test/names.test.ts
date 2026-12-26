import { describe, expect, it } from "vitest";
import { nameGuard } from "../src/ai/assistant/names.js";

const stream = (guard: ReturnType<typeof nameGuard>, parts: string[]) => parts.map((p) => guard.push(p)).join("") + guard.end();

describe("nome da pessoa na resposta", () => {
  it.each(["Camila", "Vagner", "Lívia", "Ana"])("tira o plural de %s", (name) => {
    const guard = nameGuard([`${name} Souza`], () => "");
    expect(guard.fix(`Oi, ${name}s! Tudo certo, ${name}?`)).toBe(`Oi, ${name}! Tudo certo, ${name}?`);
  });

  it("conserta também com o nome partido entre dois pedaços", () => {
    expect(stream(nameGuard(["Camila"], () => ""), ["Oi, Cam", "ila", "s", ", vi aqui"])).toBe("Oi, Camila, vi aqui");
  });

  it("cuida do nome da assistente e não mexe em nome que termina em s", () => {
    expect(nameGuard(["Carlos", "Lívia"], () => "").fix("Carlos, aqui é a Lívias.")).toBe("Carlos, aqui é a Lívia.");
  });

  it("preserva outra pessoa que se chama mesmo assim", () => {
    expect(nameGuard(["Marco"], () => '{"responsavel":"Marcos Lima"}').fix("O chamado está com Marcos.")).toBe("O chamado está com Marcos.");
  });
});
