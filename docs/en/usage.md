# Usage guide

**English** | [日本語](../usage.md)

The commands on this page are written for kasasagi installed with `npm install -g kasasagi`. If you use it without installing it, read `kasasagi` as `npx kasasagi`. If you [run it in a container](container.md), read it as `./kasasagi`.

## Starting and stopping

```sh
kasasagi [<file.kasasagi.json or folder> …] [options]
```

You can pass any number of files and folders. See [Opening several models](#opening-several-models).

- File names must end with `.kasasagi.json`. If the file doesn't exist, you start with an empty model, and the file is created the first time you save.
- Your browser opens automatically. If it doesn't, open the URL that contains `#token=` shown in the terminal. The browser isn't opened automatically in these environments:
  - When you're connected over SSH. Run the `ssh -L …` command shown in the terminal on the computer you're connecting from, and you can open the URL in the browser there.
  - On Linux, when there is no graphical desktop or `xdg-open` isn't available.
  - When kasasagi is started from a script or in some other way that isn't attached to a terminal.
- To stop kasasagi, press `Ctrl+C` in the terminal where you started it. The browser stays open.
- The token in the URL changes every time you start kasasagi. If you stopped kasasagi while a tab still had unsaved edits, see [Saving after a restart](#saving-after-a-restart).
- If the file is a symbolic link, the file it points to is opened, and that file's name is shown on the screen. A link whose target doesn't exist can't be opened.

| Option | Description |
|---|---|
| `--database <type>` | Sets the database for new models: `postgresql`, `mysql`, `mariadb`, `sqlite`, or `bigquery`. Without it, you choose on the screen |
| `--port <number>` | Sets the port to use. Without it, the first free port from 5178 to 5197 is used |
| `--no-open` | Doesn't open the browser automatically |
| `--lang <language>` | Sets the language of the messages in the terminal to `en` or `ja`. Without it, the [language settings](commands.md#language-of-the-messages) decide. The language of the screen doesn't change |
| `--version` | Shows the version |
| `--help` | Shows the help |

### Installing, updating, and uninstalling

kasasagi needs [Node.js](https://nodejs.org/en/download): version 24.15 or later in the 24 series, or version 26. With any other version, it tells you which versions it needs and exits.

| To do this | Installed with `npm install -g` | Without installing, using `npx` |
|---|---|---|
| Use it | `npm install -g kasasagi`, then `kasasagi` | `npx kasasagi` |
| Update to the latest version | `npm install -g kasasagi@latest` | `npx kasasagi@latest` |
| Use a specific version | `npm install -g kasasagi@0.4.3` | `npx kasasagi@0.4.3` |
| Stop using it | `npm uninstall -g kasasagi` | Nothing to do (a copy stays in npm's cache) |

- The package name is `kasasagi`. Watch out for other packages with similar names.
- No scripts run during installation, and no other packages are installed.
- `npx kasasagi` doesn't work inside a folder where you cloned the kasasagi source (it says `could not determine executable to run`). Run it in another folder.
- If `npm install -g` fails with a permission error, use `npx` rather than adding `sudo`.
- If you use a tool that switches between Node.js versions, packages installed with `-g` are kept separately for each Node.js version. If kasasagi can't be found after you switch, install it again.
- Uninstalling kasasagi doesn't delete your model files. Before you uninstall it, clear the list of [recent files](#recent-files) with “Clear list” on the screen.

See the [changelog](../../CHANGELOG.md) for what has changed.

### Choosing a database

If the file doesn't exist yet, you first choose which database the model is for. This decides the available types, the DDL, and what is checked. You can change it in “Model settings” until you create a table or domain.

For the rules of each database and how to connect to it, see [PostgreSQL](databases/postgresql.md), [MySQL](databases/mysql.md), [MariaDB](databases/mariadb.md), [SQLite and Cloudflare D1](databases/sqlite.md), and [BigQuery](databases/bigquery.md).

## Opening several models

Each tab holds one model. To view models side by side or switch between them, use your browser's tabs.

### Passing models at startup

```sh
kasasagi ~/proj-a/db                              # Choose from the models in the folder
kasasagi ~/proj-a/db ~/proj-b/shop.kasasagi.json  # Pass as many as you like
cd ~/proj-a/db && kasasagi                        # Without arguments, the current folder is used
```

| What you pass | What opens |
|---|---|
| One file | That model |
| One folder, or nothing | If there is exactly one model directly in the folder, that model. Otherwise, a list of what is in the folder |
| Two or more | A list of what you passed. Files that don't exist yet are marked “New” |

- Only one tab is ever opened automatically.
- If anything you pass is invalid, nothing starts: kasasagi shows the reason and exits with code 2. You can't pass `/`.
- You can leave out the arguments only when you start kasasagi from a terminal. If a script calls it without arguments, it shows the usage and exits with code 2.
- `--database` applies to the files you passed that don't exist yet.
- For a folder named `check`, `ddl`, `compare`, `alter`, `format`, `show`, `import`, or `guide`, write `./check` and so on.

### Opening models from the screen

Click the file name at the top left and choose “Open or create…”, or press `Ctrl+O`, to show “Open a model”. The model you choose opens in another tab, and the edits in the original tab are kept. If the model is already open, you are switched to its tab without reloading it.

- The list shows only folders and files whose names end with `.kasasagi.json`. Names that start with `.` aren't shown.
- If your browser blocks the new tab, click the link that appears instead.
- If you open the same model in two tabs, both tabs tell you so. If you edit it in both, you have to review the differences in whichever tab you save last.
- Reloading a tab takes you back to the same model. If you had unsaved edits, you are [asked whether to restore them](#restoring-unsaved-edits).
- `?model=…` in the URL is an identifier derived from the location of the file. As long as another kasasagi tab is open, you can also paste the URL into another tab of the same browser to open the model.

### Creating a model

In “Open a model”, go to the folder where you want the model, type a name in the field at the bottom, and click “Create here”. `.kasasagi.json` is added automatically. Then choose a database and start editing.

- The file is created the first time you save. Until then, “New (not saved)” or “Unsaved changes” is shown at the top.
- You can't create a model if a file with the same name exists. Names that differ only in letter case are also refused, because some operating systems treat them as the same file.
- These names can't be used: names that start with `.`, names that contain `\ / : * ? " < > |` or invisible characters, names that can't be used on Windows (such as `con`), and names that are too long (the limit is about 210 letters and digits, or 70 Japanese characters). Spaces at the start and end are removed.
- In a folder you can't write to, a message saying that you can't create a model is shown instead of the name field.

### Saving under another name

Click the file name at the top left and choose “Save as…”. What you see now, including unsaved edits, is saved to a new file and opened in another tab. The rules for names are the same as when you create a model.

- The original tab stays on the original file. Its unsaved edits are kept too, and nothing is written to the original file.
- If a file with the same name exists, you can't save to it. It isn't overwritten.
- The [record of definitions that couldn't be imported](#record-of-definitions-that-couldnt-be-imported) is copied, including what you marked as handled. If the record can't be read, it isn't copied, and you are told so.
- The [reviewed file](#marking-differences-as-reviewed) isn't copied.
- You can also choose this when [you couldn't save because the file was changed elsewhere](#saving-and-managing-models-in-git). It keeps both the changes in the file and your own edits.

### Recent files

Up to 10 of the models you opened most recently are listed in the menu under the file name at the top left, and in “Open a model” at startup.

- Only the locations of the files are recorded, not the contents of the models, connection details, or times.
- The record is kept in a file that only you can read: `~/.local/state/kasasagi/recent.json` on Linux (or under `XDG_STATE_HOME` if it is set), and `~/Library/Application Support/kasasagi/recent.json` on macOS.
- “Clear list” in the menu deletes the record, including its file.
- If you don't want a record to be kept, start kasasagi with the environment variable `KASASAGI_NO_RECENT=1`.

### Folders you can open

From the screen, you can open only models in these places:

- In your home folder
- In the folders you passed at startup, and in the folders that contain the files you passed

To open a model in any other folder, start kasasagi with that folder.

- If you pass a file that is a link, you can open the folder that contains the link, and the target file. If the target's folder is outside your home folder, the other models in it can't be seen.
- Links inside a folder are shown only if they point to somewhere you can open.
- In a container, you can open fewer places. See [the differences](container.md#differences-from-the-npm-package).

On macOS, don't keep models in a folder that other users can write to, such as a shared folder or `/tmp`.

### Saving after a restart

Even after you stop kasasagi, your edits stay in the tab until you close or reload it.

1. Start kasasagi again on the same port, with the same file or folder. If you were using a different port, specify the same number with `--port`.
2. Open the new URL **in another tab**. If it opened automatically, leave it as it is. If you paste the URL into the tab that has your edits, the page reloads and you have to [restore them](#restoring-unsaved-edits). In the container they are lost, because the backups disappear when it stops.
3. Go back to the tab that has your edits, and save again.

If the model is outside your home folder and you started kasasagi with a different folder, you are told that kasasagi can't open this model's location. Start it again with the folder that contains the model, or use “Save as…” to [save the model](#saving-under-another-name) to a folder that you can open now.

## Working with the diagram

- Drag a table by its header to move it. Drag an empty area to move the whole diagram.
- Click a table to open its editor at the bottom. Dragging a table doesn't open the editor.
- Hold `Shift` and drag to select every table inside the rectangle. Hold `Ctrl` (`Cmd` on macOS) and click tables to add them to the selection one at a time.

### Reading the diagram

- When you select a table, the lines connected to it become thicker and the tables at the other end get a dashed outline. Everything else is dimmed.
- When you point to a line, the columns at both ends are highlighted and their names are shown in the form “parent.column → child.column”.
- When you zoom out, only the table names are shown, in large letters, instead of the columns.
- Views have a purple header and the word “View”. Dotted lines with arrows lead to them from the tables and views they read.
- At the bottom left, “Names” switches between logical names, physical names, and both. “Detail” switches between all columns, keys only, and names only. The tables don't move. If the model has views, clear “Show views” to hide the views and their lines.

The symbol at the end of a line shows how many rows there are for each row at the other end.

| Symbol | Meaning |
|---|---|
| Vertical bar | One |
| Crow's foot | Many |
| Circle | Can be zero |

A relationship is drawn as a solid line if the foreign key is part of the child's primary key, and as a dashed line otherwise. A dotted line with a triangular arrow means that the view reads that table.

### Finding and going to tables

Click “Find” or press `Ctrl+K` to find tables, views, and columns by physical name, logical name, or comment. Separate words with spaces to show only results that contain all of them. For example, `orders email` finds the `email` column of the `orders` table.

- Select a result with `↑` and `↓`, and press `Enter` to show it in the center of the diagram. Press `Enter` again to go to the editor.
- If you don't type anything, tables are listed with the most recently viewed first.
- If nothing is found, you can add a table with that name.
- The “←” and “→” buttons move back and forward through the tables you viewed. This is separate from undoing edits.

### Arranging tables

- A new table is placed where it doesn't overlap anything: to the right of the selected table, below it, or in a free space nearby, in that order.
- “Arrange” arranges tables automatically. If two or more tables are selected, only those are arranged. Otherwise, the whole diagram is.
- When you select two or more tables, buttons for aligning them to the left or top and for spacing them evenly appear.

A single “Undo” puts everything back where it was.

## Keyboard shortcuts

On macOS, use `Cmd` for `Ctrl`, `Option` for `Alt`, and `Fn+Delete` for `Delete`. Press `?` in the diagram to see the same list.

| Where | Key | Action |
|---|---|---|
| Anywhere | `Ctrl+S` | Save |
| | `Ctrl+O` | Open another model or create one |
| | `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| | `Ctrl+K` | Find tables and columns |
| | `Alt+←` / `Alt+→` | Go back / forward through the tables you viewed (except in text fields) |
| | `Alt+Shift+↑` / `Alt+Shift+↓` | Make the editor taller / shorter |
| | `Esc` | Step back one level: unfinished text, then the editor, then the selection |
| Diagram | `N` / `V` | Add a table / view |
| | `Enter` | Go to the editor of the selected table or view |
| | `Delete` | Delete the selected table, view, or relationship |
| | `Shift+1` / `Shift+2` | Show the whole diagram / the selected tables |
| | `Ctrl+A` | Select all tables and views |
| Column table | `Enter` / `Shift+Enter` | Confirm and go to the row below / above |
| | `↑` / `↓` | Go to the row above / below |
| | `Alt+↑` / `Alt+↓` | Move the row |
| | `Ctrl+Enter` | Insert a row below the current one |
| Opening a model | `↑` / `↓` / `Home` / `End` | Select the previous / next / first / last item |
| | `Enter` | Look in the folder, or open the model |
| | `Backspace` | Go to the parent folder |
| Comparison results | `↑` / `↓` | Select a difference and show it in the diagram |
| | `Space` | Choose the difference to apply / don't apply it (when comparing with a database or file). In the [list of changes made elsewhere](#reviewing-the-changes-and-keeping-or-reverting-them): select it to revert / clear it |
| | `Home` / `End` / `PageUp` / `PageDown` | Select the first / last difference, or one page up / down |
| | `Enter` / `Esc` | Go to the table in the diagram / go back to the diagram, keeping the list open |
| A view's SELECT statement | `Ctrl+Enter` | Confirm the statement and stay in the field |

In a field with unfinished text, `Ctrl+Z` undoes only the text in that field. In such fields and in comment fields, the keys for moving rows and changing the editor's height also work on the text first. Everything can be done with buttons as well.

## Editing tables

Create a table with “Add table” or click an existing one, and its editor opens at the bottom.

![The editor of the Loans table, with one row for each column. You can edit the primary key, physical name, logical name, type, not null, default, domain, identity, and comment](images/table-editor.png)

- The **physical name** is the name of the table or column in the database. The **logical name** is the name shown in the diagram, and it becomes a comment in the DDL.
- For the **type**, you can also type something that isn't in the suggestions.
- **Identity** numbers rows automatically. It becomes an identity column (`GENERATED … AS IDENTITY`) in PostgreSQL, `AUTO_INCREMENT` in MySQL and MariaDB, `AUTOINCREMENT` in SQLite, and an identity column in BigQuery.
- Edit unique constraints and indexes on the “Unique constraints and indexes” tab.
- When you rename something, the constraints, indexes, and relationships that use it are updated too. The SELECT statements of views [aren't](#when-you-rename-something).
- If you enter a value that can't be used, the reason is shown next to the field. You can't save until you correct it or cancel with `Esc`.
- If relationships or other items are deleted along with what you delete, you are told what was lost, and you can undo it from there.
- To change the height of the editor, drag its top edge or use the buttons at its top right.

### Entering columns from the keyboard

There is always an empty row at the end of the column table. Type a physical name there to add a column.

1. Press `N` in the diagram to go to the physical name of a new table. Type a name, and press `Tab` to go to the logical name.
2. Press `Enter` to go to the empty column row.
3. Enter the physical name, logical name, and type in turn, pressing `Tab` between them. If you leave out the type, it becomes `text` in PostgreSQL and SQLite, `varchar(255)` in MySQL and MariaDB, and `STRING` in BigQuery.
4. Press `Enter` to go to the next empty row. Press `Enter` in an empty row to go back to the diagram.

To change the order of the rows, press `Alt+↑` or `Alt+↓`, or drag the handle at the left end of the row.

## Relationships

Drag the circle at the top right of the parent table to the child table to open “Create relationship”. You can also use “Add relationship”. The parent table needs a primary key first.

- For the child columns, create new ones or choose existing ones.
- On the “Relationships” tab of the table editor, click the name of the other table to go to it.
- Select a line to edit the constraint name, the cardinality, what `ON DELETE` and `ON UPDATE` do, and “Not null” on the child columns.
- Whether a parent is required is determined by “Not null” on the child columns. If the foreign key has more than one column, each child has “Exactly one” parent when all of them are not null, and “Zero or one” otherwise.
- Choosing a cardinality doesn't change any constraints. If you choose “Zero or one” or “Exactly one” and the model has no primary key, unique constraint, or unique index that limits each parent to one child, the editor says so. If a partial index or your application takes care of that, you can leave it as it is. This isn't shown for BigQuery, which has no unique constraints or indexes.
- The minimum of one in “Exactly one” and “One or more” is shown only in the diagram. It isn't in the DDL, and in relationships imported from a database, the minimum is zero.

## Views

![The editor of the Overdue loans view. The SELECT statement and the names of the tables and views it reads are on the left, and a table with the physical name, logical name, type, and comment of each column is on the right](images/view-editor.png)

Create a view with “Add view” and write its `SELECT` statement. Leave out `CREATE VIEW … AS`. If you write a final `;`, it is removed.

1. Press `V` in the diagram to go to the physical name of a new view. Type a name and press `Enter` to go to the SELECT statement.
2. Write the SELECT statement. Press `Ctrl+Enter` or leave the field to confirm it. If the names after `FROM` or `JOIN` are in the model, lines are drawn.
3. Click “Read from SELECT statement” to see the suggested columns. Check them before you use them.

Columns are read as follows:

- Types and logical names are filled in only for columns taken unchanged from a source table. The types of calculated columns aren't known, so they are left blank.
- If a column has no known name, you are asked to enter one.
- Logical names and comments you have already written are kept.
- `SELECT *` is expanded to the current columns if the sources are in the model.

Column types are only for showing in the diagram. They aren't written to the DDL. Logical names and comments are written as comments on the view if the database can store them, and otherwise as SQL comments in the DDL.

### Checks on SELECT statements

Problems found are shown below the SELECT statement. The checks can find unclosed quotes and parentheses, tables and columns that aren't in the model, a different number of columns, circular references, and so on. **They don't check whether the syntax or types are correct.** Run the DDL on a test database to verify it.

The source tables are worked out from the text of the SELECT statement. The database isn't asked, so tables that are read inside functions, for example, aren't found.

### Options

| Option | Databases | Description |
|---|---|---|
| Security | PostgreSQL, MySQL, MariaDB | Whether the source tables are read with the privileges of the view's owner or of the user running the query. If this setting were lost from an imported view, data that should be hidden could become visible, so the model keeps it too |
| Check option | PostgreSQL, MySQL, MariaDB | Whether inserts and updates through the view are refused for rows that don't meet the view's conditions (`WITH CHECK OPTION`) |
| Kind | PostgreSQL, BigQuery | A regular view, or a [materialized view](#materialized-views) that stores its result |

### Affected views

The “Used by views” tab of the table editor lists the views that read the table, including those that read it through another view.

### When you rename something

When you rename or delete a table, column, or view, the SELECT statements of views aren't rewritten, because the same text might be used there with a different meaning. Instead, you are told which views still contain the old name. Views that read names that aren't in the model are also shown on the DDL screen until you fix them.

### Materialized views

These views store their result, like a table. They are available in PostgreSQL and BigQuery models.

- In PostgreSQL, you can edit indexes and choose to create the view without data (`WITH NO DATA`). **The stored data isn't refreshed automatically.** Run `REFRESH MATERIALIZED VIEW` yourself.
- In BigQuery, you can edit partitioning, clustering, and automatic refresh.

For details, see the pages on [PostgreSQL](databases/postgresql.md#views) and [BigQuery](databases/bigquery.md#views).

## Domains

In “Model settings”, you can give a type a name, such as “Amount = `numeric(12,0)`”. If you change the type of a domain, every column that uses it changes.

Domains are for organizing the design. The DDL expands each one to its underlying type. PostgreSQL's `CREATE DOMAIN` isn't written.

## Generating DDL

“Generate DDL” shows the DDL for the whole model. Copy it, or save it to a `.sql` file. kasasagi never runs the DDL.

If there are problems in the design, they are shown above the DDL.

- **Error**: the DDL will fail if you run it as it is. Examples are invalid types, duplicate names, foreign keys that reference columns that are neither a primary key nor unique, and foreign keys whose parent and child types don't match.
- **Warning**: the DDL can be run, but we recommend checking it. Examples are a table without a primary key, and a name that is too long and will be truncated.

Select an issue to open the place it refers to.

If you imported the model from a database, definitions that the diagram can't show, such as CHECK constraints and triggers, aren't part of the DDL. They are listed above the DDL under “Not included in this DDL”, and in comments at the top of the DDL. Add the ones your new database needs yourself. For details, see [Record of definitions that couldn't be imported](#record-of-definitions-that-couldnt-be-imported).

Views are created last, in order, starting with the ones that others read. A view whose text can't be read as a SELECT statement, for example because it contains `;`, isn't written, and the DDL contains the reason instead.

The logical name and comment are written together as one comment. The first line is the logical name, and the rest is the comment.

## Exporting diagrams

“Export diagram” saves the diagram as an SVG or PNG file. A PNG can also be copied and pasted into another app.

- You can export the whole diagram or only the selected tables.
- Names, detail, and whether views are shown are the same as in the current diagram. The background is white.
- The model name and date are included only if you choose to include them.
- Comments aren't shown in the diagram, so they aren't in the exported file either.
- Some large diagrams can't be exported as PNG. Use SVG for those.

## Importing from a database

Click “Import from DB”, then enter the connection details or choose a file. kasasagi reads the definitions of the tables and views and creates a diagram.

- Only the definitions are read, in read-only mode. The data in the tables isn't read.
- The current diagram is replaced with what you import. You can go back with “Undo”. The file doesn't change until you save.
- If the model already has tables or views, you can also choose “Compare with the current model”. This lets you [apply only the differences you choose](#applying-selected-differences) and keep the layout and logical names.

### Connection details

Blank fields use the values of the environment variables from when kasasagi was started. The variables depend on the database ([PostgreSQL](databases/postgresql.md#environment-variables), [MySQL](databases/mysql.md#importing-over-a-connection), [MariaDB](databases/mariadb.md#importing-over-a-connection)).

When you connect to a database over a network, choose the setting under “Encryption (TLS)” that also verifies the certificate. The page for each database explains how to connect to a database whose certificate comes from a private certificate authority, or to a cloud database.

For MySQL and MariaDB, you can also import from an exported file ([MySQL](databases/mysql.md#importing-from-a-file), [MariaDB](databases/mariadb.md#importing-from-a-file)) instead of connecting. For SQLite, choose a [database file](databases/sqlite.md#importing-from-a-file). For BigQuery, choose [files written by the `bq` command](databases/bigquery.md#importing-definitions).

### Password file (PostgreSQL)

PostgreSQL passwords are also read from `~/.pgpass`. You can specify another file with `PGPASSFILE`.

We recommend `~/.pgpass`, because you don't have to type the password. The host name in the file must be the same as the one you enter on the import screen.

### Databases on localhost

To connect to a database on the same computer as kasasagi, enter `localhost` as the host. If you run kasasagi in a container, you need [a different setting](container.md#databases-on-localhost).

### What isn't imported

The diagram can't show the following definitions. They are listed after the import, and [kept in a record](#record-of-definitions-that-couldnt-be-imported) when you save. Add them to the DDL by hand if you need them.

- CHECK constraints, exclusion constraints, and options such as `DEFERRABLE`
- Expression indexes, partial indexes, indexes other than B-tree, and indexes that cover only a prefix of a column
- Triggers, functions, how tables are partitioned, and the expressions of generated columns
- Foreign keys to tables in another schema or database

Definitions like the following are also listed and kept in the record. They are only for your information: they don't change the result or the exit code of [`import`](commands.md#creating-a-model-from-a-database) or [`compare`](commands.md#comparing-with-a-database).

- PostgreSQL: privileges and default privileges, extensions, index collations, disabled triggers, `FORCE` for row-level security, `NOT VALID` on `NOT NULL` constraints, replica identities, publications, event triggers, casts, operators, and the definitions of collations and text search objects
- MySQL and MariaDB: privileges (only the number of tables and views that have them, not counting those of the user you connect as), table collations that differ from the database default, and a database collation that differs from the server default. In MySQL, also SRIDs specified on columns, including `SRID 0`. **The DDL doesn't include SRIDs, so the new columns also accept values in other coordinate systems**

For privileges, you see only which objects have them, or how many do. **Who has them and what they allow isn't shown.** If you use the DDL for another database, check the original database and grant them again.

**Some definitions are neither imported nor listed**, such as owners, and options that affect only speed or size. The main ones are on the pages for [PostgreSQL](databases/postgresql.md#what-the-import-doesnt-tell-you), [MySQL](databases/mysql.md#what-the-import-doesnt-tell-you), [MariaDB](databases/mariadb.md#what-the-import-doesnt-tell-you), and [BigQuery](databases/bigquery.md#what-the-import-doesnt-tell-you). The definer (`DEFINER`) of a MySQL or MariaDB view is listed only right after the import.

The import also changes the following:

- Types are written in their short form. For example, PostgreSQL's `character varying(20)` becomes `varchar(20)`, and `timestamp with time zone` becomes `timestamptz`.
- Types created with PostgreSQL's `CREATE DOMAIN` become domains.
- The cardinality is set to “Zero or one” if the foreign key columns are unique, and “Zero or more” if they aren't. Change it where necessary.
- In PostgreSQL, MySQL, and MariaDB, the SELECT statements of views are as rewritten by the database. The original line breaks and comments are gone. If you upgrade the database, it may rewrite them differently, and importing again can produce large diffs.
- The layout is decided automatically, with proportions close to those of the screen. If the whole diagram doesn't fit at a readable size, it is shown from the top left.

### Record of definitions that couldn't be imported

When you save a model that you imported, the list of definitions that couldn't be imported is written to `myapp.kasasagi-not-imported.json` next to the model. “Generate DDL” and the [`ddl` and `check` commands](commands.md#outputting-ddl) read this record to tell you what the DDL doesn't include. If everything was imported, no record is created.

**Definitions such as CHECK constraints are recorded exactly as they are written in the database.** If a value such as an email address or a password is written directly in a definition, it ends up in the record too. Check the contents before you commit the file to git. You can open the file and delete any values you don't want to keep. However, if you import again or update the record to match the database, the text from the database is written again, and that definition loses its memo and is no longer marked as handled.

| What is recorded | Definitions |
|---|---|
| The definition itself | CHECK constraints, indexes with expressions or conditions, expressions of generated columns, exclusion constraints, and so on |
| Only the name | Triggers, functions, row-level security policies, custom types such as `enum`, extensions, and publications. For privileges, only the names or the number of the objects that have them. Also MariaDB table options other than compression and encryption settings, because they can contain connection details |
| Nothing | Database connection details, the user name and password used to connect, the time of the import, and the definers (`DEFINER`) of views |

The text of a definition can include the name of a database, as in MariaDB default values that use a sequence, or foreign keys to tables in another database. Those names are recorded too.

Under “Not included in this DDL” in “Generate DDL”, you can do the following:

- When you have added a definition yourself or decided that you don't need it, click “Mark as handled” to remove it from the list and from the top of the DDL. Only the number of handled definitions stays there. To bring one back, click “Show N handled”. This is separate from the [reviewed file](#marking-differences-as-reviewed): marking something as reviewed when you compare doesn't remove it from this list.
- To note why, or where you took care of it, open the file and add `"memo": "…"` to the definition. Memos aren't shown on the screen.
- If you delete a table, or rename it outside the screen, its definitions are listed separately as belonging to tables that aren't in the model. Check whether you still need any of them before you click “Remove from the record”.

The record changes as follows:

| What you do | What happens to the record |
|---|---|
| Import again and save | It is replaced by the new list. Definitions that haven't changed stay marked as handled. Definitions that [may only be hidden](#when-you-dont-have-enough-privileges) also stay |
| Undo the import after saving, and save again | It goes back to the list from before the import. If there was no record then, the list becomes empty |
| Rename a table or view on the screen and save | It follows the new name |
| [Save under another name](#saving-under-another-name), or save and open a [draft for another database](#drafts-for-another-database) | It is copied next to the new model. A downloaded draft doesn't include it |
| Move or rename the file | It doesn't follow. **Move or rename the record next to it in the same way** |

The record shows the database as it was when you imported it, so later changes to the database aren't in it. When you [compare](#comparing) with the database or an exported file, you are told how the record differs. Click “Update the record to match the database” to bring it up to date. Definitions that have changed lose their memos and are no longer marked as handled, so check them again. When you [apply selected differences](#applying-selected-differences), only the definitions of those tables are updated, when you save. If there is no record, for example because you imported the model with an earlier version, click “Create the record”. Until you do, applying differences doesn't create one, because a partial record would look as if nothing else were missing.

If the record can't be read, the screen and the top of the DDL say that kasasagi can't tell which definitions are missing. You can still edit and save the model, but the record isn't changed. If you can't fix the file, delete it and create a new one from “Compare”. What you marked as handled and your memos will be lost.

#### When you don't have enough privileges

If the user you connect as doesn't have enough privileges, you may not see all the definitions in the database. A definition stays in the record unless it is certain that it is gone from the database, whether you import again, apply selected differences, or update the record to match the database. To remove definitions that are really gone, connect as a user with these privileges:

| Database | Definitions that need a privilege on the whole database |
|---|---|
| MySQL, MariaDB | `TRIGGER` for triggers, `EVENT` for events, and `EXECUTE` or similar for functions and procedures |
| MariaDB | For primary keys and unique constraints with `WITHOUT OVERLAPS`, a table privilege other than `SELECT`, such as `SHOW VIEW` or `TRIGGER` |
| MySQL, MariaDB | `SELECT` on all databases for privileges granted to other users |

In MySQL and MariaDB, if you don't have the privileges to see triggers, events, functions, or `WITHOUT OVERLAPS`, they are listed as “Not checked” and kept in the record, because there may or may not be some. `WITHOUT OVERLAPS` is listed for each table that has an application-time period (`PERIOD`) and a unique key. If kasasagi can't confirm that the user can read the whole database, these aren't listed. Importing and comparing then tell you only that some things may not be visible. If you can't see privileges granted to other users, you aren't told so. If the model already has a record, comparing shows them in the result, and they go into the record when you click “Update the record to match the database”. This includes kinds that were checked before and had none, because the record doesn't keep that fact. If they don't matter for the new database, mark them as handled. When you [apply selected differences](#applying-selected-differences), only `WITHOUT OVERLAPS` for the tables you apply is added.

In PostgreSQL, you can normally see the definitions that kasasagi checks without any privileges. If the database refuses a query, or a query takes too long, that kind of definition is listed as “Not checked”, and the import continues.

In any database, when you import again, the definitions that stay are those of tables and views that are also in the imported diagram. Definitions that don't belong to a table, such as functions, stay if at least one table or view has the same name as in the previous diagram.

Sometimes it isn't certain that a definition is gone for reasons other than privileges. Those definitions stay in the record too:

- In BigQuery, an external table, a snapshot, or the like isn't considered gone just because its definition file is missing. It is removed from the record when a table or view with the same name is read. If it is really gone, click “Mark as handled” or delete it from the record file.
- In SQLite, there may be changes that haven't been written to the database file yet. If there is a `-wal` file next to the database file, [choose both files](databases/sqlite.md#if-there-is-a--wal-file) and read them again. If the database uses WAL mode, the definitions stay even when there is no `-wal` file, because kasasagi can't tell that from the file you chose. In that case, read a `.sql` file exported with `.schema` to remove them.

## Comparing

Click “Compare” and choose what to compare with. The differences from the current diagram are shown in a panel on the right. Unsaved edits are included in the comparison. Comparing doesn't change the model or the database. You can [apply the differences you choose](#applying-selected-differences) from a database or file to the model.

| Compare with | What it shows |
|---|---|
| The model as you opened it | What you changed since you opened the file. Changes are counted from then, even if you saved in between |
| The model as you last saved it | Changes you haven't saved yet |
| A database (PostgreSQL, MySQL, MariaDB) | Differences between the design and the actual database. Specify the connection in the same way as for [importing](#connection-details) |
| A file | Differences from another `.kasasagi.json`. Except in PostgreSQL, you can also compare with a [file exported from a database](#connection-details) |

You can't compare models for different kinds of database.

To catch drift automatically, see the [CI guide](ci.md). To change the database to match the model instead, you can generate SQL for PostgreSQL with the [`alter` command](commands.md#generating-sql-that-changes-a-database). [Making changes safely, without downtime](safe-changes.md) explains how to run it.

### Reading the list

Differences are grouped by table and view. Select a row to show the table in the diagram and the full values below the list.

| Symbol | Meaning |
|---|---|
| `+` | Exists only on the other side. When comparing with earlier contents, something you added |
| `−` | Exists only in the model. When comparing with earlier contents, something you deleted |
| `~` | The contents differ |
| `↔` | A rename. There is no way to tell which name is newer, so both are shown |
| `→` | A rename since the earlier contents, from the old name to the current one |
| `?` | A possible rename, or something that can't be compared |
| `!` | Needs review: can't say whether they are the same |
| `·` | Not compared: definitions the diagram can't show, such as CHECK constraints |

- Use the “Definitions”, “Descriptions”, and “Column order” check boxes to choose which differences are listed. Differences only in the order of columns aren't listed at first. The number of differences that aren't listed is always shown.
- In the diagram, tables with differences get a double outline and a label such as “2 diffs” or “Model only”. When you zoom out, the label moves inside the outline and gets shorter: “Model only” becomes “1 side”, and “Unreadable” becomes “Unknown”. When you zoom out so far that text can't be read, the whole box is filled with a dark color.
- For the SELECT statement of a view, “View side by side” shows both versions next to each other.
- “Copy” copies the list as Markdown. The text is the same as with `--format markdown` in the [command](commands.md#comparing).
- When you edit the diagram, the comparison is updated after a moment. To read the database again, click “Reload”. To read a file again, click “Reload (choose the file)”. The time of the last read is also shown.

[How to read the result](commands.md#reading-the-result) explains why something needs review, and what is shown when privileges are missing.

### Renames

Names that you changed since you opened the model are always shown as renames.

When you compare with a database or file, there is no way to tell whether something was renamed, or deleted and created again. Possible renames are shown with the reasons, so choose “Treat as a rename” or “Treat as different”. To treat a pair that isn't suggested as a rename, select the row of something that exists on only one side and specify its name on the other side.

This choice alone doesn't change the name in the model. To change it, [apply](#applying-selected-differences) the row of the rename. Your choices are forgotten when you close the comparison.

### Marking differences as reviewed

With “Mark as reviewed”, you can remove a difference from the list when you have checked that it isn't a problem, or when you know about it and want to keep it. This works for differences from a database or file. If the contents on either side change, the difference appears again.

- The record is written immediately to `myapp.kasasagi-reviewed.json` next to the model. If you opened the model through a link, it is written next to the file the link points to. The [command](commands.md#marking-differences-as-reviewed) uses the same record, so a difference marked in one is left out in both.
- Select the “Reviewed” check box to list these differences too. You can then unmark them, or delete reviews that are no longer used.
- There is no way to mark everything as reviewed at once. Check the differences one by one.
- Items that may only be hidden because of missing privileges can't be marked as reviewed.

### Applying selected differences

When you compare with a database or file, you can apply only the differences you choose to the model. Click the check box at the start of a row, or select the row and press `Space`, and then click “Apply N selected changes to model”.

Things that exist only on the other side and differences in values are selected from the start. The following aren't, so select them yourself if you need them:

- Things that exist only in the model (applying them deletes them from the model)
- Items that need review. Most SELECT statements of views compared with a database are in this group
- Differences that would remove logical names, comments, defaults, or other details you wrote in the model

Differences that your selection depends on are selected with it. For example, selecting a relationship also selects the columns it uses and the table it references, and selecting the deletion of a column also deletes the indexes and relationships that use it. Clearing a selection works in the same way. Whatever was changed along with it is shown below the list.

A foreign key can only be created if the columns it references are a primary key or unique (in BigQuery, only a primary key works). So selecting a relationship also selects the difference that provides the key it needs, and selecting a difference that removes a key or moves it to other columns also selects the differences in the relationships that reference it. If that means deleting a relationship, the difference in the key isn't selected from the start either. If another key on the same columns remains, you can select them separately. If the other side has the same relationship and its referenced columns aren't a key there either, only the difference in the key is selected.

In MySQL and MariaDB, a foreign key on several columns can only be created if its columns are in the same order as in the key it references. If applying one without the other would break that, the differences in the key and in the relationship are selected together.

The following can't be applied. Select the row to see the reason.

- Things that may only be hidden because of missing privileges, and things that couldn't be read from the other side and can't be compared
- Possible renames. They can be applied once you decide whether they are renames
- Things marked as reviewed, and things that aren't listed because you cleared their check box
- Definitions the diagram can't show, such as CHECK constraints

If anything will be deleted, if columns will be detached from their [domain](#domains), or if views are affected, you see a list to check before the changes are applied. The SELECT statements of views aren't rewritten even when you rename tables or columns.

- Anything you didn't select stays as it is. The layout, the domains, and the minimum cardinality of relationships (zero or one) are kept even in tables you apply changes to.
- A single “Undo” reverts everything together. After you apply or undo, the model is compared with the same thing again.
- If something changes after you selected it, because you edited the model or reloaded the other side, it is no longer selected. Check it and select it again.
- The model file doesn't change until you save. Nothing is written to the database.
- Applying only some of the differences can leave a combination that a database can't run, for example when you change the type of only one side of a foreign key. If kasasagi can detect it, you are told when you [generate the DDL](#generating-ddl).

## Drafts for another database

From the current model, you can create a model for another database as a new file. This works between PostgreSQL, MySQL, MariaDB, SQLite, and BigQuery. The current model and its file don't change.

1. In “Model settings”, click “Create a draft for another database…” and choose the target database.
2. Go through the list that is shown, and click the button that saves and opens the draft, such as “Save and open the MySQL draft…”.
3. Choose a folder and a name. The draft is saved to a new file and opens in another tab.

You can also download the draft with your browser.

The SELECT statements of views aren't converted. They are copied as they are. In databases that don't have materialized views, these become regular views.

**The result is a draft.** The list has the four groups below. Look at “Couldn't convert” and “Needs checking”, and fix those items before you use the draft.

| Group | Examples |
|---|---|
| Couldn't convert | Types (`inet`, `enum`, `STRUCT`, and so on) and functions (such as `gen_random_uuid()` in SQLite) that have no equivalent in the target database, and designs whose DDL will fail |
| Dropped | Settings the target database doesn't have, such as unique constraints and indexes in BigQuery, or view security in SQLite |
| Needs checking | The SELECT statements of all views, types whose meaning or range changes, and defaults other than well-known expressions such as `now()` |
| Rewritten | Type names, defaults such as `now()`, duplicate names, and the unique constraint that MySQL and MariaDB create automatically for a `serial` column (added to PostgreSQL and SQLite drafts) |

Automated tests confirm that the DDL of drafts created from the example models runs in PostgreSQL, MySQL, MariaDB, and SQLite. It hasn't been tested in BigQuery. kasasagi doesn't migrate data.

## Saving and managing models in git

There is no autosave. If “Unsaved changes” is shown at the top, save before you quit.

### Restoring unsaved edits

In case your browser or computer stops suddenly, kasasagi backs up your unsaved edits about a second after you pause, and about every 5 seconds while you keep editing. The next time you open a model that was closed with unsaved edits, you see how they differ from the current file and are asked what to do.

| Button | What happens |
|---|---|
| Restore edits | Brings the edits back into the diagram as unsaved edits. The file doesn't change until you save |
| Discard those edits | Deletes them after you confirm. This can't be undone |
| Decide later | Closes the dialog without deleting anything. You are asked again the next time you open the model |

- You are also asked after you reload the tab, or choose to leave the page when your browser asks for confirmation.
- If the file was changed elsewhere in the meantime, you are told so. When you save after restoring your edits, you can choose which version to keep before anything is overwritten. If you had only moved things in the diagram, your changes are combined with the others automatically.
- If you moved or renamed the file, open the edits from “Unsaved edits” in “Open a model”, restore them, and then use “Save as”. You can also discard edits from this list.
- The backup is deleted when you save, discard your edits by reloading the file, or undo your way back to the saved state. Backups that are left are deleted at startup once 30 days have passed since the last edit.

Some things can't be restored.

- Text that you were still typing and hadn't confirmed, and the undo history, aren't backed up.
- Edits made just before the stop may not have been backed up yet. Backups don't replace saving, so save regularly.
- If your edits can't be backed up, for example because the disk is full, a message appears at the top right of the diagram. You can keep editing and saving, but if something stops in the meantime, your unsaved edits can't be restored. The same applies if the backups would take up more than 256 MB in total: older ones aren't deleted to make room.

**A backup contains your whole design, including table names and comments.** It doesn't contain database connection details, user names, or passwords.

- Backups are kept in files that only you can read: in `~/.local/state/kasasagi/unsaved/` on Linux (or under `XDG_STATE_HOME` if it is set), and in `~/Library/Application Support/kasasagi/unsaved/` on macOS. If other users have access to that folder, nothing is backed up.
- If your home folder is backed up or synced, these files are copied too. Even after a backup is deleted, traces of it can remain in those copies or on the disk.
- To delete all backups, stop kasasagi and delete this folder.
- If you don't want backups, start kasasagi with the environment variable `KASASAGI_NO_UNSAVED=1`. Existing backups are no longer shown, but they aren't deleted.
- In the container, backups are kept only in memory, not in files. You can restore your edits after reloading the tab or if the browser stops, but they are lost when the container stops.

### When the file changes elsewhere

If something else changes the open file, such as `git pull`, another editor, an AI agent, or another kasasagi tab, the diagram shows the changes within about a second. The changed tables are labeled, and their names appear at the top right of the diagram. The part of the diagram you are looking at and your selection stay as they are.

- If a new table has no position in the file, it goes in a free space near the tables it is connected to, for example by a relationship. Tables already in the diagram don't move. The position is written to the file the next time you save ([how positions are chosen](file-format.md#when-positions-are-missing)).
- While you are typing, dragging something such as a table, or have a dialog open, the diagram waits until you finish.

In the following cases, you get a message and the diagram isn't updated.

| The file | What you can do |
|---|---|
| Has changed, but you have unsaved edits | Click “See the differences…” and check the list. Then reload the file, overwrite it, or [save under another name](#saving-under-another-name) |
| Has changed, but there are edits you can still redo | Updating the diagram means you can no longer redo them. If that's fine, click “Update the diagram”. If you redo them or make another edit, you have unsaved edits, as in the row above |
| Can't be read, because it is only partly written or contains errors | Check the reason and fix the file. The diagram then updates by itself |
| No longer exists | The diagram stays. Click “Choose what to do…” to save it to the same place or under another name |
| Is now for a different kind of database | Click “Reload” to open the new contents |

Your unsaved edits are never merged with changes made elsewhere, with one exception: if all you did was move tables in the diagram, the changes are shown and the tables stay where you put them. kasasagi also checks whether the file has changed when you save. If it has, you get a message and the file isn't overwritten. The exception is when the file differs only in ways that don't affect the diagram, such as an extra blank line, and you have no unsaved edits other than the positions of tables. In that case, the model is saved without a message.

While you are looking at another tab, or the window is minimized, the diagram isn't updated. It catches up as soon as you can see it again. After you restart kasasagi, tabs that were already open don't show changes until you save or reload them.

#### Reviewing the changes, and keeping or reverting them

The labels in the diagram and the message stay until you have reviewed the changes. They don't go away over time, when you save, when you make other edits, or when the file changes again. They do go away once you have reverted every change made elsewhere, even if your own edits remain, and when you reload the page. To compare the model before and after a long piece of work, use git.

Click “Show changes” to go to the tables that changed and open the “Changes to review” list on the right. It compares the model as it was just before the changes came in with the model as it is now. If the file changed several times, everything you haven't reviewed yet is listed. Edits you made after the changes came in are listed too.

| What you do | Result | The file |
|---|---|---|
| Click “Done reviewing” | The labels and the message go away. The model stays as it is, and later changes are compared with it | Doesn't change |
| Select what you don't want and click “Revert N selected changes” | Only the selected changes are reverted. Everything else stays | Changes when you save |
| Click “Move back” | Everything that was moved elsewhere goes back to its earlier position. Tables you have moved since then stay where they are | Changes when you save |
| Click “Undo” in the message, or press `Ctrl+Z` | All the changes that came in are reverted. If the file changed several times in a row and you made no edits in between, one undo is enough | Changes when you save |

- Deleted tables are no longer in the diagram, so check the message or the list for them. When you revert the deletion, the table comes back in its earlier position, or in a free space nearby if something else is there now.
- Anything that a selected change depends on is selected with it. If reverting has other effects, such as deleting something from the model, you are asked to confirm first.
- A single row can contain both a change made elsewhere and your own edit, for example when the logical name was changed elsewhere and you then wrote a comment. Reverting that row only reverts what was changed elsewhere, and your edit stays. If you also revert a column that you added, edits that use the column are reverted too. If you both changed the same thing, it goes back to what it was before the change made elsewhere.
- If you select a row that only you edited, your edit is reverted. If you revert too much, a single “Undo” brings it back.
- Tables and columns renamed elsewhere look as if one was deleted and another added. Select the “Possible rename” row and click “Treat as a rename”, and you can then revert just the name. If the changed file didn't include the table's position, reverting the name also returns the table to where it was, just as when you bring back a deleted table. If you have moved the table since then, it stays where you put it. If the same table is renamed again, or deleted and created again, elsewhere before you revert the rename or click “Done reviewing”, your own edits and moves made in between may be reverted too.
- If you had a comparison open, it comes back when you close the list.

### Screen settings

The language, names, detail, whether views are shown, and the height of the editor are saved in the browser, not in the file. Browsers keep these separately for each port, so if you start kasasagi on a different port, the settings are different too.

For the contents of the file, see the [file format](file-format.md).

## Limitations and known issues

- The lines of relationships are drawn automatically. You can't adjust where they bend, and they may overlap.
- Default expressions and the SELECT statements of views aren't checked for correctness. Mistakes show up when you run the DDL.
- When you import a database with about 1,000 tables, the automatic layout takes about 1 to 5 seconds, and the screen doesn't respond during that time. With 100 tables, it takes less than a second ([measurements](../performance.md), Japanese).
