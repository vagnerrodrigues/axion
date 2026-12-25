-- Como a voz da assistente deve falar nomes e termos de cada organização. Só muda o áudio, nunca o texto exibido.
ALTER TABLE tenants ADD COLUMN voice_pronunciations jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(voice_pronunciations) = 'array' AND jsonb_array_length(voice_pronunciations) <= 50);
GRANT UPDATE (voice_pronunciations) ON tenants TO axion_app;
