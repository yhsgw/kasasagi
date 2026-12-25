-- モデル: tricky
-- SQLite 用。kasasagi で生成

CREATE TABLE no_key (
    x text
);

CREATE TABLE "order" -- 注文 '引用符' (括弧, カンマ) と "記号"
-- 1 行目 */ の途中
-- 2 行目 'x'; -- コメントではない
--
-- 空行のあと
(
    -- 番号
    "select" integer NOT NULL CONSTRAINT "order pk" PRIMARY KEY AUTOINCREMENT,
    --
    -- 論理名なし
    -- (2 行目
    "Mixed Case" varchar(20) NOT NULL,
    "quote""d" decimal(12,2) DEFAULT 0,
    "金額" numeric NOT NULL,
    at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- 価格
    price$ double precision,
    manager integer,
    CONSTRAINT order_uk UNIQUE ("Mixed Case", "金額"),
    CONSTRAINT self FOREIGN KEY (manager) REFERENCES "order" ("select") ON DELETE SET NULL
);
CREATE INDEX "Order Idx" ON "order" (at DESC, "quote""d");
CREATE UNIQUE INDEX order_unique_idx ON "order" (manager);

CREATE TABLE shipments (
    id integer NOT NULL,
    o integer,
    n integer,
    u text DEFAULT (lower(hex(randomblob(16)))),
    day date DEFAULT (date('now', '+1 day')),
    sum integer DEFAULT ((1) + (2)),
    previous integer,
    CONSTRAINT "check" PRIMARY KEY (id),
    CONSTRAINT composite FOREIGN KEY (o, n) REFERENCES "明細" ("order", "no") ON DELETE RESTRICT ON UPDATE SET DEFAULT,
    CONSTRAINT previous FOREIGN KEY (previous) REFERENCES shipments (id)
);

CREATE TABLE "明細" -- 注文明細
(
    "order" integer NOT NULL,
    "no" integer NOT NULL,
    code text DEFAULT 'it''s (x',
    flag boolean NOT NULL DEFAULT true,
    empty text NOT NULL DEFAULT '',
    minus real DEFAULT -1.5,
    raw blob DEFAULT x'00ff',
    PRIMARY KEY ("order", "no"),
    CONSTRAINT "meisai fk" FOREIGN KEY ("order") REFERENCES "order" ("select") ON DELETE CASCADE ON UPDATE CASCADE
);
