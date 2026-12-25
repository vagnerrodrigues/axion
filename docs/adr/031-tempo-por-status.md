# ADR-031: Tempo em cada status

Status: aceito (2026-12-24)

## Contexto
O Vagner quer ver quanto tempo o chamado ficou em atendimento, aguardando cliente e aguardando terceiros. A auditoria guardava as mudanças
manuais de status, mas não as automáticas, e somar tempo a partir dela a cada consulta seria lento e incompleto.

## Decisão
1. **Tabela `ticket_status_spans`** (migração 0040), um trecho por combinação de status, equipe e responsável. Só um gatilho em `tickets`
   escreve, então nenhum caminho novo de código consegue esquecer de registrar. A aplicação só lê.
2. **O tempo conta para quem estava com o chamado naquele momento**, não para o responsável final.
3. **Dois relógios:** corrido e no horário de atendimento da política de SLA do chamado (ou da padrão, se ele não tem). Política sem calendário é 24x7.
4. **Relatório** (`GET /v1/reports/status-time`): só o tempo que caiu dentro do período, com média por chamado que passou pelo status.
   Resolvido, fechado e cancelado ficam fora, porque acumulariam para sempre. Para administração, gestão e coordenação. No chamado, a equipe toda vê.
5. **Histórico antigo:** a migração reconstrói os trechos pela auditoria e completa as mudanças automáticas com as datas do chamado e das
   mensagens. Sem data conhecida, o trecho fica marcado como aproximado.

## Consequências
- No histórico antigo, fila e responsável são os atuais, porque o passado deles não é reconstruído.
- A mesma migração religa o relógio de SLA dos chamados que o defeito corrigido no ADR-030 deixou parados. Quem já estava marcado como estourado continua.
- A numeração pula de 0029 para 0040: 0030 a 0039 estão reservadas para a IA própria.

## Atualização (2026-12-25): resumo do chamado

- O relatório agregado saiu do menu; fica acessível por um botão em Chamados (gestão e coordenação).
- A pergunta do dia a dia é sobre um chamado: `/tickets/:id/summary` junta dados, SLA, tempo por status, responsáveis, horas, mensagens, anexos e linha do tempo, a partir das rotas que já existiam.
- "Copiar para o cliente" nunca leva nota interna nem horas por pessoa. A impressão/PDF é o relatório interno.
