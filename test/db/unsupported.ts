// 図にできない定義を集めた、PostgreSQL のスキーマ。
export const UNSUPPORTED = `
  create extension btree_gist;
  create schema other; create table other.t (id int primary key);
  create type mood as enum ('good', 'bad');
  create domain email as varchar(100) check (value like '%@%');
  create sequence loose_seq;
  create table parent (id int primary key);
  create table child (extra int) inherits (parent);
  create table customized (id int generated always as identity (start with 100 increment by 10));
  create table items (
    id serial primary key,
    parent_id int, other_id int references other.t,
    code text, label text collate "C", mail email, feeling mood,
    price int check (price > 0), doubled int generated always as (price * 2) stored,
    during tstzrange,
    constraint items_other_fkey foreign key (other_id) references other.t,
    constraint items_parent_fkey foreign key (parent_id) references parent match full deferrable,
    constraint items_code_key unique nulls not distinct (code),
    constraint items_no_overlap exclude using gist (code with =, during with &&)
  );
  alter table items drop constraint items_other_id_fkey;
  alter table items enable row level security;
  create policy items_policy on items using (true);
  create index items_expr on items (lower(code));
  create index items_part on items (code) where price > 1;
  create index items_hash on items using hash (code);
  create index items_pattern on items (code text_pattern_ops);
  create index items_include on items (code) include (label);
  create index items_nulls on items (code desc nulls last);
  create statistics items_stats on code, label from items;
  create function touch() returns trigger language plpgsql as 'begin return new; end';
  create trigger items_trigger before update on items for each row execute function touch();
  create rule items_rule as on delete to items do instead nothing;
  create view item_names as select code from items;
  create materialized view item_cache as select code from items;
  create table logs (at date not null) partition by range (at);
  alter table logs enable row level security;
  create table logs_2026 partition of logs for values from ('2026-01-01') to ('2027-01-01');
  create table "bad\nname" (id int);
`;

/** モデルで表せない指定の付いたビュー */
export const VIEW_SETTINGS = `
  create schema other; create table other.t (id int primary key);
  create domain email as varchar(100);
  create table items (id int primary key, code text collate "C", mail email);
  create view barrier with (security_barrier = true, security_invoker = off) as select id from items;
  create view outside as select i.id, t.id as other_id, i.mail from items i join other.t t on t.id = i.id;
  create view defaulted as select id, code from items;
  alter view defaulted alter column code set default 'x';
  create rule defaulted_rule as on delete to defaulted do instead nothing;
  create view "bad\nname" as select 1 as a;
  create materialized view cached with (fillfactor = 70, autovacuum_enabled = false) as select id, code from items with no data;
  alter materialized view cached alter column code set statistics 500;
  create unique index cached_id on cached (id);
  create index cached_expr on cached (lower(code));
  create index cached_part on cached (code) where id > 1;
  create index cached_hash on cached using hash (code);
  create index cached_include on cached (id desc) include (code);
  comment on index cached_id is 'x';
`;
