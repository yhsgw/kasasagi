-- モデル: shop
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE customers (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    email text NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT customers_email_key UNIQUE (email)
);
COMMENT ON TABLE customers IS '顧客';
COMMENT ON COLUMN customers.id IS '顧客ID';
COMMENT ON COLUMN customers.email IS 'メールアドレス';

CREATE TABLE orders (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    customer_id bigint NOT NULL,
    total numeric(12,0) DEFAULT 0 NOT NULL,
    ordered_at timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (id)
);
COMMENT ON TABLE orders IS '注文';
COMMENT ON COLUMN orders.id IS '注文ID';
COMMENT ON COLUMN orders.customer_id IS '顧客ID';
COMMENT ON COLUMN orders.total IS '合計金額';
COMMENT ON COLUMN orders.ordered_at IS '注文日時';

CREATE INDEX orders_customer_id_idx ON orders (customer_id, ordered_at DESC);

ALTER TABLE orders
    ADD CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT;
