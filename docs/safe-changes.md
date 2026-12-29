# 止めずに、安全に変える手順

[English](en/safe-changes.md) | **日本語**

動いている PostgreSQL の表を、サービスを長く止めず、データを失わずに変える手順です。MySQL と MariaDB の違いは[最後](#mysql-と-mariadb)にまとめています。

kasasagi は DB に何も書きません。[`alter`](commands.md#db-を変える-sql-を作る) は SQL を作るだけで、流すのは人です。何も指定しなければ、安全な変更だけを SQL にします。

危険な変更も、`--rename` と `--include` で 1 つずつ指定すれば SQL に入ります。**ただし、普通の `ALTER` で書くので、止めずに行う手順にはなりません。** 小さな表か、止められる時間があるときに使ってください。大きな表の変更は、この手順を見て自分で書きます。

## どの方法を使うか

先に、いちばん簡単な方法で足りないかを確かめてください。手順が長いほど、間違える場所も増えます。

| 変更 | 方法 |
|---|---|
| 空にできる列か、定数のデフォルトがある列を足す。必須を外す。デフォルトを変える | 普通の `ALTER`。行の数に関係なく、すぐ終わります |
| `varchar` を広げる、`text` にする。`numeric` の整数の桁を増やす | 普通の `ALTER`。行を書き直しません。ただし、列をビューなどが使っていると失敗します |
| 小さな表の変更か、止められる時間がある変更 | 普通の `ALTER`。写しで流して、止まる時間を測ってから決めます |
| 大きな表への、インデックス、ユニーク制約、外部キー、必須の追加 | [長く止めない書き方](#長く止めない書き方) |
| 大きな表で、`integer` を `bigint` にするなど、行を書き直す型の変更。値を計算し直す変更 | [列を並べて移す](#列を並べて移す) |

どの方法でも、`ALTER TABLE` を流すと、短くても一瞬は、表の読み書きが止まります。型の変更で行を書き直すときや、`SET NOT NULL` をいきなり流すときのように、全部の行を処理する変更では、終わるまで止まり続けます。**長い処理がその表を使っていると、`ALTER TABLE` はその終わりを待ち、後から来た読み書きもすべて待たせます。** すぐ終わるはずの変更でも止まるのは、このためです。下の `lock_timeout` で、待つ時間に上限を付けてください。

## 基本の流れ

1. 写しを取ります。戻せることも、一度確かめておいてください。
2. SQL を作ります。
3. 本番に近い量のデータを入れた、別の DB で練習します。かかった時間と、止まった時間を測ります。
4. SQL と、含めていない変更の一覧を読みます。
5. 待つ時間に上限を付けて流します。エラーが出たら、そこで止めます。
6. もう一度比べて、残った違いを確かめます。

```sh
pg_dump --format=custom --file=before.dump
kasasagi alter myapp.kasasagi.json --db --output change.sql
# 練習し、change.sql を読んでから流す
PGOPTIONS='-c lock_timeout=5s' psql --no-psqlrc --set ON_ERROR_STOP=1 --file=change.sql
kasasagi compare myapp.kasasagi.json --db
```

接続先は、どのコマンドも環境変数で指定します。コンテナで動かしていて、同じ PC の DB につなぐときは、[指定が要ります](container.md#localhost-の-db)。`alter` と `compare` には読み取りだけの利用者で足りますが、流すには表の所有者の権限が要ります。

### 失敗したとき

- **途中で失敗したら、何も変わりません。** `alter` の SQL は 1 つのトランザクションなので、すべて取り消されます。理由を直し、SQL を作り直してください。
- `lock timeout` で失敗したら、表が空くのを待って、同じ SQL をもう一度流せます。長く続いている処理は、次の SQL で探せます。

  ```sql
  SELECT pid, state, now() - xact_start AS running, left(query, 80) AS query
    FROM pg_stat_activity
   WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid()
   ORDER BY xact_start;
  ```

- 流し終えてから問題に気づいたら、逆の変更を書いて流します。足した列を消せば、そこに入ったデータも消えます。消した列や値は、写しからしか戻せません。
- 写しに戻すと、写しを取った後の書き込みは失われます。写しは最後の手段です。

## 長く止めない書き方

`alter` は、どれも普通の書き方で出します。インデックスの追加は、何も指定しなくても `alter` の SQL に入るので、大きな表では、その文を次のものに置き換えてください。ユニーク制約、必須、外部キーは、`--include` で指定したときだけ入ります。大きな表では指定せず、次の文を使ってください。

`CONCURRENTLY` の付いた文は、トランザクションの中では流せません。`BEGIN` と `COMMIT` で囲まず、1 つずつ流します。

**この節の `ALTER TABLE` は、同じ接続で、先に `SET lock_timeout = '5s';` を流してから使ってください。** 待つ時間に上限が付き、その接続の間、効き続けます。**`CONCURRENTLY` の付いた文の前には、`SET lock_timeout = 0;` で上限を外します。** 時間切れになると、使えないインデックスが残ることがあるためです。`CONCURRENTLY` の付いた文は、長く待つことがありますが、その間も表の読み書きを止めません。

### インデックスとユニーク制約

```sql
CREATE INDEX CONCURRENTLY payments_paid_at_idx ON payments (paid_at);
```

ユニーク制約は、ユニークインデックスを先に作り、制約に変えます。

```sql
CREATE UNIQUE INDEX CONCURRENTLY payments_code_key ON payments (code);
ALTER TABLE payments ADD CONSTRAINT payments_code_key UNIQUE USING INDEX payments_code_key;
```

重なる値や時間切れなどで失敗すると、使えないインデックスが残ります。残っていないかは、次の SQL で調べます。

```sql
SELECT i.indexrelid::regclass AS name, l.pid
  FROM pg_index i
  LEFT JOIN pg_locks l ON l.relation = i.indrelid AND l.mode = 'ShareUpdateExclusiveLock'
 WHERE NOT i.indisvalid;
```

**この SQL には、作っている途中のインデックスも出ます。`pid` に番号のある行は、消さないでください。** その番号の処理が、インデックスを作っている最中かもしれません。終わるのを待って、もう一度調べます。何をしている処理かは、[失敗したとき](#失敗したとき)の SQL で分かります。

`pid` が空なら、作業中ではありません。`DROP INDEX CONCURRENTLY` で消してから、作り直してください。

### 必須にする

いきなり `SET NOT NULL` を流すと、全部の行を確かめ終わるまで、表を読み書きできません。先に CHECK 制約で確かめます。

```sql
ALTER TABLE payments ADD CONSTRAINT payments_code_check CHECK (code IS NOT NULL) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_code_check;
ALTER TABLE payments ALTER COLUMN code SET NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_code_check;
```

1 行めで、新しい書き込みだけを確かめ始めます。2 行めは今ある行を確かめますが、その間も読み書きできます。3 行めは確かめ済みの制約を使うので、すぐ終わります。空の値が残っていると 2 行めで失敗するので、値を入れてからやり直します。

1 行ずつ流してください。1 つのトランザクションにまとめると、1 行めの止まった状態が最後まで続きます。

### 外部キーを付ける

```sql
ALTER TABLE payments ADD CONSTRAINT payments_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_customer_id_fkey;
```

考え方は同じです。2 行めは、親のない行があると失敗します。kasasagi は、確かめる前の外部キーを、図にできない定義として知らせます。

### 改名する

改名はすぐ終わりますが、**古い名前を使うプログラムは、その瞬間から失敗します。** 止めずに変えるには、しばらく両方の名前で動くようにします。

表は、古い名前のビューを同じトランザクションで作ります。表をそのまま読むだけのビューなら、書き込みもできます。

```sql
BEGIN;
ALTER TABLE customers RENAME TO clients;
CREATE VIEW customers WITH (security_invoker = true) AS SELECT * FROM clients;
COMMIT;
```

`security_invoker` は PostgreSQL 15 からの指定で、使う人の権限で読み書きします。元の表と同じ権限を、ビューにも付けてください。プログラムがすべて新しい名前に変わったら、ビューを消します。

列は、[列を並べて移す](#列を並べて移す)か、短く止めて `RENAME COLUMN` を流します。

短く止めて改名するだけなら、モデルの名前を先に変え、`--rename` を付けて SQL を作れます。`=` の前がモデルの名前です。

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql --rename clients=customers
```

この SQL は、古い名前のビューを作りません。両方の名前で動かすときは、上の文を使ってください。

### 列を消す

1. プログラムが、その列を読み書きしないようにします。
2. その列を使っているビューなどを[調べて](#使っているものを調べる)、直します。
3. 必須の列なら、必須を外します。外さないと、その列を書かない `INSERT` が失敗します。
4. しばらく様子を見て、写しを取ってから消します。

```sql
ALTER TABLE payments ALTER COLUMN note DROP NOT NULL;
```

```sql
ALTER TABLE payments DROP COLUMN note;
```

消す文は、モデルから列を消した後に、`alter` でも作れます。消える値の数を調べる SELECT 文と、一緒に消えるもの、使っていて失敗するものの名前が出ます。

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql --include column:payments.note
```

消すのはすぐ終わりますが、戻せません。**`CASCADE` は付けないでください。** 使っているビューなども一緒に消えます。付けなければ、使っているものがあるときは失敗し、名前が分かります。

## 列を並べて移す

新しい列を隣に作り、両方に同じ値を書きながら移し、最後に名前を入れ替えます。表の全体が止まるのは、次の手順の、それぞれ一瞬です。

| 手順 | 止まるもの |
|---|---|
| 1、5、6、7 | 読み書きの両方。手順 5 の `VALIDATE CONSTRAINT` と `CREATE INDEX CONCURRENTLY` は、時間がかかっても止めません |
| 2 | 書き込みだけ |
| 3、4 | 止まりません。ただし手順 3 では、移している行への書き込みが、その 1,000 行を確定するまで待たされます |

**長い処理がその表を使っていると、止める文はその終わりを待ち、後から来た読み書き(手順 2 では書き込み)も待たせます。** そこで、手順 1、2、5、6、7 の SQL では、`lock_timeout` で待つ時間に上限を付けています。`lock timeout` で失敗したら、表が空くのを待って流し直します。手順 5 は、失敗した文から続けます。ほかの手順は何も変わっていないので、初めから流します。

例として、次の表の `amount` を `bigint` にします。`payment_list` は、この列を読むビューです。

```sql
CREATE TABLE customers (id bigint PRIMARY KEY, name text);
CREATE TABLE payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL,
  amount integer NOT NULL DEFAULT 0,
  code text,
  note text NOT NULL DEFAULT '',
  paid_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_amount_idx ON payments (amount);
CREATE VIEW payment_list AS SELECT id, amount FROM payments;
```

手順 1 から 5 までは、いつでもやめられます。トリガー、関数、新しい列の順に消すと、元に戻ります。

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER IF EXISTS zz_payments_amount_sync ON payments;
DROP FUNCTION IF EXISTS payments_amount_sync();
ALTER TABLE payments DROP COLUMN amount_new;
COMMIT;
```

**トリガーを残したまま、列を消さないでください。** その表への書き込みが、すべて失敗します。新しい列に付けた制約とインデックスは、列と一緒に消えます。

### 使っているものを調べる

入れ替えるときに直すものを、先に書き出します。

```sql
SELECT DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid) AS used_by
  FROM pg_depend d
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
 WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'payments'::regclass
   AND a.attname = 'amount'
 ORDER BY 1;
```

関数とトリガーの中身、プログラムが送る SQL は、これでは分かりません。別に探してください。

### 1. 新しい列を足す

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE payments ADD COLUMN amount_new bigint DEFAULT 0;
COMMIT;
```

この時点では、必須にしません。

### 2. 新しい書き込みを、両方の列に入れる

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION payments_amount_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.amount_new := NEW.amount;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_payments_amount_sync BEFORE INSERT OR UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_amount_sync();
COMMIT;
```

**今あるデータを移すより先に作ります。** 逆にすると、移してからトリガーを作るまでの書き込みが漏れます。

同じときに動くトリガーは、名前の順に動きます。ほかのトリガーが `amount` を直していても、その後の値を写せるように、最後になる名前にします。

### 3. 今あるデータを、小分けに移す

1 つの `UPDATE` で全部を変えると、終わるまで、変えた行への書き込みが待たされます。主キーの順に 1,000 行ずつ変え、そのたびに確定します。

```sql
DO $$
DECLARE
  last bigint := (SELECT min(id) - 1 FROM payments);
  final bigint := (SELECT max(id) FROM payments);
  upto bigint;
BEGIN
  LOOP
    SELECT max(id) INTO upto
      FROM (SELECT id FROM payments WHERE id > last AND id <= final ORDER BY id LIMIT 1000) AS batch;
    EXIT WHEN upto IS NULL;
    UPDATE payments SET amount_new = amount
     WHERE id > last AND id <= upto AND amount_new IS DISTINCT FROM amount;
    COMMIT;
    last := upto;
    PERFORM pg_sleep(0.05);
  END LOOP;
END $$;
```

始めたときの最後の行(`final`)で止めます。後から増えた行には、手順 2 のトリガーが値を入れます。止める行を決めないと、書き込みの多い表では、いつまでも終わりません。

この文も、`BEGIN` で囲まずに流します。途中で止まっても、もう一度流せば残りを移します。

更新日時を書くトリガーなどがあると、移した行でも動きます。困るときは、そのトリガーの条件を先に直してください。

### 4. 食い違いがないか確かめる

```sql
SELECT count(*) AS mismatches FROM payments WHERE amount_new IS DISTINCT FROM amount;
```

0 になるまで、次に進まないでください。`IS DISTINCT FROM` は、片方だけが空のときも食い違いとして数えます。

### 5. 必須とインデックスを付ける

[長く止めない書き方](#長く止めない書き方)で、元の列と同じものを付けます。1 つの接続で、1 つずつ流します。

```sql
SET lock_timeout = '5s';
ALTER TABLE payments ADD CONSTRAINT payments_amount_new_check CHECK (amount_new IS NOT NULL) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_amount_new_check;
ALTER TABLE payments ALTER COLUMN amount_new SET NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_amount_new_check;
SET lock_timeout = 0;
CREATE INDEX CONCURRENTLY payments_amount_new_idx ON payments (amount_new);
```

`CREATE INDEX CONCURRENTLY` の前に上限を外すのは、時間切れで、使えないインデックスを残さないためです。

CHECK 制約、外部キー、列の権限、コメントも、元の列にあれば付けます。

### 6. 名前を入れ替える

1 つのトランザクションで、次のことをまとめて行います。

- 同期を、新しい列から元の列への向きに変える
- 元の列の必須を外す
- 列とインデックスの名前を入れ替える
- ビューを作り直す

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE payments IN ACCESS EXCLUSIVE MODE;

DROP TRIGGER zz_payments_amount_sync ON payments;
DROP FUNCTION payments_amount_sync();
DROP VIEW payment_list;

ALTER TABLE payments ALTER COLUMN amount DROP NOT NULL;
ALTER TABLE payments RENAME COLUMN amount TO amount_old;
ALTER TABLE payments RENAME COLUMN amount_new TO amount;
ALTER INDEX payments_amount_idx RENAME TO payments_amount_old_idx;
ALTER INDEX payments_amount_new_idx RENAME TO payments_amount_idx;

CREATE FUNCTION payments_amount_back() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.amount_old := NEW.amount;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_payments_amount_back BEFORE INSERT OR UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_amount_back();

CREATE VIEW payment_list AS SELECT id, amount FROM payments;
COMMIT;
```

ビューを作り直すと、ビューの権限とコメントは消えます。同じトランザクションの中で付け直してください。

**`amount` に `integer` の範囲を超える値を書くと、逆向きの同期が失敗し、書き込みも失敗します。** 新しい型でしか入らない値を書き始める前に、戻さないことを決めて、手順 7 に進んでください。

すぐ戻すときは、次のようにします。逆向きの同期があるので、入れ替えた後の書き込みも残ります。

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE payments IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER zz_payments_amount_back ON payments;
DROP FUNCTION payments_amount_back();
DROP VIEW payment_list;
ALTER TABLE payments ALTER COLUMN amount DROP NOT NULL;
ALTER TABLE payments RENAME COLUMN amount TO amount_new;
ALTER TABLE payments RENAME COLUMN amount_old TO amount;
ALTER INDEX payments_amount_idx RENAME TO payments_amount_new_idx;
ALTER INDEX payments_amount_old_idx RENAME TO payments_amount_idx;
CREATE VIEW payment_list AS SELECT id, amount FROM payments;
COMMIT;
```

戻した後の `amount` は必須でなくなっています。[必須にする](#必須にする)の手順で付け直してください。もう一度進めるときは、`amount_new` を消して、手順 1 からやり直します。

### 7. 様子を見てから、元の列を消す

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER zz_payments_amount_back ON payments;
DROP FUNCTION payments_amount_back();
ALTER TABLE payments DROP COLUMN amount_old;
COMMIT;
```

元の列のインデックスも一緒に消えます。最後に、もう一度 `compare` で比べます。

列を消す文は、`alter` でも作れます。**先に、上のトリガーと関数を消す文を流してください。** 残したまま列を消すと、その表への書き込みがすべて失敗します。`alter` は、トリガーの関数の中を調べません。

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql \
  --include column:payments.amount_old --include index:payments.payments_amount_old_idx
```

手順 1 から 6 では、`--rename` も `--include` も使いません。入れ替えは、トリガーとビューの作り直しと一緒に、1 つのトランザクションで行う必要があるためです。

## 落とし穴

| 起きること | 防ぎ方 |
|---|---|
| **元の列が必須のままだと、入れ替えた後の `INSERT` が失敗する。** 元の列に値を書く人が、いなくなるため | 入れ替えるときに、元の列の必須を外す |
| **ビューは、入れ替えた後も元の列を読み続ける。エラーも出ない。** ビューは名前でなく、列そのものを覚えているため | 同じトランザクションで作り直す |
| **入れ替えた後の値は、元の列に入らない。** すぐ戻すと、その間の書き込みを失う | 入れ替えと同時に、逆向きの同期を始める |
| **同期で型の変換に失敗すると、書き込みごと失敗する。** たとえば、`'12a'` を数値にするとき | 変換できない値を先に調べて直す。逆向きの同期では、新しい型だけに入る値に注意する |
| 外部キー、CHECK 制約、インデックスは、元の列に付いたまま残る | 新しい列にも、入れ替える前に付ける。ほかの表から参照されている列なら、参照する側の列も並べて移し、外部キーを新しい列どうしで作る |
| 列ごとの権限は、元の列に付いたまま残る。入れ替えた後、読めなくなる利用者が出る | 新しい列にも `GRANT` する。表全体の権限だけなら要らない |
| `serial` の番号は元の列の持ち物なので、新しい列のデフォルトで使っていると、元の列を消せない | `ALTER SEQUENCE … OWNED BY` で持ち主を新しい列に変え、`AS bigint` で番号の型も広げる |
| `GENERATED … AS IDENTITY` は新しい列に移らない。番号が付かず、`INSERT` が失敗する | 元の列から外し、新しい列に付け、`setval` で今の最大値に合わせる。どれも、入れ替えのトランザクションの中で行う |
| 列の名前を書かない `INSERT INTO payments VALUES (…)` は、入れ替えた後も元の列の位置に書く | 先に、列の名前を書く形に直す |

自動採番の列は、`alter` でも広げられます。番号の型も一緒に広がります。止められる時間があれば、そのほうが確実です。

## kasasagi を使うところ

| 作業 | kasasagi | 人が書くもの |
|---|---|---|
| 何が違うかを調べる | `compare` | |
| 列を足す、必須を外す、デフォルト、広がる型、テーブルとインデックスの追加 | `alter` | 大きな表のインデックスは、`CONCURRENTLY` の文に書き換える |
| 小さな表か、止められるときの、必須にする、ユニーク制約、外部キー、型の変更、改名、消す | `alter` に `--rename` か `--include` を付ける | 流す前に、SQL に書いてある SELECT 文と `注意:` を確かめる |
| 大きな表の、必須にする、ユニーク制約、外部キー | `alter` が、含めなかった理由を出す | [長く止めない書き方](#長く止めない書き方)の SQL |
| 列を並べて移す | 最後に元の列を消すところだけ、`alter` に `--include` を付ける | トリガー、データの移し替え、入れ替えの SQL |
| ビュー、トリガー、CHECK 制約、権限を直す | `alter` と `compare` が、あることを知らせる | SQL |
| 終わった後に確かめる | `compare` | データの中身は比べないので、件数などは人が確かめる |

### 移している途中の、モデルと DB の違い

途中では、DB に一時的な列とトリガーがあるので、`compare` に違いが出ます。

- **一時的な列は、モデルに書かないでください。** 出てくる違いが `payments.amount_new` や `payments.amount_old` だけなら、手順どおりです。
- モデルの `amount` の型は、手順 6 の入れ替えと一緒に変えます。先に変えると、途中の `compare` に型の違いも出ます。
- [CI](ci.md) などで違いを 0 件にしておきたいときは、`compare --accept column:payments.amount_new` のように、その違いだけを確認済みにします。元の列を消したら、記録も消してください。
- **途中で作った `alter` の SQL は、流さないでください。** 並べて移すはずの型の変更が入ることがあります。要約に出る `--rename` や `--include` も、手順 7 までは使わないでください。

## MySQL と MariaDB

`alter` は使えません。列を並べて移す考え方は同じですが、次のところが違います。

- **途中で失敗しても、戻りません。** 表を変える文は 1 つずつ確定し、`BEGIN` で囲んでも取り消せません。1 つ流すたびに、結果を確かめてください。
- 列の入れ替えは、1 つの文にまとめます。まとめた文は、全部が成功するか、何も変わらないかのどちらかです。

  ```text
  ALTER TABLE payments RENAME COLUMN amount TO amount_old, RENAME COLUMN amount_new TO amount;
  ```

- **同期のトリガーは、入れ替える前に消します。** 残したまま列の名前を変えると、その表への書き込みがすべて失敗します。トリガーの作り直しと列の入れ替えは 1 つにまとめられないので、その間だけ書き込みを止めてください。
- トリガーは、`INSERT` と `UPDATE` に 1 つずつ作ります。
- ビューは列を名前で読むので、入れ替えると新しい列を読みます。
- `NOT VALID` はありません。文の最後に `, ALGORITHM=INPLACE, LOCK=NONE` を付けると、書き込みを止めずにできない変更は、始める前に失敗します。型の変更はこの方法ではできず、インデックスの追加はできます。
- 待つ時間の上限は `lock_wait_timeout` です。初めの値は 1 日以上なので、短くしてから流してください。

## 確かめていること

この文書の PostgreSQL の SQL は、変更のたびに文書から取り出し、PostgreSQL 19、18、15 で動かしています。書き込みを続けながら列を移し、書き込みが漏れないことと、落とし穴が書いてあるとおりに起きることも確かめています。

MySQL と MariaDB の節は、MySQL 9.7 と 8.4、MariaDB 12.3、11.8、11.4 で一度確かめたものです。変更のたびには確かめていません。大きな表でかかる時間と、レプリケーションの遅れは確かめていません。
