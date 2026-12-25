/** 取り込めないものを、ひととおり含む定義 */
export const UNSUPPORTED = `
CREATE DATABASE OTHER_DB;
CREATE TABLE OTHER_DB.outside (id int PRIMARY KEY);
CREATE TABLE parent (id int PRIMARY KEY, code varchar(10) NOT NULL, UNIQUE KEY parent_code (code));
CREATE TABLE items (
  id int AUTO_INCREMENT PRIMARY KEY,
  name varchar(200),
  price decimal(8,2) DEFAULT 1.50 CHECK (price > 0),
  doubled decimal(10,2) GENERATED ALWAYS AS (price * 2) STORED,
  hidden int INVISIBLE,
  label varchar(20) COLLATE utf8mb4_bin,
  touched timestamp NULL ON UPDATE CURRENT_TIMESTAMP,
  place point NOT NULL SRID 0,
  parent_id int,
  outside_id int,
  KEY items_expr ((lower(name))),
  KEY items_part (name(10)),
  FULLTEXT KEY items_text (name),
  SPATIAL KEY items_place (place),
  KEY items_hidden (price) INVISIBLE,
  KEY items_comment (label) COMMENT '説明',
  CONSTRAINT items_parent FOREIGN KEY (parent_id) REFERENCES parent (id),
  CONSTRAINT items_outside FOREIGN KEY (outside_id) REFERENCES OTHER_DB.outside (id)
);
CREATE TABLE logs (id int, at date) PARTITION BY RANGE (id) (PARTITION p0 VALUES LESS THAN (10));
CREATE TABLE plain (id int PRIMARY KEY) ENGINE = MyISAM;
CREATE VIEW item_names AS SELECT name FROM items;
CREATE TRIGGER items_trigger BEFORE INSERT ON items FOR EACH ROW SET NEW.name = 'x';
CREATE PROCEDURE touch() SELECT 1;
CREATE EVENT nightly ON SCHEDULE EVERY 1 DAY DO SELECT 1;
`;
