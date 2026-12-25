"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Audience } from "@/lib/assistant/api";
import { micSupported, openMic, record, speak, transcribe, voiceStatus, type OpenMic, type Recording, type Speech, type VoiceStatus } from "@/lib/assistant/voice";
import { isEcho, isNoise, speakable } from "@/lib/assistant/voice-text";

export type VoicePhase = "off" | "listening" | "transcribing" | "speaking";
export type VoiceProblem = "micDenied" | "notHeard" | "unavailable";
/** Escolha da pessoa lembrada no navegador; sem armazenamento, vale só nesta aba. */
function preference(key: string) {
  const listeners = new Set<() => void>();
  let fallback = false;
  return {
    read: () => { try { return localStorage.getItem(key) === "1"; } catch { return fallback; } },
    write: (on: boolean) => {
      fallback = on;
      try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* armazenamento bloqueado */ }
      listeners.forEach((l) => l());
    },
    watch: (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); },
  };
}
const muting = preference("axion:voice-muted");
const openness = preference("axion:voice-open-mic");
const watchVisibility = (l: () => void) => { document.addEventListener("visibilitychange", l); return () => document.removeEventListener("visibilitychange", l); };

/** Microfone e voz do assistente. O que a pessoa diz vira uma mensagem comum: voz não confirma ação. */
export function useVoice(audience: Audience, locale: string, open: boolean, busy: boolean, onHeard: (text: string) => void) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [phase, setPhase] = useState<VoicePhase>("off");
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const muted = useSyncExternalStore(muting.watch, muting.read, () => false);
  const openMicOn = useSyncExternalStore(openness.watch, openness.read, () => false);
  const shown = useSyncExternalStore(watchVisibility, () => !document.hidden, () => true);
  const [live, setLive] = useState<OpenMic | null>(null);
  const [hearing, setHearing] = useState(false);
  const said = useRef({ text: "", at: 0 });
  const visible = useRef(open);
  const recording = useRef<Recording | null>(null);
  const speech = useRef<Speech | null>(null);
  const heard = useRef(onHeard);
  const turn = useRef(0);
  useEffect(() => { heard.current = onHeard; });
  useEffect(() => {
    if (!open) return;
    let alive = true;
    voiceStatus(audience).then((s) => alive && setStatus(s), () => {});
    return () => { alive = false; };
  }, [open, audience]);

  const quiet = useCallback(() => {
    turn.current++;
    recording.current?.cancel();
    recording.current = null;
    speech.current?.stop();
    speech.current = null;
    setPhase("off"); setProblem(null);
  }, []);
  // Fechar o painel (ou sair da tela) desliga o microfone e cala a resposta.
  useEffect(() => {
    visible.current = open;
    if (!open) return;
    return () => { visible.current = false; quiet(); };
  }, [open, quiet]);

  const toggleMic = async () => {
    if (recording.current) return recording.current.stop();
    quiet();
    const mine = turn.current;
    try {
      const r = await record();
      if (mine !== turn.current) return r.cancel();
      recording.current = r;
      setPhase("listening");
      const audio = await r.result;
      if (mine !== turn.current) return;
      recording.current = null;
      if (!audio) { setPhase("off"); setProblem("notHeard"); return; }
      setPhase("transcribing");
      const text = await transcribe(audience, audio, locale);
      if (mine !== turn.current) return;
      setPhase("off");
      if (text) heard.current(text); else setProblem("notHeard");
    } catch (e) {
      if (mine !== turn.current) return;
      recording.current = null;
      setPhase("off");
      setProblem(e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "NotFoundError") ? "micDenied" : "unavailable");
    }
  };

  // Microfone aberto: só com o assistente na tela e a aba visível.
  const wanted = openMicOn && open && shown && !!status?.listen && micSupported();
  useEffect(() => {
    if (!wanted) return;
    let alive = true, mic: OpenMic | null = null;
    openMic({
      voice: (v) => alive && setHearing(v),
      interrupt: () => {
        speech.current?.stop();
        speech.current = null;
        setPhase("off"); setHearing(true);
      },
      phrase: async (audio) => {
        const mine = turn.current;
        setPhase("transcribing"); setProblem(null);
        try {
          const text = await transcribe(audience, audio, locale);
          if (!alive || mine !== turn.current) return;
          setPhase("off");
          const echo = Date.now() - said.current.at < 30_000 && isEcho(text, said.current.text);
          if (!isNoise(text) && !echo) heard.current(text);
        } catch {
          if (!alive || mine !== turn.current) return;
          setPhase("off"); setProblem("unavailable");
        }
      },
    }).then((m) => {
      if (!alive) return m.close();
      mic = m; setLive(m);
    }, (e) => {
      if (!alive) return;
      openness.write(false);
      setProblem(e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "NotFoundError") ? "micDenied" : "unavailable");
    });
    return () => { alive = false; mic?.close(); setLive(null); setHearing(false); };
  }, [wanted, audience, locale]);
  // Ela falando: o microfone segue atento à interrupção. Pensando ou transcrevendo: pausa.
  useEffect(() => {
    live?.setMode(phase === "speaking" ? "speaking" : busy || phase === "transcribing" ? "paused" : "listen");
  }, [live, phase, busy]);

  const say = (text: string) => {
    if (!visible.current || muting.read()) return;
    speech.current?.stop();
    said.current = { text: speakable(text, undefined, locale), at: Date.now() };
    const s = speak(audience, text, locale, !!status?.speak);
    speech.current = s;
    setPhase("speaking");
    void s.done.catch(() => {}).then(() => { said.current.at = Date.now(); if (speech.current === s) { speech.current = null; setPhase("off"); } });
  };

  const toggleMute = () => {
    const next = !muted;
    muting.write(next);
    if (next) { speech.current?.stop(); speech.current = null; setPhase((p) => (p === "speaking" ? "off" : p)); }
  };

  const setOpenMic = (on: boolean) => {
    if (on) { recording.current?.cancel(); recording.current = null; setPhase((p) => (p === "listening" ? "off" : p)); }
    setProblem(null);
    openness.write(on);
  };
  const micLevel = useRef<OpenMic | null>(null);
  useEffect(() => { micLevel.current = live; }, [live]);
  const level = useCallback(() => recording.current?.level() ?? speech.current?.level() ?? micLevel.current?.level() ?? 0, []);
  const micReason = !micSupported() ? "micInsecure" as const : status && !status.listen ? "micOff" as const : null;
  return { phase: phase === "off" && hearing ? "listening" as const : phase, problem, muted, micReason, level, quiet, say, toggleMic, toggleMute, openMic: openMicOn, micOpen: !!live, setOpenMic };
}
