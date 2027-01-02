# BigQuery

**English** | [日本語](../../databases/bigquery.md)

Support for BigQuery is **experimental**. It follows the syntax and rules in the official documentation, but it hasn't been tested with the real BigQuery service. For details, see [What has been tested](#what-has-been-tested).

You can design a dataset, generate DDL, and import definitions written by the `bq` command. kasasagi never connects to BigQuery and doesn't use your Google Cloud credentials.

## Primary keys and foreign keys aren't enforced

In BigQuery, primary keys and foreign keys are information that describes the design (`NOT ENFORCED`). Duplicate values and values with no matching parent can still be inserted.

BigQuery assumes that the keys are correct and uses them to make queries faster. **If the actual data doesn't match, query results can be wrong.** Make sure the data is correct in whatever loads it.

## Importing definitions

Use the `bq` command to write the definitions of tables as JSON. The data isn't read.

```sh
bq show --format=prettyjson DATASET.TABLE > table.json
```

To put a whole dataset in one file, do this:

```sh
for t in $(bq ls --max_results=10000 --format=csv DATASET | sed 1d | cut -d, -f1); do
  bq show --format=prettyjson "DATASET.$t"
done > tables.json
```

Click “Import from DB” and choose the files. You can choose several at once.

The following aren't imported, but are listed:

- External tables and snapshots
- The SELECT statements of views written in legacy SQL. Only their columns are imported
- Labels, expiration times, collations, encryption keys, and access restrictions
- Descriptions and default values of nested columns
- Foreign keys to tables in another dataset

### What the import doesn't tell you

The following are neither imported nor listed, and aren't kept in the record. There may be others. If you need them, check the exported files.

- **The precision of times such as `TIMESTAMP`, and types defined for external systems.** If you create the tables again from the DDL, the values they store may change
- BigLake storage locations, tags, and the `max_staleness` of tables
- Whether a table is a clone or a replica

## Rules for DDL and models

- The **dataset** isn't created by the DDL. Decide on its location (region) and create it first. If you leave out the dataset in “Model settings”, tables are created in the default dataset at the time you run the DDL.
- Write **nested and repeated** data as the type of a column, such as `ARRAY<STRUCT<name STRING, value INT64>>`. It takes up one row in the diagram.
- Set **partitioning and clustering** in the table editor.

  | Partition by | Example expression |
  |---|---|
  | A `DATE` column | `day`, `DATE_TRUNC(day, MONTH)` |
  | A `TIMESTAMP` or `DATETIME` column | `DATE(created_at)`, `TIMESTAMP_TRUNC(created_at, HOUR)` |
  | An `INT64` column | `RANGE_BUCKET(id, GENERATE_ARRAY(0, 1000, 10))` |
  | Ingestion time | `_PARTITIONDATE` |

- The **logical name and comment** become the `description`. The first line is the logical name.
- **Unique constraints and regular indexes** don't exist in BigQuery, so they aren't included in the DDL.
- A primary key can have up to 16 columns and can't be named. A foreign key can't reference its own table.

## Views

- Write SELECT statements in GoogleSQL.
- In a SELECT statement, qualify table names with the dataset, as in `DATASET.TABLE`. Otherwise, BigQuery can't create the view.
- For regular views, logical names and comments become the `description`. Columns of materialized views can't have a description, so theirs are written as SQL comments in the DDL.

### Materialized views

On the “Refresh” tab, you can set whether the view is refreshed automatically, the refresh interval, and the maximum staleness (`max_staleness`). If you leave these out, BigQuery's defaults apply.

- Column names are determined by `AS` in the SELECT statement. The DDL can't contain a list of columns.
- kasasagi checks for syntax that the official documentation clearly says isn't supported, such as reading another materialized view, `HAVING`, window functions, and `CURRENT_DATE()`.
- Selecting “Allow SELECT statements that can't be refreshed incrementally” lets you use more syntax. It also requires “Maximum staleness”.

## What has been tested

| What | How it's tested |
|---|---|
| The syntax of the DDL, and the design checks | Automated tests confirm on every change that they match the examples and rules in the official documentation |
| Importing definitions | Tested with JSON in the form shown in the official documentation |
| Running the DDL in the real BigQuery service, and importing files written by `bq` | **Not tested** |

### Testing it with the real service

If you can use BigQuery, you can test it with the following steps. Only creating tables doesn't incur query charges. Pricing can change, so check the [official pricing](https://cloud.google.com/bigquery/pricing) too.

1. Create an empty dataset for the test.
2. Run the DDL that kasasagi generated: `bq query --use_legacy_sql=false --default_dataset=DATASET < model.sql`
3. Export the definitions as described above, and import them into a new model.
4. Compare it with the original model, and delete the dataset when you're done.

Tell us the result in an [environment report](https://github.com/yhsgw/kasasagi/issues/new/choose).
