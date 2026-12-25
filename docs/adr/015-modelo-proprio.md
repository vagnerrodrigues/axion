# ADR-015 — Modelo de IA da própria plataforma

Status: aceito (2026-12-24). Substitui, no ADR-010, a Anthropic como provedor padrão.

## Contexto
O Vagner decidiu (2026-12-24) não ligar IA externa: a IA é da plataforma, roda em máquina nossa, só fala de suporte e
melhora com o uso. O servidor atual é local e não tem placa de vídeo utilizável; o destino é a nuvem. O modo de
demonstração, com respostas de roteiro, foi reprovado no uso.

## Decisão
1. **Provedor `local` no mesmo gateway** (`ai/local.provider.ts`). Fala com qualquer servidor no formato da API da OpenAI
   (llama.cpp, vLLM, Ollama) em `AI_LOCAL_URL`. Mudar de máquina, ou ir para a nuvem, é mudar esse endereço. São duas
   rotas HTTP (`/v1/models` e `/v1/chat/completions`), sem SDK.
2. **Provedor externo só por escrito.** `AI_PROVIDER=anthropic` é obrigatório; antes, a chave no ambiente bastava. Uma chave
   esquecida não manda dado de cliente para fora.
3. **Modelo inicial: S5-nano, da Maritaca** (4 bilhões de parâmetros, Apache 2.0, treinado em português do Brasil), em GGUF
   Q4_K_M de 2,8 GB. Passou no teste que importa: usa as ferramentas e respeita o escopo. Trocar é mudar `LLM_MODEL`.
4. **CPU por padrão, placa opcional** (perfis `llm` e `llm-gpu` do compose, mesmo endereço).
5. **Fora do ar não vira demonstração.** A API confere o modelo antes de aceitar a pergunta. Sem resposta, a equipe vê o aviso, o
   cliente cai no formulário de chamado e a triagem espera na fila sem gastar tentativa. Trocar por respostas de roteiro no
   meio do atendimento daria ao cliente respostas sem sentido, sem ele saber por quê.
6. **O começo do pedido não muda.** Instruções e ferramentas vêm primeiro, e o contexto que varia (hora, tela) vai na última
   mensagem. O servidor reaproveita o que já leu, e a API faz essa leitura ao subir. É a maior economia em CPU.
7. **Cabe no contexto.** Histórico e resultado de ferramenta são cortados para `AI_LOCAL_CONTEXT`. Passar do limite derrubaria
   a resposta inteira.
8. **Uma triagem por vez** com modelo próprio, para a fila não atrasar quem conversa.

## Como a IA melhora ("treino")
Nesta ordem: base de conhecimento revisada, nota e correção em cada resposta, playbooks por categoria, conjunto de avaliação
com conversas reais. Ajuste fino (fine-tuning) só depois, com algumas centenas de exemplos validados e sem misturar dados de
organizações diferentes (LGPD). Um modelo ajustado com dados de um cliente só pode atender esse cliente.

## Consequências
- Nenhum texto de conversa, chamado ou artigo sai para terceiros. O modelo é baixado do Hugging Face na primeira subida.
- Modelo pequeno erra mais que um grande. Nada muda por isso: a IA continua só propondo (ADR-010).
- A velocidade depende da máquina. Números, opções e custo na nuvem: `docs/deploy.md`.

## Treino sem fine-tuning (2026-12-25, migração 0045)

"Treinar" começa por dar contexto ao modelo, não por mudar os pesos:

- **Avaliação por resposta** (`ai_feedback`): quem perguntou marca se ajudou e, se não, escreve o certo. A linha guarda uma
  cópia da pergunta e da resposta; a conversa continua privada e a tela avisa antes de enviar. Só admin e gestor leem.
- **Orientações** (`ai_guidance`): regras por assunto, escritas por admin ou gestor, anexadas ao fim das instruções do
  assistente da equipe e do portal. Uma avaliação negativa vira orientação com um clique, mas **nada entra no modelo sem
  essa decisão**: texto de cliente nunca é injetado sozinho.
- **Teto de 4.000 caracteres ativos por público**, porque cada caractere é lido pela CPU. Quem passa recebe erro, sem corte calado.
- Triagem, rascunho de artigo e desenho de processo ainda não leem as orientações.

As avaliações são a matéria-prima do conjunto de avaliação e, depois, de um fine-tuning por organização, sem misturar clientes (LGPD).
