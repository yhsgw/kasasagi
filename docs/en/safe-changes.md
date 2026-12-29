# Making changes safely, without downtime

**English** | [日本語](../safe-changes.md)

This page explains how to change tables in a running PostgreSQL database without stopping your service for long and without losing data. The differences for MySQL and MariaDB are at the [end](#mysql-and-mariadb).

kasasagi doesn't write anything to the database. [`alter`](commands.md#generating-sql-that-changes-a-database) only generates SQL; running it is up to you. If you don't specify anything else, only safe changes are included in the SQL.

You can also include risky changes, one by one, with `--rename` and `--include`. **However, they are written as ordinary `ALTER` statements, so this is not a way to avoid downtime.** Use them for small tables, or when you can afford to stop the service. For changes to large tables, write the SQL yourself by following this page.

## Which method to use

First check whether the simplest method is enough. The longer the procedure, the more chances there are to make a mistake.

| Change | Method |
|---|---|
| Adding a column that can be null or has a constant default. Dropping NOT NULL. Changing a default | An ordinary `ALTER`. It finishes quickly, however many rows there are |
| Making a `varchar` longer or changing it to `text`. Adding integer digits to a `numeric` | An ordinary `ALTER`. It doesn't rewrite the rows. However, it fails if a view or something else uses the column |
| A change to a small table, or a change you can stop the service for | An ordinary `ALTER`. Decide only after you run it on a copy of the database and measure how long it blocks the table |
| Adding an index, unique constraint, foreign key, or NOT NULL to a large table | [Statements that don't block for long](#statements-that-dont-block-for-long) |
| On a large table, a type change that rewrites the rows, such as `integer` to `bigint`. A change that recalculates values | [Moving to a new column alongside the old one](#moving-to-a-new-column-alongside-the-old-one) |

Whichever method you use, running `ALTER TABLE` blocks reads and writes on the table for at least a moment. A change that has to process every row, such as a type change that rewrites the rows or running `SET NOT NULL` straight away, keeps them blocked until it finishes. **If a long-running operation is using the table, `ALTER TABLE` waits for it to finish, and every read and write that arrives later has to wait too.** This is why a table can be blocked even by a change that should finish quickly. Limit the waiting time with `lock_timeout`, as shown below.

## The basic steps

1. Take a backup. Make sure, at least once, that you can actually restore it.
2. Generate the SQL.
3. Rehearse on another database that holds about as much data as production. Measure how long it takes, and how long the tables are blocked.
4. Read the SQL and the list of changes that aren't included.
5. Run the SQL with a limit on the waiting time. If an error occurs, stop there.
6. Compare again to check which differences are left.

```sh
pg_dump --format=custom --file=before.dump
kasasagi alter myapp.kasasagi.json --db --output change.sql
# Rehearse and read change.sql before you run it
PGOPTIONS='-c lock_timeout=5s' psql --no-psqlrc --set ON_ERROR_STOP=1 --file=change.sql
kasasagi compare myapp.kasasagi.json --db
```

All of these commands take the connection from environment variables. If you run kasasagi in a container and connect to a database on the same computer, you need [a different setting](container.md#databases-on-localhost). A read-only user is enough for `alter` and `compare`, but running the SQL requires the privileges of the table owner.

### If something fails

- **If the SQL fails partway through, nothing changes.** The SQL from `alter` is a single transaction, so all of it is rolled back. Fix the cause, and generate the SQL again.
- If it fails with `lock timeout`, wait until the table is free. You can then run the same SQL again. The following SQL finds operations that have been running for a long time:

  ```sql
  SELECT pid, state, now() - xact_start AS running, left(query, 80) AS query
    FROM pg_stat_activity
   WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid()
   ORDER BY xact_start;
  ```

- If you notice a problem after the SQL has finished, write and run SQL that reverses it. If you drop a column you added, the data that was put in it is lost too. Columns and values that were deleted can be restored only from the backup.
- If you restore the backup, everything written after the backup was taken is lost. The backup is the last resort.

## Statements that don't block for long

`alter` writes every change in the ordinary way. Adding an index is included in the SQL from `alter` even if you don't specify anything, so for a large table, replace that statement with the one below. Unique constraints, NOT NULL, and foreign keys are included only if you specify them with `--include`. For a large table, don't specify them. Use the statements below instead.

Statements with `CONCURRENTLY` can't be run inside a transaction. Don't put them between `BEGIN` and `COMMIT`. Run them one at a time.

**Before you use the `ALTER TABLE` statements in this section, run `SET lock_timeout = '5s';` on the same connection.** It limits the waiting time, and stays in effect for as long as the connection is open. **Before a statement with `CONCURRENTLY`, remove the limit with `SET lock_timeout = 0;`.** If such a statement times out, it can leave an invalid index behind. Statements with `CONCURRENTLY` may wait for a long time, but they don't block reads or writes on the table while they wait.

### Indexes and unique constraints

```sql
CREATE INDEX CONCURRENTLY payments_paid_at_idx ON payments (paid_at);
```

For a unique constraint, first create a unique index, and then turn it into a constraint.

```sql
CREATE UNIQUE INDEX CONCURRENTLY payments_code_key ON payments (code);
ALTER TABLE payments ADD CONSTRAINT payments_code_key UNIQUE USING INDEX payments_code_key;
```

If this fails, for example because of duplicate values or a timeout, an invalid index is left behind. The following SQL shows whether any are left:

```sql
SELECT i.indexrelid::regclass AS name, l.pid
  FROM pg_index i
  LEFT JOIN pg_locks l ON l.relation = i.indrelid AND l.mode = 'ShareUpdateExclusiveLock'
 WHERE NOT i.indisvalid;
```

**The result also includes indexes that are still being built. Don't drop an index if its row has a number in `pid`.** The process with that number may be building the index right now. Wait for it to finish, and check again. To see what the process is doing, use the SQL in [If something fails](#if-something-fails).

If `pid` is empty, nothing is working on the index. Drop it with `DROP INDEX CONCURRENTLY`, and then create it again.

### Setting NOT NULL

If you run `SET NOT NULL` straight away, the table can't be read or written until every row has been checked. Check the rows with a CHECK constraint first.

```sql
ALTER TABLE payments ADD CONSTRAINT payments_code_check CHECK (code IS NOT NULL) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_code_check;
ALTER TABLE payments ALTER COLUMN code SET NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_code_check;
```

The first statement starts checking new writes only. The second one checks the existing rows, and the table can be read and written while it runs. The third one relies on the constraint that has already been validated, so it finishes quickly. If any null values are left, the second statement fails. Fill in the values, and then try again.

Run the statements one at a time. If you put them in a single transaction, the blocking caused by the first one continues until the end.

### Adding a foreign key

```sql
ALTER TABLE payments ADD CONSTRAINT payments_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_customer_id_fkey;
```

The idea is the same. The second statement fails if any row has no parent. Until a foreign key has been validated, kasasagi reports it as a definition the diagram can't show.

### Renaming

A rename finishes quickly, but **programs that use the old name start failing at that very moment.** To rename without downtime, make both names work for a while.

For a table, create a view with the old name in the same transaction. If the view does nothing but read the table as it is, you can write through it too.

```sql
BEGIN;
ALTER TABLE customers RENAME TO clients;
CREATE VIEW customers WITH (security_invoker = true) AS SELECT * FROM clients;
COMMIT;
```

`security_invoker` is available in PostgreSQL 15 and later. Reads and writes through the view then use the privileges of the user who runs them. Grant the same privileges on the view as on the original table. When every program uses the new name, drop the view.

For a column, either [move to a new column alongside the old one](#moving-to-a-new-column-alongside-the-old-one), or stop the service briefly and run `RENAME COLUMN`.

If you only need to rename something during a brief stop, you can change the name in the model first and generate the SQL with `--rename`. The name before `=` is the one in the model.

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql --rename clients=customers
```

This SQL doesn't create a view with the old name. To keep both names working, use the statements above.

### Dropping a column

1. Change your programs so that they neither read nor write the column.
2. [Find the views and other things](#finding-what-uses-the-column) that use the column, and fix them.
3. If the column is NOT NULL, drop NOT NULL. Otherwise, any `INSERT` that doesn't write the column fails.
4. Let everything run for a while to make sure nothing breaks, and take a backup before you drop the column.

```sql
ALTER TABLE payments ALTER COLUMN note DROP NOT NULL;
```

```sql
ALTER TABLE payments DROP COLUMN note;
```

After you remove the column from the model, you can also generate the statement that drops it with `alter`. The output includes a SELECT statement that counts the values that will be lost, and the names of what is dropped along with the column and of what uses it and would make the change fail.

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql --include column:payments.note
```

Dropping a column finishes quickly, but it can't be undone. **Don't add `CASCADE`.** It also drops the views and other things that use the column. Without it, the statement fails if anything uses the column, and tells you the names.

## Moving to a new column alongside the old one

You create a new column next to the old one, move the values while writing the same value to both columns, and swap the names at the end. The table as a whole is blocked only in the following steps, for a moment each time.

| Step | What is blocked |
|---|---|
| 1, 5, 6, 7 | Both reads and writes. In step 5, `VALIDATE CONSTRAINT` and `CREATE INDEX CONCURRENTLY` block neither, however long they take |
| 2 | Writes only |
| 3, 4 | Nothing. In step 3, however, writes to the rows being moved wait until that batch of 1,000 rows is committed |

**If a long-running operation is using the table, a statement that blocks it waits for that operation to finish, and every read and write that arrives later (in step 2, every write) has to wait too.** This is why the SQL in steps 1, 2, 5, 6, and 7 limits the waiting time with `lock_timeout`. If it fails with `lock timeout`, wait until the table is free, and run it again. In step 5, continue from the statement that failed. In the other steps, nothing has changed, so run the whole step again.

As an example, we change `amount` in the following table to `bigint`. `payment_list` is a view that reads this column.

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

You can back out at any point in steps 1 to 5. Drop the trigger, the function, and the new column, in that order, and everything is back as it was.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER IF EXISTS zz_payments_amount_sync ON payments;
DROP FUNCTION IF EXISTS payments_amount_sync();
ALTER TABLE payments DROP COLUMN amount_new;
COMMIT;
```

**Don't drop the column while the trigger is still there.** Every write to the table would fail. The constraints and indexes that you added to the new column are dropped along with it.

### Finding what uses the column

Before you start, list what you will have to fix when you swap the columns.

```sql
SELECT DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid) AS used_by
  FROM pg_depend d
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
 WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'payments'::regclass
   AND a.attname = 'amount'
 ORDER BY 1;
```

This doesn't find uses inside the bodies of functions and triggers, or in the SQL that your programs send. Search for those separately.

### 1. Add the new column

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE payments ADD COLUMN amount_new bigint DEFAULT 0;
COMMIT;
```

Don't make it NOT NULL at this point.

### 2. Write new data to both columns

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

**Create this before you move the existing data.** If you do it the other way around, anything written between the move and the creation of the trigger is missed.

Triggers that fire at the same time fire in order of their names. Choose a name that comes last, so that this trigger copies the final value even if another trigger changes `amount`.

### 3. Move the existing data in small batches

If you change everything with a single `UPDATE`, writes to the rows it has changed have to wait until it finishes. Change 1,000 rows at a time in primary key order, and commit each time.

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

This stops at the row that was last when it started (`final`). For rows added later, the trigger from step 2 fills in the value. Without a row to stop at, it would never finish on a table that is written to heavily.

Run this statement without `BEGIN` around it too. If it stops partway through, run it again to move the rest.

If the table has other triggers, such as one that records the time of the last update, they fire for the rows you move too. If that is a problem, change the condition of that trigger first.

### 4. Check that there are no mismatches

```sql
SELECT count(*) AS mismatches FROM payments WHERE amount_new IS DISTINCT FROM amount;
```

Don't go on until this is 0. `IS DISTINCT FROM` also counts a row as a mismatch when only one of the two values is null.

### 5. Add NOT NULL and the index

Give the new column the same constraints and indexes as the original column, using the [statements that don't block for long](#statements-that-dont-block-for-long). Run them one at a time, on a single connection.

```sql
SET lock_timeout = '5s';
ALTER TABLE payments ADD CONSTRAINT payments_amount_new_check CHECK (amount_new IS NOT NULL) NOT VALID;
ALTER TABLE payments VALIDATE CONSTRAINT payments_amount_new_check;
ALTER TABLE payments ALTER COLUMN amount_new SET NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_amount_new_check;
SET lock_timeout = 0;
CREATE INDEX CONCURRENTLY payments_amount_new_idx ON payments (amount_new);
```

The limit is removed before `CREATE INDEX CONCURRENTLY` so that a timeout doesn't leave an invalid index behind.

If the original column has CHECK constraints, foreign keys, column privileges, or a comment, add those too.

### 6. Swap the names

Do all of the following in a single transaction:

- Reverse the synchronization, so that it goes from the new column to the original one
- Drop NOT NULL from the original column
- Swap the names of the columns and the indexes
- Recreate the view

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

Recreating a view removes its privileges and comments. Add them again in the same transaction.

**If a value outside the range of `integer` is written to `amount`, the reverse synchronization fails, and so does the write.** Before anything starts writing values that fit only the new type, decide that you won't go back, and move on to step 7.

To go back right away, do the following. Because of the reverse synchronization, what was written after the swap is kept too.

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

After you go back, `amount` is no longer NOT NULL. Set it again by following [Setting NOT NULL](#setting-not-null). To try the change again, drop `amount_new` and start over from step 1.

### 7. Let it run for a while, and then drop the original column

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER zz_payments_amount_back ON payments;
DROP FUNCTION payments_amount_back();
ALTER TABLE payments DROP COLUMN amount_old;
COMMIT;
```

The index on the original column is dropped along with it. Finally, run `compare` once more.

You can also generate the statement that drops the column with `alter`. **First run the statements above that drop the trigger and the function.** If you drop the column while they are still there, every write to the table fails. `alter` doesn't look inside trigger functions.

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql \
  --include column:payments.amount_old --include index:payments.payments_amount_old_idx
```

Don't use either `--rename` or `--include` in steps 1 to 6. The swap has to be done in a single transaction, together with recreating the trigger and the view.

## Pitfalls

| What happens | How to prevent it |
|---|---|
| **If the original column is still NOT NULL, `INSERT` fails after the swap,** because nothing writes a value to the original column any more | Drop NOT NULL from the original column when you swap |
| **After the swap, the view keeps reading the original column, without any error,** because a view is tied to the column itself, not to its name | Recreate the view in the same transaction |
| **Values written after the swap don't go into the original column.** If you go back right away, you lose what was written in the meantime | Start the reverse synchronization at the same time as the swap |
| **If a type conversion fails during synchronization, the whole write fails.** An example is converting `'12a'` to a number | Find and fix values that can't be converted beforehand. In the reverse synchronization, watch out for values that fit only the new type |
| Foreign keys, CHECK constraints, and indexes stay on the original column | Add them to the new column too, before the swap. If other tables reference the column, move the referencing columns in the same way, and create the foreign keys between the new columns |
| Column privileges stay on the original column. After the swap, some users can no longer read the column | Run `GRANT` for the new column too. You don't need this if there are only privileges on the whole table |
| The sequence of a `serial` column is owned by the original column. If the default of the new column uses it, the original column can't be dropped | Change the owner to the new column with `ALTER SEQUENCE … OWNED BY`, and widen the type of the sequence with `AS bigint` too |
| `GENERATED … AS IDENTITY` doesn't move to the new column. No number is generated, and `INSERT` fails | Drop it from the original column, add it to the new column, and set the sequence to the current maximum value with `setval`. Do all of this inside the transaction of the swap |
| `INSERT INTO payments VALUES (…)`, without column names, still writes to the position of the original column after the swap | Change such statements beforehand so that they name the columns |

`alter` can also widen a column whose numbers are generated automatically, such as `serial` or identity. The type of the sequence is widened along with it. If you can afford to stop the service, that is the more reliable way.

## Where kasasagi helps

| Task | kasasagi | What you write yourself |
|---|---|---|
| Finding out what differs | `compare` | |
| Adding columns, dropping NOT NULL, changing defaults, widening types, adding tables and indexes | `alter` | For indexes on large tables, change the statement to one with `CONCURRENTLY` |
| On a small table, or when you can stop the service: setting NOT NULL, unique constraints, foreign keys, type changes, renaming, dropping | `alter` with `--rename` or `--include` | Before you run the SQL, check the SELECT statements and every `Warning:` written in it |
| On a large table: setting NOT NULL, unique constraints, foreign keys | `alter` tells you why it didn't include them | The SQL in [Statements that don't block for long](#statements-that-dont-block-for-long) |
| Moving to a new column alongside the old one | `alter` with `--include`, only for dropping the original column at the end | The SQL for the triggers, moving the data, and the swap |
| Fixing views, triggers, CHECK constraints, and privileges | `alter` and `compare` tell you that they exist | The SQL |
| Checking afterwards | `compare` | The data itself isn't compared, so check things such as the number of rows yourself |

### Differences between the model and the database during the move

Partway through, the database has temporary columns and triggers, so `compare` shows differences.

- **Don't add the temporary columns to the model.** If the only differences shown are `payments.amount_new` or `payments.amount_old`, everything is going as planned.
- Change the type of `amount` in the model at the same time as the swap in step 6. If you change it earlier, `compare` also shows a type difference in the meantime.
- If you want to keep the number of differences at 0, for example in [CI](ci.md), mark only that difference as reviewed, as in `compare --accept column:payments.amount_new`. After you drop the original column, delete the record too.
- **Don't run SQL that you generated with `alter` partway through.** It may contain the very type change that you are making by moving to a new column. Don't use the `--rename` and `--include` options shown in the summary until step 7 either.

## MySQL and MariaDB

You can't use `alter`. The approach of moving to a new column alongside the old one is the same, but the following points differ:

- **If something fails partway through, nothing is rolled back.** Each statement that changes a table is committed on its own, and can't be undone even inside `BEGIN`. Check the result after every statement you run.
- Swap the columns in a single statement. In a combined statement, either everything succeeds or nothing changes.

  ```text
  ALTER TABLE payments RENAME COLUMN amount TO amount_old, RENAME COLUMN amount_new TO amount;
  ```

- **Drop the synchronization triggers before the swap.** If you rename the columns while the triggers are still there, every write to the table fails. Recreating the triggers and swapping the columns can't be combined into one step, so stop writes during that time.
- Create one trigger for `INSERT` and one for `UPDATE`.
- Views read columns by name, so after the swap they read the new column.
- `NOT VALID` isn't available. If you add `, ALGORITHM=INPLACE, LOCK=NONE` to the end of a statement, a change that can't be made without blocking writes fails before it starts. Type changes can't be made this way, but adding an index can.
- The limit on the waiting time is `lock_wait_timeout`. Its default is a day or longer, so set a shorter limit before you run anything.

## What has been tested

For every change to kasasagi, the SQL for PostgreSQL on this page is extracted from the document and run on PostgreSQL 19, 18, and 15. The tests also move the column while writes continue, and confirm that no write is missed and that the pitfalls happen as described.

The section on MySQL and MariaDB was tested once, on MySQL 9.7 and 8.4 and MariaDB 12.3, 11.8, and 11.4. It isn't tested again for every change. How long changes take on large tables, and replication lag, haven't been tested.
