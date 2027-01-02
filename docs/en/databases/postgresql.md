# PostgreSQL

**English** | [日本語](../../databases/postgresql.md)

You can design for PostgreSQL, generate DDL, and import from a database.

| Item | Details |
|---|---|
| Tested versions | 19, 18, 15 |
| Cloud SQL for PostgreSQL, Aurora PostgreSQL | **Experimental.** See [What has been tested](#what-has-been-tested) |

For how to import, see the [usage guide](../usage.md#importing-from-a-database). This page explains how to connect.

## Environment variables

Fields you leave blank on the import screen use the values of the environment variables from when kasasagi was started.

| Environment variable | Contents |
|---|---|
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | Connection details, user, and password |
| `PGPASSFILE` | A file that contains the password. Without it, `~/.pgpass` is used |
| `PGSSLMODE` | [Encryption of the connection](#setting-encryption-with-environment-variables). On the screen, it's used if you choose “Use environment variables (no encryption if unset)” |
| `PGSSLROOTCERT` | The certificate authority used to verify the server certificate: the CA certificate file for a private authority, or `system` for a public one |

## Verifying the server certificate

For a database over a network, choose “Encrypt and verify the server certificate” when you connect. This checks that the server is the one you mean to connect to.

Databases in the cloud or inside a company may use a certificate from a private certificate authority. In that case, specify the CA certificate of that authority (in PEM format) in an environment variable when you start kasasagi. Unless `PGSSLMODE` is set, the certificate is then verified even if you leave the setting at “Use environment variables (no encryption if unset)”.

```sh
PGSSLROOTCERT=~/certs/ca.pem kasasagi ~/myapp.kasasagi.json
```

If the database uses a certificate from a public certificate authority, you don't need `PGSSLROOTCERT` when you choose “Encrypt and verify the server certificate”. When it isn't set, or is set to `system`, the certificate is checked against the authorities that Node.js trusts, which is normally the list that comes with Node.js. Authorities you've added to your operating system aren't used. That means `system` doesn't work for something like a company-internal authority, so specify the CA certificate file instead.

### Setting encryption with environment variables

`PGSSLMODE` applies when you choose “Use environment variables (no encryption if unset)” on the screen, and when you use [`compare --db`](../commands.md#comparing-with-a-database) or [`alter --db`](../commands.md#generating-sql-that-changes-a-database).

| `PGSSLMODE` | What happens |
|---|---|
| `verify-full`, `verify-ca`, `require`, `prefer` | The connection is encrypted, and the certificate and host name are verified. All four work the same way |
| `no-verify` | The connection is encrypted, but the certificate isn't verified |
| `disable`, `allow` | The connection isn't encrypted |
| Not set | The same as `verify-full` if `PGSSLROOTCERT` is set to a CA certificate file or `system`. Otherwise, the connection isn't encrypted |

- When the certificate and host name are verified, kasasagi doesn't connect to a server that can't be verified or that doesn't support encryption.
- If you keep `PGSSLROOTCERT` set and want to connect without encryption, for example to a database on the same computer or through the Cloud SQL Auth Proxy, set `PGSSLMODE=disable` as well. On the screen, you can also choose “Don't encrypt”.
- For a database on a Unix socket (a host that starts with `/`), the connection isn't encrypted unless you set `PGSSLMODE`, even if `PGSSLROOTCERT` is set.
- With any other value, kasasagi stops without connecting. Values are case-sensitive.

## Aurora PostgreSQL

1. Download the AWS CA certificate, [global-bundle.pem](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) ([AWS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/UsingWithRDS.SSL.html)).
2. Specify it in `PGSSLROOTCERT` and start kasasagi.
3. On the import screen, choose “Encrypt and verify the server certificate”. For the host, enter the endpoint of the cluster.

To use IAM authentication, paste a token created with `aws rds generate-db-auth-token` into the password field. The token expires after 15 minutes.

## Cloud SQL for PostgreSQL

We recommend using the [Cloud SQL Auth Proxy](https://docs.cloud.google.com/sql/docs/postgres/sql-proxy). It takes care of encryption and of authorizing the connection, so you don't need to specify a CA certificate.

1. Start the Auth Proxy on the same computer as kasasagi.

   ```sh
   ./cloud-sql-proxy --port 5432 PROJECT:REGION:INSTANCE
   ```

2. Connect in the same way as to a [database on localhost](../usage.md#databases-on-localhost).

To use IAM database authentication, add `--auto-iam-authn` to the Auth Proxy.

To connect without the Auth Proxy, specify the CA certificate of the instance in `PGSSLROOTCERT`. If the name on an instance's certificate doesn't match the host name you connect to, you can't connect with a setting that verifies the certificate. That includes setting only `PGSSLROOTCERT`.

## Views

- Logical names and comments become `COMMENT ON VIEW` and `COMMENT ON COLUMN`.
- If you choose “Read as the user running the query”, `security_invoker` is added. It isn't available in versions older than PostgreSQL 15.
- Importing doesn't need any special privileges. Even a user who can't read the data in a view or table can read its definition.
- PostgreSQL rewrites SELECT statements when it stores them, so the original line breaks and comments are gone after an import.
- `security_barrier`, default values of view columns, rules, and triggers aren't supported. The import lists them.

### Materialized views

**The data isn't refreshed automatically.** kasasagi only writes the statement that creates the view. To refresh it, run `REFRESH MATERIALIZED VIEW` yourself, or set it up to run regularly.

- `REFRESH MATERIALIZED VIEW CONCURRENTLY`, which refreshes the view without blocking reads, needs a unique index. You can create one on the “Indexes” tab of the editor.
- If you choose “Create without data (WITH NO DATA)”, `WITH NO DATA` is added. Reading the view fails until it has been refreshed once.
- You can't set the security or the check option, because PostgreSQL doesn't have them for materialized views.
- Expression indexes, storage parameters such as `fillfactor`, and other tablespaces aren't supported. The import lists them.

## What the import doesn't tell you

Of the [definitions that can't be imported](../usage.md#what-isnt-imported), the following are neither listed nor kept in the record. There may be others, so before you use the DDL in production, we recommend comparing it with the output of `pg_dump --schema-only`.

- Owners, and privileges on schemas, types, and databases
- Subscriptions, foreign servers, and user mappings. They aren't read, because they can contain connection details and passwords
- A `DOMAIN` that no column uses, the link to the type used in `CREATE TABLE … OF`, and comments on schemas
- Options that affect only speed or size, such as `STORAGE`, the compression method, statistics targets, the `fillfactor` of primary keys, and `CLUSTER`

For publications, event triggers, casts, operators, collations, text search objects, and extensions, only the name is listed. You won't notice if their contents change. Extensions and event triggers belong to the database, not to a schema, so they are listed whichever schema you import.

All extensions are listed except `plpgsql`, which is there from the start. kasasagi doesn't check whether the schema you import uses them, so some of them may not be needed. **If the DDL uses types or functions from an extension, it fails unless you run `CREATE EXTENSION` first.** Versions aren't listed. If you need the same versions, check them with `\dx` in `psql` on the original database.

## What has been tested

| What | How it's tested |
|---|---|
| Running the DDL and importing | Automated tests on every change with PostgreSQL 19, 18, and 15 |
| Connecting with a certificate from a private certificate authority | Tested with a test certificate authority and PostgreSQL 18 |
| Connecting to Cloud SQL and Aurora, the Auth Proxy, and IAM authentication | **Not tested.** The steps above are based on the official documentation of each service |

If you try it with Cloud SQL or Aurora, tell us in an [environment report](https://github.com/yhsgw/kasasagi/issues/new/choose) whether it worked.
