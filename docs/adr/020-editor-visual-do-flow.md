# ADR-020: Editor visual do AXION Flow com bpmn-js

Status: aceito (2026-12-24). Completa o [ADR-014](014-flow-execucao.md). A numeração pula de 014 para 020 porque 015 a 019
estão reservados para a IA local.

## Contexto
Os fluxos só nasciam de modelos prontos ou de um BPMN importado. O pedido foi desenhar na tela, com uma barra lateral de
itens para arrastar: tarefas, decisões, caminhos, fins.

## Decisão
1. **bpmn-js** desenha e edita. O arquivo salvo é BPMN 2.0 padrão, o mesmo que o motor lê; não há formato próprio nem conversão.
2. **Barra lateral nossa, com os itens do AXION** e não com os do BPMN. Só aparece o que o motor executa, então não dá para
   desenhar algo que não roda. Cada item também entra por clique ou teclado, depois do item selecionado.
3. **Formulário no lugar de código**: gatilho, ação, pessoa, prazo e condição são campos. Condição mais elaborada, vinda de um
   BPMN importado, continua editável como texto.
4. **A validação é uma só, a do servidor** (`POST /v1/flows/validate`), a mesma da publicação. O editor mostra o que falta e
   leva até o item. `lib/flow-editor.test.ts` quebra se a lista de gatilhos, ações ou campos da tela divergir da do motor.
5. **Salvar não publica.** O rascunho fica separado da versão no ar. Se outra pessoa salvou antes, o editor avisa em vez de
   sobrescrever.

## Consequências
- A licença do bpmn-js exige a marca **bpmn.io visível e sem nada por cima** em todo desenho. Não esconder por CSS.
- O pacote só carrega nas telas com desenho.
- Importar um arquivo troca o desenho inteiro e zera o desfazer; o rascunho salvo continua no servidor até salvar de novo.
