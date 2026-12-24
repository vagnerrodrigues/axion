# ADR-029: Conversa do chamado no portal

Status: aceito (2026-12-24)

## Contexto
Com a conversa crescendo, o cliente rolava a página até o fim para ler a última mensagem e escrever. E não tinha como mandar um print.

## Decisão
1. **Ordem de mensageiro: a mais nova embaixo, junto da caixa de texto**, que fica presa ao rodapé da tela. É a mesma ordem da estação da
   equipe. A tela abre já na última mensagem e volta a ela a cada envio e a cada resposta que chega. Se a pessoa subir para reler, a tela
   não se mexe e um botão leva de volta. A primeira versão tinha a mais nova no alto; no uso, quem abria lia o pé da tela, achava
   mensagem antiga e rolava para procurar a última.
   Ao abrir o chamado, o cursor já está na caixa. No celular ela só fica à vista: com o foco, o teclado cobriria a conversa.
2. **O pedido original é o começo da conversa**, sempre aberto: subir mostra tudo, sem nada recolhido.
3. **Anexo por botão, arrastando ou com Ctrl+V.** Usa o armazenamento e a tabela que a equipe já usava. A mensagem pode ser só o anexo.
4. **Imagem é aberta na tela só se os bytes confirmarem** PNG, JPEG, GIF ou WebP, com CSP `sandbox`. O resto, SVG incluso, só baixa.
5. **O cliente alcança só anexo de mensagem pública** em chamado dele, e envia até 200 MB em 24 h.

## Consequências
- Arquivo anexado e retirado antes de enviar fica no disco, sem mensagem e fora da vista de todos. Já era assim na equipe; falta uma limpeza.
