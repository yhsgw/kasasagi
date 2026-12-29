// docs/safe-changes.md の SQL を取り出し、書いてある順に流す。
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { expect, test, vi } from "vitest";
import { run as command } from "../../src/cli/command.ts";
import { renameTable } from "../../src/core/edit.ts";
import { serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { importModel } from "../../src/server/import/index.ts";
import { HOSTS, withDatabase } from "./server.ts";

const guide = readFileSync(new URL("../../docs/safe-changes.md", import.meta.url), "utf8");

/** 見出しごとの SQL。文に分けて返す */
function sqlBlocks(text: string): Map<string, string[][]> {
  const found = new Map<string, string[][]>();
  let heading = "";
  let code: string[] | undefined;
  for (const line of text.split("\n")) {
    const fence = line.match(/^ *```(\w*)$/);
    if (fence && code) {
      if (code[0] === "sql") found.set(heading, [...(found.get(heading) ?? []), statements(code.slice(1))]);
      code = undefined;
    } else if (fence) code = [fence[1] as string];
    else if (code) code.push(line);
    else if (/^#+ /.test(line)) heading = line.replace(/^#+ /, "");
  }
  return found;
}
/** 行末の ; で文に分ける。$$ の中では分けない */
function statements(lines: string[]): string[] {
  const out: string[] = [];
  let [now, quoted] = ["", false];
  for (const line of lines) {
    now += `${line}\n`;
    if (line.split("$$").length % 2 === 0) quoted = !quoted;
    if (!quoted && line.trimEnd().endsWith(";")) {
      out.push(now.trim());
      now = "";
    }
  }
  if (now.trim() !== "") throw new Error(`; で終わらない SQL: ${now}`);
  return out;
}

const blocks = sqlBlocks(guide);
const used = new Set<string[]>();
function sql(heading: string, nth = 0): string[] {
  const found = blocks.get(heading)?.[nth];
  if (!found) throw new Error(`手引きの「${heading}」に、${nth + 1} 番めの SQL がない`);
  used.add(found);
  return found;
}
/** 1 つずつ流す。最後の文の結果を返す */
async function run(db: pg.Client, list: readonly string[]): Promise<pg.QueryResult["rows"]> {
  let rows: pg.QueryResult["rows"] = [];
  for (const s of list) ({ rows } = await db.query(s));
  return rows;
}
const code = (e: { code?: string }) => e.code;
const failure = (db: pg.Client, s: string) => db.query(s).then(() => "成功した", code);

const EXAMPLE = () => sql("列を並べて移す");
const UNDO = () => sql("列を並べて移す", 1);
const STEP = {
  add: "1. 新しい列を足す",
  sync: "2. 新しい書き込みを、両方の列に入れる",
  move: "3. 今あるデータを、小分けに移す",
  check: "4. 食い違いがないか確かめる",
  require: "5. 必須とインデックスを付ける",
  swap: "6. 名前を入れ替える",
  drop: "7. 様子を見てから、元の列を消す",
};
const ROWS =
  "insert into payments (customer_id, amount, code) select 1, i, 'c' || i from generate_series(1, 2500) i";
/** 途中まで進める */
async function until(db: pg.Client, last: keyof typeof STEP): Promise<void> {
  await run(db, EXAMPLE());
  await db.query("insert into customers values (1, 'a')");
  await db.query(ROWS);
  for (const step of Object.keys(STEP) as (keyof typeof STEP)[]) {
    await run(db, sql(STEP[step]));
    if (step === last) return;
  }
}

/** 別の接続から、休まずに書き続ける。書いたはずの内容を返す */
function writing(db: pg.Client, seed: Map<string, string>) {
  const expected = new Map(seed);
  let stop = false;
  let count = 0;
  const done = (async () => {
    for (let i = 1; !stop; i++) {
      const amount = String(i * 7);
      const ids = [...expected.keys()];
      const id = ids[(i * 7919) % ids.length] as string;
      if (i % 3 === 0) {
        const { rows } = await db.query(
          "insert into payments (customer_id, amount) values (1, $1) returning id::text",
          [amount],
        );
        expected.set(rows[0].id, amount);
      } else if (i % 10 === 1) {
        await db.query("delete from payments where id = $1", [id]);
        expected.delete(id);
      } else {
        await db.query("update payments set amount = $1 where id = $2", [amount, id]);
        expected.set(id, amount);
      }
      count++;
    }
  })();
  // 途中で失敗しても、最後に受け取るまで、扱われない失敗にしない
  done.catch(() => undefined);
  const now = () => count;
  return {
    /** これより後の書き込みが、少なくとも n 件終わるまで待つ */
    async more(n: number) {
      const from = now();
      while (now() < from + n) await Promise.race([done, new Promise((next) => setTimeout(next, 5))]);
    },
    async finish() {
      stop = true;
      await done;
      return expected;
    },
  };
}
async function connected<T>(host: string, database: string, use: (db: pg.Client) => Promise<T>): Promise<T> {
  const { default: driver } = await import("pg");
  const client = new driver.Client({ host, user: "postgres", database });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}
const amounts = async (db: pg.Client) =>
  new Map<string, string>(
    (await db.query({ text: "select id::text, amount::text from payments", rowMode: "array" }))
      .rows as unknown as [string, string][],
  );

test.each(HOSTS)("書き込みを続けながら列を移しても、1 件も漏れない: %s", async (host) => {
  await withDatabase(host, async (db, name) => {
    await run(db, EXAMPLE());
    await db.query("insert into customers values (1, 'a')");
    await db.query(ROWS);
    const used = (await run(db, sql("使っているものを調べる"))).map((r) => r.used_by);
    expect(used.join("\n")).toMatch(/index payments_amount_idx[\s\S]*view payment_list/);

    await connected(host, name, async (other) => {
      const writer = writing(other, await amounts(db));
      for (const step of [STEP.add, STEP.sync, STEP.move]) {
        await run(db, sql(step));
        await writer.more(30);
      }
      expect(await run(db, sql(STEP.check))).toEqual([{ mismatches: "0" }]);
      for (const step of [STEP.require, STEP.swap]) {
        await run(db, sql(step));
        await writer.more(30);
      }
      // すぐ戻しても、入れ替えた後の書き込みは残る
      await run(db, sql(STEP.swap, 1));
      await writer.more(30);
      const expected = await writer.finish();
      expect(await amounts(db)).toEqual(expected);
      expect(await failure(db, "insert into payments (customer_id) values (1)")).toBe("成功した");
    });
  });
  await withDatabase(host, async (db, name) => {
    await until(db, "require");
    await connected(host, name, async (other) => {
      const writer = writing(other, await amounts(db));
      await run(db, sql(STEP.swap));
      await writer.more(30);
      const back = "select count(*) from payments where amount_old is distinct from amount";
      expect((await db.query(back)).rows).toEqual([{ count: "0" }]);
      await run(db, sql(STEP.drop));
      await writer.more(30);
      const expected = await writer.finish();
      expect(await amounts(db)).toEqual(expected);
    });
    // できあがりは、初めから bigint で作ったものと同じ
    const { rows } = await db.query(
      `select format_type(atttypid, atttypmod) as type, attnotnull, (select pg_get_indexdef('payments_amount_idx'::regclass)) as index
         from pg_attribute where attrelid = 'payments'::regclass and attname = 'amount'`,
    );
    expect(rows).toEqual([
      {
        type: "bigint",
        attnotnull: true,
        index: "CREATE INDEX payments_amount_idx ON public.payments USING btree (amount)",
      },
    ]);
    await db.query("insert into payments (customer_id, amount) values (1, 3000000000)");
    expect((await db.query("select max(amount) as max from payment_list")).rows).toEqual([
      { max: "3000000000" },
    ]);
    expect((await db.query("select count(*) from pg_trigger where not tgisinternal")).rows).toEqual([
      { count: "0" },
    ]);
  });
});

test.each(HOSTS)("落とし穴は、書いてあるとおりに起きる: %s", async (host) => {
  const swapWithout = (...patterns: RegExp[]) => {
    const all = sql(STEP.swap);
    const kept = all.filter((s) => !patterns.some((p) => p.test(s)));
    expect(kept.length).toBeLessThan(all.length);
    return kept;
  };
  const back = /payments_amount_back/;

  // 先にデータを移すと、トリガーを作るまでの書き込みが漏れる
  await withDatabase(host, async (db) => {
    await until(db, "add");
    await run(db, sql(STEP.move));
    await db.query("update payments set amount = 99 where id = 1");
    await run(db, sql(STEP.sync));
    expect(await run(db, sql(STEP.check))).toEqual([{ mismatches: "1" }]);
  });

  await withDatabase(host, async (db) => {
    await until(db, "require");
    // 元の列が必須のまま。デフォルトがあると空にはならないが、書いた値も残らない
    await db.query("begin");
    await run(db, swapWithout(/^(BEGIN|COMMIT)/, back, /DROP NOT NULL/));
    await db.query("alter table payments alter amount_old drop default");
    expect(await failure(db, "insert into payments (customer_id, amount) values (1, 5)")).toBe("23502");
    await db.query("rollback");

    // 逆向きの同期とビューの作り直しがない
    await db.query("begin");
    await run(db, swapWithout(/^(BEGIN|COMMIT)/, back, /VIEW/));
    await db.query("update payments set amount = 77 where id = 1");
    expect((await db.query("select amount from payment_list where id = 1")).rows).toEqual([{ amount: 1 }]);
    expect((await db.query("select amount_old from payments where id = 1")).rows).toEqual([
      { amount_old: 1 },
    ]);
    await db.query("rollback");

    // 逆向きの同期では、元の型に入らない値を書けない。列の名前のない INSERT は、元の列の位置に書く
    await run(db, sql(STEP.swap));
    expect(await failure(db, "insert into payments (customer_id, amount) values (1, 3000000000)")).toBe(
      "22003",
    );
    await db.query("insert into payments overriding system value values (9001, 1, 55)");
    expect((await db.query("select amount from payments where id = 9001")).rows).toEqual([{ amount: "0" }]);
  });

  // 変換に失敗すると、書き込みごと失敗する
  await withDatabase(host, async (db) => {
    await db.query("create table payments (id integer primary key, amount text, amount_new integer)");
    const [create, trigger] = sql(STEP.sync).filter((s) => /^CREATE/.test(s)) as [string, string];
    await run(db, [create, trigger]);
    expect(await failure(db, "insert into payments (id, amount) values (1, '12a')")).not.toBe("成功した");
    await db.query("drop trigger zz_payments_amount_sync on payments");
    await db.query(
      "create or replace function payments_amount_sync() returns trigger language plpgsql as 'begin new.amount_new := new.amount::integer; return new; end'",
    );
    await run(db, [trigger]);
    expect(await failure(db, "insert into payments (id, amount) values (1, '12a')")).toBe("22P02");
    expect((await db.query("select count(*) from payments")).rows).toEqual([{ count: "0" }]);
  });

  // 外部キー、CHECK 制約、列の権限は、元の列に残る
  await withDatabase(host, async (db) => {
    await db.query(`create table p (id integer primary key); insert into p values (1);
      create table c (a integer references p check (a > 0), a_new bigint);
      grant select (a) on c to pg_read_all_stats;
      alter table c rename a to a_old; alter table c rename a_new to a`);
    expect(await failure(db, "insert into c (a) values (-5)")).toBe("成功した");
    const { rows } = await db.query(
      "select has_column_privilege('pg_read_all_stats', 'c', 'a', 'select') as new, has_column_privilege('pg_read_all_stats', 'c', 'a_old', 'select') as old",
    );
    expect(rows).toEqual([{ new: false, old: true }]);
  });

  // 自動採番
  await withDatabase(host, async (db) => {
    await db.query(
      `create table s (id serial primary key, id_new bigint); alter table s alter id_new set default nextval('s_id_seq')`,
    );
    expect(await failure(db, "alter table s drop column id")).toBe("2BP01");
    await db.query("alter sequence s_id_seq as bigint owned by s.id_new");
    expect(await failure(db, "alter table s drop column id")).toBe("成功した");
    await db.query("insert into s default values");

    await db.query(`create table i (id integer generated always as identity, id_new bigint not null);
      insert into i (id_new) values (1), (2);
      alter table i rename id to id_old; alter table i rename id_new to id`);
    expect(await failure(db, "insert into i default values")).toBe("23502");
    await db.query(`begin; alter table i alter id_old drop identity, alter id_old drop not null;
      alter table i alter id add generated always as identity;
      select setval(pg_get_serial_sequence('i', 'id'), (select max(id) from i)); commit`);
    await db.query("insert into i default values");
    expect((await db.query("select max(id) as max from i")).rows).toEqual([{ max: "3" }]);
  });

  // 更新日時のトリガーは、データを移すときにも動く
  await withDatabase(host, async (db) => {
    await until(db, "sync");
    await db.query(`create function touch() returns trigger language plpgsql as 'begin new.note := ''touched''; return new; end';
      create trigger touch before update on payments for each row execute function touch()`);
    await run(db, sql(STEP.move));
    expect((await db.query("select distinct note from payments")).rows).toEqual([{ note: "touched" }]);
  });
});

test.each(HOSTS)("長く止めない書き方は、読み書きを止めずに確かめる: %s", async (host) => {
  await withDatabase(host, async (db, name) => {
    await run(db, EXAMPLE());
    await db.query("insert into customers values (1, 'a')");
    await db.query(ROWS);
    /** その文が取る、いちばん強いロック */
    const lockOf = async (s: string, table = "payments") => {
      await db.query("begin");
      await db.query(s);
      const { rows } = await db.query(
        "select mode from pg_locks where relation = $1::regclass and pid = pg_backend_pid()",
        [table],
      );
      await db.query("commit");
      return rows.map((r) => r.mode as string);
    };
    const STOPS = /^(AccessExclusive|Exclusive|ShareRowExclusive|Share)Lock$/;

    await run(db, sql("インデックスとユニーク制約"));
    await run(db, sql("インデックスとユニーク制約", 1));
    expect(await run(db, sql("インデックスとユニーク制約", 2))).toEqual([]);
    await db.query("create table d (a integer); insert into d values (1), (1)");
    expect(await failure(db, "create unique index concurrently d_key on d (a)")).toBe("23505");
    expect(await run(db, sql("インデックスとユニーク制約", 2))).toEqual([{ name: "d_key", pid: null }]);

    const [add, validate, require, remove] = sql("必須にする") as [string, string, string, string];
    await db.query(add);
    for (const mode of await lockOf(validate)) expect(mode).not.toMatch(STOPS);
    // 全部の行を確かめ直さないことは、DB の知らせで分かる
    const notices: string[] = [];
    db.on("notice", (n) => notices.push(n.message ?? ""));
    await db.query("set client_min_messages = debug1");
    await db.query(require);
    await db.query("reset client_min_messages");
    expect(notices.join("\n")).toMatch(/sufficient to prove/);
    await db.query(remove);

    const [reference, confirm] = sql("外部キーを付ける") as [string, string];
    await db.query(reference);
    for (const mode of [
      ...(await lockOf(confirm)),
      ...(await lockOf("select 1 from customers", "customers")),
    ])
      expect(mode).not.toMatch(STOPS);

    // 改名しても、古い名前で読み書きできる
    await run(db, sql("改名する"));
    await db.query("insert into customers values (2, 'b')");
    await db.query("update customers set name = 'c' where id = 2");
    expect((await db.query("select name from clients where id = 2")).rows).toEqual([{ name: "c" }]);

    // 列を消す。使っているものがあれば、失敗して名前が分かる
    await db.query("alter table payments alter note drop default");
    expect(await failure(db, "insert into payments (customer_id) values (1)")).toBe("23502");
    await db.query("alter table payments alter code drop not null");
    await run(db, sql("列を消す"));
    await db.query("insert into payments (customer_id) values (1)");
    await db.query("create view n as select note from payments");
    expect(await failure(db, sql("列を消す", 1)[0] as string)).toBe("2BP01");
    await db.query("drop view n");
    await run(db, sql("列を消す", 1));

    // 待つ時間の上限と、待たせている処理の探し方
    await connected(host, name, async (other) => {
      await other.query("begin");
      await other.query("select count(*) from payments");
      expect((await run(db, sql("失敗したとき"))).map((r) => r.query)).toContain(
        "select count(*) from payments",
      );
      await db.query("set lock_timeout = '50ms'");
      expect(await failure(db, "alter table payments add column z integer")).toBe("55P03");
      await other.query("rollback");
    });
  });
});

test.each(HOSTS)("表が止まる手順と、止まるものは、書いてあるとおり: %s", async (host) => {
  await withDatabase(host, async (db, name) => {
    await connected(host, name, async (other) => {
      const [table = ""] = guide.split("## 列を並べて移す")[1]?.match(/\| 手順 \|[\s\S]*?\n\n/) ?? [];
      const rowOf = (n: number) =>
        table.split("\n").find((l) =>
          l
            .split("|")[1]
            ?.split("、")
            .some((s) => Number(s) === n),
        ) ?? "";
      /** 読み取りか書き込みの途中の処理があるとき、それに待たされるか */
      const stopped = async (lock: "ACCESS SHARE" | "ROW EXCLUSIVE", s: string) => {
        await other.query(`begin; lock table payments in ${lock} mode`);
        await db.query("set lock_timeout = '100ms'");
        // 流せたときは取り消す。自分で確定しながら進む DO は囲めないが、何度流しても同じ
        const cancel = !s.startsWith("DO");
        if (cancel) await db.query("begin");
        const result = await failure(db, s);
        if (cancel) await db.query("rollback");
        await other.query("rollback");
        expect(["成功した", "55P03"], s).toContain(result);
        return result === "55P03";
      };
      const SETTING = /^(BEGIN|COMMIT|SET)\b/;
      await run(db, EXAMPLE());
      await db.query("insert into customers values (1, 'a')");
      await db.query(ROWS);
      for (const [i, step] of Object.values(STEP).entries()) {
        const seen = { reads: false, writes: false };
        for (const s of sql(step).filter((s) => !SETTING.test(s))) {
          // CONCURRENTLY は、ほかの処理の終わりを待つが、後から来たものを止めない。下のテストで確かめる
          if (!/CONCURRENTLY/.test(s)) {
            const [reads, writes] = [await stopped("ACCESS SHARE", s), await stopped("ROW EXCLUSIVE", s)];
            if (/VALIDATE/.test(s)) expect([reads, writes]).toEqual([false, false]);
            seen.reads ||= reads;
            seen.writes ||= writes;
          }
          await db.query("set lock_timeout = 0");
          if (!s.startsWith("LOCK")) await db.query(s);
        }
        const words = seen.reads ? "読み書きの両方" : seen.writes ? "書き込みだけ" : "止まりません";
        expect(rowOf(i + 1), step).toContain(words);
      }
    });
  });
});

test.each(HOSTS)(
  "CONCURRENTLY は、待つ間も読み書きを止めない。途中のものは pid で分かる: %s",
  async (host) => {
    await withDatabase(host, async (db, name) => {
      await run(db, EXAMPLE());
      await db.query("insert into customers values (1, 'a')");
      await db.query(ROWS);
      const build = "create index concurrently slow_idx on payments (code)";
      const invalid = () => run(db, sql("インデックスとユニーク制約", 2));
      await connected(host, name, (writer) =>
        connected(host, name, async (builder) => {
          // 書き込みの途中の処理があると、終わるまで待つ
          await writer.query("begin; update payments set code = 'x' where id = 1");
          const { rows } = await builder.query("select pg_backend_pid() as pid");
          await builder.query("set lock_timeout = 0");
          const building = builder.query(build);
          building.catch(() => undefined);
          await expect.poll(invalid).toEqual([{ name: "slow_idx", pid: rows[0].pid }]);
          await db.query("set lock_timeout = '2s'");
          await db.query("select count(*) from payments");
          await db.query("insert into payments (customer_id) values (1)");
          await writer.query("rollback");
          await building;
          expect(await invalid()).toEqual([]);
          await db.query("drop index slow_idx");

          // 上限を付けると、時間切れで、使えないインデックスが残る
          await writer.query("begin; update payments set code = 'x' where id = 1");
          await builder.query("set lock_timeout = '100ms'");
          expect(await failure(builder, build)).toBe("55P03");
          await writer.query("rollback");
          // エラーは、DB がロックを放すより一瞬早く届くことがある
          await expect.poll(invalid).toEqual([{ name: "slow_idx", pid: null }]);
          await db.query("drop index concurrently slow_idx");
        }),
      );
    });
  },
);

test.each(HOSTS)("手順 1 から 5 までの、どこでやめても元に戻る: %s", async (host) => {
  const shape = async (db: pg.Client) =>
    (
      await db.query(`select array_agg(what order by what) as all from (
        select attname || format_type(atttypid, atttypmod) || attnotnull as what from pg_attribute
          where attrelid = 'payments'::regclass and attnum > 0 and not attisdropped
        union all select indexname from pg_indexes where tablename = 'payments'
        union all select conname from pg_constraint where conrelid = 'payments'::regclass
        union all select tgname from pg_trigger where tgrelid = 'payments'::regclass and not tgisinternal
        union all select proname from pg_proc where pronamespace = 'public'::regnamespace) x`)
    ).rows;
  let before: unknown;
  await withDatabase(host, async (db) => {
    await run(db, EXAMPLE());
    before = await shape(db);
  });
  for (const last of ["add", "sync", "move", "check", "require"] as const)
    await withDatabase(host, async (db) => {
      await until(db, last);
      const written = "insert into payments (customer_id, amount) values (1, 5)";
      if (last === "require") {
        // 列を先に消すと、書き込みが失敗する
        await db.query("begin; alter table payments drop column amount_new");
        expect(await failure(db, written)).toBe("42703");
        await db.query("rollback");
      }
      await run(db, UNDO());
      expect(await shape(db), last).toEqual(before);
      expect(await failure(db, written)).toBe("成功した");
    });
});

/** 手引きに書いた alter の指定。モデルのファイルと --output は除く */
function optionsIn(heading: string): string[] {
  const [, section = ""] = guide.split(new RegExp(`^#+ ${heading}$`, "m"));
  const [, line = ""] =
    section.match(/^```sh\nkasasagi alter \S+ --db --output \S+((?: |\\\n)[^`]*)```$/m) ?? [];
  const found = line.replaceAll("\\\n", " ").split(/\s+/).filter(Boolean);
  if (found.length === 0) throw new Error(`手引きの「${heading}」に、alter の例がない`);
  return found;
}
/** 今の DB から作ったモデルを edit で直し、手引きの指定で作った SQL を流す。違いがなくなる */
async function altered(
  db: pg.Client,
  host: string,
  name: string,
  heading: string,
  edit: (m: Model) => Model,
) {
  const connection = { host, user: "postgres", database: name, tls: "" as const };
  const { model } = await importModel({ database: "postgresql", name: "x", schema: "public", connection });
  const dir = await mkdtemp(join(tmpdir(), "guide-"));
  for (const [key, value] of Object.entries({ PGHOST: host, PGUSER: "postgres", PGDATABASE: name }))
    vi.stubEnv(key, value);
  try {
    const path = join(dir, "myapp.kasasagi.json");
    await writeFile(path, serializeModel(edit(model)));
    const alter = async (...args: string[]) => {
      let [out, err] = ["", ""];
      const done = await command(["alter", path, "--db", ...args], {
        stdout: (t) => {
          out += t;
        },
        stderr: (t) => {
          err += t;
        },
      });
      return { code: done, out, err };
    };
    const made = await alter(...optionsIn(heading));
    expect(made, made.err).toMatchObject({ code: 0 });
    await db.query(made.out);
    expect(await alter()).toMatchObject({ code: 0 });
    return made.out;
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true });
  }
}
const without = (column: string) => (m: Model) => ({
  ...m,
  tables: m.tables.map((t) => ({
    ...t,
    columns: t.columns.filter((c) => c.name !== column),
    indexes: t.indexes?.filter((i) => !i.columns.some((c) => c.name === column)),
  })),
});

test.each(HOSTS)("手引きの alter の指定は、そのまま使える: %s", async (host) => {
  await withDatabase(host, async (db, name) => {
    await until(db, "swap");
    // トリガーと関数を消してから
    const [remove, forget] = sql(STEP.drop).filter((s) => /^DROP/.test(s)) as [string, string];
    const written = "insert into payments (customer_id, amount) values (1, 5)";
    await db.query("begin");
    await db.query("alter table payments drop column amount_old");
    expect(await failure(db, written)).toBe("42703");
    await db.query("rollback");
    await run(db, [remove, forget]);
    await altered(db, host, name, STEP.drop, without("amount_old"));
    await db.query(written);

    const dropped = await altered(db, host, name, "列を消す", without("note"));
    expect(dropped).toContain("SELECT count(*) FROM public.payments WHERE note IS NOT NULL;");

    await altered(db, host, name, "改名する", (m) => renameTable(m, "customers", "clients"));
    expect((await db.query("select count(*) from clients")).rows).toEqual([{ count: "1" }]);
  });
});

test("手引きの SQL は、すべて試している", () => {
  expect([...blocks.values()].flat().filter((b) => !used.has(b))).toEqual([]);
});
