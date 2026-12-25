# Roadmap de construção (escopo completo do Blueprint)

Pedido do Vagner em 2026-12-19: implementar a ferramenta toda. Ordem: fechar o MVP do PRD, depois os
módulos do Blueprint na ordem das fases (seção 11). Cada bloco vai para a `main` com testes e a thread
de deploy publica no servidor. Status: ✓ feito · ▶ em andamento · ○ a fazer.

## MVP (PRD)
| # | Bloco | Itens | Status |
|---|---|---|---|
| — | Fundação | multi-tenant RLS, login, auditoria, i18n, deploy | ✓ |
| — | Desk + Business | empresas > pessoas, contratos, SLA, chamados, horas, cockpit | ✓ |
| — | Business (finanças) | custo/hora por pessoa, banco de horas com saldo/rollover/avulsos, fechamento de período com trava e CSV, rentabilidade por empresa e pessoa | ✓ |
| — | IA (1º caso) | gateway, ai_runs, aprovação, triagem | ✓ |
| — | Triagem automática | fila na abertura, categoria com 85% ou mais, sugestão na fila de chamados (ADR-012) | ✓ |
| 1 | Equipe e administração | convite de usuários, papéis, perfil (idioma/fuso), times/filas, categorias, MFA TOTP, sessão em cookie httpOnly, Console da plataforma | ✓ |
| 2 | Canais | portal do cliente (solicitante) ✓: convite pela ficha da pessoa, meus chamados, abrir chamado, conversa pública, catálogo, anexos, tipo, categoria e serviço na abertura (ADR-033), fechamento e reabertura (ADR-029 e 030); e-mail de entrada e saída, notificações ○ | ▶ |
| 3 | Conhecimento | base de conhecimento (3 idiomas), CSAT ao fechar | ○ |
| — | Assistente em linguagem natural | conversa com a IA em qualquer tela, com consulta aos dados e propostas de chamado com confirmação (antecipado do bloco 11) | ✓ |
| — | Central da IA | visão geral, habilidades e atividade da IA para a gestão (`/ai`) | ✓ |
| — | Modelo próprio | IA sem provedor externo, em CPU ou placa, em qualquer host (ADR-015) ✓; nota e correção por resposta, playbooks por categoria, conjunto de avaliação, chamado bem avaliado vira artigo ○ | ▶ |
| 4 | IA com fontes | RAG nos artigos ✓ (modelo local, ADR-013); chamados resolvidos como fonte, resposta com fontes, resumo, custo por tenant, conjunto de avaliação ○ | ▶ |
| 5 | Automação | Flow persistido ✓ (gatilhos do Desk, ações, IA com aprovação, webhook de saída, SLA por etapa, ADR-014), telas ✓, editor visual ✓ (ADR-020); tokens de API, webhook de entrada, eventos de saída e OpenAPI ✓ (ADR-021) | ✓ |
| 6 | Insights e governança | tempo em cada status, no chamado e em relatório ✓ (ADR-031); relatório mensal por cliente, margem, tela de auditoria ○ | ▶ |

## Depois do MVP (fases 2 a 5 do Blueprint)
| # | Bloco | Itens | Status |
|---|---|---|---|
| 7 | ITSM | catálogo de serviços com formulário e aprovação, requisições, problemas (erro conhecido, causa raiz, incidentes ligados), mudanças (risco, planos, janela com conflito, aprovação), releases | ✓ |
| 8 | Projects | projetos, tarefas, marcos, cronograma, horas e orçamento ligados ao contrato | ○ |
| 9 | Assets / CMDB | inventário, licenças, ciclo de vida, relacionamentos | ○ |
| 10 | Flow Builder e Studio | editor BPMN visual ✓ (antecipado, ADR-020); processos com formulário por etapa e decisão por campo ✓ (ADR-022); raias, aprovações, caixa de tarefas e anexos ✓ (ADR-023), acompanhamento e painel de gargalos ✓ (ADR-024); biblioteca de formulários, cadastros e preenchimento com aprovação ✓ (ADR-025), início pelo portal ou link público com acompanhamento ✓ (ADR-026), subprocessos, modelos de onboarding, proposta e go-live SAP B1, e caminho do caso no desenho ✓ (ADR-027), mapa, responsáveis e respostas para quem pediu ✓ (ADR-028) | ✓ |
| 11 | Inteligência ampliada | Command Center, busca universal, Predict (risco de SLA), agentes configuráveis | ○ |
| 12 | Connect + AXION.DATA | AXION.DATA: barramento de integração para qualquer ERP (conectores agnósticos, a especificar com o Vagner); WhatsApp, SSO/SAML, SCIM, marketplace. Integração direta SAP B1 fora (2026-12-19) | ○ |
| 13 | Enterprise | Ops/AIOps, ESM, Security/Governance, billing e planos SaaS | ▶ Ops: Observabilidade com monitor da SEFAZ NF-e e página pública de status (2026-12-21) |

## Dependências externas (pedir na hora do bloco)
- Máquina para o modelo de IA (ver "Modelo de IA" em `docs/deploy.md`): o servidor atual em CPU, ou a nuvem.
- Conta de e-mail (IMAP/SMTP ou provedor transacional) para o bloco 2.
