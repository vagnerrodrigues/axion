# ADR-008: Modelo de dados do Desk preparado para escala

- Status: proposto (2026-12-19)

## Decisão

- FKs compostas `(tenant_id, id)` entre tabelas de tenant; pessoas atribuídas referenciam `memberships`.
- `uuid_v7()` nas tabelas de alto volume; número de chamado sequencial por tenant via contador.
- `audit_events` particionada por mês, partições criadas a cada deploy, `DEFAULT` como rede de segurança.
- Limites de tempo no papel `axion_app`; PgBouncer em modo transaction como opção (perfil `pool`).
- Status de chamado é enum fixo (com `pending_*` e `on_hold` pausando SLA). Status customizado por
  tenant entra depois como sub-status, sem quebrar relatórios.

## Alternativas descartadas

- Particionar `tickets` já: custo de PK/FK compostas com a chave de partição sem ganho até dezenas de milhões de linhas.
- Sequence global para número de chamado: vaza volume entre tenants e gera buracos.

## Revisar quando

Tabela passar de ~50 GB, mais de uma réplica de API em produção, ou tenant que exija banco próprio
(ver estágios em `docs/database.md`).
