# kasasagi

**English** | [日本語](README.ja.md)

A local app, used in your browser, for designing PostgreSQL, MySQL, MariaDB, SQLite, and BigQuery tables and views by drawing ER diagrams.

- **Generate DDL from an ER diagram.** The output covers primary keys, foreign keys, indexes, comments, and views, and you're warned beforehand about designs that would fail when run.
- **Turn an existing database into an ER diagram.** kasasagi reads the table and view definitions in read-only mode and lays them out as a diagram.
- **Track design changes in git.** Models are saved as JSON with one column per line, so the diffs can be reviewed as they are.
- **Everything runs on your computer.** Your designs aren't sent anywhere, and database connection details aren't saved.

![The library example open in kasasagi. Tables and views are listed on the left. On the right, tables such as Books, Copies, Loans, and Members are connected by lines to views such as Copies on loan and Overdue loans](docs/en/images/diagram.png)

## Features

| Feature | What it does |
|---|---|
| Editing diagrams | Place tables by hand or arrange them automatically, create relationships, undo and redo |
| Reading diagrams | Search by name, highlight what the selected table is related to, switch between logical and physical names, show keys only or names only |
| Designing tables | Columns, primary keys, unique constraints, indexes, identity columns, defaults, and comments. You can enter one column after another without leaving the keyboard |
| Relationships | Composite keys, self-references, cardinality, `ON DELETE` / `ON UPDATE` |
| Views | Edit the `SELECT` statement and columns, see lines from the source tables, and check which views a change affects. Materialized views are supported for PostgreSQL and BigQuery |
| Domains | Give a type a name and reuse it, such as “Amount = `numeric(12,0)`” |
| Generating DDL | `CREATE TABLE`, constraints, indexes, comments, and `CREATE VIEW`. Copy it or save it to a file |
| Exporting diagrams | SVG and PNG, for the whole diagram or only the selected tables |
| Importing from a database | Definitions that the diagram can't show are listed for you to check |
| Comparing | See the [differences](docs/en/usage.md#comparing) from a database, another file, or the model as you opened or last saved it, both in a list and in the diagram |
| Applying differences | [Apply only the differences you choose](docs/en/usage.md#applying-selected-differences) from a database or another file to the model. The layout and logical names are kept |
| SQL that changes a database | For PostgreSQL, [generate SQL](docs/en/commands.md#generating-sql-that-changes-a-database) that changes the database to match the model. Only safe changes are included unless you ask for more, and kasasagi never runs the SQL |
| Commands | Check a design, output DDL, and compare with a database or another file from the [command line](docs/en/commands.md) or a script, without opening the screen. In [CI](docs/en/ci.md), this catches a model and a database that have drifted apart |
| AI agents | Let an agent edit the model file directly, and check what changed in the diagram. `kasasagi guide` outputs a [guide for agents](docs/en/agents.md) |
| Drafts for another database | For example, create a draft MySQL model from a PostgreSQL model. Everything that was changed is listed |

## Getting started

All you need is [Node.js](https://nodejs.org/en/download): version 24.15 or later in the 24 series, or version 26. Run `node --version` to check yours.

```sh
npx kasasagi ~/myapp.kasasagi.json
```

The first time, npx asks whether to install the package. Make sure the name is exactly `kasasagi`, then press `y`. Packages with similar names are not this tool.

When your browser opens, choose a database and start designing. The file is created the first time you save. If the browser doesn't open, go to the URL shown in the terminal (`http://127.0.0.1:5178/#token=…`). Press `Ctrl+C` in the terminal to stop.

To open the example in the picture above, download it and pass it to kasasagi:

```sh
curl -fsSLO https://github.com/yhsgw/kasasagi/raw/main/examples/en/library-views.kasasagi.json
npx kasasagi library-views.kasasagi.json
```

If you pass a folder, you can choose one of the models in it or create a new one. You can pass any number of folders and files.

```sh
npx kasasagi ~/proj-a/db ~/proj-b/db
```

If you use kasasagi often, install the package so that you can run `kasasagi` from any folder. The [usage guide](docs/en/usage.md#installing-updating-and-uninstalling) explains how to update and uninstall it.

```sh
npm install -g kasasagi
kasasagi ~/myapp.kasasagi.json
```

### Language

The screen and the commands are available in English and Japanese.

- **The screen** follows your browser's language. You can change it with “Language / 言語” at the bottom left.
- **The commands, and the messages in the terminal at startup,** follow the terminal's language settings (`LC_ALL`, `LC_MESSAGES`, `LANG`). To choose a language, use `--lang` or the `KASASAGI_LANG` environment variable. Write `--lang` after the name of the command.

```sh
KASASAGI_LANG=en npx kasasagi ~/myapp.kasasagi.json
npx kasasagi check --lang en ~/myapp.kasasagi.json
```

You get English for any language other than Japanese, and when no language is set, as is common in CI. `LC_ALL=C` also gives you English.

### Running in a container

The npm package runs with your own permissions, so the program can read any file that you can. To isolate it so that it sees only the folders you pass, run it in a Docker container instead. You need git and Docker.

```sh
git clone https://github.com/yhsgw/kasasagi.git
cd kasasagi
./kasasagi ~/myapp.kasasagi.json
```

[Running in a container](docs/en/container.md) covers what works differently, such as connecting to a database on the same computer. [Design and security](docs/en/design.md#differences-between-npm-and-the-container) explains how the protection differs.

## Basic operations

| To do this | Do this |
|---|---|
| Create a table | Click “Add table” at the top left, or press `N` in the diagram |
| Create a view | Click “Add view” at the top left, or press `V` in the diagram, then write a `SELECT` statement |
| Edit a table or view | Click it in the diagram or the list, and edit it in the panel that opens at the bottom |
| Find a table or column | Press `Ctrl+K` (`Cmd+K` on macOS) and type a name |
| Create a relationship | Drag the circle at the top right of the parent table to the child table |
| Generate DDL | Click “Generate DDL” |
| Save the diagram as an image | Click “Export diagram” |
| Turn an existing database into a diagram | Click “Import from DB”, then enter the connection details or choose a file |
| See the differences from a database or an earlier state | Click “Compare” and choose what to compare with |
| Bring changes in a database into the model | Compare with the database, select changes in the list, and click “Apply N selected changes to model” |
| Open another model, or create one | Press `Ctrl+O` (`Cmd+O` on macOS), then choose a model or enter a name within the [folders you can open](docs/en/usage.md#folders-you-can-open). It opens in another tab |
| Save under another name | Click the file name at the top left and choose “Save as…” |
| Save | `Ctrl+S` (`Cmd+S` on macOS). There is no autosave |

Press `?` in the diagram to see all keyboard shortcuts. For details, see the [usage guide](docs/en/usage.md).

## Supported environments and limitations

| | Tested | Not tested |
|---|---|---|
| OS (npm package) | Linux (x86-64), macOS (Apple Silicon) | Linux (arm64), macOS (Intel), Windows |
| OS (container) | Linux (x86-64), macOS (Apple Silicon) | Linux (arm64), macOS (Intel) |
| Node.js (npm package) | 24.15 or later in the 24 series (Linux), 26 series (Linux, macOS) | 24 series (macOS) |
| Browser | Chromium, Chrome | Safari, Firefox |
| [PostgreSQL](docs/en/databases/postgresql.md) | 19, 18, 15 | Other versions, Cloud SQL, Aurora |
| [MySQL](docs/en/databases/mysql.md) | 9.7, 8.4 | Other newer versions, Cloud SQL, Aurora |
| [MariaDB](docs/en/databases/mariadb.md) | 12.3, 11.8, 11.4 | 10.11, other newer versions, Amazon RDS |
| [SQLite](docs/en/databases/sqlite.md) | 3.54, 3.51 (the versions included in Node.js) | Other versions, Cloudflare D1 |
| [BigQuery](docs/en/databases/bigquery.md) (experimental) | – | The real BigQuery service |

The automated tests run on Linux and macOS with Chromium. On macOS, only some of them run, using the npm package with the Node.js 26 series. They cover starting kasasagi, opening, creating, and saving models, showing changes made elsewhere, and the main keyboard shortcuts. On macOS, the following was also checked by hand in Chrome:

- **npm package** (Node.js 26 series): starting and stopping, editing diagrams, saving, saving under another name, recent files, importing SQLite files, and the `check` command
- **Container**: starting, editing diagrams, and saving

On macOS, the Node.js 24 series and connections to PostgreSQL, MySQL, and MariaDB haven't been tested yet. In a container on macOS, importing SQLite files hasn't been tested either.

On Windows, the npm package hasn't been tested, and the container startup script isn't supported. Whether it worked for you or not, reports are welcome as [issues](https://github.com/yhsgw/kasasagi/issues/new/choose).

**On macOS, don't keep models in a folder that other users can write to, such as a shared folder or `/tmp`.** Use a folder that only you can write to.

kasasagi doesn't support:

- Databases that aren't in the table above
- Generating `ALTER` statements, except in PostgreSQL (safe changes only, unless you ask for more)
- Running SQL or writing to a database in any other way
- CHECK constraints, triggers, functions, or partitioning (except in BigQuery)
- Checking whether a view's `SELECT` statement is correct, or refreshing the data in materialized views
- More than one schema or database in a single file
- Simultaneous editing by several people

The [usage guide](docs/en/usage.md#limitations-and-known-issues) lists the finer limitations.

## Documentation

Documents marked “(Japanese)” are available only in Japanese.

- [Usage guide](docs/en/usage.md): opening several models, creating models, saving under another name, editing, keyboard shortcuts, DDL, exporting diagrams, importing from a database, comparing, startup options, updating and uninstalling
- [Running in a container](docs/en/container.md): getting started with Docker isolation, and what works differently
- [Commands](docs/en/commands.md): checking a design, outputting DDL, comparing with a database or another file, and generating SQL that changes a database to match the model
- [Using kasasagi with AI agents](docs/en/agents.md): having an agent read the guide, and what to watch out for
- [Guide to editing models](docs/en/agent-guide.md): the guide for agents that `kasasagi guide` outputs
- [Issue codes](docs/en/issue-codes.md): the values of `code` in the JSON output of `check` and other commands
- [Making changes safely, without downtime](docs/en/safe-changes.md): the steps and pitfalls of changing tables in a running PostgreSQL database
- [CI guide](docs/en/ci.md): catching differences between the model and your migration SQL on every pull request
- Notes for each database: [PostgreSQL](docs/en/databases/postgresql.md), [MySQL](docs/en/databases/mysql.md), [MariaDB](docs/en/databases/mariadb.md), [SQLite and Cloudflare D1](docs/en/databases/sqlite.md), [BigQuery](docs/en/databases/bigquery.md)
- [File format](docs/en/file-format.md): the specification of `.kasasagi.json`
- [Design and security](docs/en/design.md): the overall structure, and how data and connection details are handled
- [Performance](docs/performance.md) (Japanese): measurements with large models
- [Development](docs/development.md) (Japanese): the development environment, tests, and releases
- [Translating](docs/en/translating.md): adding a language to the screen, the commands, and the documentation
- [Changelog](CHANGELOG.md): what changed in each version

## Contributing and reporting vulnerabilities

Bug reports, requests, and proposed changes are welcome, in English or Japanese. See [Contributing](CONTRIBUTING.md). Don't report vulnerabilities in issues; follow the steps in [Security](SECURITY.md) instead.

## License

[MIT License](LICENSE). Each dependency is covered by its own license. The npm package includes a list of the libraries bundled with it in `THIRD-PARTY-LICENSES.md`.
