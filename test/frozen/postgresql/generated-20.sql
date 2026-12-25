-- モデル: generated_20
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE table_00000 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    due_on_13 date,
    PRIMARY KEY (id),
    CONSTRAINT table_00000_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00000 IS '業務テーブル0';
COMMENT ON COLUMN table_00000.id IS 'ID';
COMMENT ON COLUMN table_00000.name_0 IS '名称0';
COMMENT ON COLUMN table_00000.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00000.amount_2 IS '金額2';
COMMENT ON COLUMN table_00000.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00000.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00000.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00000.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00000.name_7 IS '名称7';
COMMENT ON COLUMN table_00000.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00000.amount_9 IS '金額9';
COMMENT ON COLUMN table_00000.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00000.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00000.created_at_12 IS '作成日時12';
COMMENT ON COLUMN table_00000.due_on_13 IS '期限日13';

CREATE TABLE table_00001 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00001_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00001 IS '業務テーブル1';
COMMENT ON COLUMN table_00001.id IS 'ID';
COMMENT ON COLUMN table_00001.name_0 IS '名称0';
COMMENT ON COLUMN table_00001.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00001.amount_2 IS '金額2';
COMMENT ON COLUMN table_00001.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00001.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00001.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00001.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00001.name_7 IS '名称7';
COMMENT ON COLUMN table_00001.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00001.amount_9 IS '金額9';
COMMENT ON COLUMN table_00001.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00001.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00001.created_at_12 IS '作成日時12';

CREATE TABLE table_00002 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    ref_2_id bigint NOT NULL,
    ref_3_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00002_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00002 IS '業務テーブル2';
COMMENT ON COLUMN table_00002.id IS 'ID';
COMMENT ON COLUMN table_00002.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00002.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00002.ref_3_id IS '参照3';
COMMENT ON COLUMN table_00002.name_0 IS '名称0';
COMMENT ON COLUMN table_00002.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00002.amount_2 IS '金額2';
COMMENT ON COLUMN table_00002.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00002.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00002.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00002.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00002.name_7 IS '名称7';
COMMENT ON COLUMN table_00002.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00002.amount_9 IS '金額9';
COMMENT ON COLUMN table_00002.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00002.is_active_11 IS '有効フラグ11';

CREATE TABLE table_00003 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00003_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00003 IS '業務テーブル3';
COMMENT ON COLUMN table_00003.id IS 'ID';
COMMENT ON COLUMN table_00003.name_0 IS '名称0';
COMMENT ON COLUMN table_00003.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00003.amount_2 IS '金額2';
COMMENT ON COLUMN table_00003.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00003.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00003.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00003.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00003.name_7 IS '名称7';
COMMENT ON COLUMN table_00003.code_8 IS '管理コード8';

CREATE TABLE table_00004 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00004_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00004 IS '業務テーブル4';
COMMENT ON COLUMN table_00004.id IS 'ID';
COMMENT ON COLUMN table_00004.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00004.name_0 IS '名称0';
COMMENT ON COLUMN table_00004.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00004.amount_2 IS '金額2';
COMMENT ON COLUMN table_00004.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00004.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00004.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00004.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00004.name_7 IS '名称7';
COMMENT ON COLUMN table_00004.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00004.amount_9 IS '金額9';

CREATE TABLE table_00005 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00005_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00005 IS '業務テーブル5';
COMMENT ON COLUMN table_00005.id IS 'ID';
COMMENT ON COLUMN table_00005.name_0 IS '名称0';
COMMENT ON COLUMN table_00005.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00005.amount_2 IS '金額2';
COMMENT ON COLUMN table_00005.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00005.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00005.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00005.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00005.name_7 IS '名称7';

CREATE TABLE table_00006 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00006_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00006 IS '業務テーブル6';
COMMENT ON COLUMN table_00006.id IS 'ID';
COMMENT ON COLUMN table_00006.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00006.name_0 IS '名称0';
COMMENT ON COLUMN table_00006.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00006.amount_2 IS '金額2';
COMMENT ON COLUMN table_00006.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00006.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00006.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00006.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00006.name_7 IS '名称7';
COMMENT ON COLUMN table_00006.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00006.amount_9 IS '金額9';

