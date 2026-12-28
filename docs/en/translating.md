# Translating kasasagi

This page explains how to add a language to the screen, the commands, and the documentation. You don't need to translate everything at once: any text that isn't translated yet appears in English.

## Before you start

- **Someone who reads the language well has to review the translation.** Warnings about losing data matter most. We don't merge a language that nobody has been able to review, so if you can, find a second person before you start.
- Open an [issue](https://github.com/yhsgw/kasasagi/issues/new/choose) to say which language you want to add, so that two people don't do the same work.
- Languages written from right to left aren't supported yet. The diagram and the layout of the screen would need changes first.
- All you need is Docker. Get the source code, and run `./dev setup` once. The commands on this page work in the folder with the source code.

The examples below add French (`fr`). Use the language tag of your language, such as `de` or `ko`. Add a script or region only if you need to tell two versions apart, as in `zh-Hant`.

## The screen and the commands

### 1. Create the translation file

Create `src/i18n/fr.ts`. Start with a few texts. `app.languageName` is the name of the language, written in that language. It appears in the list of languages.

```ts
import type { Texts } from "./message.ts";

export const fr: Partial<Texts> = {
  "app.languageName": "Français",
  "app.save": "Enregistrer",
};
```

Copy the keys from `src/i18n/en.ts` and keep them in the same order. Translate from the English text. The Japanese file, `src/i18n/ja.ts`, decides which keys and values exist.

### 2. Register the language

| File | What to add |
|---|---|
| `src/i18n/languages.ts` | Import the file, and add `fr` to `TEXTS` |
| `src/core/schema.ts` | Add a line to `ZOD_TEXTS`. It holds the messages of the library that checks model files. If the library doesn't have your language, use its English messages: `z.locales.en().localeError` |
| `kasasagi` | Add a line for the language to `language_of` |

### 3. Translate the start script

The `./kasasagi` script has its own messages. Copy `docker/messages/en.sh` to `docker/messages/fr.sh` and translate it. All the messages have to be there, in the same order, so leave the ones you haven't translated in English.

- Write only text inside `' '`. If you need an apostrophe, use `’`, because `'` would end the text.
- `{1}` and `{2}` are the places for values. Keep them all.
- Add the new language to the list of languages in `text_bad_language`, `text_usage`, and `text_command_usage`, in the files of **every** language.

### 4. Find what is missing

This lists the texts that aren't translated yet, with the English:

```sh
./dev run node --input-type=module -e '
import { TEXTS } from "./src/i18n/languages.ts";
for (const [key, text] of Object.entries(TEXTS.en))
  if (!(key in TEXTS.fr)) console.log(key, JSON.stringify(text));
'
```

## Writing the texts

### Values

`{name}` is a place for a value, such as the name of a table. You can move it to where it belongs in your language, but keep the name as it is and don't leave any out.

### Plurals

If a text changes with a number, write one text for each form that your language has. `{count}` is the number. English has `one` and `other`; other languages have more or fewer. This shows the forms for a language:

```sh
./dev run node -p 'new Intl.PluralRules("fr").resolvedOptions().pluralCategories'
```

French has three, so write all three:

```ts
"common.tables": {
  one: "{count} table",
  many: "{count} de tables",
  other: "{count} tables",
},
```

If the text is the same for every number in your language, write a single text instead of a group.

### What to leave as it is

- SQL keywords, and the names of types and databases: `NOT NULL`, `ON DELETE`, `timestamptz`, PostgreSQL
- Commands, options, environment variables, and file names: `alter`, `--include`, `KASASAGI_LANG`, `.kasasagi.json`
- Fixed values, such as `error`, `json`, and the ids of differences
- The name kasasagi

For database terms, use the words that people who work with databases in your language actually use. The official documentation of each database is a good reference if it has been translated. Use the same word for the same thing everywhere. When a text mentions a button or field, write its name exactly as it appears on the screen.

### Warnings

Don't make a warning weaker than the English. If the English says that data **will be lost**, don't write that it might be. Keep every condition and every consequence, even if the text gets longer.

### What you can't write

The tests reject these:

- Code. A translation file contains only text and groups of plural forms
- `{` or `}` other than the places for values
- Control characters and invisible formatting characters
- Line breaks, except in the few texts that have them in English too
- Lines that start with `::` or `##[`, because CI services treat them as commands
- Empty texts

Bold text and links aren't written in translations. HTML tags appear as they are.

## Checking the translation

1. Run `./dev fast`. It checks the keys, the values, the plural forms, and the characters.
2. Run `./dev start`, open the screen, and choose the language in the list at the bottom left. Go through every dialog and every tab of the editor. Make sure that no text is cut off, including when the window is about 1,024 pixels wide.
3. Check the messages of the commands and the start script:

   ```sh
   ./dev run node src/cli/main.ts check --lang fr examples/shop.kasasagi.json
   ./kasasagi --help --lang fr
   ```

4. Run `./dev test-e2e english.spec.ts`. It opens the main screens in every language, and fails if more text is cut off than in Japanese.
5. Run `./dev check`, which runs all the tests, before you open a pull request.

In the pull request, say who has reviewed the translation, and which parts are still in English.

## The documentation

You can add a language to the screen and the commands without translating the documentation. If you do translate it, translate from English and put the files here:

| English | French |
|---|---|
| `README.md` | `README.fr.md` |
| `docs/en/usage.md` | `docs/fr/usage.md` |
| `docs/en/databases/mysql.md` | `docs/fr/databases/mysql.md` |

- Link to documents in your language where they exist, and to the English ones otherwise. The tests find broken links, including links to headings.
- Unless you have made your own screenshots, link to the ones in `docs/en/images/`.
- Add a link to your version at the top of the English document.

When a document is ready, record which version of the English it was translated from:

```sh
./dev run node scripts/translations.ts --accept fr
```

This updates `docs/translations.json` for all the documents in that language, so first bring them all up to date. If the English changes later, `./dev run node scripts/translations.ts` lists the documents that need another look. The tests don't fail because of that.
