begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'variables', 'tests.variables exists');
select col_not_null('public', 'tests', 'variables', 'variables is never null');
select col_default_is('public', 'tests', 'variables', '{}'::jsonb, 'variables defaults to an empty object');

select * from finish();
rollback;
