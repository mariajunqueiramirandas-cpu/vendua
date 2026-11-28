-- 0158_custom_payment_methods.sql — the store's own ways to pay (a city's social currency, a local
-- voucher): paid on delivery or at the counter and confirmed by the store, like cash.
--   store_settings.custom_payment_methods — [{ "id": "custom_<10 [a-z0-9]>", "label": text,
--     "instructions": text | null }]; Core writes it (admin /payments/custom) and reads it via
--     payment-adjustments.ts. payment_methods, payment_methods_off, payment_adjustments and
--     preorder_payment_methods name one by its id, like the built-in methods.
--   an order paid with one keeps the name it had in payment.label (no column: orders.payment)
-- Additive (ADR 0041): an older Core never reads it, and refuses a custom id at checkout.
-- Re-runnable.
alter table store_settings
  add column if not exists custom_payment_methods jsonb not null default '[]'::jsonb;
alter table store_settings drop constraint if exists store_settings_custom_payment_methods_check;
alter table store_settings add constraint store_settings_custom_payment_methods_check
  check (jsonb_typeof(custom_payment_methods) = 'array' and jsonb_array_length(custom_payment_methods) <= 8);
