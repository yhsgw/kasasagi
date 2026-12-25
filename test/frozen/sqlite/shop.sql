-- モデル: shop
-- SQLite 用。kasasagi で生成

CREATE TABLE customers -- 顧客
(
    -- 顧客ID
    id integer NOT NULL PRIMARY KEY AUTOINCREMENT,
    -- メールアドレス
    email text NOT NULL,
    CONSTRAINT customers_email_key UNIQUE (email)
);

CREATE TABLE orders -- 注文
(
    -- 注文ID
    id integer NOT NULL PRIMARY KEY AUTOINCREMENT,
    -- 顧客ID
    customer_id integer NOT NULL,
    -- 合計金額
    total numeric(12,0) NOT NULL DEFAULT 0,
    -- 注文日時
    ordered_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT
);
CREATE INDEX orders_customer_id_idx ON orders (customer_id, ordered_at DESC);
