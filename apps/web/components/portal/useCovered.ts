"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * A caixa de mensagem fica presa sobre a conversa. Mensagem que passaria por trás dela pela metade some até caber inteira
 * (atributo data-covered), e a tela diz quantas ainda faltam. Ficam de fora a mais recente e as que ocupam boa parte da tela:
 * essas seriam um vazio, então aparecem com o corte. `key` muda quando a conversa muda.
 */
export function useCovered(list: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>, key: string) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const ol = list.current, bar = box.current;
    if (!ol || !bar) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const edge = bar.getBoundingClientRect().top;
      let n = 0, first = true;
      for (const li of ol.children) {
        const r = li.getBoundingClientRect();
        const message = li.getAttribute("role") !== "separator";
        const covered = r.bottom > edge + 1;
        li.toggleAttribute("data-covered", covered && !(message && first) && r.height < edge * 0.5);
        if (message) { if (covered) n++; first = false; }
      }
      setCount(n);
    };
    const queue = () => { frame ||= requestAnimationFrame(measure); };
    measure();
    // A caixa cresce com o texto e os anexos; a conversa, com as imagens que carregam.
    const sizes = new ResizeObserver(queue);
    sizes.observe(ol); sizes.observe(bar);
    addEventListener("scroll", queue, { passive: true });
    addEventListener("resize", queue);
    return () => { cancelAnimationFrame(frame); sizes.disconnect(); removeEventListener("scroll", queue); removeEventListener("resize", queue); };
  }, [list, box, key]);
  return count;
}
