-- モデル: views
-- PostgreSQL 用。kasasagi で生成

CREATE SCHEMA IF NOT EXISTS "Sales 部";

CREATE TABLE "Sales 部".category (
    id integer NOT NULL,
    parent_id integer,
    name varchar(50),
    PRIMARY KEY (id)
);

CREATE TABLE "Sales 部".customer (
    id integer NOT NULL,
    name varchar(50) NOT NULL,
    status varchar(10),
    region varchar(20),
    introduced_by integer,
    PRIMARY KEY (id)
);

CREATE TABLE "Sales 部".items (
    id integer NOT NULL,
    order_id integer,
    product_id integer,
    quantity integer,
    price numeric(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE "Sales 部".orders (
    id integer NOT NULL,
    customer_id integer,
    status varchar(10),
    amount numeric(12,2),
    ordered_at timestamptz,
    PRIMARY KEY (id)
);

CREATE TABLE "Sales 部".payment (
    id integer NOT NULL,
    order_id integer,
    method varchar(10),
    amount numeric(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE "Sales 部".product (
    id integer NOT NULL,
    category_id integer,
    name varchar(50),
    cost numeric(12,2),
    PRIMARY KEY (id)
);

SET search_path TO "Sales 部", public;

CREATE VIEW "Sales 部".base_view (
    id
) AS
select id from customer;

CREATE VIEW "Sales 部".done_orders (
    id,
    amount
)
WITH (security_invoker = true) AS
select id, amount from orders where status = 'done'
WITH LOCAL CHECK OPTION;

CREATE VIEW "Sales 部".no_columns AS
select count(*) as n, max(id) as last from orders;

CREATE MATERIALIZED VIEW "Sales 部".sales_summary (
    customer_id,
    "Total"
) AS
select o.customer_id, sum(o.amount) as total
from orders o
group by o.customer_id -- 顧客ごと
;
COMMENT ON MATERIALIZED VIEW "Sales 部".sales_summary IS '売上の集計';
COMMENT ON COLUMN "Sales 部".sales_summary.customer_id IS '顧客';
CREATE UNIQUE INDEX sales_summary_uk ON "Sales 部".sales_summary (customer_id);
CREATE INDEX "Sales Idx" ON "Sales 部".sales_summary ("Total" DESC, customer_id);

CREATE VIEW "Sales 部"."select" (
    "order",
    "Total"
) AS
select o.id, o.amount

from orders o
where o.amount > 0;

CREATE VIEW "Sales 部".z_middle (
    id,
    "表示 名"
) AS
select c.id, c.name
from customer c
where c.status <> 'x' -- 最後はコメント
;
COMMENT ON VIEW "Sales 部".z_middle IS '顧客 ''引用符'' と "記号"
1 行目
2 行目 */ ; -- 続き';
COMMENT ON COLUMN "Sales 部".z_middle.id IS '番号';
COMMENT ON COLUMN "Sales 部".z_middle."表示 名" IS '
論理名なし
2 行目';

CREATE VIEW "Sales 部".a_top (
    id,
    "名前"
) AS
select b.id, b."表示 名" from z_middle b;
COMMENT ON VIEW "Sales 部".a_top IS 'いちばん上';
COMMENT ON COLUMN "Sales 部".a_top."名前" IS '表示する名前';

CREATE MATERIALIZED VIEW "Sales 部".empty_summary AS
select id from z_middle -- 中身なし
WITH NO DATA;

CREATE VIEW "Sales 部".large_done_orders AS
select id, amount from done_orders where amount > 100
WITH CASCADED CHECK OPTION;

CREATE MATERIALIZED VIEW "Sales 部".reads_summary AS
select customer_id from sales_summary;

CREATE VIEW "Sales 部".reads_empty AS
select id from empty_summary;

RESET search_path;
