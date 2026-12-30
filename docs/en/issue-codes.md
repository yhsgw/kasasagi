# Issue codes

**English** | [日本語](../issue-codes.md)

These are the values of `code` in the JSON output of `check --format json` and other commands. For the format of the JSON, see [Commands](commands.md#json-for-errors-and-warnings).

- A `code` means the same thing for every database that kasasagi supports. `message` gives the reason in detail, including anything specific to the database.
- Depending on the database and the design, the same `code` can be an error or a warning. Check `severity` to tell them apart.
- **More codes may be added.** If a program meets a `code` it doesn't know, it should carry on and rely on `severity` and `message`.
- Names and meanings don't change. If they ever have to, `outputVersion` in the JSON goes up.

## Files that can't be read

| `code` | Meaning |
|---|---|
| `notJson` | The file can't be read as JSON. `line` and `column` show where |
| `notUtf8` | The file contains text that isn't valid UTF-8. `line` and `column` show where. Open the file in its original encoding, and then save it as UTF-8 |
| `notModel` | The file is JSON, but not a kasasagi model (`"format": "kasasagi"` is missing) |
| `newerFormatVersion` | The file uses a newer format than this version of kasasagi supports. Update kasasagi |
| `invalidFormatVersion` | `formatVersion` isn't an integer, or doesn't fit the database and whether the model has views |
| `unknownDatabase` | The value of `database` isn't supported |
| `missingProperty` | A required property is missing. `pointer` shows the object it belongs in |
| `unknownProperty` | There is a property that kasasagi doesn't know: a typo, or an option that this database doesn't have. `allowed` lists the names you can use there |
| `duplicateProperty` | The same property is written more than once in one `{ }`. `line` and `column` show the second one, and any after it. Decide which one to keep, and delete the other |
| `invalidValue` | The value has the wrong type or isn't one of the allowed values |

## References and combinations

| `code` | Meaning |
|---|---|
| `unknownTable` | A relationship or `layout` refers to a table that doesn't exist |
| `unknownColumn` | A key, index, relationship, or similar refers to a column that doesn't exist |
| `unknownDomain` | A column refers to a domain that doesn't exist |
| `repeatedColumn` | A key or index lists the same column more than once |
| `typeOrDomainRequired` | A column has both `type` and `domain`, or neither. It needs exactly one |
| `foreignKeyColumnCountMismatch` | The two sides of a relationship have different numbers of columns |
| `invalidViewOption` | A view has an option that is allowed only in regular views, or only in materialized views |

## Names

| `code` | Meaning |
|---|---|
| `invalidName` | The name is empty or contains characters that can't be used |
| `reservedName` | The name is reserved by the database |
| `nameTooLong` | The name exceeds the limit of the database. PostgreSQL cuts it off |
| `duplicateName` | The name is already used. `pointer` shows one of the duplicates |
| `nameDiffersOnlyInCase` | Another name differs only in case. Depending on the database settings, they may conflict |

## Columns and types

| `code` | Meaning |
|---|---|
| `noColumns` | The table has no columns |
| `noPrimaryKey` | The table has no primary key |
| `invalidType` | The type doesn't exist in this database, or is written incorrectly |
| `notBuiltInType` | The type isn't built into the database. An extension or something else must provide it first |
| `typeRequiresNewerVersion` | The type exists only in the newer of the supported database versions |
| `textConvertedToNumber` | With this type, SQLite converts strings of digits to numbers |
| `notNullNotAllowed` | The column is NOT NULL, but its type doesn't allow that |

## Defaults and auto-increment

| `code` | Meaning |
|---|---|
| `invalidDefault` | The default isn't a single expression, so it can't be included in the DDL |
| `identityWithDefault` | An auto-increment column also has a default |
| `invalidIdentityType` | The type can't be used for auto-increment |
| `identityNotKey` | An auto-increment column isn't part of a key in the way that the database requires |
| `multipleIdentities` | The table has more than one auto-increment column |
| `invalidOnUpdateTimestamp` | The type doesn't allow `ON UPDATE CURRENT_TIMESTAMP`, or the precision differs from the type |

## Limits

| `code` | Meaning |
|---|---|
| `tooManyColumns` | The table or view has too many columns |
| `tooManyKeyColumns` | The key or index has too many columns |
| `tooManyClusteringColumns` | There are too many clustering columns |
| `tooManyForeignKeys` | The table has too many foreign keys |
| `commentTooLong` | The logical name and the comment are too long together |
| `rowTooLarge` | The row size exceeds the limit of the database |
| `keyTooLong` | The key or index exceeds the size limit of the database |
| `queryTooLong` | The SELECT statement of the view is too long |

## Keys and foreign keys

| `code` | Meaning |
|---|---|
| `invalidKeyColumnType` | The type can't be used in a primary key, unique constraint, index, or foreign key |
| `indexCoversPrefixOnly` | The index will cover only a prefix of the column |
| `referenceNotKey` | The referenced columns aren't a primary key or unique. In BigQuery, they must be the primary key |
| `referenceOrderMismatch` | The referenced columns are in a different order from the key |
| `unsupportedSelfReference` | The table references itself in a way that the database doesn't allow |
| `incompatibleTypes` | The types of the parent and child columns don't fit, so the foreign key can't be created |
| `differentTypes` | The foreign key can be created, but the parent and child columns have different types |
| `setNullOnNotNull` | SET NULL is specified, but a child column is NOT NULL |
| `setDefaultWithoutDefault` | SET DEFAULT is specified, but a child column has no default |
| `setDefaultUnsupported` | SET DEFAULT doesn't work in foreign keys in this database |

## Not included in the DDL

| `code` | Meaning |
|---|---|
| `notInDdl` | The database has no such feature, so it isn't included in the DDL |

## Partitioning and clustering

| `code` | Meaning |
|---|---|
| `invalidPartition` | The partition expression has a form that can't be used, or refers to a column that doesn't exist or has the wrong type |
| `invalidClusteringColumnType` | The type can't be used for clustering |

## Views

| `code` | Meaning |
|---|---|
| `invalidQuery` | The SELECT statement can't be read as a single query |
| `viewCycle` | The view reads itself, directly or through other views |
| `unknownSource` | The SELECT statement reads a table or view that isn't in the model |
| `unknownSourceColumn` | The SELECT statement uses a column that the table or view doesn't have |
| `selectStar` | The SELECT statement contains `*`, so its output columns aren't fixed |
| `viewColumnCountMismatch` | The number of listed columns differs from what the SELECT statement outputs |
| `viewColumnNameMismatch` | The name of a listed column differs from what the SELECT statement outputs |
| `duplicateOutputColumn` | The SELECT statement outputs more than one column with the same name |
| `checkOptionNotAllowed` | The view isn't updatable, but has `WITH CHECK OPTION` |
| `readsEmptyView` | Creating the view will fail because it reads a materialized view that is created without data |
| `unqualifiedSource` | In a BigQuery view, the SELECT statement leaves out the name of the dataset |
| `notAllowedInMaterializedView` | The SELECT statement uses something that a materialized view can't read |
| `notIncrementallyRefreshable` | The SELECT statement can't be refreshed incrementally |
| `invalidStaleness` | The maximum staleness (`stalenessMinutes`) is out of range, or is required but missing |
| `previewFeature` | The view uses a BigQuery preview feature |
