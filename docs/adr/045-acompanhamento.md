# ADR-045 — Acompanhamento da IA (fase 5)

## Decisões
- **Recomendações são calculadas; só a decisão é gravada** (`ai_recommendations`, 0054). Aceita, recusada, adiada, tarefa ou enviada ao treinamento. A decisão vale até haver ocorrência nova ou o adiamento vencer. O histórico fica na auditoria.
- **Tarefa é um chamado interno** (solicitação de serviço), para não criar um segundo gerenciador de tarefas enquanto não existe o módulo de Projetos. Uma recomendação abre no máximo um chamado por decisão vigente.
- **Levar ao treinamento** abre o chat de ensino com o assunto escrito; a pessoa revisa e aprova. Nada entra na IA sozinho.
- **Avaliações com filtros** (período, módulo, habilidade, empresa, pessoa, modelo). O percentual é "ajudou / avaliadas", opinião de quem perguntou; não é chamado de precisão.
- **Detalhe da execução** mostra instruções, motor, sugestões, avaliação e eventos de auditoria. O texto das conversas continua privado.
- **Mapa de integrações**: núcleo da IA no centro, estado real de cada conexão; linha tracejada quando não está ativa.

## Depende de mais infraestrutura
- Permissão por conexão (o que a IA pode acessar em cada ligação) exige um modelo de permissões por conector.
- Tarefas com prazo e projeto: módulo de Projetos.