CREATE TABLE table_00007 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint,
    ref_2_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    due_on_13 date,
    name_14 text NOT NULL,
    code_15 varchar(20) NOT NULL,
    amount_16 numeric(12,0) DEFAULT 0 NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00007_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00007 IS '業務テーブル7';
COMMENT ON COLUMN table_00007.id IS 'ID';
COMMENT ON COLUMN table_00007.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00007.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00007.name_0 IS '名称0';
COMMENT ON COLUMN table_00007.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00007.amount_2 IS '金額2';
COMMENT ON COLUMN table_00007.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00007.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00007.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00007.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00007.name_7 IS '名称7';
COMMENT ON COLUMN table_00007.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00007.amount_9 IS '金額9';
COMMENT ON COLUMN table_00007.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00007.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00007.created_at_12 IS '作成日時12';
COMMENT ON COLUMN table_00007.due_on_13 IS '期限日13';
COMMENT ON COLUMN table_00007.name_14 IS '名称14';
COMMENT ON COLUMN table_00007.code_15 IS '管理コード15';
COMMENT ON COLUMN table_00007.amount_16 IS '金額16';

CREATE TABLE table_00008 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    due_on_13 date,
    name_14 text NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00008_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00008 IS '業務テーブル8';
COMMENT ON COLUMN table_00008.id IS 'ID';
COMMENT ON COLUMN table_00008.name_0 IS '名称0';
COMMENT ON COLUMN table_00008.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00008.amount_2 IS '金額2';
COMMENT ON COLUMN table_00008.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00008.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00008.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00008.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00008.name_7 IS '名称7';
COMMENT ON COLUMN table_00008.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00008.amount_9 IS '金額9';
COMMENT ON COLUMN table_00008.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00008.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00008.created_at_12 IS '作成日時12';
COMMENT ON COLUMN table_00008.due_on_13 IS '期限日13';
COMMENT ON COLUMN table_00008.name_14 IS '名称14';

CREATE TABLE table_00009 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    PRIMARY KEY (id),
    CONSTRAINT table_00009_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00009 IS '業務テーブル9';
COMMENT ON COLUMN table_00009.id IS 'ID';
COMMENT ON COLUMN table_00009.name_0 IS '名称0';
COMMENT ON COLUMN table_00009.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00009.amount_2 IS '金額2';
COMMENT ON COLUMN table_00009.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00009.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00009.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00009.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00009.name_7 IS '名称7';
COMMENT ON COLUMN table_00009.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00009.amount_9 IS '金額9';
COMMENT ON COLUMN table_00009.note_10 IS '備考10
画面には表示しない';

CREATE TABLE table_00010 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00010_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00010 IS '業務テーブル10';
COMMENT ON COLUMN table_00010.id IS 'ID';
COMMENT ON COLUMN table_00010.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00010.name_0 IS '名称0';
COMMENT ON COLUMN table_00010.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00010.amount_2 IS '金額2';
COMMENT ON COLUMN table_00010.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00010.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00010.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00010.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00010.name_7 IS '名称7';
COMMENT ON COLUMN table_00010.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00010.amount_9 IS '金額9';
COMMENT ON COLUMN table_00010.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00010.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00010.created_at_12 IS '作成日時12';

CREATE TABLE table_00011 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00011_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00011 IS '業務テーブル11';
COMMENT ON COLUMN table_00011.id IS 'ID';
COMMENT ON COLUMN table_00011.name_0 IS '名称0';
COMMENT ON COLUMN table_00011.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00011.amount_2 IS '金額2';
COMMENT ON COLUMN table_00011.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00011.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00011.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00011.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00011.name_7 IS '名称7';
COMMENT ON COLUMN table_00011.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00011.amount_9 IS '金額9';

