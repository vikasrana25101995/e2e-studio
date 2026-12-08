-- Free-form labels on a test (e.g. smoke, dashboard), to group and find tests.
alter table public.tests
  add column tags text[] not null default '{}' check (cardinality(tags) <= 20);
