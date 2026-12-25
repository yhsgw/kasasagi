-- モデル: library
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE authors (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name varchar(200) NOT NULL,
    PRIMARY KEY (id)
);
COMMENT ON TABLE authors IS '著者';
COMMENT ON COLUMN authors.id IS '著者ID';
COMMENT ON COLUMN authors.name IS '著者名';

CREATE TABLE book_authors (
    book_id bigint NOT NULL,
    author_id bigint NOT NULL,
    display_order smallint DEFAULT 1 NOT NULL,
    PRIMARY KEY (book_id, author_id)
);
COMMENT ON TABLE book_authors IS '書籍の著者';
COMMENT ON COLUMN book_authors.book_id IS '書籍ID';
COMMENT ON COLUMN book_authors.author_id IS '著者ID';
COMMENT ON COLUMN book_authors.display_order IS '表示順';

CREATE TABLE books (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    publisher_id bigint NOT NULL,
    isbn char(13),
    title varchar(200) NOT NULL,
    published_on date,
    PRIMARY KEY (id),
    CONSTRAINT books_isbn_key UNIQUE (isbn)
);
COMMENT ON TABLE books IS '書籍';
COMMENT ON COLUMN books.id IS '書籍ID';
COMMENT ON COLUMN books.publisher_id IS '出版社ID';
COMMENT ON COLUMN books.isbn IS 'ISBN
ISBN のない本は空にする';
COMMENT ON COLUMN books.title IS '書名';
COMMENT ON COLUMN books.published_on IS '出版日';

CREATE TABLE copies (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    book_id bigint NOT NULL,
    label varchar(20) NOT NULL,
    shelf varchar(20),
    PRIMARY KEY (id),
    CONSTRAINT copies_label_key UNIQUE (label)
);
COMMENT ON TABLE copies IS '蔵書
書籍 1 冊ごとの現物';
COMMENT ON COLUMN copies.id IS '蔵書ID';
COMMENT ON COLUMN copies.book_id IS '書籍ID';
COMMENT ON COLUMN copies.label IS '管理番号';
COMMENT ON COLUMN copies.shelf IS '棚';

CREATE TABLE loans (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    copy_id bigint NOT NULL,
    member_id bigint NOT NULL,
    loaned_at timestamptz DEFAULT now() NOT NULL,
    due_on date NOT NULL,
    returned_at timestamptz,
    PRIMARY KEY (id)
);
COMMENT ON TABLE loans IS '貸出';
COMMENT ON COLUMN loans.id IS '貸出ID';
COMMENT ON COLUMN loans.copy_id IS '蔵書ID';
COMMENT ON COLUMN loans.member_id IS '利用者ID';
COMMENT ON COLUMN loans.loaned_at IS '貸出日時';
COMMENT ON COLUMN loans.due_on IS '返却期限';
COMMENT ON COLUMN loans.returned_at IS '返却日時
貸出中は空にする';

CREATE TABLE members (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    card_number char(8) NOT NULL,
    name varchar(200) NOT NULL,
    joined_at timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT members_card_number_key UNIQUE (card_number)
);
COMMENT ON TABLE members IS '利用者';
COMMENT ON COLUMN members.id IS '利用者ID';
COMMENT ON COLUMN members.card_number IS '利用者カード番号';
COMMENT ON COLUMN members.name IS '氏名';
COMMENT ON COLUMN members.joined_at IS '登録日時';

CREATE TABLE publishers (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    name varchar(200) NOT NULL,
    PRIMARY KEY (id)
);
COMMENT ON TABLE publishers IS '出版社';
COMMENT ON COLUMN publishers.id IS '出版社ID';
COMMENT ON COLUMN publishers.name IS '出版社名';

CREATE INDEX book_authors_author_id_idx ON book_authors (author_id);
CREATE INDEX books_publisher_id_idx ON books (publisher_id);
CREATE INDEX copies_book_id_idx ON copies (book_id);
CREATE INDEX loans_copy_id_idx ON loans (copy_id);
CREATE INDEX loans_member_id_idx ON loans (member_id, loaned_at DESC);

ALTER TABLE book_authors
    ADD CONSTRAINT book_authors_author_id_fkey FOREIGN KEY (author_id)
    REFERENCES authors (id) ON DELETE RESTRICT;
ALTER TABLE book_authors
    ADD CONSTRAINT book_authors_book_id_fkey FOREIGN KEY (book_id)
    REFERENCES books (id) ON DELETE CASCADE;
ALTER TABLE books
    ADD CONSTRAINT books_publisher_id_fkey FOREIGN KEY (publisher_id)
    REFERENCES publishers (id) ON DELETE RESTRICT;
ALTER TABLE copies
    ADD CONSTRAINT copies_book_id_fkey FOREIGN KEY (book_id)
    REFERENCES books (id) ON DELETE RESTRICT;
ALTER TABLE loans
    ADD CONSTRAINT loans_copy_id_fkey FOREIGN KEY (copy_id)
    REFERENCES copies (id) ON DELETE RESTRICT;
ALTER TABLE loans
    ADD CONSTRAINT loans_member_id_fkey FOREIGN KEY (member_id)
    REFERENCES members (id) ON DELETE RESTRICT;
