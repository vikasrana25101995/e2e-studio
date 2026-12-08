begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'tags', 'tests.tags exists');
select col_not_null('public', 'tests', 'tags', 'tags is never null');
select col_default_is('public', 'tests', 'tags', '{}'::text[], 'tags defaults to empty');

select * from finish();
rollback;
