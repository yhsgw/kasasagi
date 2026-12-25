-- モデル: cyclic
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE a (
    id uuid NOT NULL,
    b_id uuid,
    PRIMARY KEY (id)
);

CREATE TABLE b (
    id uuid NOT NULL,
    a_id uuid,
    PRIMARY KEY (id)
);

ALTER TABLE a
    ADD CONSTRAINT a_b_fk FOREIGN KEY (b_id)
    REFERENCES b (id);
ALTER TABLE b
    ADD CONSTRAINT b_a_fk FOREIGN KEY (a_id)
    REFERENCES a (id);
