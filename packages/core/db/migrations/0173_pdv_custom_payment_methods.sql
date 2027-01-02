-- 0173_pdv_custom_payment_methods.sql — the store's own ways to pay (0160) at the counter:
--   pdv_payments.method  — the 5 built-in PDV methods OR a custom_<10 [a-z0-9]> id
--   pdv_payments.label   — the name it had when taken (frozen; the store may rename or delete it)
-- cash_sessions.counted / expected are jsonb, so custom method keys fit natively.
-- Additive (ADR 0041): an older Core never reads the label, and its method check still holds
-- the built-ins. Re-runnable.

alter table pdv_payments drop constraint if exists pdv_payments_method_check;
-- not valid: every existing row already satisfied the stricter built-in check; avoids scanning
-- pdv_payments under an ACCESS EXCLUSIVE lock
alter table pdv_payments add constraint pdv_payments_method_check
  check (method in ('cash', 'pix', 'credit', 'debit', 'voucher')
         or method ~ '^custom_[a-z0-9]{10}$') not valid;

alter table pdv_payments add column if not exists label text;
alter table pdv_payments drop constraint if exists pdv_payments_label_check;
-- not valid: the column is new (all null), so there is nothing to scan under the table's lock
alter table pdv_payments add constraint pdv_payments_label_check
  check (label is null or char_length(label) between 1 and 40) not valid;
