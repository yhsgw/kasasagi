-- モデル: tricky
-- MySQL 9.7、8.4 用。kasasagi で生成

CREATE DATABASE IF NOT EXISTS `Sales 部`;

CREATE TABLE `Sales 部`.no_key (
    x longtext
);

CREATE TABLE `Sales 部`.`order` (
    `select` bigint unsigned NOT NULL AUTO_INCREMENT COMMENT '番号',
    `Mixed Case` varchar(20) NOT NULL COMMENT '
論理名なし',
    `quote``d` decimal(12,2) DEFAULT 0,
    `金額` decimal(12,0) NOT NULL,
    state enum('a','b c','it''s') NOT NULL DEFAULT 'it''s',
    tags set('x','y'),
    at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    price$ double,
    manager bigint unsigned,
    PRIMARY KEY (`select`),
    CONSTRAINT order_uk UNIQUE (`Mixed Case`, `金額`),
    CONSTRAINT shared UNIQUE (manager),
    INDEX `Order Idx` (at DESC, `quote``d`),
    UNIQUE INDEX order_unique_idx (`金額` DESC, at)
) COMMENT = '注文 ''引用符'' \\ と "記号"
1 行目
2 行目 ''x''; -- コメントではない

空行のあと \\';

CREATE TABLE `Sales 部`.shipments (
    id int NOT NULL AUTO_INCREMENT,
    o bigint unsigned,
    n int,
    u char(36) DEFAULT (uuid()),
    body text DEFAULT ('it''s'),
    data json DEFAULT (json_object()),
    total int DEFAULT (1 + 2),
    previous int,
    touched timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    seen timestamp NULL,
    PRIMARY KEY (id)
);

CREATE TABLE `Sales 部`.`明細` (
    `order` bigint unsigned NOT NULL,
    no int NOT NULL,
    code char(3) DEFAULT 'a\\b',
    flag boolean NOT NULL DEFAULT true,
    bits bit(3) DEFAULT b'101',
    raw varbinary(16),
    `empty` varchar(10) NOT NULL DEFAULT '',
    day date DEFAULT '2020-01-02',
    PRIMARY KEY (`order`, no),
    INDEX shared (code)
) COMMENT = '注文明細';

ALTER TABLE `Sales 部`.`order`
    ADD CONSTRAINT self FOREIGN KEY (manager)
    REFERENCES `Sales 部`.`order` (`select`) ON DELETE SET NULL;
ALTER TABLE `Sales 部`.shipments
    ADD CONSTRAINT composite FOREIGN KEY (o, n)
    REFERENCES `Sales 部`.`明細` (`order`, no) ON DELETE RESTRICT;
ALTER TABLE `Sales 部`.shipments
    ADD CONSTRAINT previous FOREIGN KEY (previous)
    REFERENCES `Sales 部`.shipments (id);
ALTER TABLE `Sales 部`.`明細`
    ADD CONSTRAINT meisai_fk FOREIGN KEY (`order`)
    REFERENCES `Sales 部`.`order` (`select`) ON DELETE CASCADE ON UPDATE CASCADE;
