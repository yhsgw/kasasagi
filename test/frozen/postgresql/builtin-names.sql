-- モデル: builtin
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE constructor (
    "valueOf" integer NOT NULL,
    constructor integer,
    PRIMARY KEY ("valueOf")
);

CREATE TABLE "toString" (
    "valueOf" integer NOT NULL,
    constructor integer,
    PRIMARY KEY ("valueOf")
);

ALTER TABLE "toString"
    ADD CONSTRAINT "hasOwnProperty" FOREIGN KEY (constructor)
    REFERENCES constructor ("valueOf");
