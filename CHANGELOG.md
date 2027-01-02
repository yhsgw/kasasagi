# Changelog / 変更履歴

What changed for users in each version. From 0.2.0 on, each version is described in English and then in Japanese. While the version is `0.x`, the middle number goes up for changes that affect how you use kasasagi (arguments, exit codes, the file format, or the supported Node.js versions), and the last number for other changes.

利用者から見て変わったことを、版ごとに書きます。`0.x` の間は、使い方が変わる変更(引数、終了コード、保存形式、対応する Node.js)で真ん中の数字を、ほかの変更で最後の数字を上げます。

## 0.4.4(unreleased / 未公開)

### English

This version mainly fixes cases where your edits could be lost, or where names and values could change without you noticing. It also keeps a record of definitions that couldn't be imported.

#### Unsaved edits can be restored

- If your browser, kasasagi, or your computer stops before you save, you can now get your edits back. The next time you open the model, you see how your unsaved edits differ from the current file, and choose to restore them, discard them, or decide later. The same happens after you reload the tab. Nothing is written to your file until you save, and if it was changed elsewhere, you are asked which version to keep. Edits are backed up about a second after you pause, or about every 5 seconds while you keep editing, so the last few seconds may be missing. Text you haven't confirmed and the undo history aren't backed up.
- **This means that a copy of your design, including table names and comments, is kept outside your model file until you save or discard the edits.** Copies that are left are deleted at startup once 30 days have passed since the last edit. They are kept in files that only you can read, and don't include database connection details, user names, or passwords. In the container, they are kept only in memory. To turn this off, start kasasagi with the environment variable `KASASAGI_NO_UNSAVED=1`. [How backups work and where they are kept](docs/en/usage.md#restoring-unsaved-edits)
- If you moved or renamed the file, you can find the edits under “Unsaved edits” in “Open a model”.

#### Definitions that couldn't be imported are no longer forgotten

