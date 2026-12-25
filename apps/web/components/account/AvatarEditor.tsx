"use client";

import { Upload, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from "react";
import { useMe, useUpdateMe } from "@/components/desk/AppShell";
import { btn, ghostBtn } from "@/components/desk/ui";
import { api } from "@/lib/desk/api";
import { Feedback, type Msg } from "./Feedback";
import { UserAvatar } from "./UserAvatar";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_SOURCE = 10 * 1024 * 1024;
const VIEW = 260;
const OUT = 512;

interface Crop { img: HTMLImageElement; zoom: number; x: number; y: number }

/** Mantém a imagem cobrindo o quadrado inteiro: nunca sobra borda vazia no recorte. */
function clamp(c: Crop): Crop {
  const scale = (VIEW / Math.min(c.img.width, c.img.height)) * c.zoom;
  const mx = (c.img.width * scale - VIEW) / 2, my = (c.img.height * scale - VIEW) / 2;
  return { ...c, x: Math.max(-mx, Math.min(mx, c.x)), y: Math.max(-my, Math.min(my, c.y)) };
}

function draw(canvas: HTMLCanvasElement, c: Crop, size: number) {
  const g = canvas.getContext("2d")!;
  const k = size / VIEW;
  const scale = (VIEW / Math.min(c.img.width, c.img.height)) * c.zoom * k;
  const w = c.img.width * scale, h = c.img.height * scale;
  g.fillStyle = "#fff"; // PNG transparente vira fundo branco no JPEG
  g.fillRect(0, 0, size, size);
  g.drawImage(c.img, (size - w) / 2 + c.x * k, (size - h) / 2 + c.y * k, w, h);
}

/**
 * Foto de perfil: escolhe, enquadra (arrastar e zoom) e só então envia.
 * O recorte é feito aqui, então o que sobe é um JPEG quadrado pequeno, sem os metadados da foto original.
 */
export function AvatarEditor() {
  const t = useTranslations("account.photo");
  const me = useMe();
  const update = useUpdateMe();
  const [crop, setCrop] = useState<Crop | null>(null);
  const [msg, setMsg] = useState<Msg>({});
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => { if (crop && canvas.current) draw(canvas.current, crop, VIEW); }, [crop]);
  const move = useCallback((dx: number, dy: number) => setCrop((c) => c && clamp({ ...c, x: c.x + dx, y: c.y + dy })), []);

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setMsg({});
    if (!TYPES.includes(file.type)) return setMsg({ err: t("badType") });
    if (file.size > MAX_SOURCE) return setMsg({ err: t("tooLarge") });
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try { await img.decode(); }
    catch { return setMsg({ err: t("broken") }); }
    finally { URL.revokeObjectURL(url); }
    if (Math.min(img.width, img.height) < 64) return setMsg({ err: t("tooSmall") });
    setCrop({ img, zoom: 1, x: 0, y: 0 });
  }

  async function save() {
    if (!crop) return;
    setBusy(true); setMsg({});
    try {
      const out = document.createElement("canvas");
      out.width = out.height = OUT;
      draw(out, crop, OUT);
      const blob = await new Promise<Blob>((ok, no) => out.toBlob((b) => (b ? ok(b) : no(new Error("blob"))), "image/jpeg", 0.88));
      const r = await api.upload<{ avatarVersion: string }>("account/avatar", new File([blob], "avatar.jpg", { type: "image/jpeg" }));
      update({ avatarVersion: r.avatarVersion });
      setCrop(null); setMsg({ ok: t("saved") });
    } catch { setMsg({ err: t("error") }); }
    setBusy(false);
  }

  async function remove() {
    setBusy(true); setMsg({});
    try { await api.del("account/avatar"); update({ avatarVersion: null }); setMsg({ ok: t("removed") }); }
    catch { setMsg({ err: t("error") }); }
    setBusy(false);
  }

  const down = (e: PointerEvent<HTMLCanvasElement>) => { drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); };
  const drift = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drag.current) return;
    move(e.clientX - drag.current.x, e.clientY - drag.current.y);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const keys = (e: KeyboardEvent) => {
    const d = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
    if (d) { e.preventDefault(); move(d[0]!, d[1]!); }
  };

  return (
    <div className="grid gap-4">
      <input ref={picker} type="file" accept={TYPES.join(",")} className="sr-only" tabIndex={-1} aria-label={t("choose")} onChange={pick} />
      {crop ? (
        <div className="grid justify-items-center gap-3">
          <div className="relative overflow-hidden rounded-ax-lg" style={{ width: VIEW, height: VIEW }}>
            <canvas ref={canvas} width={VIEW} height={VIEW} tabIndex={0} role="img" aria-label={t("preview")} onKeyDown={keys}
              onPointerDown={down} onPointerMove={drift} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
              className="cursor-grab touch-none active:cursor-grabbing" />
            {/* Escurece o que fica fora do círculo: é assim que a foto vai aparecer. */}
            <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgb(0_0_0/0.55)]" />
          </div>
          <p className="text-xs text-ax-muted">{t("adjust")}</p>
          <label className="flex w-full max-w-64 items-center gap-3 text-sm">{t("zoom")}
            <input type="range" min={1} max={3} step={0.01} value={crop.zoom} className="flex-1 accent-ax-accent"
              onChange={(e) => setCrop((c) => c && clamp({ ...c, zoom: Number(e.target.value) }))} />
          </label>
          <div className="flex gap-2">
            <button type="button" className={btn} disabled={busy} onClick={save}>{busy ? t("saving") : t("save")}</button>
            <button type="button" className={ghostBtn} disabled={busy} onClick={() => setCrop(null)}>{t("cancel")}</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <UserAvatar name={me.identity.name} version={me.identity.avatarVersion} size={96} />
          <div className="grid gap-2">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => picker.current?.click()}>
                <Upload aria-hidden className="size-4" />{me.identity.avatarVersion ? t("change") : t("choose")}
              </button>
              {me.identity.avatarVersion && (
                <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={remove}><Trash2 aria-hidden className="size-4" />{t("remove")}</button>
              )}
            </div>
            <p className="max-w-sm text-xs text-ax-muted">{t("hint")}</p>
          </div>
        </div>
      )}
      <Feedback msg={msg} />
    </div>
  );
}
