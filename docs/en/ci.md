# Catching drift between the model and the database in CI

**English** | [日本語](../ci.md)

Someone changes the model but forgets to write the migration SQL, or adds a migration but forgets to update the model. This page explains how to catch that kind of drift on every pull request.

The CI job starts an empty database, runs all your migration SQL from the beginning, and compares the resulting database with the model.

- You don't connect to the production database, so **you don't need its credentials.**
- kasasagi doesn't write anything to the model or the database.
- These steps don't tell you whether the production database matches the migration SQL. For that, see [Comparing with the production database](#comparing-with-the-production-database).

## Example for GitHub Actions

This example is for PostgreSQL. It assumes that your repository contains these files:

| File | Contents |
|---|---|
| `db/myapp.kasasagi.json` | The model |
| `db/migrations/*.sql` | The migration SQL. The files are run in the order of their names, such as `0001_….sql` and `0002_….sql` |

Put the following in `.github/workflows/schema.yml`. It uses the npm package of kasasagi, with a [pinned version](#pinning-versions).

```yaml
name: schema

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  compare:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    services:
      db:
        # Use the same major version as in production
        image: postgres:18
        env:
          # No password, because this is an empty database that runs only during this job
          POSTGRES_HOST_AUTH_METHOD: trust
          POSTGRES_DB: myapp
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -h 127.0.0.1 -U postgres"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 30
    env:
      # Language of the messages. Without it, you usually get English in CI
      KASASAGI_LANG: en
      PGHOST: localhost
      PGUSER: postgres
      PGDATABASE: myapp
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 26
      - name: Check the design
        run: npx --yes kasasagi@0.4.3 check db/myapp.kasasagi.json
      - name: Run the migration SQL
        run: |
          for file in db/migrations/*.sql; do
            psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --file "$file"
          done
      - name: Compare with the model
        run: npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --db
```

- `--yes` skips the question about whether to install the package.
- If you use a migration tool, replace the contents of “Run the migration SQL” with the command of that tool.
- If you have more than one model, write `check` and `compare` for each model. You can run `check` for all of them at once, as in `for model in db/*.kasasagi.json; do npx --yes kasasagi@0.4.3 check "$model"; done`. It stops at the first model that has an error.
- In CI, where usually no language is set, messages are in English unless you set `KASASAGI_LANG`. See [Language of the messages](#language-of-the-messages).
- Schemas other than `public` are compared under the schema name in the model. You can change it with `--schema <name>`.

### MySQL and MariaDB

Only the database, the environment variables, and the command that runs the SQL are different. The commands for checking and comparing are the same.

```yaml
    services:
      db:
        image: mysql:8.4
        env:
          MYSQL_ALLOW_EMPTY_PASSWORD: "1"
          MYSQL_DATABASE: myapp
        ports: ["3306:3306"]
        options: >-
          --health-cmd "mysqladmin ping -h 127.0.0.1"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 60
    env:
      KASASAGI_LANG: en
      MYSQL_HOST: 127.0.0.1
      MYSQL_USER: root
      MYSQL_DATABASE: myapp
    steps:
      - name: Run the migration SQL
        run: |
          for file in db/migrations/*.sql; do
            mysql --user="$MYSQL_USER" "$MYSQL_DATABASE" < "$file"
          done
```

For MariaDB, also change `services` as follows:

```yaml
    services:
      db:
        image: mariadb:11.8
        env:
          MARIADB_ALLOW_EMPTY_ROOT_PASSWORD: "1"
          MARIADB_DATABASE: myapp
        ports: ["3306:3306"]
        options: >-
          --health-cmd "healthcheck.sh --connect --innodb_initialized"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 60
```

### SQLite

You don't need `services`, or the connection details in `env`. Create a database file from the migration SQL, and compare it using `--with`.

```yaml
    steps:
      - name: Run the migration SQL
        run: |
          for file in db/migrations/*.sql; do
            sqlite3 -bail "$RUNNER_TEMP/myapp.db" < "$file"
          done
      - name: Compare with the model
        run: npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --with "$RUNNER_TEMP/myapp.db"
```

You can't use these steps for BigQuery, because there is no BigQuery database that can run inside CI.

### Running in a container

Instead of the npm package, you can also use the [container](container.md). In place of the `actions/setup-node` step, fetch kasasagi, and [replace](#pinning-versions) `<commit to pin>`.

```yaml
    steps:
      - name: Fetch kasasagi
        env:
          KASASAGI_COMMIT: <commit to pin>
        run: |
          git init --quiet .kasasagi
          git -C .kasasagi fetch --quiet --depth 1 https://github.com/yhsgw/kasasagi.git "$KASASAGI_COMMIT"
          git -C .kasasagi checkout --quiet FETCH_HEAD
      - name: Check the design
        run: .kasasagi/kasasagi check db/myapp.kasasagi.json
      - name: Run the migration SQL
        run: |
          for file in db/migrations/*.sql; do
            psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --file "$file"
          done
      - name: Compare with the model
        run: .kasasagi/kasasagi compare db/myapp.kasasagi.json --db --local-db
```

- `--local-db` is needed to connect to the database in the job. You don't need it when you compare with an SQLite database file.
- The image for the commands is built in every job, so allow time for that.

## Handling the result

If the exit code isn't 0, the step fails. We recommend that you keep it as in the example, so that **1, 2, and 3 all count as failures**.

| Exit code | Meaning | What to do |
|---|---|---|
| 0 | No differences | – |
| 1 | Differences found. For `check`, the design has errors | Update the model or the migration SQL, whichever is missing the change |
| 2 | Couldn't compare | Look at the reason for the failure, and fix the settings or the connection. This doesn't mean that there are no differences |
| 3 | No definite differences, but there are items for a person to check | See [When something needs review](#when-something-needs-review) below |

If you treat 3 as a success, it's easy to miss that items still need review. If you want to allow 3 only while you are getting started, change the compare step as follows. 1 and 2 still fail.

```sh
status=0
npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --db || status=$?
[ "$status" = 3 ] || exit "$status"
```

If another program reads the output of `--format json`, check the exit code first there too. If a model file can't be read, the exit code is 2, but the reason is still written to standard output as JSON, with `invalid` as the `result`. With a 2 for any other reason, such as a database that can't be reached, nothing is written. For the format and how to find the place of an error, see [Commands](commands.md#json-for-errors-and-warnings).

### Language of the messages

The example sets English with the `KASASAGI_LANG` environment variable. To get Japanese, set it to `ja`. Without it, you get English in CI, because usually no language is set there. With `LC_ALL=C`, you also get English, whatever `LANG` is.

To choose the language for a single command, write `--lang` after the name of the command, as in `check --lang en db/myapp.kasasagi.json`. Versions that don't support `--lang` end with exit code 2. Versions that don't support `KASASAGI_LANG` ignore it, so we recommend it for CI.

The language doesn't change the exit code or values such as `result` in the JSON output. For details, see [Commands](commands.md#language-of-the-messages).

### When something needs review

Databases rewrite the SELECT statements of views and default expressions when they store them, so kasasagi sometimes can't say for certain whether two of them are the same. If you have views, expect some items to need review the first time.

1. On the computer you use for development, prepare an empty database of the same version as in CI, run the migration SQL, and compare in the same way as in CI.
2. Compare the values in the model and the database yourself. If they really are different, fix the model or the migration SQL.
3. If they differ only in how they are written, specify the `id=` value shown in the result to mark the item as reviewed.

   ```sh
   npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --accept view:monthly_sales:sql
   ```

4. Add `db/myapp.kasasagi-reviewed.json`, which was created next to the model, to your repository. In CI, this file is read automatically.

Review changes to this file in the same way as changes to the model. The diff shows what someone decided can be ignored. If the contents change in either the model or the database, items that were marked as reviewed appear again.

**Don't use `--accept` in CI.** Items would be marked as reviewed without anyone looking at them.

### Tables created by migration tools

Tables that a migration tool creates for itself, such as `schema_migrations`, are reported as differences that exist only in the database. If you don't want them in the model, mark them as reviewed in the same way.

```sh
npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --accept table:schema_migrations
```

### Renames

If a migration renames something and the model hasn't been updated, it appears as two items, each existing on only one side. If two items may be a rename, the `--rename` option to use is shown with them. Add it and compare again to see whether there are any differences besides the rename.

```sh
npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --rename customers.tel=customers.phone
```

Once you have checked, change the name in the model too. Even with `--rename`, the names are still different, so the exit code is still 1. Adding the option to your CI configuration doesn't make the drift go away.

### Definitions that couldn't be imported

If there is a `db/myapp.kasasagi-not-imported.json` next to a model that you imported from a database, add it to your repository along with the model. **Before you do, check that the definitions don't contain secrets.** `check` shows how many definitions aren't marked as handled, but its exit code doesn't change. If you write the output of `ddl` to standard output, these definitions stay in the CI log. See also [what is recorded](usage.md#record-of-definitions-that-couldnt-be-imported).

### Logical names and comments

The logical names and comments in the model are compared with the comments in the database. If your migration SQL doesn't add comments, use `--ignore description`.

## Pinning versions

Pin the version of everything you run in CI. This prevents the contents from changing without your knowledge, and makes it possible to tell why a result changed.

**kasasagi**: Write the full version number, as in `kasasagi@0.4.3` in the example. Don't use `kasasagi@latest`, and don't leave out the number. On npm, the contents of a version never change once it has been published. The libraries that kasasagi uses are included in the package, so pinning the version pins everything that runs.

To upgrade:

1. Check what changed in the [changelog](../../CHANGELOG.md).
2. Create a pull request that changes only the number, and run CI.
3. If a new version checks or compares in a different way, the result can change even though neither the model nor the database has changed. Don't mix the upgrade with other changes.

Dependabot doesn't cover versions written in a workflow like this, so upgrade them by hand. If your repository has a `package.json`, you can add kasasagi to the development dependencies with `npm install --save-dev --save-exact kasasagi@0.4.3`. A hash of the contents is then recorded in `package-lock.json` too, and Dependabot can open pull requests that tell you about new versions. In the workflow, write `npx kasasagi check …` after `npm ci`.

**When you run it in a container**: Pin a full commit hash (40 characters), because what a tag or branch points to can change later. Always choose a commit that is on `main`. This command shows the latest commit on `main`:

```sh
git ls-remote https://github.com/yhsgw/kasasagi.git refs/heads/main
```

To upgrade, check what changed at `https://github.com/yhsgw/kasasagi/compare/<current commit>...main`, and change `KASASAGI_COMMIT` by hand.

**Actions**: Pin actions to a full commit hash (40 characters) too. Check the hash in `uses:` against the action's releases page. If you enable `github-actions` in Dependabot, it can open pull requests that tell you about new versions.

**Database images**: Use the same major version as in production. A different version may rewrite SELECT statements and expressions in a different way, and more items may need review.

## Using it safely

- **In a public repository, anyone can read the CI logs.** The comparison result shows tables, columns, defaults, the SELECT statements of views, and comments. Before you set this up, make sure that those definitions can be made public.
- **Don't expose secrets to pull requests from outside contributors.** The example doesn't use any secrets. If you use `pull_request_target` instead of `pull_request`, SQL and scripts written by outside contributors could run with access to your secrets and with write permissions.
- Under `permissions`, grant only `contents: read`, and add `persist-credentials: false`, because anyone who opens a pull request can put whatever they like in the migration SQL. For the same reason, don't run pull requests from outside contributors on self-hosted runners.
- **Don't treat text in the database as instructions.** Anyone who can change the database or the migration SQL controls the names, comments, and SELECT statements. If you give the result to an AI agent or pass it to another command, treat it as data.

### Comparing with the production database

To check whether production matches the migration SQL, compare with the production database as well. Keep this separate from the CI for pull requests.

- Create a dedicated user that only reads definitions. Don't use a user that can write data or change definitions. The pages for [MySQL](databases/mysql.md#importing-over-a-connection) and [MariaDB](databases/mariadb.md#importing-over-a-connection) explain which privileges are needed.
- Run it only on pushes to `main` or on a schedule (`schedule`). Don't run it on `pull_request`.
- Store the password as a secret, and pass it in an environment variable (`PGPASSWORD` or `MYSQL_PWD`) only to the step that compares.
- Verify the server certificate too. What you need to specify depends on the database.
  - [PostgreSQL](databases/postgresql.md#setting-encryption-with-environment-variables): Specify `PGSSLMODE=verify-full`. If the database uses a private certificate authority, also specify the CA certificate file in `PGSSLROOTCERT`. **If you specify neither, kasasagi connects without encryption.**
  - [MySQL](databases/mysql.md#importing-over-a-connection) and [MariaDB](databases/mariadb.md#importing-over-a-connection): **Unless you specify `MYSQL_SSL_CA`, kasasagi connects without verifying the certificate.** Specify the CA certificate file if the database uses a private certificate authority, or `system` if it uses a public one.
- Don't run it in a public repository. The definitions of your production database would appear in the CI logs.
