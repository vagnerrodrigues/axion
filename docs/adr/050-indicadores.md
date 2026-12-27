# ADR-050 — Indicadores e painéis montados pela equipe

## Contexto
O cockpit (`/v1/insights/cockpit`) é fixo. O time precisa montar os próprios painéis e acompanhar juntos.

## Decisão
- **Catálogo no código** (`apps/api/src/insights/metrics.ts`): cada indicador declara fonte, agregação,
  agrupamentos e papéis. Não há SQL escrito pelo usuário.
- **Painel = dados, não acesso.** `dashboards` guarda só a definição (migração 0060). Cada quadro é recalculado
  com o papel de quem olha: técnico vê os chamados dele e das equipes dele, e só as próprias horas;
  NPS é de coordenação para cima; IA é de admin e gestor.
- **Compartilhamento** por equipe, perfil ou toda a equipe; padrão por papel (admin/gestor define).
  Modelos prontos (Operação, Meu trabalho, Satisfação, IA) existem sem configuração.
- **NPS** lê `surveys` quando a tabela existir; antes disso o quadro avisa que não há coleta.

## Consequências
Indicador novo = uma entrada no catálogo + textos nos 3 idiomas. As consultas rodam na hora;
se o volume pedir, o próximo passo é pré-agregar por dia (tabela de fatos).
