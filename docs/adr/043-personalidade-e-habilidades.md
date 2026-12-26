# ADR-043 — Personalidade e habilidades da IA (Central da IA, fase 3)

Status: aceito (2026-12-26). Migração 0052.

## Decisão
- **Hierarquia:** geral → módulo (equipe, portal, triagem) → habilidade → tipo de atendimento. Estilo (tom,
  formalidade, detalhe, linguagem, emojis): o módulo substitui o geral. Textos de instrução se somam; em conflito vale
  o último.
- **Não muda o que é de segurança:** os blocos entram depois das instruções fixas e dizem que não mudam escopo, ações
  nem regras de segurança.
- **Habilidade só restringe:** desligar, limitar a gestores, instruir. A ferramenta desligada não vai para o modelo e
  também é recusada na execução. Não há como dar a um papel algo que ele não tinha.
- **Rascunho e publicação:** `ai_config_versions` é só de acréscimo. Rascunho não vale; publicar (ou voltar) cria uma
  versão nova. Rascunho mais velho que a última publicação é recusado.
- **Prévia** mostra o texto exato somado às instruções, sem chamar modelo.
