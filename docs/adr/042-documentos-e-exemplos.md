# ADR-042 — Documentos e exemplos como conhecimento (Central da IA, fase 2)

Status: aceito (2026-12-26). Migração 0051.

## Decisão
- **Documento vira artigo da base.** `kb_documents` guarda arquivo ou endereço, texto extraído e versões; publicar
  cria (ou atualiza) um artigo, e a busca que já existe (palavras + BGE-M3, ADR-013) passa a alcançá-lo. Não há um
  segundo índice, nem segunda regra de quem pode ler.
- **Nada é consultado sem publicar.** Enviar e processar não muda o que a IA responde. Versão nova também espera
  publicação; a anterior continua valendo.
- **Fila no banco, um documento por vez**, dentro da API (`kb_document_claim`), com a extração em uma thread separada
  com teto de 256 MB e 90 s. O servidor atual tem pouca memória livre.
- **Formatos:** PDF (`unpdf`), DOCX e XLSX (leitor de zip próprio, com teto de 40 MB descompactados), TXT, MD, CSV,
  HTML e endereços https. Texto guardado até 200 mil caracteres; o que passar é cortado e avisado na tela.
- **Endereços** passam pela mesma proteção dos webhooks: só https e só internet pública (IP conferido na conexão e em
  cada redirecionamento), salvo `WEBHOOK_ALLOW_PRIVATE=on`.
- **Duplicidade:** mesmo arquivo ou endereço é recusado; texto idêntico em arquivos diferentes é sinalizado.
- **Validade:** artigo vencido (`kb_articles.valid_until`) sai da busca da IA e do portal, sem ser apagado.
- **Exemplos** (`ai_examples`, com versões): a conversa recebe até três exemplos com palavras em comum com a pergunta
  (teto de 3 mil caracteres). As observações internas não vão ao modelo. Exemplo "só equipe" nunca vai ao portal.

## Depende de infraestrutura
- OCR para PDF digitalizado (hoje o documento falha com o motivo).
- Armazenamento de objetos quando houver mais de um servidor: os arquivos ficam no volume de anexos.
- Exemplos são escolhidos por palavras; escolher por sentido exige guardar o vetor de cada exemplo.
