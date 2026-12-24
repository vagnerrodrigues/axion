# ADR-025: Biblioteca de formulários e cadastros

Status: aceito (2026-12-24). Completa os ADRs [022](022-processos-e-formularios.md) e [023](023-raias-aprovacoes-e-tarefas.md).

## Contexto
O formulário morava dentro de cada etapa do desenho. Faltava criar uma vez e reaproveitar, manter cadastros (fornecedores,
equipamentos) e ter preenchimentos que passam por aprovação sem precisar desenhar um processo.

## Decisão
1. **Formulário é um item próprio, com rascunho e versões.** Versão publicada não muda (`form_versions` só insere).
2. **O processo copia os campos da versão** e guarda de onde vieram (`library: { formId, version }`). Publicar uma versão nova não
   mexe em processo nenhum: quem desenha decide quando atualizar. Editar os campos na etapa desfaz o vínculo.
3. **Cadastro é uma opção do formulário.** Ligada, cada preenchimento vira registro numerado, com busca, histórico campo a campo,
   arquivo e exportação. Tela, API e processo gravam pelo mesmo lugar (`RecordStore`).
4. **Aprovação gera um processo comum**, mantido pelo formulário: pedir, aprovar, devolver ou recusar, gravar. Usa a mesma caixa de
   tarefas, prazo e painel. Esse processo não se edita por fora (409 `form_managed`). Quem precisa de mais etapas desenha o próprio
   processo com a ação `record.save`.
5. **Registro só existe depois do ok.** Mudança também passa por aprovação, uma por vez, e o aprovador vê antes e depois.
6. **Campo `record`** escolhe um registro de outro cadastro e guarda `{ id, name }` com o nome da época, como pessoa e empresa.
7. **Valor que não repete** é garantido por índice único entre os registros ativos. CNPJ com ou sem pontuação é o mesmo valor.

## Permissões
Gestão cria e publica. A equipe toda preenche e consulta; em cadastro restrito, técnico vê só o que preencheu ou o que passou por
tarefa sua. Sem aprovação, corrige quem criou, coordenação e gestão; com aprovação, quem vê pode propor. Arquivar e exportar é da
coordenação e da gestão, e a exportação entra na auditoria.

## Consequências
- Campo com registros não troca de tipo; cria-se outro. Campo removido continua visível nos registros que já o tinham.
- Quem aprova pode aprovar o próprio pedido: em equipe pequena não haveria outra pessoa. Para impedir, desenhe o processo e marque
  "quem pediu não responde" na etapa.
- Dois pedidos iguais em aprovação ao mesmo tempo: o segundo a ser aprovado para com `duplicate_record`, e a gestão é avisada.
- Exportação vai até 10 mil registros por arquivo. Importar planilha ainda não existe.
