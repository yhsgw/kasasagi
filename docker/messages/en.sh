# shellcheck shell=bash disable=SC2034
# 起動スクリプト ./kasasagi が出す、英語の文。値の場所は {1}、{2} で示す。
# 書けるのは、' ' で囲んだ文字だけ。命令や変数として働くものを書けないように、" " では囲まず、文の中に ' も書かない。
text_link_loop='The link points back to itself: {1}'
text_old_image='Could not update the image, so the one built earlier is used'
text_no_certificate='CA certificate file not found ({1}): {2}'
text_local_db_command='--local-db works only on Linux. On macOS, set the host (PGHOST or MYSQL_HOST) to host.docker.internal'
text_local_db_app='--local-db works only on Linux. On macOS, enter host.docker.internal as the host in the import screen'
text_secret='Passwords and connection URLs are not accepted as arguments. Use environment variables (such as PGPASSWORD or MYSQL_PWD) or ~/.pgpass'
text_bad_language='The values for --lang are ja and en'
text_no_file='File not found: {1}'
text_no_folder='Folder not found: {1}'
text_no_folder_or_file='Folder not found: {1} (for a model file, the name must end with .kasasagi.json)'
text_no_value='{1} needs a value'
text_unknown_option='Unknown option: {1}'
text_one_model='Specify only one model file'
text_one_from='You can specify only one file with --from'
text_model_name='The name of a model file must end with .kasasagi.json'
text_model_name_of='The name of a model file must end with .kasasagi.json: {1}'
text_not_for_command='Some of the options cannot be used with {1}'
text_guide_alone='guide does not take a file name'
text_no_output='--output cannot be used with {1}'
text_local_db_alone='Use --local-db together with --db'
text_docker_failed='Could not run the container (docker exit code {1})'
text_no_port='--port needs a port number'
text_no_database='--database needs a database type'
text_bad_port='Invalid port number: {1}'
text_ends_with_newline='Folders whose names end with a line break cannot be used: {1}'
text_folder_denied='Cannot open the folder: {1}'
text_no_link_target='The file the link points to does not exist: {1}'
text_link_target_name='The name of the file that the link points to must also end with .kasasagi.json: {1}'
text_opens_link_target='Opening the file that the link points to: {1}'
text_no_root='/ cannot be shared with the container. Specify the folder you want to use'
text_whole_home='Your whole home folder will be shared with the container. To share less, specify the folder you want to use'
text_ports_used='Ports {1} to {2} are all in use. Use --port to specify a free one'
text_port_used='Port {1} is already in use. Use --port to choose another'
text_ssh='If you are connected over SSH, first run ssh -L {1}:127.0.0.1:{1} <host> on the computer you are connecting from'
text_port_taken='Port {1} was taken by something else, so {2} is tried next'

text_usage='Usage: ./kasasagi [<file.kasasagi.json or folder> …] [options]

  You can give any number of files and folders. Without any, the current folder is used. Only models in those folders can be opened
  If a file does not exist, you start with an empty model (the file is created when you save)

  --database <type>  Database for new models (postgresql, mysql, mariadb, sqlite, bigquery). Without it, you choose on the screen
  --port <number>    Port to use. Without it, the first free port from 5178 is used
  --no-open          Do not open the browser automatically
  --local-db         Allow importing from databases on localhost (Linux only)
  --lang <language>  Language of the messages in the terminal (ja, en). Without it, KASASAGI_LANG, LC_ALL, LC_MESSAGES, and LANG decide
  -h, --help         Show this help

Commands that do not open the screen:
  ./kasasagi check <file>      Check the design for errors
  ./kasasagi format <file>     Format the file the way saving on the screen does (rewrites it)
  ./kasasagi show <file>       List the tables and views, or show the contents of the ones you choose
  ./kasasagi import <file> …   Create a new model file from a database
  ./kasasagi ddl <file>        Generate DDL
  ./kasasagi compare <file> …  Compare with a database or another file
  ./kasasagi alter <file> …    Generate SQL that changes the database to match the model (does not run it)
  ./kasasagi guide             Show the guide for AI agents and others that edit model files directly
  For details, run ./kasasagi compare --help'

text_command_usage='Usage:
  ./kasasagi check   <model> [--strict] [--format text|json]
  ./kasasagi format  <model> [--check] [--format text|json]
  ./kasasagi show    <model> [--table <name>] [--around <steps>] [--format text|json]
  ./kasasagi import  <new model> --database <kind> --db [--schema <name>] [--local-db] [--format text|json]
  ./kasasagi import  <new model> --database <kind> --from <database file, or a file exported from the database>
  ./kasasagi ddl     <model> [--output <file>]
  ./kasasagi compare <model> --db [--schema <name>] [--local-db]
  ./kasasagi compare <model> --with <another .kasasagi.json, or a file exported from the database>
  ./kasasagi alter   <model> --db [--schema <name>] [--local-db] [--output <file>]
  ./kasasagi guide

check
  --strict                    Exit with 1 even if there are only warnings
format
  Rewrites the model file in the same layout as saving on the screen
  --check                     Only check, without writing. Exits with 1 if the file is not formatted
show
  Lists the tables and views. The file is not changed
  --table <name>              Show the contents as written in the file (repeatable)
  --around <steps>            Also show what is connected by foreign keys and view references, up to that many steps (default: 0)
import
  Creates a new model file from the definitions in a database. If a file with the same name exists, nothing is written. Nothing is written to the database
  --database <kind>           postgresql, mysql, mariadb, sqlite, or bigquery
  --db, --schema, --local-db  Same as compare. The default for --schema is public
  --from <file>               Read from a file instead of connecting to a database (sqlite, mysql, mariadb, bigquery)
compare
  --db                        Compare with the database set in environment variables (such as PGHOST or MYSQL_HOST). Nothing is written to the database
  --schema <name>             Schema to compare (PostgreSQL only. Default: the schema in the model)
  --local-db                  Compare with a database on localhost (Linux only)
  --rename <name>=<name>      Treat a name in the model and a name in the other side as a rename (repeatable)
  --ignore description|order  Ignore differences in logical names and comments, or in column order (repeatable)
  --reviewed <file>           Reviewed file (default: <name>.kasasagi-reviewed.json next to the model)
  --accept <id>               Add the difference to the reviewed file (repeatable)
  --format text|json|markdown
alter (PostgreSQL only)
  Generate SQL that changes the database to match the model. Nothing is written to the database. Only safe changes and the changes you specify become SQL. For the rest, the reason is shown
  --db, --schema, --local-db  Same as compare
  --rename <name>=<name>      Write SQL that renames a name in the database to a name in the model (model=database, repeatable)
  --include <id>              Include a change that loses data or may fail (repeatable. The ids are shown in the summary)
  --output <file>             Write the SQL to a file
  --format text|json          json prints the SQL and the reasons to standard output as JSON
  --no-transaction            Do not write BEGIN and COMMIT (for migration tools that add their own)
guide
  Shows the guide for AI agents and others that edit model files directly. Read it before you edit. It does not need a model file
Every command
  --lang <language>           Language of the messages (ja, en). Without it, KASASAGI_LANG, LC_ALL, LC_MESSAGES, and LANG decide

Exit codes
  0 no differences   1 differences found (for check, ddl, and alter: design errors; for format --check: not formatted)   2 could not run   3 only items that need review
  For import, 0 means everything is in the model, and 3 means the file was created, but some definitions cannot be shown in the diagram or are not visible
  For alter, 0 means the SQL covers every difference, and 3 means some differences are not included in the SQL'
