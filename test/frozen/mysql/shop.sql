-- モデル: shop
-- MySQL 9.7、8.4 用。kasasagi で生成

CREATE TABLE customers (
    id bigint NOT NULL AUTO_INCREMENT COMMENT '顧客ID',
    email varchar(200) NOT NULL COMMENT 'メールアドレス',
    PRIMARY KEY (id),
    CONSTRAINT customers_email_key UNIQUE (email)
) COMMENT = '顧客';

CREATE TABLE orders (
    id bigint NOT NULL AUTO_INCREMENT COMMENT '注文ID',
    customer_id bigint NOT NULL COMMENT '顧客ID',
    total decimal(12,0) NOT NULL DEFAULT 0 COMMENT '合計金額',
    ordered_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '注文日時',
    PRIMARY KEY (id),
    INDEX orders_customer_id_idx (customer_id, ordered_at DESC)
) COMMENT = '注文';

ALTER TABLE orders
    ADD CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT;
