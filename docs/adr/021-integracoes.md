# ADR-021: Tokens de API, webhook de entrada e eventos de saída

Status: aceito (2026-12-24). Completa o [ADR-014](014-flow-execucao.md).

## Contexto
Outros sistemas (monitoramento, ERP, BI) precisam abrir chamado, iniciar fluxo e saber o que mudou, sem usar a senha de alguém.

## Decisão
1. **Token de API age como quem criou, limitado aos escopos marcados.** Se a pessoa perde o papel ou sai da organização, o
   token perde junto. A auditoria registra o token usado. Só admin cria e revoga; o token aparece uma vez e o banco guarda o hash.
2. **Rota nega token por padrão.** Só entra em rota marcada com `@ApiScope`. Rota nova esquecida fica fechada, não aberta. Conta,
   equipe, console e os próprios tokens nunca aceitam token.
3. **O OpenAPI sai das rotas** marcadas e do esquema que elas validam, então não envelhece separado do código.
4. **Webhook de entrada é um endereço secreto por fluxo**, porque muito sistema só sabe chamar uma URL. Trocar o endereço invalida
   o anterior na hora. `Idempotency-Key` evita execução repetida.
5. **Os dados recebidos ficam em `event.body`** e o fluxo pode começar sem chamado. A validação avisa se uma etapa que depende
   de chamado vem antes de "Abrir chamado".
6. **Evento de saída nasce no banco**, na mesma transação da mudança, e um worker envia. Queda do destino não perde evento.
   Até 5 tentativas com intervalo crescente (30 s, 2 min, 8 min, 32 min); depois fica como falha, com reenvio pela tela.

## Consequências
- Quem tem o endereço do webhook inicia o fluxo: trate como senha. Fora da rede interna, só com HTTPS.
- A entrega é "pelo menos uma vez": o destino deve ignorar `X-Axion-Delivery` repetido. A ordem não é garantida.
- O chamado no evento vai no estado da hora do envio; `data` diz o que mudou.
- O histórico de envios é apagado depois de 30 dias.
