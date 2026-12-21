# ADR-012 — Triagem automática na abertura, com categoria aplicada em alta confiança

Status: aceito (2026-12-21, decisão do Vagner). Altera o item 3 do [ADR-010](010-ai-core-governanca.md).

## Contexto
A triagem por IA só rodava quando alguém clicava em "Analisar com IA". Chamado aberto pela tela livre ou
pelo portal ficava sem categoria até um atendente mexer.

## Decisão
1. **Todo chamado novo sem categoria entra na fila** (`ai_jobs`), na mesma transação da abertura, venha da
   equipe, do portal, do catálogo sem categoria ou do assistente.
2. **A IA grava só a categoria, e só com 85% ou mais de confiança** (`AUTO_CATEGORY_MIN`, comparado com
   `categoryConfidence`, a certeza específica da categoria). Vale apenas se o chamado ainda não tem categoria.
   Categoria errada se corrige sem afetar o cliente.
3. **Prioridade e tipo continuam esperando aprovação**, porque mudam SLA e fila. Se não há nada diferente do
   que o chamado já tem, não nasce aprovação.
4. **A pessoa vence a IA**: aprovar não sobrescreve campo que alguém mudou depois da análise.
5. **Modo por organização** (`tenants.ai_triage_mode`, em Configurações > Organização): `auto_category`
   (padrão), `suggest` ou `off`.
6. **Auditoria**: a mudança feita pela IA entra como `actor_type = agent`, `ticket.updated`, com `via: ai_auto`,
   a execução e a confiança.

## Fila
- Postgres em vez de BullMQ: o trabalho nasce na transação do chamado e não depende do Redis.
- O worker roda dentro da API (`AI_WORKER=off` desliga). `ai_jobs_claim` é a única leitura entre
  organizações: reserva com `SKIP LOCKED` e devolve só ids. O processamento roda com a RLS da organização.
- Falha do modelo: 3 tentativas (1 e 5 min de espera). Limite diário ou módulo desligado: não insiste.
  Fila com mais de 24 h é descartada.

## Consequências
- Cada chamado novo sem categoria consome uma execução do limite diário da organização.
- Sem categorias cadastradas, a triagem só sugere prioridade, tipo e resposta.
- A confiança é declarada pelo modelo. Antes de ampliar a autonomia, medir quantas categorias automáticas
  a equipe corrige (histórico: `via: ai_auto` seguido de troca de `categoryId`).
