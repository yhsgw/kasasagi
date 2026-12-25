-- モデル: tricky
-- BigQuery 用(試験的)。kasasagi で生成

CREATE TABLE sales_mart.events (
    bucket INT64,
    payload JSON
)
PARTITION BY RANGE_BUCKET(bucket, GENERATE_ARRAY(0, 100, 10));

CREATE TABLE sales_mart.logs (
    line STRING
)
PARTITION BY _PARTITIONDATE;

CREATE TABLE sales_mart.`order` (
    `select` INT64 GENERATED ALWAYS AS IDENTITY() NOT NULL OPTIONS(description="番号"),
    region STRING(10) NOT NULL OPTIONS(description="\n論理名なし\n2 行目"),
    `金額` NUMERIC(12, 2) DEFAULT 0,
    ordered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP() NOT NULL,
    tags ARRAY<STRING> DEFAULT ['a', 'b'],
    lines ARRAY<STRUCT<sku STRING NOT NULL, qty INT64, `単 価` NUMERIC, opts STRUCT<gift BOOL>>> OPTIONS(description="明細"),
    PRIMARY KEY (`select`, region) NOT ENFORCED
)
PARTITION BY TIMESTAMP_TRUNC(ordered_at, MONTH)
CLUSTER BY region, `select`
OPTIONS(description="注文 \"引用符\" と 'q'\n1 行目 \\n は改行ではない\n2 行目 */ -- 続き\t終わり");

CREATE TABLE sales_mart.`出荷` (
    id STRING DEFAULT GENERATE_UUID() NOT NULL,
    `order` INT64,
    region STRING,
    day DATE,
    valid RANGE<DATE>,
    PRIMARY KEY (id) NOT ENFORCED
)
PARTITION BY day;

ALTER TABLE sales_mart.`出荷` ADD CONSTRAINT `出荷 fk` FOREIGN KEY (`order`, region) REFERENCES sales_mart.`order` (`select`, region) NOT ENFORCED;
