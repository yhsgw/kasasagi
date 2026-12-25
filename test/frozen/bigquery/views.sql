-- モデル: views
-- BigQuery 用(試験的)。kasasagi で生成

CREATE TABLE shop.category (
    id INT64 NOT NULL,
    parent_id INT64,
    name STRING,
    PRIMARY KEY (id) NOT ENFORCED
);

CREATE TABLE shop.customer (
    id INT64 NOT NULL,
    name STRING NOT NULL,
    status STRING,
    region STRING,
    introduced_by INT64,
    PRIMARY KEY (id) NOT ENFORCED
);

CREATE TABLE shop.items (
    id INT64 NOT NULL,
    order_id INT64,
    product_id INT64,
    quantity INT64,
    price NUMERIC(12,2),
    PRIMARY KEY (id) NOT ENFORCED
);

CREATE TABLE shop.orders (
    id INT64 NOT NULL,
    customer_id INT64,
    status STRING,
    amount NUMERIC(12,2),
    ordered_at TIMESTAMP,
    PRIMARY KEY (id) NOT ENFORCED
)
PARTITION BY DATE(ordered_at);

CREATE TABLE shop.payment (
    id INT64 NOT NULL,
    order_id INT64,
    method STRING,
    amount NUMERIC(12,2),
    PRIMARY KEY (id) NOT ENFORCED
);

CREATE TABLE shop.product (
    id INT64 NOT NULL,
    category_id INT64,
    name STRING,
    cost NUMERIC(12,2),
    PRIMARY KEY (id) NOT ENFORCED
);

--   customer_id: 顧客
CREATE MATERIALIZED VIEW shop.daily_sales
PARTITION BY DATE(ordered_at)
CLUSTER BY customer_id
OPTIONS(description="日ごとの売上", refresh_interval_minutes=60, max_staleness=INTERVAL "4:30:0" HOUR TO SECOND) AS
select o.ordered_at, o.customer_id, sum(o.amount) as total
from shop.orders o
group by o.ordered_at, o.customer_id;

CREATE MATERIALIZED VIEW shop.ranking
OPTIONS(enable_refresh=false, max_staleness=INTERVAL "0:30:0" HOUR TO SECOND, allow_non_incremental_definition=true) AS
select id, rank() over (order by amount) as place from shop.orders;

CREATE VIEW shop.top_customers (
    id OPTIONS(description="番号"),
    name
)
OPTIONS(description="上位の顧客\n\"引用符\" と \\") AS
select c.id, c.name
from shop.customer c
qualify true -- 最後はコメント
;