CREATE TABLE table_00012 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    due_on_13 date,
    PRIMARY KEY (id),
    CONSTRAINT table_00012_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00012 IS '業務テーブル12';
COMMENT ON COLUMN table_00012.id IS 'ID';
COMMENT ON COLUMN table_00012.name_0 IS '名称0';
COMMENT ON COLUMN table_00012.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00012.amount_2 IS '金額2';
COMMENT ON COLUMN table_00012.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00012.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00012.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00012.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00012.name_7 IS '名称7';
COMMENT ON COLUMN table_00012.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00012.amount_9 IS '金額9';
COMMENT ON COLUMN table_00012.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00012.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00012.created_at_12 IS '作成日時12';
COMMENT ON COLUMN table_00012.due_on_13 IS '期限日13';

CREATE TABLE table_00013 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint,
    ref_2_id bigint NOT NULL,
    ref_3_id bigint,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    created_at_12 timestamptz DEFAULT now() NOT NULL,
    due_on_13 date,
    name_14 text NOT NULL,
    code_15 varchar(20) NOT NULL,
    amount_16 numeric(12,0) DEFAULT 0 NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00013_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00013 IS '業務テーブル13';
COMMENT ON COLUMN table_00013.id IS 'ID';
COMMENT ON COLUMN table_00013.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00013.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00013.ref_3_id IS '参照3';
COMMENT ON COLUMN table_00013.name_0 IS '名称0';
COMMENT ON COLUMN table_00013.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00013.amount_2 IS '金額2';
COMMENT ON COLUMN table_00013.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00013.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00013.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00013.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00013.name_7 IS '名称7';
COMMENT ON COLUMN table_00013.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00013.amount_9 IS '金額9';
COMMENT ON COLUMN table_00013.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00013.is_active_11 IS '有効フラグ11';
COMMENT ON COLUMN table_00013.created_at_12 IS '作成日時12';
COMMENT ON COLUMN table_00013.due_on_13 IS '期限日13';
COMMENT ON COLUMN table_00013.name_14 IS '名称14';
COMMENT ON COLUMN table_00013.code_15 IS '管理コード15';
COMMENT ON COLUMN table_00013.amount_16 IS '金額16';

CREATE TABLE table_00014 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    ref_2_id bigint NOT NULL,
    ref_3_id bigint,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00014_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00014 IS '業務テーブル14';
COMMENT ON COLUMN table_00014.id IS 'ID';
COMMENT ON COLUMN table_00014.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00014.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00014.ref_3_id IS '参照3';
COMMENT ON COLUMN table_00014.name_0 IS '名称0';
COMMENT ON COLUMN table_00014.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00014.amount_2 IS '金額2';
COMMENT ON COLUMN table_00014.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00014.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00014.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00014.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00014.name_7 IS '名称7';
COMMENT ON COLUMN table_00014.code_8 IS '管理コード8';

CREATE TABLE table_00015 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    ref_2_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    is_active_11 boolean DEFAULT true NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00015_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00015 IS '業務テーブル15';
COMMENT ON COLUMN table_00015.id IS 'ID';
COMMENT ON COLUMN table_00015.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00015.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00015.name_0 IS '名称0';
COMMENT ON COLUMN table_00015.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00015.amount_2 IS '金額2';
COMMENT ON COLUMN table_00015.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00015.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00015.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00015.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00015.name_7 IS '名称7';
COMMENT ON COLUMN table_00015.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00015.amount_9 IS '金額9';
COMMENT ON COLUMN table_00015.note_10 IS '備考10
画面には表示しない';
COMMENT ON COLUMN table_00015.is_active_11 IS '有効フラグ11';

CREATE TABLE table_00016 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00016_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00016 IS '業務テーブル16';
COMMENT ON COLUMN table_00016.id IS 'ID';
COMMENT ON COLUMN table_00016.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00016.name_0 IS '名称0';
COMMENT ON COLUMN table_00016.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00016.amount_2 IS '金額2';
COMMENT ON COLUMN table_00016.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00016.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00016.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00016.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00016.name_7 IS '名称7';

