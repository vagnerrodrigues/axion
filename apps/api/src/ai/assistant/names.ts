/**
 * O modelo próprio, pequeno, às vezes põe um "s" no nome da pessoa ("Oi, Camilas"). Aqui o nome volta a ser
 * exatamente o do cadastro, no texto que aparece na tela, no que é falado e no que fica gravado.
 */
export function nameGuard(names: readonly (string | null | undefined)[], seen: () => string) {
  const own = new Map(names.flatMap((n) => n?.match(/\p{Lu}\p{L}{2,}/gu) ?? [])
    .filter((n) => !/s$/i.test(n)).map((n) => [`${n.toLocaleLowerCase()}s`, n]));
  const fix = (text: string) => !own.size ? text : text.replace(/\p{Lu}\p{L}+/gu, (word) => {
    const name = own.get(word.toLocaleLowerCase());
    // "Marcos" não vira "Marco" quando existe um Marcos na conversa ou no que as ferramentas trouxeram
    if (!name || new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, "iu").test(seen())) return word;
    return name;
  });
  let held = "";
  return {
    fix,
    /** Para o texto que chega aos pedaços: segura a última palavra até ela terminar. */
    push(delta: string) {
      if (!own.size) return delta;
      const text = held + delta, cut = text.length - (text.match(/\p{L}*$/u)![0].length);
      held = text.slice(cut);
      return fix(text.slice(0, cut));
    },
    end() {
      const rest = fix(held);
      held = "";
      return rest;
    },
  };
}
