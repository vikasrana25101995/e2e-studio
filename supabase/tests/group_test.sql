begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'group_name', 'tests.group_name exists');
select col_is_null('public', 'tests', 'group_name', 'group_name is optional');
select col_has_check('public', 'tests', 'group_name', 'group_name length is checked');

select * from finish();
rollback;
