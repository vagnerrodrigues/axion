"""Voz local da assistente (ADR-035): Kyutai Pocket TTS em CPU, atrás de POST /v1/audio/speech.

`python server.py --download` baixa modelos e vozes (no build da imagem); `--check` confere a normalização.
"""
import ctypes
import gc
import io
import re
import sys
import threading
import wave

from num2words import num2words

# idioma -> modelo. O português é o de 24 camadas: é o timbre aprovado. int8 gera mais rápido que o tempo real.
MODELS = {"pt": "portuguese_24l", "en": "english", "es": "spanish"}
# Femininas. A mesma voz fala os três idiomas.
VOICES = ("anna", "alba", "estelle", "lola")
NUMBER_LANG = {"pt": "pt_BR", "en": "en", "es": "es"}
POINT = {"pt": "vírgula", "en": "point", "es": "coma"}
PERCENT = {"pt": "por cento", "en": "percent", "es": "por ciento"}
FEMININE = {"um": "uma", "dois": "duas"}


def spell(text: str, lang: str) -> str:
    """O modelo lê algarismos errado ("17 horas" sai embolado): escreve os números por extenso."""
    thousands, decimal = (",", ".") if lang == "en" else (".", ",")

    def words(match: re.Match) -> str:
        whole, fraction, percent, hours = match.group(1), match.group(2), match.group(3), match.group(4)
        digits = whole.replace(thousands, "")
        # código com zero à esquerda ou comprido demais: dígito a dígito
        if (len(digits) > 1 and digits.startswith("0")) or len(digits) > 12:
            said = " ".join(num2words(int(d), lang=NUMBER_LANG[lang]) for d in digits)
        else:
            said = num2words(int(digits), lang=NUMBER_LANG[lang])
        if fraction:
            said += f" {POINT[lang]} " + (num2words(int(fraction), lang=NUMBER_LANG[lang]) if not fraction.startswith("0")
                                          else " ".join(num2words(int(d), lang=NUMBER_LANG[lang]) for d in fraction))
        if percent:
            said += f" {PERCENT[lang]}"
        if hours:
            if lang == "pt":
                head, _, last = said.rpartition(" ")
                said = f"{head} {FEMININE.get(last, last)}".strip()
            said += hours
        return said

    t, d = re.escape(thousands), re.escape(decimal)
    return re.sub(rf"(\d{{1,3}}(?:{t}\d{{3}})+|\d+)(?:{d}(\d+))?(\s?%)?(\s+horas?\b)?", words, text)


def check() -> None:
    assert spell("Vence às 17 horas, com 3 chamados.", "pt") == "Vence às dezessete horas, com três chamados."
    assert spell("Faltam 2 horas e 1 hora.", "pt") == "Faltam duas horas e uma hora."
    assert spell("22 horas", "pt") == "vinte e duas horas"
    assert spell("99,5% de 1.200", "pt") == "noventa e nove vírgula cinco por cento de mil e duzentos"
    assert spell("Code 007: 1,000 items", "en") == "Code zero zero seven: one thousand items"
    assert spell("Quedan 2 horas.", "es") == "Quedan dos horas."


_models: dict = {}
_states: dict = {}
_lock = threading.Lock()


def _release() -> None:
    """Devolve ao sistema a memória que sobra da compactação do modelo (~0,5 GB)."""
    gc.collect()
    ctypes.CDLL("libc.so.6").malloc_trim(0)


def state(lang: str, voice: str):
    """Português fica sempre carregado; en e es entram quando pedidos, um por vez, para caber na memória."""
    from pocket_tts import TTSModel

    if lang not in _models:
        for other in [name for name in _models if name not in ("pt", lang)]:
            del _models[other]
            for key in [k for k in _states if k[0] == other]:
                del _states[key]
        _release()
        _models[lang] = TTSModel.load_model(language=MODELS[lang], quantize=True)
        _release()
    model = _models[lang]
    if (lang, voice) not in _states:
        _states[(lang, voice)] = model.get_state_for_audio_prompt(voice)
    return model, _states[(lang, voice)]


def synthesize(text: str, lang: str, voice: str) -> bytes:
    with _lock:  # o modelo não atende duas frases ao mesmo tempo
        model, voice_state = state(lang, voice)
        audio = model.generate_audio(voice_state, spell(text, lang))
    pcm = (audio.clamp(-1, 1) * 32767).short().numpy().tobytes()
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(model.sample_rate)
        w.writeframes(pcm)
    return out.getvalue()


def serve() -> None:
    import uvicorn
    from fastapi import FastAPI, Response
    from pydantic import BaseModel, Field

    class Speech(BaseModel):
        input: str = Field(min_length=1, max_length=2000)
        voice: str = "anna"
        lang: str = "pt"

    app = FastAPI()

    @app.get("/health")
    def health():
        return {"ok": True}

    # a API só confere se a raiz responde (Central da IA)
    @app.get("/")
    def root():
        return {"ok": True}

    @app.post("/v1/audio/speech")
    def speech(body: Speech):
        lang = body.lang if body.lang in MODELS else "pt"
        voice = body.voice if body.voice in VOICES else VOICES[0]
        return Response(synthesize(body.input, lang, voice), media_type="audio/wav")

    state("pt", VOICES[0])  # a primeira frase não espera o modelo carregar
    uvicorn.run(app, host="0.0.0.0", port=8880, log_level="warning")


if __name__ == "__main__":
    if "--check" in sys.argv:
        check()
    elif "--download" in sys.argv:
        for language in MODELS:
            for name in VOICES:
                state(language, name)
            synthesize("ok", language, VOICES[0])
    else:
        serve()