CREATE TABLE table_00017 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    ref_1_id bigint NOT NULL,
    ref_2_id bigint,
    ref_3_id bigint NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    PRIMARY KEY (id),
    CONSTRAINT table_00017_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00017 IS '業務テーブル17';
COMMENT ON COLUMN table_00017.id IS 'ID';
COMMENT ON COLUMN table_00017.ref_1_id IS '参照1';
COMMENT ON COLUMN table_00017.ref_2_id IS '参照2';
COMMENT ON COLUMN table_00017.ref_3_id IS '参照3';
COMMENT ON COLUMN table_00017.name_0 IS '名称0';
COMMENT ON COLUMN table_00017.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00017.amount_2 IS '金額2';
COMMENT ON COLUMN table_00017.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00017.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00017.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00017.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00017.name_7 IS '名称7';
COMMENT ON COLUMN table_00017.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00017.amount_9 IS '金額9';
COMMENT ON COLUMN table_00017.note_10 IS '備考10
画面には表示しない';

CREATE TABLE table_00018 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT table_00018_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00018 IS '業務テーブル18';
COMMENT ON COLUMN table_00018.id IS 'ID';
COMMENT ON COLUMN table_00018.name_0 IS '名称0';
COMMENT ON COLUMN table_00018.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00018.amount_2 IS '金額2';
COMMENT ON COLUMN table_00018.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00018.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00018.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00018.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00018.name_7 IS '名称7';
COMMENT ON COLUMN table_00018.code_8 IS '管理コード8';

CREATE TABLE table_00019 (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name_0 text NOT NULL,
    code_1 varchar(20) NOT NULL,
    amount_2 numeric(12,0) DEFAULT 0 NOT NULL,
    note_3 text,
    is_active_4 boolean DEFAULT true NOT NULL,
    created_at_5 timestamptz DEFAULT now() NOT NULL,
    due_on_6 date,
    name_7 text NOT NULL,
    code_8 varchar(20) NOT NULL,
    amount_9 numeric(12,0) DEFAULT 0 NOT NULL,
    note_10 text,
    PRIMARY KEY (id),
    CONSTRAINT table_00019_code_key UNIQUE (code_1)
);
COMMENT ON TABLE table_00019 IS '業務テーブル19';
COMMENT ON COLUMN table_00019.id IS 'ID';
COMMENT ON COLUMN table_00019.name_0 IS '名称0';
COMMENT ON COLUMN table_00019.code_1 IS '管理コード1';
COMMENT ON COLUMN table_00019.amount_2 IS '金額2';
COMMENT ON COLUMN table_00019.note_3 IS '備考3
画面には表示しない';
COMMENT ON COLUMN table_00019.is_active_4 IS '有効フラグ4';
COMMENT ON COLUMN table_00019.created_at_5 IS '作成日時5';
COMMENT ON COLUMN table_00019.due_on_6 IS '期限日6';
COMMENT ON COLUMN table_00019.name_7 IS '名称7';
COMMENT ON COLUMN table_00019.code_8 IS '管理コード8';
COMMENT ON COLUMN table_00019.amount_9 IS '金額9';
COMMENT ON COLUMN table_00019.note_10 IS '備考10
画面には表示しない';

