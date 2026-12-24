# ADR-029: Conversa do chamado no portal

Status: aceito (2026-12-24)

## Contexto
Com a conversa crescendo, o cliente rolava a página até o fim para ler a última mensagem e escrever. E não tinha como mandar um print.

## Decisão
1. **A mensagem mais recente fica no alto**, logo abaixo do título da conversa, e **a caixa de texto fica presa ao rodapé da tela**. Foi o
   pedido do Vagner; a alternativa era a ordem de mensageiro, com a mais nova embaixo. A estação da equipe continua nessa ordem.
   Ao abrir o chamado, o cursor já está na caixa. No celular ela só fica à vista: com o foco, o teclado cobriria a conversa.
   Nenhuma mensagem fica cortada pela caixa: a que não cabe inteira some e um aviso diz quantas anteriores faltam. Exceção: a mais
   recente e as maiores que metade da área.
2. **O pedido original recolhe** quando a conversa começa, com "Ver detalhes" para abrir. Aberto, ele empurraria a última mensagem para fora
   da tela.
3. **Anexo por botão, arrastando ou com Ctrl+V.** Usa o armazenamento e a tabela que a equipe já usava. A mensagem pode ser só o anexo.
4. **Imagem é aberta na tela só se os bytes confirmarem** PNG, JPEG, GIF ou WebP, com CSP `sandbox`. O resto, SVG incluso, só baixa.
5. **O cliente alcança só anexo de mensagem pública** em chamado dele, e envia até 200 MB em 24 h.

## Consequências
- Arquivo anexado e retirado antes de enviar fica no disco, sem mensagem e fora da vista de todos. Já era assim na equipe; falta uma limpeza.
