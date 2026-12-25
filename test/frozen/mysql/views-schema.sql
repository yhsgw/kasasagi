-- モデル: views
-- MySQL 9.7、8.4 用。kasasagi で生成

CREATE DATABASE IF NOT EXISTS `Sales 部`;

CREATE TABLE `Sales 部`.category (
    id int NOT NULL,
    parent_id int,
    name varchar(50),
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.customer (
    id int NOT NULL,
    name varchar(50) NOT NULL,
    status varchar(10),
    region varchar(20),
    introduced_by int,
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.items (
    id int NOT NULL,
    order_id int,
    product_id int,
    quantity int,
    price decimal(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.orders (
    id int NOT NULL,
    customer_id int,
    status varchar(10),
    amount decimal(12,2),
    ordered_at datetime(6),
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.payment (
    id int NOT NULL,
    order_id int,
    method varchar(10),
    amount decimal(12,2),
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.product (
    id int NOT NULL,
    category_id int,
    name varchar(50),
    cost decimal(12,2),
    PRIMARY KEY (id)
);

USE `Sales 部`;

CREATE VIEW `Sales 部`.base_view (
    id
) AS
select id from customer;

CREATE SQL SECURITY INVOKER VIEW `Sales 部`.done_orders (
    id,
    amount
) AS
select id, amount from orders where status = 'done'
WITH LOCAL CHECK OPTION;

CREATE VIEW `Sales 部`.no_columns AS
select count(*) as n, max(id) as last from orders;

CREATE VIEW `Sales 部`.`select` (
    `order`,
    Total
) AS
select o.id, o.amount

from orders o
where o.amount > 0;

-- 顧客 '引用符' と "記号"
-- 1 行目
-- 2 行目 */ ; -- 続き
--   id: 番号
--   表示 名:
--   表示 名: 論理名なし
--   表示 名: 2 行目
CREATE VIEW `Sales 部`.z_middle (
    id,
    `表示 名`
) AS
select c.id, c.name
from customer c
where c.status <> 'x' -- 最後はコメント
;

-- いちばん上
--   名前: 表示する名前
CREATE VIEW `Sales 部`.a_top (
    id,
    `名前`
) AS
select b.id, b.`表示 名` from z_middle b;

CREATE VIEW `Sales 部`.large_done_orders AS
select id, amount from done_orders where amount > 100
WITH CASCADED CHECK OPTION;
