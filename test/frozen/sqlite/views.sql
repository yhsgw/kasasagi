-- モデル: views
-- SQLite 用。kasasagi で生成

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
    ordered_at datetime,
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

CREATE VIEW no_columns AS
select count(*) as n, max(id) as last from orders;

CREATE VIEW "select" (
    "order",
    Total
) AS
select o.id, o.amount

from orders o
where o.amount > 0;

CREATE VIEW z_middle -- 顧客 '引用符' と "記号"
-- 1 行目
-- 2 行目 */ ; -- 続き
(
    -- 番号
    id,
    --
    -- 論理名なし
    -- 2 行目
    "表示 名"
) AS
select c.id, c.name
from customer c
where c.status <> 'x' -- 最後はコメント
;

CREATE VIEW a_top -- いちばん上
(
    id,
    -- 表示する名前
    "名前"
) AS
select b.id, b."表示 名" from z_middle b;