- Definitions that the diagram can't show, such as CHECK constraints, partial indexes, and triggers, are now kept in a file next to the model when you save an imported model or run the `import` command: `myapp.kasasagi-not-imported.json`. “Generate DDL” lists what the DDL doesn't include, and the same list is at the top of the DDL. Before, you saw the list only right after the import. When you have added a definition yourself or don't need it, click “Mark as handled” to remove it from the list. [About the record](docs/en/usage.md#record-of-definitions-that-couldnt-be-imported)
- **The record contains the text of these definitions exactly as it is in the database. Before you commit it to git, check that the definitions don't contain secrets.** Database connection details and the user name and password used to connect aren't recorded.
- If you imported your model with an earlier version, there is no record yet, and nothing changes until you create one. To create it, compare the model with the database or an exported file, and click “Create the record”. If the database has changed since the import, you can bring the record up to date in the same place.
- If there is a record with definitions that aren't marked as handled, the output of the `ddl` command now starts with the list as SQL comments, and the number is written to standard error. If the record can't be read, `ddl` outputs nothing and exits with 2. `check` shows the number of these definitions, also as `notImported` in its JSON. Apart from the unreadable record, the exit codes haven't changed.
- The `import` command now creates the record as well as the model, and adds `notImportedFile` to its JSON. If a record for that name already exists, it creates nothing and exits with 2.
- “Save as” and drafts for another database copy the record to the new file. If you move or rename a model file yourself, do the same with the record. To leave room for the name of the record, names of new models can now be up to 4 bytes shorter: about 210 letters and digits.
- kasasagi now also tells you about more kinds of definitions that were left out without any notice. In PostgreSQL, these include privileges, extensions, index collations, disabled triggers, and publications. In MySQL and MariaDB, they include table collations that differ from the database default and the number of tables that have privileges, and in MySQL also SRIDs specified on columns. They are listed when you import or compare, and kept in the record and at the top of the DDL. They don't change the results or exit codes of `import` and `compare`. Who has the privileges is never shown. [What is listed, and what isn't](docs/en/usage.md#what-isnt-imported)
- In MySQL and MariaDB, if the database user can't see triggers, events, or functions, importing and comparing now say that these weren't checked. In MariaDB, the same goes for `WITHOUT OVERLAPS`, for tables that have an application-time period. Because there may or may not be any, they are counted separately from the definitions that couldn't be imported. In the JSON of `check`, their number is `unchecked` in `notImported`. Before, they were left out without any notice.
- In MySQL and MariaDB, the SQL for exporting the definitions to a file has changed. Files exported with the earlier SQL can still be read, but what the earlier SQL didn't check is listed as “Not checked”. To check it, export again with the SQL now shown on the screen.
- In MySQL, if a short time limit for queries (`max_execution_time`) was set, kasasagi could import definitions that had been cut off partway, with keys and relationships missing. If the limit is reached, kasasagi now tells you that it timed out instead of importing them.

#### Your edits and typed text are no longer lost

- If you edit the diagram or type in a field while the file is being reloaded, the reload is canceled and your edits and text stay, including text that couldn't be accepted. Before, they could disappear when the reload finished. A message above the diagram tells you that the file was changed elsewhere. This also applies if you choose “Discard my edits and reload”, and then close the dialog and continue editing before the file has loaded.
- When the file changes elsewhere while there are edits you can still redo, the diagram no longer updates by itself. You get a message instead. Before, if you undid your way back to the saved state, the changes came in a moment later and you could no longer redo your edits. To bring the changes in, click “Update the diagram” in the message. If you have nothing to save at that point, `Ctrl+S` shows the same message and doesn't ask which version to keep.
- Your browser now asks for confirmation before you reload or close the tab if you have typed something that isn't confirmed yet. This includes text that couldn't be accepted, such as a name that is already in use. Before, it asked only if you had unsaved edits. It doesn't ask if you have put the original text back.
- If you close the import dialog while it is still reading, the diagram is no longer replaced when the reading finishes.
- If you type only a comment in a blank row between columns and press `Tab`, the cursor now moves to the next blank row. Before, it was lost, and nothing you typed next went in.

#### Names and values no longer change without you noticing

- After “Undo” or “Redo” adds or removes rows, what you type next now goes into the row you were in. Before, the cursor could end up in the row above or below, so the text you typed renamed a different column or changed its value. This also happened with unique constraints, indexes, and the columns of views. If the row you were in is itself removed, the cursor moves to the row that takes its place, shown with an outline. Typing there changes nothing, and `Tab` takes you to its fields.
- A name that couldn't be used is no longer applied later. Before, if the name had become available in the meantime, moving a column with `Alt+↑` or `Alt+↓`, “Undo”, or “Redo” could rename a column that you hadn't touched. The text now stays in its field until the cursor is back in that field.
- Text that couldn't be accepted now stays with the item you typed it for, even when you reorder or insert rows. Before, if you deleted a row, the text could move to the same field in the next row, and you couldn't save until you canceled it there. Text that was discarded by “Undo” no longer comes back with “Redo”.
- If you type a name or value that can't be used and save right away, the model is no longer saved with the old value. You now see the reason, and the cursor returns to the field. “Save as” does the same while such text remains.
- If you type a name in a blank row between columns and then click something in a row below it, the click now affects the row you clicked. Before, the rows moved down by one at that moment, so the click affected the row above. For example, “Delete” could delete the wrong column. To keep adding columns in the same place, press `Enter` as before.
- A blank row between columns now stays where you put it. Before, if a column above it was deleted or added, by you, by “Undo”, or by a change made elsewhere, the row could end up below a different column, and the new column went there. If the column just above the row is deleted, the row stays in the same place. If you move that column, the row moves with it. If you reload the file, the blank row closes.
- When you move a column with its “↑” or “↓” button, or with `Alt+↑` or `Alt+↓`, the cursor now stays with that column. You can press `Enter` repeatedly on “↑” or “↓” to move the same column to the top or bottom. Before, the cursor stayed in the same place in the table, so the next `Enter` moved a different column. With `Alt+↑` or `Alt+↓`, the cursor could move to a blank row open between columns, and what you typed next became a new column.
- While you are checking the columns read from a SELECT statement, keys such as `Ctrl+Z`, `Ctrl+Shift+Z`, and `Delete` no longer change the diagram behind the dialog. Before, undoing the edit to the statement there and then accepting the columns left the view with the old statement and the new columns. To undo, close the dialog first. In the name fields of the dialog, `Ctrl+Z` still undoes what you typed.
- While you are choosing the database for a new model, `Ctrl+S` no longer saves the file. Before, the file could be saved with a different database from the one shown on screen.

#### When the file is changed elsewhere

- If another program writes the file at almost the same moment as you save, its changes are now almost always noticed instead of being overwritten. You are asked which version to keep, as when the file was changed earlier. Before, changes written while the save was in progress were lost. The larger the model, the more likely this was. The `format` command and the record of reviewed items are protected in the same way. A change written at the very moment the file is replaced can still be lost.
- “Overwrite with my version” now replaces only a version whose differences you have been shown. Before, someone else's changes could be overwritten without ever being shown to you. This could happen if the file couldn't be read when the dialog opened and was fixed afterwards, or if the file changed again and you clicked before the new list appeared. Now, if the file has become readable, you see the differences first, and the button can't be clicked while the file is being read or compared. If the versions can't be compared because the database type changed, you can still overwrite after seeing that message, as before.
- While “Overwrite with my version” is saving, you can no longer choose “Discard my edits and reload”. Before, choosing it could leave the diagram different from the file.
- If text that couldn't be accepted remains in a field, “Overwrite with my version” now closes the dialog and returns you to that field. Before, the overwrite was refused but the dialog stayed open in front of the field.
- “Discard my edits and reload” now also discards all text that hasn't been confirmed. Before, text that couldn't be accepted could stay in the editor, and you couldn't save or see later changes to the file until you canceled it.
- If the file was rewritten elsewhere without any change to the diagram, such as an extra blank line, and you press `Ctrl+S` right away with nothing unsaved but the positions of tables, the model is now saved without asking which version to keep. If anything in the diagram was changed, you are asked as before, and nothing is overwritten.
- When you compare a SELECT statement side by side, keys such as `Ctrl+Z` no longer change the diagram behind the dialog, and `Esc` closes only that comparison. Before, the undo went through while the statements on screen stayed the same, and `Esc` also closed the dialog behind it.
- With a large model, the screen no longer stops for a moment every second or so while the message about a file changed elsewhere is shown. With 1,000 tables, it used to stop for about 0.14 seconds each time.

#### Other fixes

- If you type a name that can't be used and then click a button or checkbox in a row below it, the click now works. Before, the reason appeared while you were pressing and moved the rows down, so the click had no effect. The reason now appears when you release.
- The “Not saved” message, shown when a field contains text that can't be used, now goes away once you cancel, correct, or discard that text. Before, it stayed until you closed it or made another edit.
- If a MariaDB database has a table that links to another database, and that database can't be read, importing and comparing now say so. The message no longer includes connection details of the other database. Before, if the other database refused the login, the message said that your own user name or password was wrong.
- If you choose a domain for a column whose type couldn't be accepted, the text left in the “Type” field is now discarded. Before, if the domain had the same type as the column, the text stayed in a field that you could no longer edit, and you couldn't save.
- If you close the “Save as” dialog while it is saving, or the “Open a model” dialog while it is creating a model, and open another dialog, that dialog no longer closes by itself when the work finishes.

### 日本語

この版では、編集が失われたり、名前や値が知らないうちに変わったりする不具合を、中心に直しました。取り込めなかった定義も、記録に残すようにしました。

#### 保存していない編集を、戻せるようにしました

- 保存する前に、ブラウザ、kasasagi、PC が止まっても、編集を戻せます。次に同じモデルを開くと、保存していない編集と今のファイルの違いが出て、戻すか、捨てるか、あとで決めるかを選べます。タブを読み直したときも同じです。保存するまで、ファイルには何も書きません。ファイルがほかで変わっていたら、保存するときに、どちらの内容を残すかを尋ねます。控えを残すのは、編集の手が止まって 1 秒ほどあとか、編集を続けている間はおよそ 5 秒ごとなので、最後の数秒の編集は戻らないことがあります。確定していない文字と、「元に戻す」の履歴は残りません。
- **このため、保存するか捨てるまで、テーブル名やコメントを含む設計の写しが、モデルのファイルとは別の場所に残ります。** 残ったものは、最後の編集から 30 日を過ぎると、次に起動したときに消えます。本人だけが読めるファイルに置き、DB の接続先、ユーザー名、パスワードは入れません。コンテナでは、メモリにだけ置きます。止めるには、環境変数 `KASASAGI_NO_UNSAVED=1` を付けて起動します。[控えの残し方と置き場所](docs/usage.md#保存していない編集を戻す)
- 移したか改名したファイルの編集は、「モデルを開く」の「保存していない編集」から戻せます。

#### 取り込めなかった定義を、あとからも確かめられるようにしました

- CHECK 制約、部分インデックス、トリガーなど、図にできなかった定義を、モデルの隣のファイル `myapp.kasasagi-not-imported.json` に残します。取り込んだモデルを保存したときと、`import` コマンドで作ったときに書きます。「DDL を作る」に、DDL に含まれないものの一覧が出て、DDL の先頭にも同じ一覧が入ります。これまでは、取り込んだ直後にしか見られませんでした。自分で足したものや要らないものは、「対応済みにする」で一覧から外せます。[記録の説明](docs/usage.md#取り込めなかったものの記録)
- **記録には、定義の文が、DB に書かれたまま入ります。git に入れる前に、秘密の値がないか確かめてください。** DB の接続先と、接続に使う利用者名とパスワードは入れません。
- 前の版で取り込んだモデルには記録がなく、作るまでは何も変わりません。DB か、書き出したファイルと比べて「記録を作る」を押すと、作れます。取り込んだあとで DB が変わったときも、同じ所で記録を新しくできます。
- 対応済みでない定義が記録にあると、`ddl` コマンドの出力の先頭に、一覧が SQL のコメントで入り、件数が標準エラーに出ます。記録を読めないときは、何も出さずに 2 で終わります。`check` は件数を出し、JSON には `notImported` が付きます。記録を読めないときの `ddl` のほかは、終了コードは変わりません。
- `import` コマンドは、モデルと一緒に記録も作り、JSON に `notImportedFile` が付きます。その名前の記録がすでにあると、何も作らずに 2 で終わります。
- 別名で保存したときと、別の DB の下書きを作ったときは、記録も写します。モデルのファイルを自分で移すか名前を変えるときは、記録も同じようにしてください。記録の名前が入るように、新しく作るモデルの名前の長さの上限が、4 バイト短くなりました(英数字で 210 文字ほど)。
- これまで何も知らせずに落としていた定義のうち、より多くの種類を知らせるようにしました。PostgreSQL では、権限、拡張、インデックスの照合順序、無効にしたトリガー、パブリケーションなどです。MySQL と MariaDB では、データベースの既定と違うテーブルの照合順序と、権限の付いたテーブルの数などで、MySQL ではカラムに指定した SRID も知らせます。取り込みと比較の一覧に出し、記録と DDL の先頭にも入れます。`import` と `compare` の結果と終了コードは変わりません。権限が誰に付いているかは出しません。[一覧に出るものと、出ないもの](docs/usage.md#取り込まれないもの)
- MySQL と MariaDB で、DB の利用者にトリガー、イベント、関数を見る権限がないとき、調べていないことを、取り込みと比較で知らせます。MariaDB では、期間のあるテーブルの `WITHOUT OVERLAPS` も同じです。あるかどうか分からないので、取り込めなかった定義とは分けて数えます。`check` の JSON では、`notImported` の `unchecked` に数が入ります。これまでは、何も知らせませんでした。
- MySQL と MariaDB で、定義をファイルに書き出す SQL が変わりました。前の SQL で書き出したファイルも読めますが、前の SQL で調べていなかったものは「調べていないもの」と出ます。調べるには、今の画面に出る SQL で書き出し直してください。
- MySQL で、問い合わせの時間の上限(`max_execution_time`)が短く決めてあると、途中で切れて、キーやリレーションの抜けた定義を、そのまま取り込むことがありました。上限に達したときは、取り込まずに、時間内に終わらなかったことを知らせます。

#### 編集と、打った文字が消えないようにしました

- ファイルを開き直している間に、図を編集するか、欄に文字を打ったら、開き直すのをやめて、編集と文字を残します。使えなくて断られた文字も残ります。これまでは、読み終えたときに消えることがありました。ファイルがほかで変更されていることは、図の上で知らせます。「こちらの編集を捨てて、読み込み直す」を選んだあと、読み終える前に画面を閉じて編集を続けたときも同じです。
- 「やり直す」で戻せる編集がある間は、ファイルがほかで変わっても、図に自動では反映せずに知らせます。これまでは、保存したときの内容まで元に戻すと、すぐにほかの変更が入り、自分の編集をやり直せなくなっていました。ほかの変更を入れるときは、知らせの「図に反映する」を押してください。このとき保存するものがなければ、`Ctrl+S` を押しても、どちらの内容を残すかは尋ねず、同じ知らせを出します。
- 欄に打って、まだ確定していない文字があるときも、タブを読み直すか閉じる前に、ブラウザの確認が出ます。すでにある名前など、使えなくて断られた文字も含みます。これまでは、保存していない編集があるときだけでした。元と同じ文字に戻したときは出ません。
- 取り込みの画面を、読んでいる途中で閉じたら、読み終えても図を置き換えません。
- カラムの間に差し込んだ空の行で、コメントだけを打って `Tab` を押すと、次の空の行へ移ります。これまでは、カーソルがどこにもなくなり、続けて打っても入りませんでした。

#### 名前や値が、知らないうちに変わらないようにしました

- 「元に戻す」や「やり直す」で行が増えたり減ったりしても、続けて打った文字は、カーソルのあった行に入ります。これまでは、カーソルが上か下の行に移り、続けて打った文字で、別のカラムの名前や値が変わることがありました。ユニーク制約、インデックス、ビューのカラムでも同じです。カーソルのあった行そのものが消えたときは、同じ所に来た行が枠で示されます。そのまま打っても何も変わらず、`Tab` を押すと、その行の欄に入れます。
- 使えなくて断られた名前が、あとから確定することはなくなりました。これまでは、その名前が使えるようになったあとで、`Alt+↑` や `Alt+↓` で行を動かしたり、「元に戻す」や「やり直す」を使ったりすると、触っていないカラムの名前が変わることがありました。文字は、カーソルがその欄に戻るまで、そのまま残ります。
- 断られた文字は、行を並べ替えたり差し込んだりしても、打った項目だけに残ります。これまでは、行を削除すると次の行の同じ欄に移り、そこで取り消すまで保存できないことがありました。「元に戻す」で消えた文字は、「やり直す」でも戻りません。
- 使えない名前や値を打ってすぐに保存したとき、古い値のまま保存していたのを直しました。保存せずに理由を示し、その欄に戻ります。断られた文字が残っている間は、「別名で保存」でも同じです。
- カラムの間に差し込んだ空の行に名前を打ち、そのまま下の行を押したとき、押した行に効きます。これまでは、その瞬間に行が 1 つずつ下にずれ、1 つ上の行に効いていました。たとえば「削除」を押すと、違うカラムが消えることがありました。同じ所に続けて足すときは、これまでどおり `Enter` を押してください。
- カラムの間に差し込んだ空の行は、選んだ所に残ります。これまでは、上のカラムが増えたり減ったりすると、自分で削除したときも、「元に戻す」やほかの変更の反映によるときも、別のカラムの下にずれ、そこに新しいカラムが入ることがありました。すぐ上のカラムを削除しても、空の行は同じ所に残ります。すぐ上のカラムを動かすと、空の行も付いていきます。ファイルを読み込み直すと、空の行は閉じます。
- カラムを「↑」や「↓」のボタンか、`Alt+↑` や `Alt+↓` で動かしたとき、カーソルがそのカラムに付いていきます。「↑」や「↓」で `Enter` を続けて押すと、同じカラムを端まで動かせます。これまでは、カーソルが表の同じ所に残り、次に `Enter` を押すと別のカラムが動いていました。`Alt+↑` や `Alt+↓` では、間に差し込んだ空の行にカーソルが移り、続けて打った文字が新しいカラムになることがありました。
- SELECT 文から読み取ったカラムを確かめている間は、`Ctrl+Z`、`Ctrl+Shift+Z`、`Delete` などのキーが、後ろの図に効きません。これまでは、そこで文の編集を元に戻してからカラムを入れると、前の文に新しいカラムが入っていました。元に戻すときは、先に画面を閉じてください。画面の中の名前の欄では、`Ctrl+Z` は今までどおり、打った文字を戻します。
- 新しいモデルの DB を選んでいる途中は、`Ctrl+S` を押しても保存しません。これまでは、画面に出ている DB と、ファイルに書かれた DB が食い違うことがありました。

#### ファイルがほかで変更されたとき

- 保存とほぼ同時に、ほかのプログラムがファイルを書いても、ほとんどの場合、上書きせずに気づくようにしました。前からほかで変更されていたときと同じように、どちらの内容を残すかを尋ねます。これまでは、保存している間に書かれた変更が失われていました。大きなモデルほど、保存に時間がかかるので、起きやすくなっていました。`format` コマンドと、確認済みの記録も同じです。ファイルを置き換えるのとほぼ同じ瞬間に書かれた変更は、今も失われることがあります。
- 「こちらの内容で上書きする」で上書きするのは、違いを見せた版だけにしました。これまでは、ほかの人の変更を、一度も見せないまま上書きしてしまうことがありました。画面を開いたときに読めなかったファイルが、そのあとで直っていた場合と、ファイルがもう一度変更され、新しい一覧が出る前に押した場合です。これからは、読めるようになっていれば、先に違いを見せます。ファイルを読んでいる間と比べている間は、ボタンを押せません。DB の種類が変わって比べられないときは、これまでどおり、そのことを見たあとで上書きできます。
- 「こちらの内容で上書きする」で保存している間は、「こちらの編集を捨てて、読み込み直す」を押せません。これまでは、押すと、図とファイルの内容が食い違うことがありました。
- 断られた文字が欄に残っているときに「こちらの内容で上書きする」を押すと、画面を閉じてその欄に戻ります。これまでは、上書きを断っても画面が開いたままで、直す欄に戻れませんでした。
- 「こちらの編集を捨てて、読み込み直す」を選んだら、まだ確定していない文字もすべて捨てます。これまでは、断られた文字が編集欄に残り、取り消すまで、保存も、そのあとのほかの変更の反映もできないことがありました。
- ファイルがほかで書き直されても、末尾の空行など、図の変わらない違いだけのときは、そのすぐあとに `Ctrl+S` を押しても、どちらの内容を残すかを尋ねずに保存します。保存していない編集がないときと、図の配置だけを変えていたときです。図が変わる違いがあれば、これまでどおり、上書きせずに尋ねます。
- SELECT 文の違いを「並べて見る」で開いている間は、`Ctrl+Z` などのキーが後ろの図に効かず、`Esc` はその画面だけを閉じます。これまでは、編集が元に戻っても、並べた文は前のままでした。`Esc` では、後ろの画面も一緒に閉じていました。
- 大きなモデルで、ファイルがほかで変更されたという知らせが出ている間、約 1 秒ごとに画面が一瞬止まっていたのを直しました。1,000 テーブルでは、そのたびに約 0.14 秒止まっていました。

#### ほかの直し

- 使えない名前を打ったまま、下の行のボタンやチェックを押しても、押したことが効くようにしました。これまでは、押している間に理由の文が出て下の行がずれ、効きませんでした。理由の文は、離したときに出ます。
- 欄に使えない文字が残っているときに保存すると出る「保存していません。」の知らせは、その文字を取り消すか、打ち直すか、捨てると、消えるようにしました。これまでは、閉じるか、次に編集するまで残っていました。
- MariaDB に、別の DB につなぐテーブルがあり、つなぐ先を読めないとき、取り込みと比較で、そのことを知らせるようにしました。つなぐ先の接続の情報は、文に出しません。これまでは、つなぐ先にログインを断られると、自分のユーザー名かパスワードが違うと知らせていました。
- 型を断られたカラムに型ドメインを選んだら、型の欄に残った文字を捨てます。これまでは、型ドメインの型がカラムの型と同じだと、変えられなくなった欄に文字が残り、保存できませんでした。
- 「別名で保存」の画面を保存している途中で閉じるか、「モデルを開く」の画面を新しいモデルを作っている途中で閉じて、別の画面を開いたとき、終わるとその画面まで閉じていたのを直しました。

## 0.4.3(2027-01-02)

### English

- In MariaDB, connection details that are part of a table's options no longer appear in the list of definitions that weren't imported. The list is shown on the screen and in the output of the `import` and `compare` commands, in text and JSON. Values are now shown only for compression and encryption settings such as `PAGE_COMPRESSED`; for other options, only the name is shown. If you have saved earlier output, such as in CI logs, for a database with tables that connect to another database, check it for passwords. If you marked one of these options as reviewed, it appears once more because its content changed, and `compare` exits with code 3 until you review it again. From then on, `compare` can't tell you when only the hidden value changes, such as when a table is pointed at a different server. Nothing changes for databases that don't use such options.
- When you create a SQLite draft from a PostgreSQL, MySQL, or MariaDB model, auto-numbered columns that aren't the primary key now stay “Not null”. This covers identity columns, `AUTO_INCREMENT` columns, and PostgreSQL `smallserial`, `serial`, and `bigserial` columns. These databases make such columns `NOT NULL` even if the model doesn't say so. Before, if “Not null” wasn't set in the model, the column became nullable in the draft without any notice, so the database would have accepted rows without a value. SQLite can't number such a column automatically, so rows need an explicit value.

### 日本語

- MariaDB で、テーブルの指定に含まれる接続の情報が、取り込めなかった定義の一覧に出ないようにしました。一覧は、画面と、`import` と `compare` コマンドの出力(文と JSON)に出ます。値を出すのは、`PAGE_COMPRESSED` のような圧縮と暗号化の設定だけにし、ほかの指定は名前だけにします。別の DB につなぐテーブルがある DB で、これまでの出力を CI のログなどに残しているときは、パスワードが入っていないかを確かめてください。このような指定を確認済みにしていると、内容が変わるので、もう一度だけ一覧に出ます。確認し直すまで、`compare` は終了コード 3 になります。そのあとは、接続先など、出さなくなった値だけが変わっても、`compare` では分かりません。このような指定のない DB では、何も変わりません。
- PostgreSQL、MySQL、MariaDB のモデルから SQLite の下書きを作るとき、主キーではない自動採番のカラムを「必須」のままにしました。identity 列、`AUTO_INCREMENT` のカラムと、PostgreSQL の `smallserial`、`serial`、`bigserial` が対象です。これらのカラムは、モデルで「必須」にしていなくても、元の DB では `NOT NULL` になります。これまでは、モデルで「必須」にしていないと、下書きでは知らせなしに必須ではなくなり、値のない行も入るようになっていました。SQLite ではこのカラムに番号が自動で入らないので、行を足すときに値の指定が要ります。

## 0.4.2(2027-01-01)

### English

- Applying a difference no longer changes the column order of a relationship you didn't select. In PostgreSQL, SQLite, and BigQuery models, this could happen when you applied a difference in the table that a multi-column foreign key references, such as a change to its key or its comment. The relationship still paired the same columns, but the DDL listed them in a different order, and a difference in that relationship could come back to the list after you had marked it as reviewed. In BigQuery, the order still follows the key when the order of the key's columns changes.
- Applying a difference where a unique constraint in the model is an index with the same name in the database now gives you that index. In PostgreSQL and SQLite, if the index was unique, it was added as a unique constraint instead, so the difference stayed in the list. If the index wasn't unique, every database except BigQuery got a unique constraint that the database doesn't have.
- When you compare with another model file and apply only a new column that is part of the primary key there, the column now stays “Not null” even if you don't apply the primary key. Before, it was added as nullable, and a new difference appeared in the list. This affected every database except BigQuery.
- When a table or column is renamed elsewhere and you choose “Treat as a rename”, reverting a row no longer discards your own edit in the same row. For example, if the logical name was also changed elsewhere and you wrote a comment, your comment now stays. The same applies to relationships, primary keys, and indexes of that table, and to tables, columns, and relationships that were deleted elsewhere and then created again with the same name. Your edits can still be reverted if a renamed table is renamed again, or deleted and created again, elsewhere before you review the first rename.
- When you revert the name of a table or view that was renamed elsewhere, and the changed file didn't include its position, it now returns to where it was in the diagram. Before, it stayed in the new place, and the notice disappeared. If the file gave it a different position, the notice now stays so that you can return the position too.
- If a table or view is deleted elsewhere and then created again in a different place, the notice now says that its position changed, and you can return it.
- Applying only some of the differences, or reverting only some of the changes made elsewhere, no longer leaves a relationship that references columns that are neither a primary key nor unique. Selecting a relationship now also selects the key it needs, and selecting a difference that removes the key also selects the relationships that reference it. When that would delete a relationship, the difference in the key is no longer selected from the start. This applies to every database. You still get the error if the other side has the same relationship and its referenced columns aren't a key there either.
- In MySQL and MariaDB models, a relationship that references a `serial` column is no longer reported as an error when the column isn't the primary key and the model doesn't list a unique constraint for it. The database adds the unique constraint to a `serial` column by itself, so the foreign key can be created. If this was the only error in a model, the `check` command now passes instead of exiting with code 1.
- When you create a PostgreSQL or SQLite draft from a MySQL or MariaDB model, the draft now includes a unique constraint for each `serial` column. MySQL and MariaDB add this constraint by themselves, but it was missing from the draft. As a result, the new database would have accepted duplicate values, and a relationship that references the column was listed under “Couldn't convert”. Nothing is added if the column already has a primary key, unique constraint, or unique index of its own.
  - In SQLite drafts, a `serial` column that isn't the primary key now stays “Not null”. Before, it became nullable, so the database would have accepted rows without a value. SQLite can't number such a column automatically, so rows need an explicit value.
  - BigQuery has no unique constraints, so BigQuery drafts now list the constraint under “Dropped”, as they already did for unique constraints written in the model.
- When an editor is open at the bottom, you can now reach everything in the “Compare” and “Changes to review” panels on the right by scrolling the panel. Before, in a window that wasn't very tall, buttons such as “Treat as a rename” were hidden behind the editor and couldn't be clicked. Moving to them with the Tab key now also brings them into view.

### 日本語

- 違いを取り入れたとき、選んでいないリレーションのカラムの並びまで変わることがあったのを直しました。PostgreSQL、SQLite、BigQuery で、複数のカラムを使う外部キーの参照先のテーブルについて、キーや説明などの違いを取り入れると起きることがありました。対応するカラムの組は同じままですが、DDL に書かれるカラムの順が変わり、そのリレーションの違いを確認済みにしていると、もう一度一覧に出ることがありました。BigQuery では、キーのカラムの並びが変わったときだけ、これまでどおりキーに合わせます。
- モデルのユニーク制約が、DB では同じ名前のインデックスになっているとき、その違いを取り入れると、DB と同じインデックスになるようにしました。これまでは、PostgreSQL と SQLite では、ユニークなインデックスを取り入れてもユニーク制約になり、違いが一覧に残っていました。ユニークでないインデックスのときは、PostgreSQL、SQLite、MySQL、MariaDB で、DB にはないユニーク制約がモデルに入っていました。
- 別のモデルのファイルと比べて、相手で主キーになっているカラムだけを取り入れたとき、主キーを取り入れなくても「必須」のまま足すようにしました。これまでは「必須」が外れて足され、一覧に新しい違いが出ていました。BigQuery を除くすべての DB で起きていました。
- ほかで改名されたテーブルとカラムを「改名として扱う」にして戻すとき、同じ行に入っている、自分の編集を残すようにしました。たとえば、ほかで論理名も変わっていて、自分がコメントを書いていた場合、これまではコメントも消えていました。そのテーブルのリレーション、主キー、インデックスも同じです。ほかで消えて、同じ名前で作り直されたテーブル、カラム、リレーションでも、自分の編集が残ります。改名を確認しないうちに、そのテーブルがほかでもう一度改名されたり、消えて作り直されたりしたときは、まだ自分の編集も一緒に戻ることがあります。
- ほかで改名されたテーブルやビューの名前を戻すとき、変更されたファイルに位置が書かれていなかった場合は、図の前の位置に戻るようにしました。これまでは新しい場所に残ったまま、知らせが消えていました。ファイルに別の位置が書かれていた場合は、位置も戻せるように、知らせを残します。
- ほかで消えたテーブルやビューが、別の位置に作り直されたとき、位置が変わったことを知らせ、前の位置に戻せるようにしました。
- 違いの一部だけを取り入れたり、ほかの変更の一部だけを戻したりすると、リレーションの参照先が主キーでもユニークでもなくなり、エラーになることがあったのを直しました。リレーションを選ぶと、参照先に要るキーも選ばれ、キーがなくなる違いを選ぶと、それを参照するリレーションの違いも選ばれます。そのためにリレーションの削除が要るときは、キーの違いを、初めから選ばないようにしました。すべての DB が対象です。ただし、同じリレーションが比べた相手にもあり、相手でも参照先がキーになっていないときは、これまでどおりエラーになります。
- MySQL と MariaDB で、リレーションの参照先が、主キーではない `serial` のカラムだと、ユニーク制約をモデルに書いていないときにエラーになっていたのを直しました。`serial` のカラムには DB が自動でユニーク制約を付けるので、この外部キーは作れます。モデルのエラーがこれだけだった場合、`check` コマンドは、終了コード 1 で失敗しなくなります。
- MySQL と MariaDB のモデルから PostgreSQL と SQLite の下書きを作るとき、`serial` のカラムに付くユニーク制約を、下書きに書き足すようにしました。MySQL と MariaDB では DB が自動で付けますが、これまでは下書きに入っていませんでした。そのため、変換先の DB では重複した値が入ってしまい、そのカラムを参照するリレーションは「直せないもの」に出ていました。そのカラムだけの主キー、ユニーク制約、ユニークなインデックスがすでにあれば、何も足しません。
  - SQLite の下書きでは、主キーではない `serial` のカラムを「必須」のままにします。これまでは「必須」が外れ、値のない行も入るようになっていました。SQLite ではこのカラムに番号が自動で入らないので、行を足すときに値の指定が要ります。
  - BigQuery にはユニーク制約がないので、BigQuery の下書きでは「落としたもの」に出すようにしました。モデルに書いてあるユニーク制約と同じ扱いです。
- 下の編集欄を開いたままでも、右の「比べる」と「確認していない変更」の欄をスクロールすれば、すべてのボタンと説明に届くようにしました。これまでは、窓の高さが足りないと、「改名として扱う」などのボタンが編集欄に隠れて押せませんでした。Tab キーで移ったときも、移った先が見える所に来ます。

## 0.4.1(2026-12-31)

### English

- You can now change “Not null” on the child columns while editing a relationship. It is the same setting as in the table editor, and it determines whether a parent is required. Columns that are also used in other foreign keys are marked.
- When you edit a relationship, the editor now explains what the cardinality you chose means where needed. This doesn't change the model file, the DDL, or the output of any command.
  - If you choose “Zero or one” or “Exactly one” and no constraint in the model limits each parent to one child, the editor says so. This isn't an error or a warning.
  - For “Exactly one” and “One or more”, the editor explains that the minimum of one is shown only in the diagram.
- Reverting a change made elsewhere no longer discards your own later edit in the same row of the list. For example, if the logical name was changed elsewhere and you then wrote a comment, reverting the row also deleted your comment. Now only what was changed elsewhere is reverted. The same applies to the actions and columns of a relationship, the name and columns of a primary key, and the columns and uniqueness of an index. If you choose “Treat as a rename” for a table or column renamed elsewhere, reverting its logical name and comment still reverts yours too.
- In MySQL and MariaDB, applying only some of the differences no longer produces a model whose foreign keys can't be created because their columns are in a different order from the key they reference. When a key and a relationship have to change together, they are now selected together. In rare cases this can still happen in MariaDB, when a foreign key relies on an index that MariaDB creates automatically. You are told about it when you generate the DDL.

### 日本語

- リレーションの編集欄で、子のカラムの「必須」を変えられるようにしました。テーブルの編集欄の「必須」と同じもので、親が必ず要るかどうかが、これで決まります。ほかの外部キーでも使っているカラムには、その名前を表示します。
- リレーションの編集欄で、選んだ子の件数に、必要なときは説明を表示するようにしました。モデルのファイル、DDL、コマンドの結果は変わりません。
  - 「0 または 1 件」か「必ず 1 件」を選んでいて、子を 1 件までに限る制約がモデルにないとき、そのことを表示します。エラーや注意ではありません。
  - 「必ず 1 件」と「1 件以上」では、「最低 1 件」が図の上だけの情報であることを表示します。
- ほかの変更を選んで戻すとき、一覧の同じ行に入っている、自分があとでした編集まで消えることがあったのを直しました。たとえば、ほかで論理名が変わったあとに自分がコメントを書くと、その行を戻したときに、コメントも消えていました。ほかで変わった項目だけが戻るようになります。リレーションの動作とカラム、主キーの名前とカラム、インデックスのカラムとユニークかどうかも同じです。ほかで改名されたテーブルとカラムを「改名として扱う」にしたときは、今までどおり、自分で書いた論理名とコメントも一緒に戻ります。
- MySQL と MariaDB で、違いの一部だけを取り入れると、外部キーのカラムの並びが参照先のキーと合わなくなり、DB に作れないモデルになることがあったのを直しました。一緒に変える必要があるキーとリレーションは、一緒に選ばれます。MariaDB が自動で付けるインデックスを頼る外部キーでは、まれに、まだ起きることがあります。そのときは、DDL を作る画面で知らせます。

## 0.4.0(2026-12-31)

### English

- After you restart kasasagi and open its new URL, saving in a tab that was already open now works even if the new tab is slow to respond, for example on a busy computer. Until now, the save could fail with a message that kasasagi was restarted. Your edits weren't lost, and saving again worked.
- **Added the `guide` command, which outputs a guide for AI agents that edit model files directly.** It covers the steps, an example of a model file with a view, what to update when renaming or deleting something, and what not to do. It doesn't need a model file, doesn't use the network, and doesn't write to any files. See [Using kasasagi with AI agents](docs/en/agents.md).
  - **`kasasagi guide` no longer opens a folder named `guide`.** To open one, write `kasasagi ./guide`.
- If a model file has a property that kasasagi doesn't know, the message now lists the names you can use there, on the screen and in the commands. With `--format json`, they are also in `allowed`. The existing fields haven't changed.

### 日本語

- kasasagi を起動し直して新しい URL を開いたあと、パソコンが混んでいるなどで新しいタブの反応が遅くても、前から開いていたタブで保存できるようにしました。これまでは、「起動し直されています」と出て保存できないことがありました。編集は失われず、もう一度保存すればできました。
- **モデルのファイルを直接編集する AI エージェントのための手引きを出す、`guide` コマンドを加えました。** 進め方、ビューのあるモデルの例、改名や削除のときに直すところ、してはいけないことが書いてあります。モデルのファイルは要りません。通信せず、ファイルにも書きません。[AI エージェントと一緒に使う](docs/agents.md)を見てください。
  - **`kasasagi guide` では、`guide` という名前のフォルダを開けなくなりました。** 開くときは、`kasasagi ./guide` と書いてください。
- モデルのファイルに知らない項目があるとき、そこで使える項目の名前も知らせるようにしました。画面とコマンドの両方で出ます。`--format json` では、`allowed` にも入ります。今までの項目は変わりません。

## 0.3.1(2026-12-30)

### English

- “Add view” and the box for filtering by name in the left panel are no longer cut off at the right edge. This happened in both English and Japanese, depending on the font your browser uses.

### 日本語

- 左の欄の「ビューを追加」と「名前で絞り込む」の右端が、図の下に隠れて見切れることがあったのを直しました。ブラウザの表示に使われるフォントによって、日本語でも英語でも起きていました。

## 0.3.0(2026-12-30)

### English

- **`check --format json` now tells you where each error or warning is.** Each item has a `code` that a program can use to tell what is wrong, the names of the place (`at`), and its position in the file (`pointer`). The existing fields haven't changed. The codes are the same for every database and language. See [JSON for errors and warnings](docs/en/commands.md#json-for-errors-and-warnings) and [Issue codes](docs/en/issue-codes.md).
- **If a model file can't be read, `check`, `compare`, and `alter` now write the reasons to standard output as JSON when you use `--format json`**, with `invalid` as the `result`. This includes the file given to `compare --with`. Until now, standard output was empty. The exit code is still 2, and the reason still goes to standard error. **If a script treats any output as success, change it to check the exit code.**
- If a file can't be read as JSON, the commands now show the line and column of the error instead of part of the file's contents. Until now, the message quoted some of the text around the error. For `compare --with`, this applies to files whose names end with `.kasasagi.json`.
- **Model files that have the same property more than once in one `{ }`, or text that isn't valid UTF-8, are now refused as files that can't be read.** Until now, opening such a file on the screen and saving it silently lost the earlier values or the original text, and `check` exited with 0.
  - **The screen no longer opens these files, and `check`, `ddl`, `compare`, and `alter` exit with 2.** This includes the file given to `compare --with`. You are told the line and column, and the file isn't changed. **A CI job that has been passing may start to fail.**
  - If a property is written more than once, decide which one to keep, and delete the other. If the text isn't valid UTF-8, open the file in its original encoding, and then save it as UTF-8. See [Files that can't be read](docs/en/file-format.md#files-that-cant-be-read).
- If the open file was changed elsewhere and can't be read, “Discard my edits and reload” now keeps your unsaved edits and tells you why. Until now, the edits were lost even though the file couldn't be opened.
- **Added the `format` command, which rewrites a model file in the same form as saving on the screen.** Format files that you edited by hand or with a tool, and the next save won't add unrelated changes to the diff. With `--check`, it doesn't write, and exits with 1 if the file isn't formatted. It doesn't rewrite files that can't be read. See [Formatting a model file](docs/en/commands.md#formatting-a-model-file).
  - **`kasasagi format` no longer opens a folder named `format`.** To open one, write `kasasagi ./format`.
- **Added the `show` command, which outputs only part of a model.** It lists the tables and views, or shows the contents of the ones you choose with `--table`. With `--around 1`, it also shows what is directly connected by foreign keys and view references. You can use it to let an AI agent read a large model a little at a time. If the file is formatted, the lines are the same as in the file, except for lines with characters such as control characters, so you can search for them as they are and edit them. See [Reading part of a model](docs/en/commands.md#reading-part-of-a-model).
  - **`kasasagi show` no longer opens a folder named `show`.** To open one, write `kasasagi ./show`.
- **Added the `import` command, which creates a new model file from a database or an exported file.** The contents are the same as when you import on the screen. It never overwrites an existing file. If the database has definitions that the diagram can't show, or items that may be hidden because of missing privileges, the file is still created, but the command tells you and exits with 3. See [Creating a model from a database](docs/en/commands.md#creating-a-model-from-a-database).
  - **`kasasagi import` no longer opens a folder named `import`.** To open one, write `kasasagi ./import`.
- Stopping kasasagi with Ctrl+C at the moment it starts to write a file no longer leaves an unfinished temporary file behind. On rare occasions, this happened while saving on the screen. The original file wasn't damaged. The new `format` and `import` commands write files in the same way.

### 日本語

- **`check --format json` で、誤りと注意の場所が分かるようになりました。** 1 件ごとに、何が悪いかをプログラムで見分けるための `code`、場所の名前(`at`)、ファイルの中の位置(`pointer`)が付きます。今までの項目は変わりません。`code` は、どの DB でも、どの言語でも同じです。[誤りと注意の JSON](docs/commands.md#誤りと注意の-json)と[誤りの符号](docs/issue-codes.md)を見てください。
- **モデルのファイルを読めないとき、`check`、`compare`、`alter` に `--format json` を付けていれば、標準出力にも理由を JSON で出すようにしました。** `result` は `invalid` です。`compare --with` の相手のファイルも同じです。これまでは、標準出力は空でした。終了コードは 2 のまま、標準エラーにも今までどおり理由が出ます。**標準出力が空でなければ成功とみなしているスクリプトは、終了コードを見るように直してください。**
- JSON として読めないファイルの知らせに、ファイルの中身の一部ではなく、誤りのある行と桁を出すようにしました。これまでは、誤りの前後の文字が入っていました。`compare --with` の相手では、名前が `.kasasagi.json` で終わるファイルが対象です。
- **1 つの `{ }` の中に同じ項目が 2 回以上あるモデルと、UTF-8 ではない文字があるモデルを、読めないファイルとして断るようにしました。** これまでは、画面で開いて保存すると、重複した項目の前の値や、元の文字が、知らせなく消えていました。`check` も 0 で終わっていました。
  - **画面では開けなくなり、`check`、`ddl`、`compare`、`alter` は 2 で終わります。** `compare --with` の相手のモデルも同じです。場所を行と桁で知らせ、ファイルは変えません。**今まで通っていた CI が、失敗するようになることがあります。**
  - 同じ項目が 2 回以上あるときは、残すほうを決めて、もう一方を消してください。UTF-8 ではない文字があるときは、元の文字コードで開いてから、UTF-8 で保存し直してください。[読めないファイル](docs/file-format.md#読めないファイル)を見てください。
- 開いているファイルがほかで読めない内容に変わったとき、「こちらの編集を捨てて、読み込み直す」を押しても、保存していない編集を残し、理由を知らせるようにしました。これまでは、ファイルを開けないまま、編集だけが消えていました。
- **モデルのファイルを、画面で保存したときと同じ形に書き換える `format` コマンドを加えました。** 手やツールで直したファイルを整えておくと、次に画面で保存したときに、関係のない差分が出ません。`--check` を付けると、書き換えずに調べ、整っていなければ 1 で終わります。読めないファイルは、書き換えません。[モデルのファイルを整える](docs/commands.md#モデルのファイルを整える)を見てください。
  - **`kasasagi format` では、`format` という名前のフォルダを開けなくなりました。** 開くときは、`kasasagi ./format` と書いてください。
- **モデルの一部だけを出す `show` コマンドを加えました。** テーブルとビューの一覧か、`--table` で選んだものの中身を出します。`--around 1` を付けると、外部キーとビューの参照で直接つながるものも出します。大きなモデルを、AI エージェントに少しずつ読ませるときに使えます。整っているファイルなら、制御文字などを含む行を除いて、ファイルと同じ行が出るので、そのまま探して書き換えられます。[モデルの一部だけを読む](docs/commands.md#モデルの一部だけを読む)を見てください。
  - **`kasasagi show` では、`show` という名前のフォルダを開けなくなりました。** 開くときは、`kasasagi ./show` と書いてください。
- **DB や、DB から書き出したファイルから、新しいモデルのファイルを作る `import` コマンドを加えました。** 中身は、画面で取り込んだときと同じです。今あるファイルは、上書きしません。図にできない定義や、権限が足りずに見えていないものがあるかもしれないときは、ファイルを作ったうえで知らせ、3 で終わります。[DB からモデルを作る](docs/commands.md#db-からモデルを作る)を見てください。
  - **`kasasagi import` では、`import` という名前のフォルダを開けなくなりました。** 開くときは、`kasasagi ./import` と書いてください。
- ファイルを書き始める瞬間に Ctrl+C などで kasasagi を止めても、書きかけの一時ファイルが残らないようにしました。これまでは、画面で保存しているときに、まれに残ることがありました。元のファイルは壊れません。新しい `format` と `import` も、同じ書き方をします。

## 0.2.3(2026-12-30)

### English

These changes affect how kasasagi connects to PostgreSQL with `compare --db` and `alter --db`, and on the screen when the encryption setting is “Use environment variables (no encryption if unset)”. In 0.2.2, that choice was called “Use PGSSLMODE (no encryption if it isn't set)”.

- **If you set `PGSSLROOTCERT` but not `PGSSLMODE`, the connection is now encrypted, and the server certificate and host name are verified**, the same as with `PGSSLMODE=verify-full`. Until now, the connection wasn't encrypted. This applies whether `PGSSLROOTCERT` is a CA certificate file or `system`, which stands for public certificate authorities.
  - **You may no longer be able to connect to a server that you could connect to before**: one that doesn't support encryption, whose certificate isn't from the authority you specified, or whose certificate has a different host name. To connect without encryption as before, set `PGSSLMODE=disable`.
  - Databases on a Unix socket aren't affected.
- **If `PGSSLMODE` has a value that kasasagi doesn't recognize, it now stops without connecting.** Until now, it connected without encryption. Values are case-sensitive, so `VERIFY-FULL` is also an error. The values that worked before work the same way.

See [Setting encryption with environment variables](docs/en/databases/postgresql.md#setting-encryption-with-environment-variables).

### 日本語

PostgreSQL への接続の変更です。対象は、`compare --db` と `alter --db`、画面で通信の暗号化に「環境変数に従う」を選んだときです。この選択肢は、0.2.2 では「環境変数 PGSSLMODE に従う」という名前でした。

- **`PGSSLROOTCERT` を指定して `PGSSLMODE` を省いたとき、暗号化し、サーバーの証明書とホスト名を確かめるようにしました。** `PGSSLMODE=verify-full` と同じ動きです。これまでは暗号化していませんでした。`PGSSLROOTCERT` が CA 証明書のファイルでも、公的な認証局を表す `system` でも同じです。
  - **今までつながっていたサーバーに、つながらなくなることがあります。** 暗号化に対応していないとき、証明書が指定した認証局のものでないとき、証明書の名前がホスト名と違うときです。今までどおり暗号化せずにつなぐには、`PGSSLMODE=disable` を指定してください。
  - Unix ソケットの DB への接続は変わりません。
- **`PGSSLMODE` が知らない値のときは、接続せずに止まるようにしました。** これまでは、暗号化せずに接続していました。大文字と小文字は区別するので、`VERIFY-FULL` もエラーになります。今まで使えていた値の動きは変わりません。

詳しくは[環境変数で暗号化を決める](docs/databases/postgresql.md#環境変数で暗号化を決める)を見てください。

## 0.2.2(2026-12-30)

### English

- **When an open model's file changes elsewhere, the diagram now updates by itself within about a second.** This covers changes made by `git pull`, another editor, an AI agent, or another kasasagi tab. The changed tables are labeled in the diagram, and a message lists what was added, changed, or deleted. Both stay until you click “Done reviewing” or revert all of those changes, even if you save or make other edits. You can undo all the changes in one step, or open the list and revert only the ones you select. The file doesn't change until you save. If you have unsaved edits, nothing is overwritten: you get a message, and you can compare the two versions and choose. The exception is when all you did was move tables in the diagram: the changes are shown, and the tables stay where you put them. See [When the file changes elsewhere](docs/en/usage.md#when-the-file-changes-elsewhere).
- When only some tables in a file have no position, they now go in a free space near the tables they are connected to, instead of in a row at the bottom of the diagram. Positions are chosen the same way whether the table is added while the model is open or is already there when you open the file. Files with all positions, or with none, look the same as before, and the file doesn't change until you save. See [When positions are missing](docs/en/file-format.md#when-positions-are-missing).
- Fixed more actions being lost right after a model opens. If you pick a table or column with search (`Ctrl+K`), or undo or redo a change, before the diagram is ready, the diagram moves there once it's ready. If you move the diagram yourself or go to another field in the meantime, it stays where it is.
- On the screen for choosing a model, pressing `Ctrl+O` as soon as the screen appears no longer opens the browser's own file dialog.
- The documentation now explains how to verify the certificate of a MySQL or MariaDB server that uses a public certificate authority: set `MYSQL_SSL_CA` to `system`. **With `compare --db`, the certificate isn't verified unless you set `MYSQL_SSL_CA`.** The [command reference](docs/en/commands.md) also said that connections are encrypted “if possible”. In fact they are always encrypted, and kasasagi can't connect to a server that doesn't support encryption.

### 日本語

- **開いているモデルのファイルがほかで変わると、1 秒ほどで図に自動で反映するようにしました。** `git pull`、ほかのエディター、AI エージェント、kasasagi の別のタブなどによる変更が対象です。変わったテーブルに印を付け、追加、変更、削除されたものの名前を知らせます。印と知らせは、保存や別の編集をしても、「確認した」を押すか、ほかの変更をすべて戻すまで残ります。「元に戻す」1 回ですべて戻すことも、一覧から選んだものだけを戻すこともできます。ファイルは、保存するまで変わりません。保存していない編集があるときは、上書きせずに知らせるので、違いを見て選べます。図の配置だけを変えていたときは、動かした位置を残したまま反映します。詳しくは[ほかでファイルが変わったとき](docs/usage.md#ほかでファイルが変わったとき)を見てください。
- 一部のテーブルだけ位置が書かれていないファイルでは、そのテーブルを、図のいちばん下に並べる代わりに、つながるテーブルの近くの空いた場所に置くようにしました。開いている間に足されたときも、ファイルを開いたときも、同じ決め方です。位置が全部あるファイルと、1 つもないファイルの見え方は変わりません。ファイルは、保存するまで変わりません。詳しくは[位置を省いたとき](docs/file-format.md#位置を省いたとき)を見てください。
- モデルを開いた直後の操作が無視される所が、ほかにもあったのを直しました。図の準備が終わる前に、検索(`Ctrl+K`)でテーブルやカラムを選んだり、「元に戻す」「やり直し」をしたりすると、準備ができたときに、図がそこへ動きます。その間に自分で図を動かしたり、ほかの欄に移ったりしたときは、動きません。
- モデルを選ぶ画面で、画面が出てすぐに `Ctrl+O` を押しても、ブラウザのファイルを開く画面が出ないようにしました。
- MySQL と MariaDB で、公的な認証局を使う DB の証明書を確かめる方法を、文書に書きました。`MYSQL_SSL_CA` に `system` を指定します。**`compare --db` は、`MYSQL_SSL_CA` を指定しないと、証明書を確かめません。** また、[コマンドの説明](docs/commands.md)に「使えるときは暗号化します」と書いていましたが、実際はいつも暗号化し、対応していないサーバーにはつながりません。説明を直しました。

## 0.2.1(2026-12-29)

### English

- Fixed actions being ignored for a moment right after a model opens. `Ctrl+O` now works as soon as the file name appears. If you select a table or view in the list on the left before the diagram is ready, the diagram moves to it once it's ready.
- More of the documentation is now available in English: [Making changes safely, without downtime](docs/en/safe-changes.md), the [CI guide](docs/en/ci.md), [Running in a container](docs/en/container.md), [File format](docs/en/file-format.md), and [Design and security](docs/en/design.md).
- When you use `alter` in English, the summary and the SQL now link to the English page about making changes safely.
- Corrected [Making changes safely, without downtime](docs/en/safe-changes.md). It now says exactly which steps block reads and writes, and limits the waiting time in every step that does. It also has SQL for backing out partway through, and explains how to tell an invalid index from one that is still being built. **Dropping an index that is still being built undoes that work, so check before you drop it.**
- Added a JSON Schema with descriptions in English: `schema/kasasagi.en.schema.json`. The existing `schema/kasasagi.schema.json` hasn't changed.
- The CI guide now explains how to verify the server certificate of MySQL and MariaDB: **unless you specify `MYSQL_SSL_CA`, the certificate isn't verified.** The container example now includes the step that runs the migration SQL, which was missing.
- Added an English version of the shop example: `examples/en/shop.kasasagi.json`.

### 日本語

- モデルを開いた直後の一瞬、操作が無視されることがあったのを直しました。`Ctrl+O` は、ファイル名が出たときから使えます。図の準備が終わる前に左の一覧でテーブルやビューを選ぶと、準備ができたときに、図がそこへ動きます。
- 次の文書に、英語のものを加えました: [止めずに、安全に変える手順](docs/safe-changes.md)、[CI の手引き](docs/ci.md)、[コンテナで動かす](docs/container.md)、[保存形式](docs/file-format.md)、[設計と安全性](docs/design.md)。
- `alter` を英語で使うと、要約と SQL は、安全に変える手順の英語のページを案内します。
- [止めずに、安全に変える手順](docs/safe-changes.md)を直しました。どの手順で読み書きが止まるかを正しく書き、止まる手順のすべてで、待つ時間に上限を付けました。途中でやめるときの SQL と、使えないインデックスと作っている途中のインデックスの見分け方も足しました。**作っている途中のインデックスを消すと、その作業が無駄になるので、消す前に確かめてください。**
- 説明が英語の JSON Schema を加えました(`schema/kasasagi.en.schema.json`)。今までの `schema/kasasagi.schema.json` は変わりません。
- CI の手引きに、MySQL と MariaDB でサーバーの証明書を確かめる方法を書きました。**`MYSQL_SSL_CA` を指定しないと、証明書は確かめません。** コンテナの例に抜けていた、移行の SQL を流すステップも足しました。
- 注文管理の例に、英語のものを加えました(`examples/en/shop.kasasagi.json`)。

## 0.2.0(2026-12-29)

### English

**The language of the screen and the commands may change.** They are now available in English and Japanese.

- If your browser or terminal isn't set to Japanese, you now get English. The screen follows the browser's language, and you can change it with “Language / 言語” at the bottom left. The commands and startup messages follow `LC_ALL`, `LC_MESSAGES`, and `LANG`, and you can choose with `--lang` or the `KASASAGI_LANG` environment variable.
- **In CI, where the language usually isn't set, command output is now in English.** To keep Japanese, set `KASASAGI_LANG=ja`.
- The text in the JSON output, such as `message` and `reason`, follows the language too. Exit codes, `id`, `result`, `risk`, `code`, and other values for programs don't depend on the language. Model files haven't changed.
- **The comments that kasasagi adds to DDL are now in English**, whatever language you use. If you keep generated DDL in git, generating it again changes only comment lines. The logical names and comments you wrote stay as they are.

Other changes:

- The README is now in English. The Japanese version is in [README.ja.md](README.ja.md). The [usage guide](docs/en/usage.md), [Commands](docs/en/commands.md), and the pages for each database are available in English too. The other documents are still only in Japanese.
- Added an English version of the library example: `examples/en/library-views.kasasagi.json`.
- `compare --db` and `alter --db` now show the reason and end with exit code 2 when `PGPORT` isn't a number. They used to end with 13.
- If a file or folder name passed at startup contains control characters, messages now show them in a visible form.

### 日本語

**画面とコマンドの言語が変わることがあります。** 日本語と英語で使えるようになりました。

- ブラウザやターミナルの言語が日本語でなければ、英語になります。画面は、ブラウザの言語に合わせ、左下の「Language / 言語」で変えられます。コマンドと、起動したときの文は、`LC_ALL`、`LC_MESSAGES`、`LANG` に合わせ、`--lang` か環境変数 `KASASAGI_LANG` で選べます。
- **言語が設定されていないことの多い CI では、コマンドの文が英語になります。** 日本語のままにするには、`KASASAGI_LANG=ja` を指定してください。
- JSON の中の `message` や `reason` などの文も、言語で変わります。終了コードと、`id`、`result`、`risk`、`code` など、プログラムで使う値は、言語で変わりません。モデルのファイルも変わりません。
- **kasasagi が DDL に付けるコメントは、言語によらず英語になりました。** 作った DDL を git で管理していると、作り直したときに、コメントの行だけに差分が出ます。ご自身で書いた論理名とコメントは、そのままです。

そのほかの変更です。

- README を英語にしました。日本語は [README.ja.md](README.ja.md) にあります。[使い方](docs/en/usage.md)、[コマンド](docs/en/commands.md)、DB ごとの説明にも、英語のものを加えました。ほかの文書は、まだ日本語だけです。
- 図書館の例に、英語のもの(`examples/en/library-views.kasasagi.json`)を加えました。
- `PGPORT` が数でないとき、`compare --db` と `alter --db` が、理由を出して 2 で終わるようにしました。前は 13 で終わっていました。
- 起動のときに渡したファイルやフォルダの名前に制御文字があると、見える形に直して出します。

## 0.1.0(2026-12-29)

最初の版です。

- ブラウザで ER 図を描きながら、PostgreSQL、MySQL、MariaDB、SQLite、BigQuery(試験的)のテーブルとビューを設計できます。
- 設計から DDL を作れます。実行すると失敗する設計は、先に知らせます。
- 既存の DB やファイルから、テーブルとビューの定義を読み取り専用で取り込めます。
- DB、別のファイル、前の内容との違いを、一覧と図で確かめ、選んだものだけをモデルに取り入れられます。
- `check`、`ddl`、`compare`、`alter` のコマンドで、設計の検査、DDL の出力、比較、PostgreSQL の DB をモデルに合わせる SQL の作成ができます。結果は終了コードでも分かるので、CI で使えます。
- 図を SVG と PNG に書き出せます。別の DB のモデルの下書きも作れます。
- モデルは、差分を読みやすい JSON で保存します。設計を外部に送らず、DB のパスワードも保存しません。
- Node.js 24.15 以上の 24 系か 26 系で直接動かすか、コンテナで動かせます。Linux と macOS が対象です。
