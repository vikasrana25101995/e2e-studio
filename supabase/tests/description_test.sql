begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'description', 'tests.description exists');
select col_is_null('public', 'tests', 'description', 'description is optional');
select col_has_check('public', 'tests', 'description', 'description is length-checked');

select * from finish();
rollback;
