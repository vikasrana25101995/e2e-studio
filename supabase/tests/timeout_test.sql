begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'timeout_ms', 'tests.timeout_ms exists');
select col_is_null('public', 'tests', 'timeout_ms', 'timeout_ms is optional');
select col_has_check('public', 'tests', 'timeout_ms', 'timeout_ms is range-checked');

select * from finish();
rollback;
