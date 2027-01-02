# MariaDB

**English** | [日本語](../../databases/mariadb.md)

You can design for MariaDB, generate DDL, and import from a database.

| Item | Details |
|---|---|
| Tested versions | 12.3 LTS, 11.8 LTS, 11.4 LTS |
| Amazon RDS for MariaDB | **Experimental.** See [What has been tested](#what-has-been-tested) |

- Versions older than 10.11 aren't supported. The import checks the version and then stops.
- With 10.11, and with newer versions other than the three above, the import continues and tells you that the version hasn't been tested.
- MariaDB is treated as a different kind of database from MySQL. If you connect to MariaDB from a MySQL model, or the other way around, the import stops and tells you which kind to choose. To turn a MySQL model into one for MariaDB, use a [draft for another database](../usage.md#drafts-for-another-database).

## Importing over a connection

Click “Import from DB”, choose “Connect to the database”, and enter the connection details. Only the definitions in `information_schema` are read, in read-only mode.

The only privilege you need is `REFERENCES` on the database you want to import. It lets the user see the definitions but not read the data in the tables.

```sql
CREATE USER 'kasasagi'@'%' IDENTIFIED BY 'PASSWORD';
GRANT REFERENCES ON DATABASE.* TO 'kasasagi'@'%';
```

- You can also import with only the `SELECT` privilege, but then the `ON DELETE` and `ON UPDATE` actions of foreign keys can't be read. Foreign keys that couldn't be fully read are listed.
- Triggers, functions, and events can't be seen without their own privileges. If you don't have them, these are [listed as “Not checked”](../usage.md#when-you-dont-have-enough-privileges). If the user has privileges only through roles, they aren't listed, and you are told only that some things may not be visible.
- With only the `SELECT` privilege, primary keys and unique constraints with `WITHOUT OVERLAPS` are imported as ordinary keys. **If you create the tables again from the DDL, overlapping periods are no longer prevented.** If a table has an application-time period (`PERIOD`), this is listed as “Not checked”.

With `REFERENCES` alone, only the columns of views can be read, and the views are listed as “View with an unreadable definition”. To import the SELECT statements too, add these privileges for each view:

```sql
GRANT SELECT, SHOW VIEW ON DATABASE.VIEW TO 'kasasagi'@'%';
```

With `SELECT` on a view, the user can read data through that view. kasasagi doesn't read the data, but handle the user's password with care.

Blank fields use the values of the environment variables from when kasasagi was started. `~/.my.cnf` isn't read.

| Environment variable | Contents |
|---|---|
| `MYSQL_HOST`, `MYSQL_TCP_PORT`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PWD` | Connection details, user, and password |
| `MYSQL_SSL_CA` | The certificate authority used to verify the server certificate: the CA certificate file for a private authority, or `system` for a public one |

### Authentication methods

You can connect as a user that uses `mysql_native_password`. `ed25519`, `parsec`, and `unix_socket` aren't supported.

### Encryption

By default, the connection is encrypted, but there is no check that the server is the one you mean to connect to. For a database over a network, choose “Encrypt and verify the server certificate”. If the database uses a certificate from a private certificate authority, specify the CA certificate (in PEM format) when you start kasasagi.

```sh
MYSQL_SSL_CA=~/certs/ca.pem kasasagi ~/myapp.kasasagi.json
```

If the database uses a certificate from a public certificate authority, you don't need `MYSQL_SSL_CA` on the screen. When it isn't set, or is set to `system`, the certificate is checked against the authorities that Node.js trusts, which is normally the list that comes with Node.js. Authorities you've added to your operating system aren't used.

- MariaDB 11.4 and later encrypt connections with an automatically generated certificate even if you haven't set one up. That certificate can't be verified, so you can't connect if you choose to verify the server certificate.
- 10.11 doesn't support encryption unless a certificate is set up. If you trust the network, you can connect by choosing “Don't encrypt”.

**The screen and the commands decide whether to verify the certificate in different ways.**

- On the screen, it's verified only if you choose “Encrypt and verify the server certificate”. With any other choice, it isn't verified even if `MYSQL_SSL_CA` is set.
- With [`compare --db`](../commands.md#comparing-with-a-database), it's verified only if `MYSQL_SSL_CA` is set. **If it isn't, kasasagi connects without verifying the certificate.** For a database that uses a public certificate authority, set it to `system`.

## Importing from a file

If kasasagi can't connect to the database directly, you can write the definitions to a file and read that.

1. Click “Import from DB”, choose “Read from a file”, click “Copy SQL”, and save the SQL as `query.sql`.
2. Run it somewhere that can connect to the database, and save the result to a file.

   ```sh
   mariadb --default-character-set=utf8mb4 --batch --raw --skip-column-names \
     -h HOST -u USER -p DATABASE < query.sql > schema.json
   ```

3. Choose `schema.json` on the screen.

The output of `mariadb-dump`, and results saved in other formats, can't be read. Files exported with the SQL from an earlier version of kasasagi can be read, but collations and privileges are listed as “Not checked”.

## Amazon RDS for MariaDB

1. Download the AWS CA certificate, [global-bundle.pem](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) ([AWS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html)).
2. Specify it in `MYSQL_SSL_CA` and start kasasagi.
3. On the import screen, choose “Encrypt and verify the server certificate”. For the host, enter the endpoint of the DB instance.

To use [IAM authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html), paste a token created with `aws rds generate-db-auth-token` into the password field. The token expires after 15 minutes. The token is sent only if the setting verifies the server certificate.

## Rules for DDL and models

- The **database name** is optional. Without it, the DDL creates the tables in the database you're connected to. If you specify it in “Model settings”, the DDL contains `CREATE DATABASE IF NOT EXISTS` and names in the form `DATABASE.TABLE`.
- **Identity** becomes `AUTO_INCREMENT`. Each table can have only one, and it must be the first column of the primary key or an index.
- **Default** expressions are written with the parentheses they need. You can also specify the value for updates, as in `CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`.
- The **logical name and comment** become the `COMMENT` of the table or column.
- In MariaDB, **`json`** is an alias for `longtext`, and a CHECK constraint that validates the contents is added automatically. The import turns it back into `json` and doesn't list this constraint.
- You can also use **`uuid`, `inet4`, and `inet6`**. `vector` isn't available in 11.4, and `xmltype` isn't available in 11.8 or 11.4, so there is a warning for these.
- If you don't specify the **referential actions**, MariaDB records them as `RESTRICT`. The two can't be told apart, so the import treats both as not specified. They work in the same way. `SET DEFAULT` is ignored even if you write it, so you can't choose it.
- Before version 12.1, **foreign key names** must be unique within a database. If a name is also used on another table, there is a warning.
- **Unique constraints on long columns**, such as `text`, are possible. But such columns can't be used in a primary key or referenced by a foreign key.
- MariaDB makes **indexes on long columns** cover only a prefix. The design check gives a warning, and the import lists them.
- A **unique index** is imported as a unique constraint unless it contains a descending column, because the two are the same thing in MariaDB.
- MariaDB automatically creates **indexes on foreign key columns**. The import assumes that an index with the same name and columns as a foreign key was created automatically, and leaves it out.
- A foreign key that references several columns can't always be created if the referenced columns are in a different order from the key, so this is an error. If an index starts with the same order, the foreign key can be created, so it isn't an error. If you delete the relationship and create it again on the screen, its columns get the same order as the key.
- In MariaDB, the name of a primary key is always `PRIMARY`, so a name in the model isn't used.
- The checks on text length assume that the character set is `utf8mb4`.
- **Views** are created with `CREATE VIEW`. Views can't have comments in MariaDB, so logical names and comments are written as SQL comments in the DDL.
- If the DDL fails partway through, the tables created before the failure remain. Try it on an empty database before you use it.

The following aren't supported. The import lists them.

- Sequences, and defaults that use a sequence
- System versioning (`WITH SYSTEM VERSIONING`), application-time periods (`PERIOD`), and `WITHOUT OVERLAPS`. In 10.11, periods can't be read, and a `WITHOUT OVERLAPS` constraint becomes an ordinary unique constraint
- Collations, storage engines, and compression and encryption settings
- `FULLTEXT`, `SPATIAL`, and `VECTOR` indexes, and indexes that cover only a prefix of a column
- In 11.4 and earlier, byte-string defaults that can't be read as text (`varbinary` and similar)

## Importing views

- MariaDB rewrites SELECT statements when it stores them, so the original line breaks and comments are gone. The statement becomes one long line.
- The name of the imported database is removed from the SELECT statements, so that you can also create the views in a database with a different name. If a view has an alias with the same name as the database, the two can't be told apart, so the name isn't removed and the view is listed.
- The definer (`DEFINER`) isn't imported, but is listed. Whoever runs the DDL becomes the definer, so for views that read with the definer's privileges, what can be read may change.
- Broken views, for example because a source table no longer exists, are listed.

## What the import doesn't tell you

Of the [definitions that can't be imported](../usage.md#what-isnt-imported), the following are neither listed nor kept in the record. There may be others, so before you use the DDL in production, we recommend comparing it with the output of `mariadb-dump --no-data`.

- The starting value of `AUTO_INCREMENT`. It goes up as rows are added, so there is no way to tell whether the value was set on purpose
- Privileges on the whole database, and on functions and procedures. Only privileges granted directly on tables, views, and columns are counted
- Options that affect only speed, size, or display, such as `ROW_FORMAT`, `KEY_BLOCK_SIZE`, statistics settings, and `ZEROFILL`

## What has been tested

| What | How it's tested |
|---|---|
| Running the DDL, and both ways of importing | Automated tests on every change with MariaDB 12.3, 11.8, and 11.4 |
| Connecting with a certificate from a private certificate authority | Tested with a test certificate authority and MariaDB 11.4 |
| Importing from 10.11 | Tested once with 10.11.20. There is no automated test |
| Connecting to RDS for MariaDB, and IAM authentication | **Not tested.** The steps above are based on the official AWS documentation |

If you try it with RDS for MariaDB, tell us in an [environment report](https://github.com/yhsgw/kasasagi/issues/new/choose) whether it worked.
