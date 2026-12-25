-- モデル: views
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE category (
    id integer NOT NULL,
    parent_id integer,
    name varchar(50),
    PRIMARY KEY (id)
);

CREATE TABLE customer (
    id integer NOT NULL,
    name varchar(50) NOT NULL,
    status varchar(10),
    region varchar(20),
    introduced_by integer,
    PRIMARY KEY (id)
);

CREATE TABLE items (
    id integer NOT NULL,
    order_id integer,
    product_id integer,
    quantity integer,
    price numeric(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE orders (
    id integer NOT NULL,
    customer_id integer,
    status varchar(10),
    amount numeric(12,2),
    ordered_at timestamptz,
    PRIMARY KEY (id)
);

CREATE TABLE payment (
    id integer NOT NULL,
    order_id integer,
    method varchar(10),
    amount numeric(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE product (
    id integer NOT NULL,
    category_id integer,
    name varchar(50),
    cost numeric(12,2),
    PRIMARY KEY (id)
);

CREATE VIEW base_view (
    id
) AS
select id from customer;

CREATE VIEW done_orders (
    id,
    amount
)
WITH (security_invoker = true) AS
select id, amount from orders where status = 'done'
WITH LOCAL CHECK OPTION;

CREATE VIEW no_columns AS
select count(*) as n, max(id) as last from orders;

CREATE MATERIALIZED VIEW sales_summary (
    customer_id,
    "Total"
) AS
select o.customer_id, sum(o.amount) as total
from orders o
group by o.customer_id -- 顧客ごと
;
COMMENT ON MATERIALIZED VIEW sales_summary IS '売上の集計';
COMMENT ON COLUMN sales_summary.customer_id IS '顧客';
CREATE UNIQUE INDEX sales_summary_uk ON sales_summary (customer_id);
CREATE INDEX "Sales Idx" ON sales_summary ("Total" DESC, customer_id);

CREATE VIEW "select" (
    "order",
    "Total"
) AS
select o.id, o.amount

from orders o
where o.amount > 0;

CREATE VIEW z_middle (
    id,
    "表示 名"
) AS
select c.id, c.name
from customer c
where c.status <> 'x' -- 最後はコメント
;
COMMENT ON VIEW z_middle IS '顧客 ''引用符'' と "記号"
1 行目
2 行目 */ ; -- 続き';
COMMENT ON COLUMN z_middle.id IS '番号';
COMMENT ON COLUMN z_middle."表示 名" IS '
論理名なし
2 行目';

CREATE VIEW a_top (
    id,
    "名前"
) AS
select b.id, b."表示 名" from z_middle b;
COMMENT ON VIEW a_top IS 'いちばん上';
COMMENT ON COLUMN a_top."名前" IS '表示する名前';

CREATE MATERIALIZED VIEW empty_summary AS
select id from z_middle -- 中身なし
WITH NO DATA;

CREATE VIEW large_done_orders AS
select id, amount from done_orders where amount > 100
WITH CASCADED CHECK OPTION;

CREATE MATERIALIZED VIEW reads_summary AS
select customer_id from sales_summary;

CREATE VIEW reads_empty AS
select id from empty_summary;
