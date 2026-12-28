// 図にできない定義の説明を、ひととおり出す PostgreSQL の定義。
// 確認済みの記録に入る指紋が、版を重ねても変わらないことを確かめるために使う。

/** どの版でも作れるもの */
export const EVERY_DETAIL = `
  create extension btree_gist;
  create schema other; create table other.t (id int primary key);
  create foreign data wrapper nowhere; create server nowhere foreign data wrapper nowhere;
  create foreign table far (id int) server nowhere;
  create sequence loose_seq;
  create type mood as enum ('good', 'bad');
  create type "a'b" as enum ('x');
  create domain email as varchar(100) check (value like '%@%');
  create domain strict_code as text not null default 'x' check (value <> '');
  create domain plain as integer;
  create function touch() returns trigger language plpgsql as 'begin return new; end';

  create table parent (id int primary key, other int, unique (id, other));
  create table child (extra int) inherits (parent);
  create unlogged table quick (id int);
  create table stored (id int) with (fillfactor = 70);
  create table customized (id int generated always as identity (start with 100 increment by 10));
  create table odd_type (x "a'b");
  create table "bad\nname" (id int);
  create table " spaced" (id int);
  create table "__proto__" (id int);
  create table logs (at date not null) partition by range (at);
  create table logs_2026 partition of logs for values from ('2026-01-01') to ('2027-01-01');

  create table items (
    id int primary key, parent_id int, parent_other int, other_id int,
    code text, label text collate "C", mail email, strict strict_code, number plain, feeling mood,
    price int, doubled int generated always as (price * 2) stored, during tstzrange,
    constraint items_price_check check (price > 0),
    constraint items_no_overlap exclude using gist (code with =, during with &&),
    constraint items_code_key unique nulls not distinct (code),
    constraint items_label_key unique (label) include (code),
    constraint items_id_key unique (id) deferrable,
    constraint "bad\nunique" unique (price),
    constraint items_parent_fkey foreign key (parent_id) references parent match full deferrable,
    constraint items_action_fkey foreign key (parent_id, parent_other) references parent (id, other)
      on delete set null (parent_other),
    constraint items_other_fkey foreign key (other_id) references other.t,
    constraint "bad\nkey" foreign key (parent_id) references parent
  );
  alter table items add constraint items_late_fkey foreign key (parent_id) references parent not valid;
  comment on constraint items_id_key on items is 'x';
  alter table items enable row level security;
  create policy items_policy on items using (true);
  create index items_expr on items (lower(code));
  create index items_part on items (code) where price > 1;
  create index items_hash on items using hash (code);
  create index items_pattern on items (code text_pattern_ops);
  create index "bad\nindex" on items (code);
  create index items_include on items (code) include (label);
  create unique index items_nulls on items (code desc nulls last) nulls not distinct;
  create index items_stored on items (code) with (fillfactor = 70);
  create index items_broken on items (code);
  update pg_index set indisvalid = false where indexrelid = 'items_broken'::regclass;
  comment on index items_include is 'x';
  create statistics items_stats on code, label from items;
  create trigger items_trigger before update on items for each row execute function touch();
  create constraint trigger items_later after update on items for each row execute function touch();
  create rule items_rule as on delete to items do instead nothing;

  -- 15 は、カラムにテーブルの名前を付けて返すので、テーブルを読まないビューにする
  create view item_names as select 'x'::text as code;
  create view barrier with (security_barrier = true, security_invoker = off) as select 1 as id;
  create view defaulted as select 1 as id, 'x'::text as code;
  alter view defaulted alter column code set default 'x';
  create view no_columns as select;
  create view "bad\nview" as select 1 as a;
  create access method heap2 type table handler heap_tableam_handler;
  create materialized view cached using heap2 with (fillfactor = 70) as select 1 as id, 'x'::text as code;
  alter materialized view cached alter column code set statistics 500;
  create materialized view "bad\ncache" as select 1 as a;
`;

/** 18 より前の版では作れないもの */
export const RECENT_DETAILS = `
  create extension btree_gist;
  create table parent (id int primary key);
  create table stays (
    room int, during tstzrange, parent_id int,
    constraint stays_key unique (room, during without overlaps),
    constraint stays_parent_fkey foreign key (parent_id) references parent not enforced
  );
  create table guests (
    room int, during tstzrange,
    constraint guests_stay_fkey foreign key (room, period during) references stays (room, period during)
  );
`;
