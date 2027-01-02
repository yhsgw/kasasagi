# Design and security

**English** | [日本語](../design.md)

## Overall structure

```
Browser (React)  <->  Local server (Node.js)  <->  Model files
                               └-> Database (only when importing, read-only)
```

The server runs directly in Node.js if you use the npm package, and inside a Docker container if you use `./kasasagi`. The browser shows the screen and handles editing. The server reads and writes files, and reads the definitions in databases.

| Location | Role |
|---|---|
| `src/core` | Validating, editing, and searching models, and generating SVG. Doesn't depend on the screen or the server |
| `src/core/dialects` | The parts for each type of database: handling types, generating DDL, checking designs, and converting what was imported |
| `src/core/sql` | Splits the SELECT statements of views into tokens, and works out the source tables and columns |
| `src/core/convert` | Converting a model to another database |
| `src/core/compare` | Comparing two models, finding possible renames, and applying the selected differences |
| `src/core/alter` | SQL that changes a database to match the model. Decides whether each change is safe, and writes the SQL and the summary |
| `src/cli` | The `check`, `ddl`, `compare`, `alter`, `format`, `show`, `import`, and `guide` commands |
| `src/server` | The local server, reading and writing files, and connecting to databases |
| `src/web` | The screen |
| `src/i18n` | The messages of the screen and the commands, and the code that puts values into them. Japanese is in `ja.ts`, and English is in `en.ts` |
| `docker/messages` | The messages of the start script, `./kasasagi` |
| `schema` | The JSON Schema of the file format, with descriptions in Japanese and in English. Both are generated from `src/core/schema.ts` |
| `packaging` | The entry point of the package for distribution. It checks the Node.js version, and then runs the screen or a command (see [how the package is built](../development.md#配布用のパッケージ), Japanese) |

The main libraries are React, React Flow (the diagram), dagre (automatic layout), Hono (the server), pg (connecting to PostgreSQL), mysql2 (connecting to MySQL and MariaDB), and Zod (validation). For SQLite, the one included in Node.js is used.

## Security

### Differences between npm and the container

What the screen does, how databases are read, and the checks described below are the same in both. The difference is how much could be affected if the program itself had a problem.

| | npm package | Container (`./kasasagi`) |
|---|---|---|
| Files the program can read and write | **Everything that the person who started it can read and write** | Only the folders you passed, and the folders that contain the files you passed (for a link, also the folder that contains the target file). `~/.pgpass` and the CA certificates can only be read |
| Files you can open from the screen | Only models in your home folder and in the folders you passed | Only models in the folders you passed |
| Network | Not restricted. Commands without `--db` don't run any code that uses the network | Commands without `--db` can't use the network |
| Environment variables | All are visible | Only those used for the model's type of database are passed. If the type isn't known, those for all types are passed |
| If it is killed | A copy of the data being imported may be left in the temporary folder | Removed together with the container |
| Libraries | Pinned versions, included in the package | Pinned versions, included in the image |

The npm package is made as follows:

- All the libraries it uses are included, so installing it doesn't install any other packages. No scripts run during installation either.
- Each published version was built by GitHub Actions from a commit on `main`, after the checks passed, and was approved by a person. No long-lived credentials are stored on GitHub (see [the steps](../development.md#版を公開する), Japanese).
- The package's page on npm shows its provenance: proof of which repository and commit it was built from.
- If you start the screen as root, kasasagi tells you to start it as your regular user instead.

If you want to keep kasasagi isolated, for example when you handle files you don't trust, choose the [container](container.md).

### Connection details

- The connection details and passwords you enter on the screen are kept only in memory. For importing, they are gone when the import finishes or you close the screen. For “Compare”, they are kept until you close the compare panel, because “Reload” uses them. They aren't left in model files, logs, or the browser's storage. The only things saved in the browser are the language of the screen, how names are shown, the level of detail, whether views are shown, the height of the editor, and up to 50 random IDs that tell whether a backup of unsaved edits came from this browser (they reveal nothing about the design or where files are), and, until you close the tab, the token and the location of the model (see “Local server” and “Files you can open” below).
- When you use the container, the values of environment variables are passed without appearing on the command line. Only those used for the model's type of database are passed. If you start with a new model without specifying the type, or if you pass a folder, kasasagi can't tell which type you will use, so those for all types are passed.
- `~/.pgpass` (PostgreSQL only) and the CA certificates specified in environment variables are only read. They are also shared with the container as read-only.

### Databases

- Only the definitions (the catalog) are read, in a read-only transaction. The data in the tables isn't read.
- For MySQL and MariaDB, authentication methods that send a password or token without encrypting it are used only if the server certificate has been verified. If the server requests a file from your computer, kasasagi doesn't send it.
- When you import from a file, its contents are validated before they are read. The file that was received is deleted once it has been read.
- SQLite files are copied to a temporary folder, and the copy is opened in a separate process that isn't allowed to do anything except read and write that copy. The original file isn't changed. Statements that open other files and statements that load extensions are refused, and there are limits on size and time. This process contains no code that uses the network, and in Node.js 26, which the container uses, network access itself is also blocked. Node.js 24 has no way to block network access. For `.sql` files, only the statements that create definitions are run, in an empty in-memory database.
- The SELECT statements of views and default expressions are treated as text and never run. If they contain something that could act as another statement or command (such as `;` or `\` outside quotation marks, or the executable comment `/*! … */`), they aren't output in DDL, and the reason is shown.
- DDL and the SQL from `alter` are only shown on the screen or written to a file. They are never run.
- `alter` writes SQL only for changes that are confirmed to succeed whatever the current data is, and to change neither the data nor the definitions the diagram can't show. For changes that can't be confirmed, only the reason is written. Such a change is included in the SQL only if you specify it individually with `--include`, and it comes with the reason it is dangerous and a SELECT statement for checking before you run the SQL. If what you specified isn't enough, kasasagi refuses. It doesn't fill in the rest for you. `CASCADE` is never written.
- When you apply differences from a database to the model, you can't select items that may only be hidden because of missing privileges. This prevents tables that merely can't be seen from disappearing from the model. If the result wouldn't be valid, nothing is changed and the reason is shown.

### Local server

- It listens only on `127.0.0.1`, so other computers can't connect to it.
- Reading and writing files and importing require a token that changes each time you start kasasagi. `Host` and `Origin` are also checked, to prevent other websites from operating it.
- The token is placed after the `#` in the URL, and is removed from the URL as soon as the screen opens. So that you can reload the page, it is kept in the temporary storage of each browser tab (`sessionStorage`). It is gone when you close the tab, and it stops working when you stop kasasagi.
- Each run of kasasagi has a single token, which works for every model that can be opened in that run. A tab that has no token, or has a token from before a restart, asks the other kasasagi tabs on the same port in the same browser (`BroadcastChannel`). Only tabs with a token that the current server has accepted reply, and the tab that receives it checks it with the server before using it. Tabs that can reply show this with a browser lock (Web Locks). The lock's name contains only a random number for the tab, not the token. The tab that asked waits 0.5 seconds, or up to 5 seconds if a tab that can reply hasn't answered yet.
- When the browser is opened automatically, the URL contains a one-time code instead of the token. This is because other users of the same computer can see the arguments of the command that opens the browser. The screen sends the code to the server and receives the token. A code that has been used can never be used again, and an unused code stops working 60 seconds after the server starts listening. If the browser isn't opened automatically, no code is created.
- Only the endpoint that receives the code can be called without a token. It checks `Host` and `Origin`, accepts no more than 1 KB, and doesn't reveal the reason when it refuses. Neither the code nor the token appears in logs or error messages.
- `PGPASSWORD` and `MYSQL_PWD` aren't passed on to a browser that is opened automatically.
- When the screen shows why a connection failed, the host, user name, and password you entered, and IP addresses, are hidden.
- Names and comments read from databases and files are always displayed as plain text. In comparison results, control characters and characters that change the direction of text are shown in a visible form.
- To notice when an open file changes elsewhere, a tab you can see asks this server for the version of the file (a hash of its contents) every second. It can only ask about models that are already open, and the token and the location are checked in the same way as for reading and writing.
- The app doesn't send usage data, and doesn't load any part of the screen from external servers. The internet is used only when you install the package from npm, when the Docker image is built, and when you connect to a database over the internet.

### Files you can open

- The only files written in your folders are the models that you opened or created, and the two files next to them: the reviewed file, and the record of definitions that couldn't be imported. Apart from these, kasasagi writes only the record and the backups described below, in fixed locations. The names of the two files are determined by the name of the model, and can't be specified from the screen.
- You can open only files whose names end with `.kasasagi.json` and that are in the folders you passed at startup (including the folders that contain the files you passed). With the npm package, you can also open those in your home folder.
- The screen shows only the names of folders and model files. It doesn't even reveal that other files exist. Names that start with `.` aren't shown and can't be opened. Files outside the folders you can open and files that don't exist are refused with the same message.
- Whether a file is inside the folders you can open is checked against its real path, after following links. Paths that contain `..` are refused, not corrected. Only links that you passed at startup are opened even if they point outside, but the other files in the target's folder aren't shown.
- New models can also be created only inside the same folders. The name can't contain a path. If a file with the same name exists, the name is refused. If something else creates that file after you choose the name but before you save, it isn't overwritten either.
- When saving, the file is written to a temporary file in the same folder, which then replaces the original. The permissions of the original file aren't changed. If the group can't be kept, the group's permissions are reduced to no more than those of other users.
- The container doesn't keep a record of the models you used. The npm package records the locations of up to 10 recent models in a file that only you can read (on Linux, `$XDG_STATE_HOME/kasasagi/recent.json`, or under `~/.local/state` if the variable isn't set; on macOS, `~/Library/Application Support/kasasagi/recent.json`). It doesn't record the contents of the models, connection details, or times. “Clear list” on the screen deletes the whole file, and if you start kasasagi with the environment variable `KASASAGI_NO_RECENT=1`, nothing is recorded. Files that are outside the folders you can open or no longer exist aren't sent to the screen.
- Backups of unsaved edits contain the whole design. The npm package keeps them in `unsaved/`, in the same folder as `recent.json`, as files that only you can read. Folders that other users have access to, links, and files owned by other users are neither read nor written. A backup contains only the design, which has to pass the same checks as a model file, the changes to be made to the record of definitions that couldn't be imported, the location and version of the file, and the time of the last edit. It doesn't contain database connection details, user names, passwords, or the token. The names of the files don't reveal the name or location of the model. The location written in a backup isn't trusted as is: it is checked against the folders you can open. If it is outside them, the screen doesn't even reveal that the backup exists. Backups are deleted when you save, when you discard them, and after 30 days. The container keeps them only in memory. If you start kasasagi with the environment variable `KASASAGI_NO_UNSAVED=1`, no backups are made.
- A backup is written under another name and replaces the previous one only after it has been written to the disk. If something stops partway, either the previous backup or the new one remains. This hasn't been tested by actually cutting the power.
- For each read or write, kasasagi opens the folder that contains the file, checks that it is the same location that was verified, and then works only inside the folder it opened. Even if the file or a folder along its path is replaced with a link after the check, nothing outside the folders you can open can be reached. This protection applies on Linux and inside the container. When you use the npm package on macOS, don't keep models in a folder that other users can write to.
- In a folder that other users can also write to (such as `/tmp`), nothing outside the folders you can open can be reached, but the model file itself may be changed by other users.
- Each file is identified by a single number. Whether you open it through a link, from a nested folder, or under a name that differs in letter case, the number is the same, and saves are done one at a time.
- The URL of the screen contains only this number, not the path of the file. The path is kept in the temporary storage of each tab, so that the same model can be opened again after a restart.

### Container

- The only things shared with the container are the folders you passed at startup, the folders that contain the files you passed (for a link, also the folder that contains the target file), and, if they exist, `~/.pgpass` and the CA certificate files.
- It runs with the permissions of the person who started it, and doesn't use privileged mode or the Docker socket.

### Commands

- The commands use the network only if you add `--db` to `compare`, `alter`, or `import`. In the container, they run in an image without the screen, and the network is unavailable unless you add `--db`.
- The model, the file to compare with, and the file that `import` reads are shared with the container as read-only. A folder is made writable only when the SQL for `--output` or the record for `--accept` is written, when `format` rewrites a model, or when `import` creates one. With `format --check`, it isn't made writable.
- Passwords and connection strings such as `postgres://…` aren't accepted as arguments. The message that refuses them doesn't show the value either.
- The host, user name, and password of the connection are never written in results, in the reasons for failures, or in the two files next to the model.
- In text that comes from databases and files, control characters and line breaks are changed to a visible form before output, so that they can't act as commands to a terminal or CI.

### Files

- Only saving on the screen and the `format` command rewrite model files. Among the commands, only `import` creates them. All of these write with the same code and follow the rules below.
- The record of definitions that couldn't be imported is written before the model, both when you save and when `import` creates a model. If the model can't be written, the record is put back as it was. If kasasagi is killed or the power goes out in between, the record may be newer than the model, but the model is never updated without the record that tells you what is missing. The exception is when you undo an import and save: if that is interrupted, you may no longer be told about the definitions that were removed from the record. When you click “Mark as handled” and similar buttons, only the record is written.
- This record contains the text of definitions read from the database. Values in that text can't be hidden, so the import result tells you to check them before you commit the file to git. Where secrets are likely and aren't needed to recreate the definition, as with connection details and function arguments, only the name is kept. The definers of views aren't kept. When the definitions are listed at the top of the DDL, line breaks and control characters are changed to a visible form, so that nothing can leave the comment and run as SQL.
- If there is a file, folder, or link with the same name, or a record for that name, `import` writes nothing. It checks before connecting to the database and again just before writing, and it doesn't overwrite anything created after that either.
- If reading a model would silently lose something in it (a property written more than once, or text that isn't valid UTF-8), it is refused as a file that can't be read. The screen and all commands read models with the same code, and that is where this is checked.
- A file is replaced only after everything has been written to a temporary file, so the original isn't damaged if saving is interrupted.
- If another program writes the file at almost the same moment as you save, in almost all cases that version isn't overwritten, and you are told that the file was changed elsewhere. The contents are checked just before the file is replaced, and checked again afterward to make sure that what was replaced is what had been checked. If it isn't, the file written by the other program is put back as it was. To make this possible, a hard link to the original file exists in the same folder while it is being saved. On disks that don't support hard links, only the check just before replacing is made. Either way, something written at the very moment the file is replaced can still be lost.
- If the file was changed elsewhere after you opened it, you are told before it is overwritten. The screen shows such changes automatically only when you have no unsaved edits, or when all you did was move tables in the diagram. If there are edits you can still redo, it waits until you choose to show the changes. Changes shown this way stay labeled until you have reviewed them. The earlier contents they are compared with are kept only in the memory of the screen, and are never written to a file.
- For a symbolic link, the target file is rewritten, and the link stays a link. A link whose target doesn't exist and a link that points back to itself are refused, not treated as “file not found”.
- If kasasagi is interrupted, it deletes unfinished temporary files before it exits. It deletes only the ones that it created itself in that run.

If you find a problem, report it as described in [Security](../../SECURITY.md).
