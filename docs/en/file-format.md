# File format

**English** | [日本語](../file-format.md)

A model is saved as a JSON file with the extension `.kasasagi.json`. Each model is one file. The character encoding is UTF-8.

To read or write the file with other tools, you can use the [JSON Schema](../../schema/kasasagi.en.schema.json).

## Example

This is the content of [examples/en/shop.kasasagi.json](../../examples/en/shop.kasasagi.json).

```json
{
  "format": "kasasagi",
  "formatVersion": 1,
  "name": "shop",
  "database": "postgresql",
  "schema": "public",
  "domains": [
    { "name": "Amount", "type": "numeric(12,0)" }
  ],
  "tables": [
    {
      "name": "customers",
      "logicalName": "Customers",
      "columns": [
        { "name": "id", "logicalName": "Customer ID", "type": "bigint", "notNull": true, "identity": "always" },
        { "name": "email", "logicalName": "Email address", "type": "text", "notNull": true }
      ],
      "primaryKey": { "columns": ["id"] },
      "uniques": [
        { "name": "customers_email_key", "columns": ["email"] }
      ]
    },
    {
      "name": "orders",
      "logicalName": "Orders",
      "columns": [
        { "name": "id", "logicalName": "Order ID", "type": "bigint", "notNull": true, "identity": "always" },
        { "name": "customer_id", "logicalName": "Customer ID", "type": "bigint", "notNull": true },
        { "name": "total", "logicalName": "Total amount", "domain": "Amount", "notNull": true, "default": "0" },
        { "name": "ordered_at", "logicalName": "Ordered at", "type": "timestamptz", "notNull": true, "default": "now()" }
      ],
      "primaryKey": { "columns": ["id"] },
      "indexes": [
        { "name": "orders_customer_id_idx", "columns": [{ "name": "customer_id" }, { "name": "ordered_at", "order": "desc" }] }
      ]
    }
  ],
  "relations": [
    {
      "name": "orders_customer_id_fkey",
      "parent": { "table": "customers", "columns": ["id"] },
      "child": { "table": "orders", "columns": ["customer_id"] },
      "childCardinality": "0..n",
      "onDelete": "restrict"
    }
  ],
  "layout": {
    "customers": { "x": 80, "y": 80 },
    "orders": { "x": 420, "y": 80 }
  }
}
```

## Fields

| Field | Contents |
|---|---|
| `format`, `formatVersion` | The name and version of the format. The version is `3` if there are views. Otherwise, it is `1` if `database` is `"postgresql"`, and `2` for other databases |
| `name` | The name of the model |
| `database` | The type of database: `"postgresql"`, `"mysql"`, `"mariadb"`, `"sqlite"`, or `"bigquery"` |
| `schema` | For PostgreSQL, the name of the schema. For MySQL and MariaDB, the name of the database, which can be omitted. For BigQuery, the name of the dataset, which can be omitted. Not used for SQLite |
| `domains` | Domains: their names and underlying types |
| `tables` | Tables, including their columns, primary keys, unique constraints, and indexes |
| `views` | Views, including their SELECT statements, columns, and the options for each database. Omitted if there are none |
| `relations` | Foreign keys: the parent and child tables, which columns are paired, the cardinality, and what happens on delete and update |
| `layout` | Positions in the diagram |

- For each column, write either `type` (a type of that database) or `domain` (the name of a domain), but not both.
- `childCardinality` is the number of children for each parent: `0..1`, `1`, `0..n`, or `1..n`.
- `identity` is the kind of identity column. Write `always` or `byDefault` for PostgreSQL and BigQuery, and `byDefault` for other databases.
- For BigQuery tables, you can also write `partitionBy` (the `PARTITION BY` expression) and `clusterBy` (an array of the `CLUSTER BY` columns).
- If `materialized` of a view is `true`, it is a materialized view. You can use this for PostgreSQL and BigQuery.
- A file that contains unknown fields can't be opened. You get an error.

### Views

```json
"views": [
  {
    "name": "active_customers",
    "logicalName": "Active customers",
    "sql": [
      "SELECT id, email",
      "FROM customers",
      "WHERE left_at IS NULL"
    ],
    "columns": [
      { "name": "id", "logicalName": "Customer ID", "type": "bigint" },
      { "name": "email", "logicalName": "Email address", "type": "text" }
    ],
    "security": "invoker"
  }
]
```

- `sql` is the SELECT statement, with one array element for each line. If you change one line, the diff is one line too.
- `columns` lists the columns that the SELECT statement outputs, in the same order. `type` is only shown in the diagram, and isn't output in DDL.
- The source tables aren't stored in the file. kasasagi finds them from the SELECT statement each time you open it.
- A view can't have the same name as a table.

The options you can use depend on the database.

| Option | Databases | Contents |
|---|---|---|
| `security` | PostgreSQL, MySQL, MariaDB | With `"invoker"`, the source tables are read with the privileges of the user who uses the view |
| `checkOption` | PostgreSQL, MySQL, MariaDB | `"local"` or `"cascaded"`: the kind of `WITH CHECK OPTION` |
| `materialized` | PostgreSQL, BigQuery | With `true`, it is a materialized view. Can't be used together with the two options above |
| `indexes`, `noData` | PostgreSQL | The indexes of a materialized view, and the option to create it without filling it with data |
| `partitionBy`, `clusterBy`, `autoRefresh`, `refreshMinutes`, `stalenessMinutes`, `nonIncremental` | BigQuery | How the data of a materialized view is partitioned and clustered, and how it is refreshed |

