# Voz do assistente

Tudo roda no seu servidor. Precisa de duas coisas: os serviços de voz e HTTPS (só para o microfone).

## 1. Ligar a voz
No `.env.prod`:

```
COMPOSE_PROFILES=voice        # se já usa a IA local: llm,voice
AI_STT_URL=http://stt:8000
AI_TTS_URL=http://tts:8880
```

## 2. Ligar o HTTPS (microfone)
No mesmo arquivo, trocando o IP pelo do servidor:

```
CADDYFILE=Caddyfile.https
LAN_HOST=192.168.0.50
PUBLIC_URL=https://192.168.0.50
```

Libere a porta 443 no firewall do servidor e publique como de costume (`deploy/update.ps1`).
Na primeira subida os modelos são baixados (precisa de internet e de espaço em disco).

## 3. Confiar no certificado (uma vez por computador ou celular)
Copie a raiz do Caddy e instale como **autoridade confiável**:

```
docker compose -f docker-compose.prod.yml --env-file .env.prod cp proxy:/data/caddy/pki/authorities/local/root.crt .
```

No Windows: `certutil -addstore -f Root root.crt` (como administrador). Na nuvem, com domínio próprio, o
certificado é público e este passo some.

## Se algo não funcionar
| Sintoma | Causa provável |
| --- | --- |
| Microfone apagado: "só funciona em HTTPS" | Abriu por `http://` |
| Microfone apagado: "ainda não está ligada" | `AI_STT_URL` vazio |
| "A voz está indisponível" | Serviço subindo ou sem memória: `docker compose ... logs stt tts` |
| Navegador alerta certificado | Falta o passo 3 |

Para voltar atrás, apague `CADDYFILE`, `AI_STT_URL` e `AI_TTS_URL` e volte o `PUBLIC_URL` para `http://`.

## Nome da assistente
Em Configurações > Organização, campo "Nome da assistente" (só administrador). Vale para o sistema e o portal.

## Microfone aberto ou fechado
Na tela da assistente, escolha **Clicar para falar** ou **Microfone aberto**. A escolha fica lembrada no navegador.
Aberto, a frase termina com ~1 s de silêncio e dá para interromper a resposta falando. Ele só escuta com o
assistente na tela e a aba visível. Com caixa de som alta o eco pode atrapalhar: use fone.

## Como o texto é falado
A resposta vai para a voz uma frase por vez, para começar a falar logo. Em português, siglas (SLA, NF-e,
SAP B1, TI), valores, horas e datas são reescritos antes, em `apps/web/lib/assistant/voice-text.ts`.

## Fala junto com o texto, detector de voz e sensibilidade
- A resposta é falada enquanto é escrita: cada frase terminada vai para a voz.
- O microfone aberto usa o detector Silero no próprio navegador (arquivos em `/vad`, copiados no build). Ruído
  que não é voz não dispara, e voz distante é descartada. Em **Sensibilidade**: Baixa (ambiente barulhento),
  Normal, Alta (quem fala baixo).

## Qual voz fala
Uma só, do próprio servidor: **Kyutai Pocket TTS, voz feminina `anna`**, em pt-BR, en e es. Sem cota, sem internet e sem troca
automática. Se a voz falhar, a tela avisa e a resposta fica no texto.

Para trocar, no `.env.prod` e depois `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d api`:

```
AI_TTS_VOICE=alba    # anna (padrão), alba, estelle, lola
```

Os números são escritos por extenso antes de virar áudio (o modelo lê algarismos errado).
Créditos: modelo Pocket TTS da Kyutai e voz a partir do corpus VCTK, ambos CC BY 4.0.

## Voz do Gemini (manual, desligada)
Só se quiser, no `.env.prod`, nunca no código ou no chat:

```
AI_TTS_GEMINI=on
GEMINI_API_KEY=sua-chave
AI_TTS_GEMINI_VOICE=Leda      # outras femininas: Kore, Aoede, Zephyr
```

- Sai para o Google só o **texto da resposta** (que pode citar clientes e chamados). O áudio do microfone é
  transcrito no seu servidor.
- No plano gratuito o Google pode usar o conteúdo e revisores podem lê-lo. Com cliente real, use o plano pago.
- Ligada, ela **substitui** a voz local. Cota estourada deixa a frase sem som; não há reserva.
- Vale para todos os tenants do servidor.

### Cota
- `AI_TTS_GEMINI_MODEL` aceita uma lista separada por vírgula, em ordem. Vazio usa os quatro modelos de TTS do Google.
  Cada um tem sua pausa: 429 por minuto (65 s, dobrando se repetir), por dia (1 h); 400/401/403/404 (10 min).
- Áudio de frases repetidas fica em memória (24 MB, por organização) e não gasta pedido.
- A resposta vira no máximo dois pedidos (a primeira frase e o resto), em blocos de até 700 caracteres.
