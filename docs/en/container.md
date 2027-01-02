# Running in a container

**English** | [日本語](../container.md)

When you run kasasagi in a Docker container, it can read and write only the folders and other items that you pass at startup. Choose this if you want to keep it isolated from the rest of your files. [Design and security](design.md#differences-between-npm-and-the-container) explains how the protection differs.

The screen and the commands work in the same way as in the npm package. In the [usage guide](usage.md) and [Commands](commands.md), read `kasasagi` as `./kasasagi`. This page covers what is different.

## Getting started

You need git and Docker. On Linux, use Docker Engine. On macOS, use Docker Desktop or similar. You don't need Node.js.

```sh
git clone https://github.com/yhsgw/kasasagi.git
cd kasasagi
./kasasagi examples/en/library-views.kasasagi.json
```

The first time, the image is built, which can take a few minutes. The first time you use a command such as `check`, the image for the commands is built too.

## Starting from any folder

In a folder that is in your `PATH`, create a link to `kasasagi`.

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/kasasagi" ~/.local/bin/kasasagi   # Run this in the folder you cloned
```

If `~/.local/bin` is in your `PATH`, you can start kasasagi from any folder with `kasasagi myapp.kasasagi.json`. Copying only the `kasasagi` file doesn't work. Use a link. If you have also installed the npm package, the one that comes first in `PATH` runs.

## Differences from the npm package

| | Container | npm package |
|---|---|---|
| Files you can open from the screen | Only those in the folders you passed, and in the folders that contain the files you passed | The same, plus those in your home folder |
| Recent files | Not recorded, and not shown on the screen | Shown on the screen |
| [Backups of unsaved edits](usage.md#restoring-unsaved-edits) | Kept only in memory, and lost when the container stops | Kept in files that only you can read |
| Databases on the same computer | [You need an option or a different host](#databases-on-localhost) | You can connect as usual |
| CA certificates and `~/.pgpass` | Shared with the container as read-only | Read directly |
| `--version` | Not available. To check the version, look at the commit with `git log -1` | Available |

If you pass your home folder, all of it becomes visible to the container. kasasagi tells you about this at startup. We recommend that you pass only the folders you use.

Links inside a folder that use an absolute path (one that starts with `/`) aren't listed, even if they point to somewhere you can open. Pass the target file or folder instead.

To open a model in another folder, start kasasagi with that folder in another terminal. A different port is chosen automatically. When you save your edits after a restart, also pass the folder that contains the model.

## Databases on localhost

From inside the container, you can't connect to a database on the same computer without an extra step.

- **Linux**: Start kasasagi with `--local-db`, and specify `localhost` as the host. The container then has direct access to the network of the computer that kasasagi runs on, so add this option only when you need it.
- **macOS**: Start kasasagi without the option, and specify `host.docker.internal` as the host.

The same applies to `compare --db`, `alter --db`, and `import --db`. Set the environment variables as follows:

```sh
PGHOST=localhost ./kasasagi compare myapp.kasasagi.json --db --local-db   # Linux
PGHOST=host.docker.internal ./kasasagi compare myapp.kasasagi.json --db   # macOS
```

## Updating and uninstalling

To get a new version, run `git pull`, and then start kasasagi again. When you no longer need it, delete the folder, the Docker images `kasasagi:local` and `kasasagi-cli:local`, and the link in your `PATH` if you created one.

For the steps to use it in CI, see the [CI guide](ci.md#running-in-a-container).
