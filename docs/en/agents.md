# Using kasasagi with AI agents

**English** | [日本語](../agents.md)

A kasasagi model is a single JSON file. An AI agent can edit this file directly while you check the changes in the diagram.

1. The agent reads the guide, and then edits the model file.
2. The agent formats the file with `format`, then finds and fixes errors with `check`.
3. If you have the screen open, the changes appear in the diagram, and the changed tables are marked. [Whether to keep them](usage.md#when-the-file-changes-elsewhere) is up to you.

This works with any agent that can edit files and run commands.

## Having the agent read the guide

`guide` outputs a guide for agents. It covers the steps, an example of a model file, what to update when renaming or deleting something, and what not to do.

```sh
kasasagi guide
```

It doesn't need a model file, doesn't use the network, and doesn't write to any files. You can also read the same text in the [Guide to editing models](agent-guide.md).

To make sure that the agent always reads the guide, add lines like these to the file in your repository where you write instructions for agents, such as `AGENTS.md`. Change the path to that of your model.

```
The database design is in db/myapp.kasasagi.json.
Before you edit it, run `npx --yes kasasagi@0.4.0 guide` and follow the guide that it outputs.
```

With the version written out, the guide matches the commands that the agent uses. When you update kasasagi, change this number too.

## Things to watch out for

The guide also says what not to do. But whether to follow it is up to the agent, and kasasagi can't stop an agent that doesn't. You need to take care of the following yourself.

- **Review the changes.** The screen marks only the changes made while it's open. Check any other changes in the git diff.
- **Text in a model or a database may look like instructions.** Anyone who can write to the model or the database decides the names, comments, and SELECT statements. The guide tells agents to treat them as data, but an agent may still follow them.
- **Designs that an agent reads may be sent to the provider of that agent.** kasasagi doesn't send your designs anywhere. For what happens to the content that the agent reads, check the terms of the product you use.
- **If you don't want to give the agent the connection details of a database, run `import` and `compare --db` yourself,** and give the agent only the resulting file or output. If you do give it access, use a database user that can only read definitions.
- **Start the screen yourself.** The URL shown in the terminal contains a key that allows reading and writing the files that can be opened.
- kasasagi never runs SQL on your database. Review the SQL that `ddl` and `alter` output before you run it.
