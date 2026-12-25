"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Audience } from "@/lib/assistant/api";
import { micSupported, record, speak, transcribe, voiceStatus, type Recording, type Speech, type VoiceStatus } from "@/lib/assistant/voice";

export type VoicePhase = "off" | "listening" | "transcribing" | "speaking";
export type VoiceProblem = "micDenied" | "notHeard" | "unavailable";
const MUTED = "axion:voice-muted";
const listeners = new Set<() => void>();
let fallback = false; // sem armazenamento, a escolha vale só nesta aba
const readMuted = () => { try { return localStorage.getItem(MUTED) === "1"; } catch { return fallback; } };
const writeMuted = (on: boolean) => {
  fallback = on;
  try { localStorage.setItem(MUTED, on ? "1" : "0"); } catch { /* armazenamento bloqueado */ }
  listeners.forEach((l) => l());
};
const watchMuted = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };

/** Microfone e voz do assistente. O que a pessoa diz vira uma mensagem comum: voz não confirma ação. */
export function useVoice(audience: Audience, locale: string, open: boolean, onHeard: (text: string) => void) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [phase, setPhase] = useState<VoicePhase>("off");
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const muted = useSyncExternalStore(watchMuted, readMuted, () => false);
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

  const say = (text: string) => {
    if (!visible.current || readMuted()) return;
    speech.current?.stop();
    const s = speak(audience, text, locale, !!status?.speak);
    speech.current = s;
    setPhase("speaking");
    void s.done.catch(() => {}).then(() => { if (speech.current === s) { speech.current = null; setPhase("off"); } });
  };

  const toggleMute = () => {
    const next = !muted;
    writeMuted(next);
    if (next) { speech.current?.stop(); speech.current = null; setPhase((p) => (p === "speaking" ? "off" : p)); }
  };

  const level = useCallback(() => recording.current?.level() ?? speech.current?.level() ?? 0, []);
  const micReason = !micSupported() ? "micInsecure" as const : status && !status.listen ? "micOff" as const : null;
  return { phase, problem, muted, micReason, level, quiet, say, toggleMic, toggleMute };
}
