# ADR-011 — Assistente em linguagem natural

Status: aceito (2026-12-21)

## Contexto
A IA só existia dentro do chamado (triagem). A equipe precisa perguntar e pedir coisas com as próprias
palavras, de qualquer tela. Isso dá ao modelo acesso a muito mais dado, então a regra do ADR-010
("IA propõe, pessoa decide") precisa valer também aqui.

## Decisão
1. **Mesmo gateway, com ferramentas.** `AiGateway.chat` conduz o laço (até 10 idas ao modelo) e entrega o
   texto em streaming. O laço fica na nossa API porque permissão, RLS e auditoria moram nela.
2. **Ferramentas chamam os serviços das telas** (`assistant/tools.ts`) com o contexto da pessoa. RLS e papel
   valem igual: rentabilidade e banco de horas só para admin e gestor; os demais somam só as próprias horas.
   Custo por pessoa (dado salarial) nunca vai para o modelo. O modelo não escreve SQL: totais saem de
   consultas prontas com filtros validados (`assistant/queries.ts`).
3. **Ações são propostas.** `propose_ticket` e `propose_ticket_update` gravam em `ai_approvals`
   (`target_type = 'conversation'`). A tela mostra os dados gravados, não o texto do modelo. Confirmar aplica
   pela regra normal do chamado, em nome de quem confirmou; se o chamado mudou depois da proposta, recusa
   (`proposal_stale`).
4. **Conversa é privada.** A RLS de `ai_conversations` e `ai_messages` exige tenant **e** identidade: nem o
   admin da organização lê pela aplicação. `ai_runs` e a auditoria guardam modelo, consumo e ferramentas
   usadas, sem o texto. A pessoa pode apagar a própria conversa. Por ser privada, ela não entra na
   exportação de dados da organização.
5. **Conteúdo de cliente é dado.** Instrução escondida num chamado não tem o que acionar: não há ferramenta
   que altere dados sozinha. A tela só cria link para registro devolvido pela API; endereço ou imagem no
   texto não vira link nem carrega nada.
6. Fora do modo suporte (só leitura). Conta no limite diário da organização
   (uma mensagem = uma execução).
7. **Só assuntos de suporte.** Pedido do Vagner (2026-12-21): o assistente recusa o que não for da operação, do
   uso do AXION ou de dúvida técnica que o suporte precisa resolver. A regra está nas instruções do modelo
   (`assistant/prompt.ts`), não num filtro em código: uma pergunta fora do tema pode escapar, mas ela não dá
   acesso a dado nem a ação, que continuam limitados pelos itens 2 e 3.
8. **No portal do cliente, outra caixa de ferramentas.** Pedido do Vagner (2026-12-21). O papel da sessão escolhe
   instruções e ferramentas: o solicitante usa `portal-tools.ts`, que só chama o `PortalService` (chamados
   próprios e mensagens públicas) e o catálogo. Pode propor abrir chamado e responder no próprio chamado, sempre
   com confirmação dele. Quem saiu da equipe e virou solicitante não reabre conversas da equipe. Cada cliente
   pode ter teto diário próprio (Configurações > Organização; padrão sem limite), dentro do limite da organização.

9. **Abrir chamado no portal é um atendimento.** Pedido do Vagner (2026-12-21): saudação, até 3 perguntas,
   tentativa de resolver e só então o chamado. `/portal/new` é a conversa; `/portal/new/manual` é o formulário,
   que também é a tela quando a IA está desligada. A IA define só o **tipo** (parou de funcionar, pedido novo ou
   dúvida), que o cliente confirma no cartão. A categoria fica vazia para a triagem decidir num lugar só.
   Ao confirmar, a conversa vai para o chamado como **nota interna**; o cartão avisa. É a exceção ao item 4: a
   cópia no chamado é da equipe e não some se a pessoa apagar a conversa.
10. **Conhecimento só chega a outro cliente por artigo publicado.** `search_knowledge` no portal devolve apenas
    artigo publicado, liberado para clientes e válido para a empresa da pessoa. Chamado resolvido vira artigo por
    `POST /tickets/:id/kb-draft`: a IA rascunha sem dados do cliente e uma pessoa revisa. Rascunho nasce interno;
    só admin, gestor ou coordenador publica. A conversa nunca lê chamados de outras pessoas para "aprender".

## Consequências
- Nova capacidade = nova ferramenta, com teste de papel e de isolamento.
- `AI_PROVIDER=mock` responde por palavras-chave com dados reais e avisa na tela que é demonstração.
- A busca em artigos junta sentido e palavras (ADR-013). O modelo que conversa é o da plataforma (ADR-015). Pendente: propor resposta ao cliente e
  apontamento de horas, conjunto de avaliação com perguntas reais.
- Toda ferramenta nova entra também em `ai/center/skills.ts` e em `aiCenter.skill` nas três línguas: é o
  catálogo da Central da IA (`/ai`). O teste `ai-center.e2e.test.ts` quebra se faltar.
