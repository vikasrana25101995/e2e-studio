-- Spec §7: optional per-test step timeout; null = runner default (10s).
alter table public.tests
  add column timeout_ms integer check (timeout_ms between 1000 and 120000);
