# Commands

**English** | [日本語](../commands.md)

Without opening the screen, you can check a design, format a model file, show part of a model, create a model from a database, output DDL, compare a model with a database or another file, and generate SQL that changes a database to match the model. The exit code also tells you the result, so you can use the commands in scripts.

```sh
kasasagi check   myapp.kasasagi.json                 # Check the design for errors
kasasagi format  myapp.kasasagi.json                 # Format the file the way saving does (rewrites it)
kasasagi show    myapp.kasasagi.json                 # List the tables and views, or show the ones you choose
kasasagi import  myapp.kasasagi.json --database postgresql --db   # Create a new model file from a database
kasasagi ddl     myapp.kasasagi.json                 # Output DDL
kasasagi compare myapp.kasasagi.json --db            # Compare with a database
kasasagi compare myapp.kasasagi.json --with old.kasasagi.json   # Compare with another file
kasasagi alter   myapp.kasasagi.json --db            # Generate SQL that changes the database to match the model
kasasagi guide                                       # Show the guide for AI agents
```

Only `format` changes model files, and only `import` creates them. With `--check`, `format` doesn't change them either. `import` never overwrites an existing file. From a database, only the definitions are read, in read-only mode. **No command writes anything to a database.** Results go to standard output. Notices and the reasons for failures go to standard error.

