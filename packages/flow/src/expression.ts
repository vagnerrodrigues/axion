/**
 * Avaliador seguro de condições de gateway. Nunca usa eval/Function.
 * Gramática: or := and ('||' and)* ; and := not ('&&' not)* ; not := '!' not | cmp
 * cmp := value (('=='|'!='|'>'|'>='|'<'|'<=') value)? ; value := número | "texto" | 'texto' | true | false | null | caminho | '(' or ')'
 * caminho := identificador ('.' identificador)*  — lido das variáveis da instância.
 */
import type { Variables } from "./model.js";

type Tok = { t: "num" | "str" | "id" | "op" | "lp" | "rp"; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (c === "(") { out.push({ t: "lp", v: c }); i++; continue; }
    if (c === ")") { out.push({ t: "rp", v: c }); i++; continue; }
    const two = src.slice(i, i + 2);
    if (["==", "!=", ">=", "<=", "&&", "||"].includes(two)) { out.push({ t: "op", v: two }); i += 2; continue; }
    if ([">", "<", "!"].includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new Error("texto sem fechamento na expressão");
      out.push({ t: "str", v: src.slice(i + 1, end) }); i = end + 1; continue;
    }
    const num = /^-?\d+(\.\d+)?/.exec(src.slice(i));
    if (num) { out.push({ t: "num", v: num[0] }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i));
    if (id) { out.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
    throw new Error(`caractere inválido na expressão: ${c}`);
  }
  return out;
}

const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

export function lookup(vars: Variables, path: string): unknown {
  let cur: unknown = vars;
  for (const part of path.split(".")) {
    if (FORBIDDEN.has(part)) throw new Error("caminho proibido na expressão");
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Texto com {{caminho}} trocado pelo valor das variáveis. Caminho que não existe vira vazio. */
export function render(template: string, vars: Variables): string {
  return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\}\}/g, (_, path: string) => {
    const v = lookup(vars, path);
    return v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

export function evaluate(expression: string, vars: Variables): boolean {
  const body = expression.trim().replace(/^\$\{/, "").replace(/\}$/, "");
  const toks = tokenize(body);
  let p = 0;
  const peek = () => toks[p];
  const take = () => toks[p++];

  const value = (): unknown => {
    const tk = take();
    if (!tk) throw new Error("expressão incompleta");
    if (tk.t === "lp") { const v = or(); if (take()?.t !== "rp") throw new Error("parêntese sem fechamento"); return v; }
    if (tk.t === "num") return Number(tk.v);
    if (tk.t === "str") return tk.v;
    if (tk.t === "id") {
      if (tk.v === "true") return true;
      if (tk.v === "false") return false;
      if (tk.v === "null") return null;
      return lookup(vars, tk.v);
    }
    throw new Error(`token inesperado: ${tk.v}`);
  };
  const cmp = (): unknown => {
    const left = value();
    const op = peek();
    if (op?.t === "op" && ["==", "!=", ">", ">=", "<", "<="].includes(op.v)) {
      take();
      const right = value();
      // Campo vazio não é zero: comparação de ordem com ele nunca vale.
      if (op.v !== "==" && op.v !== "!=" && (left === null || left === undefined || right === null || right === undefined)) return false;
      switch (op.v) {
        case "==": return left === right;
        case "!=": return left !== right;
        case ">": return (left as number) > (right as number);
        case ">=": return (left as number) >= (right as number);
        case "<": return (left as number) < (right as number);
        default: return (left as number) <= (right as number);
      }
    }
    return left;
  };
  const not = (): unknown => {
    if (peek()?.t === "op" && peek()!.v === "!") { take(); return !not(); }
    return cmp();
  };
  const and = (): unknown => {
    let v = not();
    while (peek()?.v === "&&") { take(); const r = not(); v = Boolean(v) && Boolean(r); }
    return v;
  };
  const or = (): unknown => {
    let v = and();
    while (peek()?.v === "||") { take(); const r = and(); v = Boolean(v) || Boolean(r); }
    return v;
  };
  const result = or();
  if (p !== toks.length) throw new Error("sobrou texto na expressão");
  return Boolean(result);
}
