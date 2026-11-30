-- Existing stores start at the previous card form limit. New stores start at 1x.
alter table store_settings
  add column if not exists card_max_installments smallint not null default 12
  check (card_max_installments between 1 and 12);
alter table store_settings alter column card_max_installments set default 1;

-- A hosted preference keeps the limit it was created with on an idempotent retry.
alter table payments
  add column if not exists card_max_installments smallint;
