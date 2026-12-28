# SQLite and Cloudflare D1

**English** | [日本語](../../databases/sqlite.md)

You can design for SQLite, generate DDL, and import from a database file. Cloudflare D1 is a service based on SQLite, so design for it with a SQLite model.

| Item | Details |
|---|---|
| Tested versions | SQLite 3.54, 3.51 |
| Cloudflare D1 | **Experimental.** See [What has been tested](#what-has-been-tested) |

## Importing from a file

Click “Import from DB” and choose one of these:

- **A database file** (`.db`, `.sqlite`, and so on): kasasagi doesn't write to it.
- **A `.sql` file with the definitions**: suited to large databases, or databases on another computer.

  ```sh
  sqlite3 app.db .schema > schema.sql
  ```

Only the definitions are read. From a `.sql` file, only the statements that create or alter tables, indexes, views, and triggers are run. `CREATE TABLE … AS SELECT` isn't run, but is listed. The file you choose is copied to a temporary folder on the computer where kasasagi is running, and the copy is deleted after it has been read. The maximum size is 256 MB.

### If there is a `-wal` file

If there is a file whose name ends with `-wal`, such as `app.db-wal`, in the same place as the database file, choose both files together. It contains changes that haven't been written to the database file yet.

To be certain, stop the app that uses the database before you choose the files, or use a file written with `.schema`.

## Cloudflare D1

Export the definitions from D1 with [Wrangler](https://developers.cloudflare.com/d1/best-practices/import-export-data/), and import them.

```sh
npx wrangler d1 export DATABASE --remote --no-data --output=schema.sql
```

D1 allows up to 100 columns per table. If a table has more, the DDL screen tells you. Tables whose names start with `_cf_`, which Cloudflare uses internally, aren't imported.

## Rules for DDL and models

- You can write any **type**, but SQLite decides how to handle the values from words in the type name. For example, in a column of type `uuid`, strings of digits are converted to numbers. There is a warning for such types.
- **Identity**: if the primary key is a single column of type `integer`, it is numbered even if you don't specify anything. If you choose `AUTOINCREMENT` under “Identity”, the numbers of deleted rows are no longer reused.
- **Primary keys** always get `NOT NULL`, because otherwise they could contain NULL.
- The **logical name and comment** become `--` comments inside `CREATE TABLE`. SQLite stores the `CREATE TABLE` statement as it is, so they come back when you import it.
- **Foreign keys** don't work unless you run `PRAGMA foreign_keys = ON` for every connection. In D1, they always work.
- The SELECT statements of **views** are stored as you wrote them and come back when you import them. Logical names and comments become comments inside `CREATE VIEW`.
- Constraints without a name are imported with names in the form `TABLE_COLUMN_key` (unique constraints) and `TABLE_COLUMN_fkey` (foreign keys).

`STRICT`, `WITHOUT ROWID`, collations, and virtual tables aren't supported. The import lists them.

## What has been tested

| What | How it's tested |
|---|---|
| Running the DDL, and importing from database files and `.sql` files | Automated tests on every change with SQLite 3.54. Importing is also tested with 3.51 |
| Importing files exported from D1 | Tested with `.sql` files in the form shown in the official documentation. **Not tested** with files exported from the real D1 |
| Running the DDL in D1, and whether logical names and comments are kept in D1 | **Not tested** |

If you try it with D1, tell us in an [environment report](https://github.com/yhsgw/kasasagi/issues/new/choose) whether it worked.
