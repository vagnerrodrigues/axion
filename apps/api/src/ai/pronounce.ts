export interface Pronunciation { from: string; to: string }

/** Para a voz local em português, que lê inglês como se escreve. A organização pode trocar cadastrando o mesmo termo. */
export const LOCAL_DEFAULTS: Pronunciation[] = Object.entries({
  "Prime One": "Práime Uan", "Business One": "Bízness Uan", "Service Layer": "Sérvis Lêier", "Vagner": "Vágner",
  dashboard: "déxi bord", ticket: "tíquet", tickets: "tíquets", login: "lóguin", logout: "logáut", software: "sófti uér", hardware: "rárd uér",
  "e-mail": "i mêil", online: "on láin", offline: "óf láin", cloud: "cláud", update: "ãp dêit", feedback: "fíd béqui", backup: "béc ãp",
  firewall: "fáier uól", deploy: "diplói", business: "bízness", workflow: "uôrk flôu", Windows: "Uíndous",
}).map(([from, to]) => ({ from, to }));

/** Troca, só no que vai ser falado, palavras inteiras pela grafia que a voz lê certo. Termos longos primeiro. */
export function pronounce(text: string, own: readonly Pronunciation[], defaults: readonly Pronunciation[] = []) {
  const all = new Map(defaults.concat(own).map((p) => [p.from.toLocaleLowerCase(), p.to]));
  if (!all.size) return text;
  const terms = [...all.keys()].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return text.replace(re, (m) => all.get(m.toLocaleLowerCase()) ?? m);
}