## References by name

Relationships and the layout refer to tables and columns by their physical names. There are no internal IDs, so the file is easy to read as is.

This is why table names must be unique within the file, and column names within their table. When you rename something on the screen, the places that refer to it are updated too. However, the SELECT statements of views aren't updated.

### When positions are missing

You can leave out all or part of `layout`. When you add tables by hand or with a tool, you don't need to work out where they go. Missing positions are chosen when the file is opened.

| In the file | How positions are chosen |
|---|---|
| No positions at all | The whole diagram is arranged automatically |
| Some positions are missing | Each table or view goes in a free space near the ones it is connected to, or below the diagram if it isn't connected to any. Those that already have a position don't move |
| More than 50 positions are missing | The ones without a position are arranged automatically as a group and placed below the diagram |

These positions aren't written to the file until you save on the screen. The `format` command doesn't add them either. If more tables without positions are added before you save, the ones you had may appear in a different place the next time you open the file. To keep them where they are, save once.

## Readable diffs

The file is always written in a fixed form, so that changes are easy to follow in git. If you edit a file by hand or with a tool, the [`format` command](commands.md#formatting-a-model-file) puts it in the same form.

- **One line per column.** If you change a column, only that line appears in the diff. If you add a column at the end, the line before it also changes, because a comma is added.
- **The order is fixed.** Tables, views, domains, relationships, and the layout are sorted by name. Columns stay in the order in which they are defined. The same contents always give the same file.
- **Default values are left out.** For example, `"notNull": false` isn't written.
- **The layout is at the end.** If you only move things in the diagram, only `layout` changes.
- **There is no save time or editor name.** If you save without changing anything, there is no diff.

For example, if you add a column for notes to `orders` and save, the diff looks like this:

```diff
-        { "name": "ordered_at", "logicalName": "Ordered at", "type": "timestamptz", "notNull": true, "default": "now()" }
+        { "name": "ordered_at", "logicalName": "Ordered at", "type": "timestamptz", "notNull": true, "default": "now()" },
+        { "name": "note", "logicalName": "Notes", "type": "text" }
```

## Files that can't be read

In the following two cases, the file may still be valid as JSON, but reading it as it is would silently lose part of its contents. Both the screen and the commands therefore refuse it as a file that can't be read. The screen doesn't open it, the commands exit with 2, and the file isn't changed.

- **The same property is written more than once in one `{ }`.** There is no way to tell which one to use. This applies even if the values are the same. Decide which one to keep, and delete the other. The same property in separate `{ }`, such as the `name` of each table, isn't a duplicate.
- **The file contains text that isn't valid UTF-8.** Reading it as it is would damage that text beyond recovery. Open the file in its original encoding, and then save it as UTF-8. A BOM at the start of the file is fine.

In both cases, you are told the line and column. For other reasons, see [Issue codes](issue-codes.md#files-that-cant-be-read).

## Files next to the model

Besides the model, the following two files may be created next to it. They exist only if something was recorded, and the model opens without them. If you move or rename the model file, do the same with them.

| File | Contents |
|---|---|
| `myapp.kasasagi-reviewed.json` | The differences you [marked as reviewed](usage.md#marking-differences-as-reviewed) |
| `myapp.kasasagi-not-imported.json` | The [definitions that couldn't be imported](usage.md#record-of-definitions-that-couldnt-be-imported) from the database |

The record of definitions that couldn't be imported looks like this:

```json
{
  "formatVersion": 1,
  "database": "postgresql",
  "notImported": [
    {
      "id": "note:check:orders.orders_total_check",
      "code": "check",
      "name": "orders.orders_total_check",
      "table": "orders",
      "details": [
        "CHECK ((total >= 0))"
      ],
      "handled": true,
      "memo": "migrations/0012.sql"
    }
  ]
}
```

| Property | Contents |
|---|---|
| `database` | The database the model was imported from. It stays the same when the record is copied to a draft for another database |
| `id` | Identifies the definition. It stays the same even if you rename the table. If you rename a table and then create another one with the old name and a definition of the same name, the newer definition gets a number, such as `#2` |
| `name` | The name in the database at the time of the import. It stays the same even if you rename the table |
| `code` | The kind of definition |
| `table` | The table or view the definition belongs to, by its current name in the model. Left out for definitions that don't belong to one, such as functions |
| `details` | The text of the definition, or a kind and its values. An empty array if only the name is known |
| `handled` | `true` if it is marked as handled |
| `memo` | A memo that you can add yourself |

If you edit the file by hand, change only `handled`, `memo`, values in `details` that you don't want to keep, and `table` when you have renamed a table. You can also delete a whole definition that you don't need. If anything in the file has an unexpected form, or a `code` that your version of kasasagi doesn't know, the whole file is treated as unreadable, so that no missing definition is overlooked.

## Versions and compatibility

`formatVersion` is the version needed to read the file.

- Version `1` is for PostgreSQL models, version `2` for models for other databases, and version `3` for models with views.
- The file is written in the oldest version that can hold its contents. For example, a PostgreSQL file without views can also be opened by a kasasagi that supports only version `1`.
- If the format changes in the future, files in older versions will be converted to the new format when they are read. The file itself is rewritten only when you save on the screen or run the `format` command.
- If a file is in a version newer than your kasasagi supports, you get an error and the file isn't opened. This keeps its contents from being damaged.
