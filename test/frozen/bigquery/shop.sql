-- モデル: shop
-- BigQuery 用(試験的)。kasasagi で生成

CREATE TABLE customers (
    id INT64 GENERATED ALWAYS AS IDENTITY() NOT NULL OPTIONS(description="顧客ID"),
    email STRING NOT NULL OPTIONS(description="メールアドレス"),
    PRIMARY KEY (id) NOT ENFORCED
)
OPTIONS(description="顧客");

CREATE TABLE orders (
    id INT64 GENERATED ALWAYS AS IDENTITY() NOT NULL OPTIONS(description="注文ID"),
    customer_id INT64 NOT NULL OPTIONS(description="顧客ID"),
    total NUMERIC(12,0) DEFAULT 0 NOT NULL OPTIONS(description="合計金額"),
    ordered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP() NOT NULL OPTIONS(description="注文日時"),
    PRIMARY KEY (id) NOT ENFORCED
)
OPTIONS(description="注文");

ALTER TABLE orders ADD CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers (id) NOT ENFORCED;
