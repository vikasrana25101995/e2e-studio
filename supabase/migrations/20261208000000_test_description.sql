-- Optional free-text note on what a test checks; null = none.
alter table public.tests
  add column description text check (char_length(description) <= 2000);
