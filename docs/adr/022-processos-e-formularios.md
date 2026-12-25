# ADR-022: Processos com formulário, separados das automações

Status: aceito (2026-12-24). Completa os ADRs [014](014-flow-execucao.md) e [020](020-editor-visual-do-flow.md).

## Contexto
O Flow nasceu preso ao chamado: um evento do Desk dispara ações. O objetivo é outro: a empresa desenhar os próprios processos
(compra, admissão, aprovação de proposta), com formulários e pessoas em cada etapa, sem chamado no meio.

## Decisão
1. **Um motor, dois tipos.** `flows.kind` separa `process` (começa por formulário, vira um caso com número) de `automation`
   (reage ao Desk ou a outro sistema). A publicação recusa o gatilho do outro tipo. Na tela são áreas diferentes.
2. **O formulário mora na etapa do BPMN**, em `axion:config.form`. Ele é versionado, publicado, copiado e exportado junto com o
   desenho, e um caso em andamento segue o formulário da versão em que começou. Sem tabela de formulários para manter em dia.
3. **Os dados são do caso, não da etapa.** Todos os formulários leem e escrevem em `data.<chave>`. Repetir a chave em outra
   etapa mostra o valor já preenchido para corrigir; o mesmo campo com tipo diferente impede a publicação (`field_conflict`).
4. **Quem valida é o servidor**, com `validateForm` de `packages/flow`. A tela só mostra os erros devolvidos por campo.
   Pessoa e empresa são conferidas dentro da organização e guardadas com o nome da época.
5. **Decisão por campo**: condições leem `data` e a soma das colunas de valor das tabelas (`totals.itens.valor > 5000`).
   Comparar com um campo vazio dá falso, nunca verdadeiro por acaso.
6. **Quem vê um caso**: gestão vê todos. Técnico vê os que iniciou e aqueles em que tem ou teve tarefa. Dados de um processo
   podem ser sensíveis, então não seguem a regra aberta dos chamados.

## Consequências
- Mudar um formulário exige publicar de novo; casos antigos não mudam.
- A chave do campo é fixada quando o formulário é aplicado. Trocar o rótulo depois não quebra condições.
- `lib/flow-editor.test.ts` quebra se a tela oferecer um tipo de campo que o motor não aceita.
- Ainda não há raias, anexo em formulário, início pelo portal nem subprocesso.
