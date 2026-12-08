-- Variables for one test, layered over the project's: project_variables < tests.variables < local secrets.
-- Non-secret values only, like project_variables (spec §4): secrets stay in the desktop keychain.
alter table public.tests
  add column variables jsonb not null default '{}' check (jsonb_typeof(variables) = 'object');
