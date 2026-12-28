CREATE TABLE parent (id INTEGER PRIMARY KEY);
CREATE TABLE items (
  id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE CHECK (name <> ''), price REAL,
  doubled REAL GENERATED ALWAYS AS (price * 2) STORED, untyped,
  parent_id INT REFERENCES parent DEFERRABLE INITIALLY DEFERRED,
  gone INT REFERENCES missing(id), lost INT REFERENCES parent(absent),
  UNIQUE (name, price) ON CONFLICT IGNORE
);
CREATE INDEX items_expr ON items (lower(name));
CREATE INDEX items_part ON items (price) WHERE price > 0;
CREATE INDEX items_collate ON items (price COLLATE NOCASE);
CREATE TABLE keyed (code TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE nullable (code TEXT PRIMARY KEY);
CREATE TABLE exact (id INTEGER PRIMARY KEY, x ANY) STRICT;
CREATE TABLE "bad
name" (id INT);
CREATE TABLE odd_type (x "a;b");
CREATE TABLE copied AS SELECT * FROM items;
CREATE INDEX broken_index ON nowhere (x);
CREATE VIEW item_names AS SELECT name FROM items;
CREATE VIEW broken AS SELECT * FROM missing;
CREATE TEMP VIEW hidden AS SELECT 1 AS id;
CREATE TRIGGER items_trigger AFTER INSERT ON items BEGIN SELECT 1; END;
CREATE VIRTUAL TABLE search USING fts5(body);
