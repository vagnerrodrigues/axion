-- Conta criada com senha inicial (ex.: master via PLATFORM_ADMIN_INITIAL_PASSWORD) precisa trocar antes de usar o Console.
ALTER TABLE identities ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