The commands on this page are written for kasasagi [installed](usage.md#installing-updating-and-uninstalling) with `npm install -g kasasagi`. If you use it without installing it, read `kasasagi` as `npx kasasagi`. If you [run it in a container](container.md), read it as `./kasasagi`. In scripts, specify the version, as in `npx --yes kasasagi@0.4.3`. You then aren't asked whether to install the package, and the results don't change.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | No differences |
| 1 | Differences found. For `check`, `ddl`, and `alter`, the design has errors. For `format --check`, the file isn't formatted |
| 2 | Couldn't run: for example, invalid options, a file that can't be opened, a database that can't be reached, or an unsupported Node.js version |
| 3 | No definite differences, but there are items for a person to check |

For `alter` and `import`, 0 and 3 have a slightly different meaning. See [Exit codes of alter](#exit-codes-of-alter) and [Result of creating a model](#result-of-creating-a-model).

For the steps and example configuration for CI, see the [CI guide](ci.md).

### Messages change between versions

The wording of the messages on the screen and in the commands may change from version to version. In the JSON output too, text such as `message`, `action`, `reason`, and `detail` is meant for people to read. In programs, use the exit code, `result`, `risk`, `severity`, `code`, `pointer`, and `id`.

### Language of the messages

Messages are available in English and Japanese. Choose with `--lang en` or `--lang ja`. Write it after the name of the command. If you write it before, the name of the command is taken as the name of a folder to open.

```sh
kasasagi check --lang en myapp.kasasagi.json
```

Without `--lang`, the first of these that specifies English or Japanese decides:

1. The `KASASAGI_LANG` environment variable
2. The language settings of the terminal: the first of `LC_ALL`, `LC_MESSAGES`, and `LANG` that isn't empty

If neither does, you get English. For example, messages are in English in CI, where usually no language is set, and with `LC_ALL=C`, even if `LANG` is Japanese. In CI, set the language with `KASASAGI_LANG`.

The language changes only text for people to read. Exit codes, the values that programs use in the JSON output, and the DDL are the same in every language. In the SQL from `alter`, only the comments change.

## Checking a design

`check` reports designs that will fail when run as errors, and things you should look at as warnings. The checks are the same as on the screen. If there are only warnings, it exits with 0. With `--strict`, it exits with 1 even if there are only warnings. Use `--format json` to get JSON.

If there is a [record of definitions that couldn't be imported](usage.md#record-of-definitions-that-couldnt-be-imported) next to the model, and some of them aren't marked as handled, the number is shown at the end. This doesn't change the exit code, even with `--strict`. If the record can't be read, you are told on standard error.

### JSON for errors and warnings

`result` depends on whether the model could be read and what was found. **To see whether the command succeeded, check the exit code, not whether standard output is empty.**

| `result` | Meaning | Exit code |
|---|---|---|
| `ok` | No errors or warnings | 0 |
| `warning` | Only warnings | 0, or 1 with `--strict` |
| `error` | The design has errors | 1 |
| `invalid` | The model file can't be read: for example, broken JSON, a property written more than once, or a reference to a column that doesn't exist | 2 |

With `--format json`, `compare`, `alter`, `format`, and `show` output `invalid` in the same format. `file` is the name of the file that couldn't be read. If that is the file given to `compare --with`, it is the name of that file.

```json
{
  "outputVersion": 1,
  "result": "invalid",
  "file": "shop.kasasagi.json",
  "issues": [
    {
      "severity": "error",
      "code": "unknownColumn",
      "at": {
        "relation": "orders_customer_id_fkey",
        "table": "orders",
        "column": "cust_id"
      },
      "pointer": "/relations/0/child/columns/0",
      "message": "…"
    }
  ]
}
```

Each item in `issues` has these fields. More fields may be added.

| Field | Contents |
|---|---|
| `severity` | `error` or `warning` |
| `code` | The kind of issue. See the [list of codes](issue-codes.md). More codes may be added |
| `at` | The names of the place, whichever apply: `table`, `view`, `column`, `relation`, `unique`, `index`, and `domain`. If none apply, as with the schema name, `at` is left out |
| `pointer` | The place in the file, as a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901). In names, `~` is written as `~0` and `/` as `~1`. An empty string means the whole file. If a required property is missing, it points to the object the property belongs in |
| `line`, `column` | The line and column in the file. Only present if the file can't be read as JSON (`notJson`), contains text that isn't valid UTF-8 (`notUtf8`), or has the same property more than once (`duplicateProperty`). For the first two, there is no `at` or `pointer` |
| `allowed` | An array of the property names you can use there. Only present for an unknown property (`unknownProperty`). The names depend on the database, and on whether a view is materialized. If `database` is missing, the names can't be determined, so `allowed` is left out |
| `table` | For design errors and warnings, the name of the table or view |
| `message` | Text for people to read. It depends on the language and the version |

With `check`, if there is a record of definitions that couldn't be imported next to the model, `notImported` is included alongside `issues`. It is left out if there is no record or the record can't be read.

| Field of `notImported` | Contents |
|---|---|
| `file` | The name of the record file |
| `open` | The number of definitions that aren't marked as handled, including those of tables that aren't in the model |
| `handled` | The number of definitions marked as handled |
| `unchecked` | The number of things that [weren't checked](usage.md#when-you-dont-have-enough-privileges). The database may or may not have them, so they aren't counted in `open`. Only present if there are any |

- Names can be duplicated in a file that hasn't been fixed yet. To find the exact place, use `pointer` rather than `at`.
- `line` and `column` start at 1. `column` counts the characters from the start of the line. One character is one Unicode code point, so a tab, a Japanese character, and an emoji made of a single code point each count as 1. Lines can end with LF, CRLF, or CR, and a BOM at the start of the file isn't counted.
- For `duplicateProperty`, `pointer` can't tell the first property from the second. `line` and `column` show where the second one is, and any after it. If a property that contains it is also duplicated, there is no `at` or `pointer`.
- If a file can't be read as JSON or UTF-8, or is JSON but not a kasasagi model, its contents aren't shown. This way, passing the wrong file by mistake doesn't leave its contents in a CI log.
- The file given to `compare --with` is reported as broken JSON, or as not a model, only if its name ends with `.kasasagi.json`.
- If the exit code is 2 for any other reason, such as invalid options, a missing file, a file that can't be written, or a database that can't be reached, nothing is written to standard output. The reason goes to standard error.

## Formatting a model file

`format` rewrites a model file in [the same form as saving on the screen](file-format.md#readable-diffs). If you edit a file by hand or with a tool, format it first. Then the next save on the screen doesn't add unrelated changes to the diff.

```sh
kasasagi format myapp.kasasagi.json           # Rewrite the file
kasasagi format myapp.kasasagi.json --check   # Check whether it is formatted, without writing
```

With `--check`, the command exits with 1 if the file isn't formatted. You can use it in CI to catch files that someone forgot to format.

Only the way the file is written changes: the order, line breaks and spaces, default values that can be left out, and so on. **The only content that changes is `formatVersion`.** If it isn't the value that the database and the presence of views call for, it is corrected, and you are told. A value that isn't an integer, or a version newer than your kasasagi supports, isn't corrected.

- If a file is already formatted, nothing is written, and its modification time stays the same.
- If something fails partway, the original file is kept. If the file was changed elsewhere after it was read, it isn't rewritten, and the command exits with 2.
- If you pass a link, the file it points to is rewritten. The name of that file must also end with `.kasasagi.json`.
- A read-only file is still rewritten if its folder is writable, just as when you save on the screen. Its permissions don't change.

### Files that aren't rewritten

For these files, the command exits with 2 without rewriting them, with or without `--check`.

- **A model that can't be read**: one that `check` reports as `invalid`, unless the only problem is that the value of `formatVersion` doesn't fit. This includes [files with the same property more than once, and files with text that isn't valid UTF-8](file-format.md#files-that-cant-be-read).
- **A model whose `layout` still has a position for a table that doesn't exist.** `check` reports this as `invalid` too. If the table was renamed and `layout` wasn't updated, formatting would lose its position. Change it to the new name, or delete it.

On the other hand, if a table has no position in `layout`, `format` doesn't add one. The screen [chooses a position](file-format.md#when-positions-are-missing) when it opens the file, and writes it when you save. So for a file with missing positions, the results of `format` and of saving on the screen differ in `layout`.

### JSON for the result of formatting

The `format` command and the `--format` option, which selects the form of the output, are different things. You can use both, as in `kasasagi format myapp.kasasagi.json --format json`.

```json
{
  "outputVersion": 1,
  "result": "changed",
  "file": "myapp.kasasagi.json",
  "formatVersion": {
    "from": 1,
    "to": 3
  }
}
```

| `result` | Meaning | Exit code |
|---|---|---|
| `unchanged` | The file was already formatted | 0 |
| `changed` | The file was rewritten | 0 |
| `wouldChange` | The file isn't formatted. Only with `--check` | 1 |
| `invalid` | One of the files described above that aren't rewritten. The form is the same as in [JSON for errors and warnings](#json-for-errors-and-warnings) | 2 |

`formatVersion` is present only if the value was corrected or, for `wouldChange`, would be corrected.

## Reading part of a model

`show` outputs only the part of a model file that you want to see. Use it to let an AI agent or a script read a model with many tables a little at a time. It doesn't change the file.

```sh
kasasagi show myapp.kasasagi.json                             # List the tables and views
kasasagi show myapp.kasasagi.json --table orders              # The contents of orders
kasasagi show myapp.kasasagi.json --table orders --around 1   # orders and what is directly connected to it
```

Without `--table`, it outputs a list. Each line has a name, the logical name if there is one, and the number of columns. Comments aren't included.

For `--table`, give the name of a table or view. You can repeat it. `--around` is how many steps to follow foreign keys and view references. They are followed in both directions: to parents and children, and to what a view reads and what reads it. It is an integer of 0 or more, and 0 if you leave it out.

```
# shop.kasasagi.json: PostgreSQL, schema "public"
# Showing "customers"
# Lines that start with “#” are notes from kasasagi. Lines that start with a space are the contents of the file
# 1 table
    {
      "name": "customers",
      "logicalName": "顧客",
      "columns": [
        { "name": "id", "logicalName": "顧客ID", "type": "bigint", "notNull": true, "identity": "always" },
        { "name": "email", "logicalName": "メールアドレス", "type": "text", "notNull": true }
      ],
      "primaryKey": { "columns": ["id"] },
      "uniques": [
        { "name": "customers_email_key", "columns": ["email"] }
      ]
    },
# 1 relationship with something not shown here (child → parent)
# - "orders_customer_id_fkey": "orders" → "customers"
# Left out: 1 domain, 1 table, 1 relationship, and positions in the diagram (layout)
```

- Lines that start with `#` are notes from kasasagi, and lines that start with a space are the contents of the model. The contents never start with `#`.
- **The contents are the same lines as in the file.** You can search for a line exactly as you see it, and edit it.
- However, if the file isn't [formatted](#formatting-a-model-file), the lines are shown as they would be after formatting, and a note says so. Run `format` first to make the lines the same.
- In a line that contains characters such as control characters or invisible characters, those characters are written as `\u` and a number, so the line differs from the file. If there are such lines, a note tells you how many. The values are the same when read as JSON.
- The domains that the chosen tables use, and the relationships between the items shown, are also included.
- For relationships and view references that connect to something not shown, only the names are given. The number of items left out is given too. Positions in the diagram (`layout`) are always left out.
- If the SELECT statement of a view can't be read, there is no way to know what the view reads, so it can't be followed. A note lists any such views.

Names are case-insensitive in models for MySQL, MariaDB, and SQLite, and case-sensitive in models for PostgreSQL and BigQuery. If a name doesn't exist, the command outputs no contents and exits with 2. Up to five similar names go to standard error.

### JSON for part of a model

With `--format json`, the same information is output as values. The line breaks and indentation differ from the lines of the file.

| Field | Contents |
|---|---|
| `result` | `ok`. If the file can't be read, it is `invalid`, and the form is the same as in [JSON for errors and warnings](#json-for-errors-and-warnings) |
| `database`, `schema` | The kind of database, and the name of the schema if there is one |
| `tables`, `views` | In the list: `name`, `logicalName` if there is one, and `columns` (the number of columns). With `--table`: the contents, in [the form used in the file](file-format.md) |
| `omitted` | How many items were left out: `domains`, `tables`, `views`, `relations`, and `layout` |

These fields are present only with `--table`.

| Field | Contents |
|---|---|
| `requested`, `around` | The names you chose, and the number of steps followed |
| `formatted` | Whether the file is formatted. If `false`, the lines shown without `--format json` differ from the file |
| `domains`, `relations` | The contents of the domains and relationships |
| `outside` | Connections to items not shown: `relations` (`name`, `child`, `parent`) and `views` (`view`, `source`) |
| `untracedViews` | The names of views whose SELECT statement can't be read, so what they read is unknown |

## Creating a model from a database

`import` reads the definitions in a database and creates a new model file. The contents are the same as when you [import from a database](usage.md#importing-from-a-database) on the screen.

```sh
kasasagi import myapp.kasasagi.json --database postgresql --db --schema public   # Connect to a database
kasasagi import myapp.kasasagi.json --database sqlite --from app.db              # Read from a file
```

For `--database`, specify `postgresql`, `mysql`, `mariadb`, `sqlite`, or `bigquery`. You also need either `--db` or `--from`.

- `--db` works with PostgreSQL, MySQL, and MariaDB. The connection, password, encryption, and certificates are specified in the same way as for [`compare --db`](#comparing-with-a-database). `--schema` is for PostgreSQL only, and the default is `public`. **As with `compare --db`, unless you set otherwise, the connection to PostgreSQL isn't encrypted, and the certificate of MySQL and MariaDB isn't verified.**
- `--from` reads one file: an SQLite database file or `.sql` file, or a file exported from MySQL, MariaDB, or BigQuery. The page for each database explains how to make one ([SQLite](databases/sqlite.md#importing-from-a-file), [MySQL](databases/mysql.md#importing-from-a-file), [MariaDB](databases/mariadb.md#importing-from-a-file), [BigQuery](databases/bigquery.md#importing-definitions)). For several BigQuery tables, export them one after another into a single file.
- If there is a file whose name ends with `-wal` next to an SQLite database file, changes that haven't been written to the database file yet can't be read. Use a `.sql` file exported with `.schema` instead.

**Existing files are never overwritten.** If there is a file, folder, or link with the same name, or a [record of definitions that couldn't be imported](usage.md#record-of-definitions-that-couldnt-be-imported) for that name, the command exits with 2 before connecting to the database. Anything created while it is reading isn't overwritten either. If it fails partway or you stop it with Ctrl+C, no unfinished file is left behind. There is no option to overwrite, because creating the model again would lose the positions in the diagram, logical names, and domains. To bring changes in the database into an existing model, check the differences with `compare`, and then [choose what to apply](usage.md#applying-selected-differences) on the screen.

Positions in the diagram (`layout`) aren't written. When you open the file on the screen, the tables are arranged automatically, and the positions are written when you save.

### Result of creating a model

| Exit code | Meaning |
|---|---|
| 0 | The file was created. No definitions were found that the diagram can't show |
| 2 | The file wasn't created: for example, a file with the same name exists, the database can't be reached, or no tables or views are visible |
| 3 | The file was created, but there is something for a person to check: definitions that the diagram can't show, or items that may be hidden because of missing privileges |

With 3, the definitions that the diagram can't show are listed in the same form as in `compare`. They aren't included in the model file. They are written to `myapp.kasasagi-not-imported.json` next to the model, and `ddl` and `check` remind you of them. **Definitions are written exactly as they are, so check that they don't contain secrets before you commit the file to git** ([what is recorded](usage.md#record-of-definitions-that-couldnt-be-imported)).

```
Created myapp.kasasagi.json from app.sql (SQLite definitions): 2 tables and 1 relationship

Not imported (1)
  - CHECK constraint orders.total: CHECK (total >= 0)  id=note:check:orders.total

This list was written to myapp.kasasagi-not-imported.json
```

With `--format json`, the same information is output as JSON. If the exit code is 2, nothing is written to standard output.

```json
{
  "outputVersion": 1,
  "result": "review",
  "file": "myapp.kasasagi.json",
  "source": {
    "kind": "file",
    "database": "sqlite",
    "file": "app.sql"
  },
  "imported": {
    "domains": 0,
    "tables": 2,
    "views": 0,
    "relations": 1
  },
  "notImported": [
    {
      "id": "note:check:orders.total",
      "kind": "check",
      "name": "orders.total",
      "detail": "CHECK (total >= 0)"
    }
  ],
  "information": [],
  "notImportedFile": "myapp.kasasagi-not-imported.json"
}
```

| Field | Contents |
|---|---|
| `result` | `created` for exit code 0, `review` for 3 |
| `source` | What was read. `kind` is `database` or `file`. For a file, only its name is given, not where it is. If some items may be hidden, `partial` is `true` |
| `imported` | How many of each were put in the model |
| `notImported` | Definitions that the diagram can't show. The fields are the same as in `notCompared` of `compare` |
| `information` | Notices that don't change the exit code: a database version that hasn't been tested, [definitions listed only for your information](usage.md#what-isnt-imported), and things that weren't checked |
| `notImportedFile` | The name of the record that the definitions were written to. Only present if it was written |

## Outputting DDL

`ddl` outputs the same statements as “Generate DDL” on the screen. If the design has errors, it outputs nothing and exits with 1.

If there is a [record of definitions that couldn't be imported](usage.md#record-of-definitions-that-couldnt-be-imported) next to the model, the definitions that the DDL doesn't include are listed in comments at the top of the DDL, and their number is written to standard error. The exit code is still 0.

```sql
-- Model: myapp
-- For SQLite. Generated by kasasagi
--
-- NOT INCLUDED: 1 definition that kasasagi couldn't import. Add it yourself if the new database needs it.
--   CHECK constraint orders.total: CHECK (total >= 0)
```

Once you have added what you need, click “Mark as handled” in “Generate DDL” on the screen to remove it from the list. If the record can't be read, there is no way to tell what is missing, so `ddl` outputs nothing and exits with 2.

`--output <file>` writes the DDL to a file. If a file with the same name exists, it is replaced. If a comment or other text contains something that a terminal or CI could take as a command (such as a line that starts with `::`), the DDL isn't written to standard output, so use this option.

## Comparing

### Comparing with a database

For PostgreSQL, MySQL, and MariaDB, add `--db`. Specify the connection with environment variables. The pages for [PostgreSQL](databases/postgresql.md#environment-variables), [MySQL](databases/mysql.md#importing-over-a-connection), and [MariaDB](databases/mariadb.md#importing-over-a-connection) list the variables you can use.

```sh
export PGHOST=db.example.com PGUSER=reader PGDATABASE=myapp
kasasagi compare myapp.kasasagi.json --db
```

- **Passwords aren't accepted as arguments.** Pass them in an environment variable (`PGPASSWORD` or `MYSQL_PWD`) or, for PostgreSQL, in `~/.pgpass`. Connection strings such as `postgres://…` aren't accepted either.
- For PostgreSQL, the schema that is compared is the one in the model (`public` if there is none). Change it with `--schema <name>`.
- For PostgreSQL, **the connection isn't encrypted unless you set `PGSSLMODE` or `PGSSLROOTCERT`.** If you set `PGSSLROOTCERT`, the connection is encrypted, and the certificate and host name are verified. Set it to the CA certificate file if the database uses a private certificate authority, or to `system` if it uses a public one. If you also set `PGSSLMODE`, `PGSSLMODE` decides. For details, see the page on [PostgreSQL](databases/postgresql.md#setting-encryption-with-environment-variables).
- For MySQL and MariaDB, the connection is always encrypted, so you can't compare with a database that doesn't support encryption. **The server certificate isn't verified unless you set `MYSQL_SSL_CA`.** What to set it to depends on the database's certificate:
  - From a private certificate authority: the CA certificate file.
  - From a public certificate authority: `system`. The certificate is checked against the authorities that Node.js trusts, which is normally the list that comes with Node.js. Authorities you've added to your operating system aren't used, so for something like a company-internal authority, specify the CA certificate file.
- To compare with a database on the same computer, specify `localhost` as the host. If you run kasasagi in a container, you need [a different setting](container.md#databases-on-localhost).
- If no tables are visible on the other side, nothing is compared and the exit code is 2.

### Comparing with a file

Specify the file to compare with in `--with`.

| Database of the model | Files you can specify |
|---|---|
| All | A `.kasasagi.json` file for the same kind of database |
| SQLite | A [database file or `.sql` file](databases/sqlite.md#importing-from-a-file) |
| MySQL, MariaDB | The result of the SQL for importing ([MySQL](databases/mysql.md#importing-from-a-file), [MariaDB](databases/mariadb.md#importing-from-a-file)) |
| BigQuery (experimental) | [Files written by the `bq` command](databases/bigquery.md#importing-definitions) |

You can't compare models for different kinds of database.

### Reading the result

```
Compared myapp.kasasagi.json with the database (PostgreSQL, schema public)

Differences: 2
  - orders.cancelled_at column: only in the database: timestamptz  id=column:orders.cancelled_at
  - orders.status default: 'new' in the model, 'pending'::text in the database  id=column:orders.status:default

Needs review (can't say whether they are the same or different): 1
  - monthly_sales SELECT statement: doesn't match the statement in the database (use --format json to see both statements)  id=view:monthly_sales:sql

Not compared: 1
  - CHECK constraint orders.orders_total_check: CHECK ((total >= (0)::numeric))  id=note:check:orders.orders_total_check
  - Owners, privileges, and data aren't compared
```

| Group | Meaning |
|---|---|
| Differences | Definitely different |
| Needs review | Can't say whether they are the same or different |
| Unreadable | Can't be compared, because it couldn't be read from the database |
| Not compared | Definitions the diagram can't show, such as CHECK constraints |

Databases rewrite types, default expressions, and the SELECT statements of views when they store them. If two forms are known to be the same, such as `integer` and `int4`, or `'new'` and `'new'::character varying`, they aren't reported as a difference. **If kasasagi can't be certain, it reports neither “different” nor “the same”, but “Needs review”.** In PostgreSQL, MySQL, and MariaDB, most SELECT statements of views need review unless they are still exactly as they were imported.

Definitions the diagram can't show aren't in the model, so they can't be compared. For triggers, functions, and custom types such as `enum`, only the name is shown. You won't notice if their contents change.

### Missing privileges

In MySQL and MariaDB, tables you have no privileges for don't cause an error. They just can't be seen. If kasasagi can't confirm that the user has the `SELECT` or `REFERENCES` privilege on the whole database, the result says so. Anything that is in the model but can't be seen in the database is then reported as “Unreadable”, and the exit code is never 0.

Privileges obtained through roles can't be confirmed. Grant privileges directly to the user you compare with. The pages for [MySQL](databases/mysql.md#importing-over-a-connection) and [MariaDB](databases/mariadb.md#importing-over-a-connection) explain how. Files exported with the SQL shown by an earlier version of kasasagi don't contain information about privileges either. Export them again with the SQL the screen shows now. If `partial_revokes` is enabled in MySQL, grant the privileges on the specific database.

### Renames

Something that was renamed appears as two items, each existing on only one side. If two items may be a rename, they are shown together with the reasons. If it is a rename, add the option that is shown.

```sh
kasasagi compare myapp.kasasagi.json --db --rename customers.tel=customers.phone
```

Write tables and views as `name=name`, and columns as `table.column=table.column`. The name in the model comes first, and the name on the other side comes second. Comparing can't tell which name is newer, so the result shows both: “different names: `tel` in the model, `phone` in the database”. If a name contains characters such as `.` or `=`, enclose it in `"…"` as shown in the result.

### Choosing which differences to ignore

`--ignore description` leaves out differences in logical names and comments, and `--ignore order` leaves out differences in the order of columns. Use them, for example, if you don't put comments in the database. The result shows how many differences were left out.

### Marking differences as reviewed

If you have checked something and it isn't a problem, you can record it by specifying its id. You can also use this for differences that you know about and want to keep.

```sh
kasasagi compare myapp.kasasagi.json --db --accept view:monthly_sales:sql
```

- The record is written to `myapp.kasasagi-reviewed.json` next to the model. If you specified the model through a link, it is written next to the file the link points to. Change this with `--reviewed <file>`. If you keep the file in git, the records can be reviewed too.
- From then on, recorded items don't appear in the result. Only their number is shown. **If the contents on either side change, they appear again.**
- Only the id, a value calculated from the contents, and a memo are written, not the connection details or user names. To add a memo, open the file and write it in `memo`.
- You are told about records that are no longer used, but they aren't deleted. To delete them, use [“Compare”](usage.md#marking-differences-as-reviewed) on the screen or edit the file.
- “Compare” on the screen uses the same record. If you specify another file with `--reviewed`, it isn't used on the screen.
- There is no way to mark everything as reviewed at once. Specify the ids one by one, repeating `--accept`.
- Items that may only be hidden because of missing privileges can't be marked as reviewed.

### Output formats

Choose the format with `--format`.

| Value | Use |
|---|---|
| `text` | For reading in a terminal (default) |
| `markdown` | For pasting into a pull request comment, for example |
| `json` | For reading in a program |

These are the main fields in the JSON. More fields may be added. If the meaning of a field changes, `outputVersion` goes up.

| Field | Contents |
|---|---|
| `result` | `same`, `different`, or `review`, corresponding to exit codes 0, 1, and 3. If a model can't be read, it is `invalid`, and [the format is different](#json-for-errors-and-warnings) |
| `differences` | The differences. `op` is `add` (only on the other side), `remove` (only in the model), `change`, or `rename`. `certainty` is `sure` (a difference), `review` (needs review), or `unreadable` (can't be compared). `mine` is the value in the model, and `theirs` is the value on the other side |
| `renameCandidates` | Possible renames |
| `notCompared` | Definitions the diagram can't show |
| `reviewed` | The number of items left out because they are marked as reviewed |

## Generating SQL that changes a database

`alter` reads the database, compares it with the model, and generates **SQL that changes the database to match the model**. It works only with PostgreSQL. Specify the connection in the same way as for [`compare`](#comparing-with-a-database).

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql
```

The SQL goes to the file in `--output`, and a summary goes to standard error. Without `--output`, the SQL goes to standard output. **Running the SQL is up to you.** For the steps until you run it, see [Making changes safely, without downtime](safe-changes.md).

```
Wrote SQL to change.sql that changes the database to match the model myapp. It has not been run on the database.
```

### What is included in the SQL

If you don't specify anything else, only the following “safe” changes are included in the SQL:

- Adding a table, together with its keys, indexes, and the foreign keys that start from it
- Adding a column that can be null or has a constant default
- Dropping NOT NULL. Changing a default
- Widening a type: `smallint` → `integer` → `bigint`, making a `varchar` longer or changing it to `text`, or adding integer digits to a `numeric`
- Adding a non-unique index on columns whose length is limited

**“Safe” means that the change succeeds whatever data the table contains now, and that it changes neither the data nor any definition the diagram can't show, such as a CHECK constraint.** It doesn't mean that nothing is blocked. If a change rewrites every row in the table or blocks writes, both the summary and the SQL mark it `[Locking]` and say what is blocked. kasasagi doesn't look at the number of rows, so it can't tell how long this takes.

Other differences aren't included in the SQL. Their names and the reasons are written in the summary and at the end of the SQL. For the ones that [can be included if you ask for them](#including-risky-changes), the summary also shows the option to add.

| Mark | Meaning |
|---|---|
| Destructive | Data, constraints, or indexes will be lost, or values may change: for example, dropping something, or changing to a narrower type |
| May fail | May fail depending on the current data or on what uses it: for example, setting NOT NULL, or adding a unique constraint or foreign key to an existing table |
| Can't generate | Reliable SQL can't be written: for example, views, partitions, and custom types |
| Possible rename | Can't tell whether only the name differs or they are different things |
| Uncertain | Couldn't be read from the database, or can't be determined to be the same or different |
| Out of scope | Logical names and comments, and the order of columns |

If a column is used by a view, generated column, CHECK constraint, policy, partial index, or similar, a change to its type isn't included unless you ask for it, even if the type gets wider. For triggers, there is no way to know which columns they use, so every type change in a table that has triggers is treated in the same way.

### Possible renames

Neither the dropped side nor the added side is included in the SQL. If the two were mixed up, you would lose data or end up with two columns that mean the same thing. Decide which it is, and add the option shown in the summary.

```
  Possible rename: 2
    - customers.phone: Drop column. It may be the same as tel, which is only in the model, under a different name
    - customers.tel: Add column. It may be the same as phone, which is only in the database, under a different name
      Decide which it is and add the option. You can add several at once
      If it is a rename: --rename customers.tel=customers.phone
      If they are different things: --include column:customers.tel --include column:customers.phone (you can give just one)
```

- **If it is a rename**, add `--rename`. The name in the model comes before `=`, and the name in the database comes after it. The direction and format are the same as for [`compare`](#renames).
- **If they are different things**, add `--include`. If you specify only the one that is added, the column in the database stays.

Renames come first in the SQL, and the other changes use the new names. You can also swap two names. If you specify both directions, as in `--rename a=b --rename b=a`, the SQL goes through a temporary name. If the model doesn't give the primary key a name, the primary key is renamed to match the table too.

**After a rename, SQL in applications and functions that uses the old name fails as soon as you run the change.** Views keep working, but the columns of the views keep their old names. The bodies of trigger functions don't change either.

Renaming views, and renaming columns of tables that use partitioning or inheritance, isn't included in the SQL.

### Including risky changes

Changes that lose data or may fail are included in the SQL if you add the `--include` option shown in the summary.

```
  May fail: 1
    - customers.customers_code_key: Add unique constraint. Fails if there are duplicate values
        To include it: --include unique:customers.customers_code_key
```

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql \
  --rename customers.tel=customers.phone \
  --include unique:customers.customers_code_key
```

- **Specify the changes one by one.** There is no option that allows them all.
- You can copy the options from the summary as they are. Adding `--rename` changes the names, so decide on the renames first, and then copy the options from the new summary.
- If a change requires other changes, such as dropping a key that a foreign key uses, the summary lists all the options you need. If any are missing, no SQL is generated, and you are told which ones. They are never added silently.
- If even one of the changes you specified can't be made in SQL, the command exits with 2 and outputs no SQL. This happens, for example, with an id that isn't among the current differences, something marked “Can't generate”, or something that can't be seen because of missing privileges.
- Specifying a change that is included anyway, or the same id twice, doesn't change the result.

In its comments, the SQL contains the reason for each risk and the **SELECT statements to check before you run it**.

```sql
-- customers.customers_code_key: Add unique constraint
-- [May fail] Fails if there are duplicate values
-- Check (0 is OK): Groups of duplicate values
--   SELECT count(*) FROM (SELECT 1 FROM public.customers WHERE code IS NOT NULL GROUP BY code HAVING count(*) > 1) AS d;
-- [Locking] The table can't be read or written until this is built
ALTER TABLE public.customers ADD CONSTRAINT customers_code_key UNIQUE (code);
```

`kasasagi` doesn't run these statements. Copy them and run them yourself before you run the SQL. If you are also renaming something, they use the names from before the rename.

- **If the count is 0, the change won't fail because of the current data, and no values will change.** Differences only in how a value is written, such as additional zeros at the end of a decimal, don't count as changes.
- **However, the counts tell you only about values.** If a CHECK constraint, index, or similar uses a column whose type changes, the change can fail because that definition doesn't work with the new type, even if the values are fine. In that case, `Warning:` and the names of the definitions that use the column are written below the SELECT statement. Even if the count is 0, run the SQL once on a copy of the database to check.

  ```sql
  -- Check (even if 0, the warnings below still apply): Rows whose values won't fit or will be changed
  --   SELECT …
  -- Warning: Counts can't check whether these work with the new type: CHECK constraint orders_note_check. If they don't, this fails. Run it once on a copy of the database to check
  ```

- Other things that the counts can't tell you are also marked `Warning:`, or the comment says what the count doesn't show. Examples are changes from text to a date or time, and from `json` to `jsonb`.
- If anything is written to the database after you check, the results can change.
- **If a change alters values without an error**, the SQL says so. Examples are rounding of decimals, reinterpretation in another time zone, and duplicate keys in `json`. Even if the change succeeds, the original values can't be restored.

The names of the CHECK constraints, indexes, triggers, privileges, and other things that are dropped along with something are written too. kasasagi can't look inside the bodies of trigger functions, so check that they don't use the column you drop. If they do, writes will fail after you run the SQL. If a change is known to fail because a view or something else uses the column, it isn't included in the SQL even if you ask for it. Drop the things named in the reason first. `CASCADE` is never written.

When a key that foreign keys reference is recreated, or the type of columns linked by a foreign key changes, the foreign keys are, if necessary, dropped temporarily and then added back. When identity is added to a column, numbering starts after the current maximum value.

### Options

| Option | Description |
|---|---|
| `--db` | Required. SQL can't be generated from the differences from a file |
| `--schema <name>` | Same as for `compare` |
| `--rename <name in the model>=<name in the database>` | Generates SQL for a rename. Write columns as `table.column=table.column`. Repeatable |
| `--include <id>` | Includes one risky change in the SQL. Repeatable |
| `--output <file>` | Writes the SQL to a file. If a file with the same name exists, it is replaced |
| `--format json` | Outputs the SQL and the reasons as [JSON](#json-output-of-alter) to standard output. With `--output`, the SQL is written to the file too |
| `--no-transaction` | Leaves out `BEGIN` and `COMMIT`. Use this if your migration tool starts a transaction itself. Without this option, the transactions would be nested, and the inner `COMMIT` would commit the tool's work partway through |

If a comment or other text contains something that a terminal or CI could take as a command, the SQL isn't written to standard output and the command exits with 2. Write the SQL to a file with `--output`, or use `--format json`, which writes invisible characters as numbers.

### Exit codes of alter

| Code | Meaning |
|---|---|
| 0 | There are no differences, or the SQL covers all of them |
| 1 | No SQL was generated, because the design has errors |
| 2 | Couldn't generate the SQL: for example, the model isn't for PostgreSQL, the database can't be reached, no tables are visible, or a change you specified can't be made in SQL |
| 3 | Some differences aren't included in the SQL. The SQL was generated, and may contain no changes at all |

Even if you include risky changes with `--include`, the exit code is 0 if nothing is left. Definitions the diagram can't show (CHECK constraints and triggers) aren't counted, but the summary says that they exist. The reviewed file isn't used, so differences you marked as reviewed appear too.

### JSON output of alter

The format differs from the JSON output of `compare`. Fields may be added. If the meaning of a field changes, `outputVersion` goes up. No summary is shown.

| Field | Contents |
|---|---|
| `result` | `same` means no differences, `complete` means that the SQL covers all of them, and `partial` means that some differences aren't included. If the model can't be read, it is `invalid`, and [the format is different](#json-for-errors-and-warnings) |
| `sql` | The same SQL that is written with `--output` |
| `included` | Changes included in the SQL. `risk` is `safe`, `mayFail`, or `loses` (loses something). Changes that aren't safe also have `reason`, `checks` (the SELECT statements to check), and `notes` (the same as `Warning:` in the SQL: things the counts can't tell you, and things to do after you run it) |
| `omitted` | Changes that aren't included in the SQL. `risk` is one of the two risky values above, or `cannot`, `rename`, `unsure`, or `outside`. `include` lists every id you need to specify with `--include` to include the change. It is empty if the change can't be included |
| `renameCandidates` | Possible renames |
| `notCompared` | Definitions the diagram can't show |

## Showing the guide for AI agents

`guide` outputs a guide for AI agents and others that edit model files directly.

```sh
kasasagi guide
```

It doesn't need a model file, doesn't use the network, and doesn't write to any files. The output is the [Guide to editing models](agent-guide.md) for the version you're using. For how to have an agent read it, and what to watch out for, see [Using kasasagi with AI agents](agents.md).

## Using the commands safely

- **The results contain definitions from the database.** Check whether they may appear in, for example, public CI logs. Don't put passwords or similar data in default values or comments.
- The host you connect to, the user name, and the password are never shown, neither in the results nor in the reasons for failures.
- Control characters and line breaks in names and comments are shown in a visible form. Even so, anyone who can write to the database or the model file can decide what that text says, so don't treat it as instructions. If you let an AI agent read the results, have it treat that text as data too.
- If you don't want to give an AI agent the connection details of a database, run `import` and `compare --db` yourself, and give the agent only the resulting file or output.
- kasasagi uses the network only if you specify `--db`. In a container, commands without `--db` have no network access at all.
