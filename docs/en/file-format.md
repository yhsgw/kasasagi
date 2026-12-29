# File format

**English** | [日本語](../file-format.md)

A model is saved as a JSON file with the extension `.kasasagi.json`. Each model is one file. The character encoding is UTF-8.

To read or write the file with other tools, you can use the [JSON Schema](../../schema/kasasagi.schema.json) (Japanese). Only the descriptions in it are in Japanese. The names of the fields are the same as on this page.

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
| `relations` | Foreign keys: the parent and child tables, how the columns correspond, the cardinality, and what happens on delete and update |
| `layout` | Positions in the diagram |

- For each column, write either `type` (a type of that database) or `domain` (the name of a domain), but not both.
- `childCardinality` is the number of children for each parent: `0..1`, `1`, `0..n`, or `1..n`.
- `identity` is the kind of identity column. Write `always` or `byDefault` for PostgreSQL and BigQuery, and `byDefault` for other databases.
- For BigQuery tables, you can also write `partitionBy` (the `PARTITION BY` expression) and `clusterBy` (an array of the `CLUSTER BY` columns).
- If `materialized` of a view is `true`, it is a materialized view. You can use this for PostgreSQL and BigQuery.
- A file that contains fields that aren't defined causes an error and can't be opened.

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

- `sql` is the SELECT statement. Each line is one element, so if you change one line, the diff is one line too.
- `columns` lists the columns that the SELECT statement outputs, in the same order. `type` is only for showing in the diagram, and isn't output in DDL.
- The source tables aren't written. They are worked out from the SELECT statement each time the file is opened.
- The name must also be different from the names of all tables.

The options you can use depend on the database.

| Option | Databases | Contents |
|---|---|---|
| `security` | PostgreSQL, MySQL, MariaDB | With `"invoker"`, the source tables are read with the privileges of the user who uses the view |
| `checkOption` | PostgreSQL, MySQL, MariaDB | `"local"` or `"cascaded"`: the kind of `WITH CHECK OPTION` |
| `materialized` | PostgreSQL, BigQuery | With `true`, it is a materialized view. Can't be used together with the two options above |
| `indexes`, `noData` | PostgreSQL | The indexes of a materialized view, and the option to create it without filling it with data |
| `partitionBy`, `clusterBy`, `autoRefresh`, `refreshMinutes`, `stalenessMinutes`, `nonIncremental` | BigQuery | How the data of a materialized view is divided, and how it is refreshed |

## References by name

Relationships and the layout refer to tables and columns by their physical names. There are no internal IDs, so you can read the file as it is.

This is why table names must be unique within the file, and column names within their table. When you rename something on the screen, the places that refer to it are updated too. However, the SELECT statements of views aren't updated.

## Readable diffs

The file is always written in a fixed form, so that changes are easy to follow in git.

- **Each column is one line.** If you change a column, the diff is that one line. If you add a column at the end, the line before it also changes, because a comma is added.
- **The order is fixed.** Tables, views, domains, relationships, and the layout are in order of name, and columns are in the order in which they are defined. The same contents always give the same file.
- **Default values aren't written.** For example, `"notNull": false` is omitted.
- **The layout is at the end.** If you only move things in the diagram, only `layout` changes.
- **The time of saving and the person who edited aren't written.** If you save without changing anything, there is no diff.

For example, if you add a column for notes to `orders` and save, the diff looks like this:

```diff
-        { "name": "ordered_at", "logicalName": "Ordered at", "type": "timestamptz", "notNull": true, "default": "now()" }
+        { "name": "ordered_at", "logicalName": "Ordered at", "type": "timestamptz", "notNull": true, "default": "now()" },
+        { "name": "note", "logicalName": "Notes", "type": "text" }
```

## Versions and compatibility

`formatVersion` is the version needed to read the file.

- Version `1` is for PostgreSQL models, version `2` for models for other databases, and version `3` for models with views.
- The file is written in the oldest version that can hold its contents. For example, a PostgreSQL file without views can also be opened by a kasasagi that supports only version `1`.
- If the format changes in the future, files in older versions will be converted to the new format when they are read. The file itself is rewritten only when you save.
- A file in a version newer than your kasasagi supports causes an error and isn't opened, so that its contents aren't damaged.
