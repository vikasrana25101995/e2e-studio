-- One optional group per test (e.g. Communication), for the tests list accordion; null = ungrouped.
-- Tags stay many-per-test for filtering; a group is single so a test sits in exactly one accordion.
alter table public.tests
  add column group_name text check (char_length(group_name) between 1 and 60);
