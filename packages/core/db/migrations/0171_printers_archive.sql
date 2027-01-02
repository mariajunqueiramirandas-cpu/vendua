-- 0171_printers_archive.sql — let the merchant exclude printers the print agent keeps finding
-- (office printers, virtual queues, COM ports they don't want). Keeping the row with archived_at
-- stops PUT /agent/printers from re-adding it, preserves print_jobs history on past orders, and
-- lets the merchant bring it back ("trazer de volta") without unpairing the device.
-- Additive only. Re-runnable.

alter table printers add column if not exists archived_at timestamptz;