CREATE INDEX table_00002_ref_1_id_idx ON table_00002 (ref_1_id);
CREATE INDEX table_00002_ref_2_id_idx ON table_00002 (ref_2_id);
CREATE INDEX table_00002_ref_3_id_idx ON table_00002 (ref_3_id);
CREATE INDEX table_00004_ref_1_id_idx ON table_00004 (ref_1_id);
CREATE INDEX table_00006_ref_1_id_idx ON table_00006 (ref_1_id);
CREATE INDEX table_00007_ref_1_id_idx ON table_00007 (ref_1_id);
CREATE INDEX table_00007_ref_2_id_idx ON table_00007 (ref_2_id);
CREATE INDEX table_00010_ref_1_id_idx ON table_00010 (ref_1_id);
CREATE INDEX table_00013_ref_1_id_idx ON table_00013 (ref_1_id);
CREATE INDEX table_00013_ref_2_id_idx ON table_00013 (ref_2_id);
CREATE INDEX table_00013_ref_3_id_idx ON table_00013 (ref_3_id);
CREATE INDEX table_00014_ref_1_id_idx ON table_00014 (ref_1_id);
CREATE INDEX table_00014_ref_2_id_idx ON table_00014 (ref_2_id);
CREATE INDEX table_00014_ref_3_id_idx ON table_00014 (ref_3_id);
CREATE INDEX table_00015_ref_1_id_idx ON table_00015 (ref_1_id);
CREATE INDEX table_00015_ref_2_id_idx ON table_00015 (ref_2_id);
CREATE INDEX table_00016_ref_1_id_idx ON table_00016 (ref_1_id);
CREATE INDEX table_00017_ref_1_id_idx ON table_00017 (ref_1_id);
CREATE INDEX table_00017_ref_2_id_idx ON table_00017 (ref_2_id);
CREATE INDEX table_00017_ref_3_id_idx ON table_00017 (ref_3_id);

ALTER TABLE table_00002
    ADD CONSTRAINT table_00002_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00001 (id);
ALTER TABLE table_00002
    ADD CONSTRAINT table_00002_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00001 (id);
ALTER TABLE table_00002
    ADD CONSTRAINT table_00002_ref_3_id_fkey FOREIGN KEY (ref_3_id)
    REFERENCES table_00000 (id) ON DELETE CASCADE;
ALTER TABLE table_00004
    ADD CONSTRAINT table_00004_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00000 (id);
ALTER TABLE table_00006
    ADD CONSTRAINT table_00006_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00003 (id) ON DELETE CASCADE;
ALTER TABLE table_00007
    ADD CONSTRAINT table_00007_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00003 (id) ON DELETE CASCADE;
ALTER TABLE table_00007
    ADD CONSTRAINT table_00007_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00005 (id);
ALTER TABLE table_00010
    ADD CONSTRAINT table_00010_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00002 (id);
ALTER TABLE table_00013
    ADD CONSTRAINT table_00013_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00003 (id);
ALTER TABLE table_00013
    ADD CONSTRAINT table_00013_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00005 (id);
ALTER TABLE table_00013
    ADD CONSTRAINT table_00013_ref_3_id_fkey FOREIGN KEY (ref_3_id)
    REFERENCES table_00012 (id);
ALTER TABLE table_00014
    ADD CONSTRAINT table_00014_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00013 (id) ON DELETE CASCADE;
ALTER TABLE table_00014
    ADD CONSTRAINT table_00014_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00012 (id);
ALTER TABLE table_00014
    ADD CONSTRAINT table_00014_ref_3_id_fkey FOREIGN KEY (ref_3_id)
    REFERENCES table_00007 (id);
ALTER TABLE table_00015
    ADD CONSTRAINT table_00015_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00014 (id);
ALTER TABLE table_00015
    ADD CONSTRAINT table_00015_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00002 (id) ON DELETE CASCADE;
ALTER TABLE table_00016
    ADD CONSTRAINT table_00016_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00010 (id);
ALTER TABLE table_00017
    ADD CONSTRAINT table_00017_ref_1_id_fkey FOREIGN KEY (ref_1_id)
    REFERENCES table_00014 (id) ON DELETE CASCADE;
ALTER TABLE table_00017
    ADD CONSTRAINT table_00017_ref_2_id_fkey FOREIGN KEY (ref_2_id)
    REFERENCES table_00005 (id) ON DELETE CASCADE;
ALTER TABLE table_00017
    ADD CONSTRAINT table_00017_ref_3_id_fkey FOREIGN KEY (ref_3_id)
    REFERENCES table_00002 (id);
