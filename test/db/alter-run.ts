// DB を変える SQL を作って流し、変わるべきものだけが変わったことを確かめる。
import type pg from "pg";
import { expect } from "vitest";
import { type Alteration, type Choices, NOTHING_CHOSEN, planAlter } from "../../src/core/alter/plan.ts";
import { stepsOf } from "../../src/core/alter/steps.ts";
import { writeAlteration } from "../../src/core/alter/write.ts";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { ident } from "../../src/core/dialects/postgresql/ddl.ts";
import { referenceType } from "../../src/core/dialects/postgresql/types.ts";
import { compare, type Model } from "../../src/core/model.ts";
import { readForAlter } from "../../src/server/import/postgresql.ts";
import { dataOf, definitionsOf } from "../alter-samples.ts";

export async function planFor(
  mine: Model,
  host: string,
  database: string,
  schema = "public",
  choices: Choices = NOTHING_CHOSEN,
): Promise<Alteration> {
  const { catalog, facts } = await readForAlter({ host, database, user: "postgres" }, schema);
  const now: Other = {
    ...modelFromCatalog("x", catalog),
    theirs: { kind: "database", database: "postgresql", schema },
  };
  return planAlter(mine, now, facts, choices);
}
export const idsOf = (a: Alteration) => ({
  included: a.included.map((d) => d.id).sort(),
  omitted: a.omitted.map((o) => o.difference.id).sort(),
});

/** 選んだ変更だけで変わる定義の名前か */
function mayChange(a: Alteration): (name: string) => boolean {
  const changed = new Set(
    a.included.flatMap((d) => {
      if (d.object === "column" && d.field !== undefined) return [`column ${d.table}.${d.name}`];
      return [];
    }),
  );
  // 採番の型を広げても、始まり、増分、今の番号は変わらない
  return (name) => changed.has(name.replaceAll('"', ""));
}

/** 流して、変わるべきものだけが変わったことを確かめる。流した変更の種類を返す */
export async function applyAlter(
  mine: Model,
  db: pg.Client,
  host: string,
  name: string,
): Promise<Alteration> {
  const a = await planFor(mine, host, name);
  const [data, definitions] = [await dataOf(db, a.now.tables), await definitionsOf(db)];
  const { sql } = writeAlteration(a, { transaction: true });
  await db.query(sql).catch((e: Error) => {
    throw new Error(`${e.message}\n${sql}`);
  });
  expect(await dataOf(db, a.now.tables), sql).toEqual(data);

  const now = await definitionsOf(db);
  const allowed = mayChange(a);
  for (const [key, body] of definitions) if (!allowed(key)) expect([key, now.get(key)]).toEqual([key, body]);

  const after = await planFor(mine, host, name);
  const left = idsOf(after);
  expect([...left.included, ...left.omitted].sort(), sql).toEqual(idsOf(a).omitted);
  return a;
}

// ---- 改名と、指定して含める変更 ----

export interface Ran {
  plan: Alteration;
  sql: string;
  /** 確かめる SELECT 文の結果。違いの id で引く */
  counts: Map<string, number[]>;
  /** 流せたか。失敗したときは、元に戻ったことを確かめてある */
  error?: string;
}

/** モデルの名前で書いた、値の一覧。cast は、前の型に戻して読むカラム */
async function rowsOf(
  db: pg.Client,
  a: Alteration,
  without: ReadonlySet<string>,
  back: ReadonlyMap<string, string>,
): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const t of a.now.tables) {
    if (without.has(t.name)) continue;
    const names = t.columns
      .filter((c) => !without.has(JSON.stringify([t.name, c.name])))
      .map((c) => {
        const type = back.get(JSON.stringify([t.name, c.name]));
        return `${type === undefined ? ident(c.name) : `cast(${ident(c.name)} as ${type})`}::text`;
      });
    if (names.length === 0) continue;
    const { rows } = await db.query({
      text: `select ${names.join(", ")} from ${ident(t.name)}`,
      rowMode: "array",
    });
    found[t.name] = rows.map((r) => JSON.stringify(r)).sort(compare);
  }
  return found;
}

const TEXT = /^(text|varchar|char|character|bpchar)\b/i;
const bare = (name: string) => name.replaceAll('"', "");

/** 指定した改名と変更の SQL を流し、選んだものだけが変わったか、失敗してすべて元に戻ったことを確かめる */
export async function applyChosen(
  mine: Model,
  db: pg.Client,
  host: string,
  name: string,
  choices: Partial<Choices>,
): Promise<Ran> {
  const plan = await planFor(mine, host, name, "public", { ...NOTHING_CHOSEN, ...choices });
  expect(JSON.stringify(plan.problems)).toBe("[]");
  const { sql } = writeAlteration(plan, { transaction: true });
  const steps = stepsOf(plan, true);

  // 確かめる文は、流す前の名前で書いてある。コメントから写したものが、そのまま動く
  const counts = new Map<string, number[]>();
  const unread: string[] = [];
  for (const s of steps) {
    if (!s.held || !s.difference) continue;
    const own: number[] = [];
    for (const c of s.checks?.counts ?? []) {
      expect(sql).toContain(`\n--   ${c.sql}\n`);
      const found = await db.query<{ count: string }>(c.sql).catch((e: Error) => {
        if (!s.checks?.beyond.some((b) => b.startsWith("この文が失敗するなら")))
          throw new Error(`${e.message}\n${c.sql}\n${sql}`);
        unread.push(c.sql);
      });
      own.push(found ? Number(found.rows[0]?.count) : 1);
    }
    counts.set(s.difference.id, own);
  }
  // 数える文が失敗するのは、型の変更の文が 0 件でないときだけ
  if (unread.length > 0)
    expect(
      plan.included.some((d) => d.field === "type" && counts.get(d.id)?.some((n) => n > 0)),
      unread.join("\n"),
    ).toBe(true);

  const picked = plan.included;
  const lost = new Set(
    picked
      .filter((d) => d.op === "add" && (d.object === "table" || d.object === "column"))
      .map((d) => (d.object === "table" ? d.name : JSON.stringify([d.table, d.name]))),
  );
  const retyped = new Map(
    picked
      .filter((d) => d.object === "column" && d.field === "type")
      .map((d) => [JSON.stringify([d.table, d.name]), d] as const),
  );
  // 文字を数にすると、1 が 1.00 になる。末尾の 0 だけの違いは、同じ値とみなす(文書に書いてある)
  const numbered = new Set(
    [...retyped]
      .filter(([, d]) => TEXT.test(String(d.theirs)) && /^(numeric|decimal)\b/i.test(String(d.mine)))
      .map(([k]) => k),
  );
  const back = new Map(
    [...retyped].map(([k, d]) => [k, numbered.has(k) ? "text" : referenceType(String(d.theirs))] as const),
  );

  // 改名だけを流した形と比べる。ビューや制約の定義は、改名で書き方が変わる
  const raw = await definitionsOf(db);
  await db.query("begin");
  for (const s of steps)
    if (s.difference?.op === "rename" && ["table", "column"].includes(s.difference.object))
      await db.query(s.sql.join("\n"));
  const [data, definitions] = [await rowsOf(db, plan, lost, new Map()), await definitionsOf(db)];
  await db.query("rollback");
  expect(definitions.size).toBe(raw.size);
  const before = await rowsOf(db, { ...plan, now: plan.before }, new Set(), new Map());

  const error = await db.query(sql).then(
    () => undefined,
    async (e: Error) => {
      await db.query("rollback");
      return e.message;
    },
  );
  if (error !== undefined) {
    expect(await definitionsOf(db)).toEqual(raw);
    expect(await rowsOf(db, { ...plan, now: plan.before }, new Set(), new Map())).toEqual(before);
    // どれも 0 件で、確かめられないとも書いていないのに、失敗してはならない
    const warned = steps.some(
      (s) =>
        s.held &&
        ((s.checks?.beyond.length ?? 0) > 0 || (counts.get(s.difference?.id ?? "") ?? []).some((n) => n > 0)),
    );
    if (!warned) throw new Error(`確かめる文では分からない失敗: ${error}\n${sql}`);
    return { plan, sql, counts, error };
  }

  // 0 件と出たカラムは、前の型に戻すと同じ値になる。変わったなら、エラーにならないことが書いてある
  const changed = new Set<string>();
  for (const [key, d] of retyped) {
    if (lost.has(d.table as string) || (counts.get(d.id) ?? []).every((n) => n === 0)) continue;
    changed.add(key);
  }
  const without = (r: Record<string, string[]>, skipped: ReadonlySet<string>) =>
    Object.fromEntries(
      Object.entries(r).map(([t, rows]) => {
        const names = (plan.now.tables.find((x) => x.name === t)?.columns ?? []).filter(
          (c) => !lost.has(JSON.stringify([t, c.name])),
        );
        const kept = names.map((c) => !skipped.has(JSON.stringify([t, c.name])));
        const plain = (x: unknown, i: number) =>
          typeof x === "string" && numbered.has(JSON.stringify([t, names[i]?.name]))
            ? x.replace(/^(-?\d+)(?:\.0+|(\.\d*[1-9])0+)$/, "$1$2")
            : x;
        return [
          t,
          rows
            .map((x) => JSON.stringify((JSON.parse(x) as unknown[]).map(plain).filter((_, i) => kept[i])))
            .sort(compare),
        ];
      }),
    );
  // 変わったカラムは、前の型に戻せないことがあるので読まない
  const readable = new Map([...back].filter(([k]) => !changed.has(k)));
  const after = await rowsOf(db, plan, lost, readable);
  expect(without(after, changed), sql).toEqual(without(data, changed));

  const now = await definitionsOf(db);
  const names = new Set(
    picked.flatMap((d) => {
      if (d.object === "column" && d.table !== undefined) return [`${d.table}.${d.name}`];
      const key = plan.now.tables.find((t) => t.name === d.table)?.primaryKey?.name;
      return d.object === "primaryKey"
        ? [key ?? `${d.table}_pkey`]
        : [d.name, ...(d.op === "rename" ? [String(d.theirs)] : [])];
    }),
  );
  const isMine = (key: string) => {
    const words = bare(key).split(" ");
    return (
      names.has(words.at(-1) as string) ||
      [...lost].some((t) => !t.startsWith("[") && words[1]?.split(".")[0] === t)
    );
  };
  // 消した表のインデックスの名前には、表の名前が付かない
  for (const [n, o] of plan.facts.owners) if (lost.has(o.table)) names.add(n);
  // 採番は、カラムと一緒に消えるか、型と一緒に変わる
  const sequences = new Set(
    [...plan.facts.owners]
      .filter(([, o]) => o.column !== undefined && names.has(`${o.table}.${o.column}`))
      .map(([n]) => `sequence ${n}`),
  );
  const told = (sql.match(/^-- .*(一緒に消えるもの|使っているかもしれないもの): .*$/gm) ?? []).join("\n");
  for (const [key, body] of definitions) {
    if (now.get(key) === body || isMine(key) || sequences.has(key)) continue;
    // 選んでいないものが変わるなら、その名前が書いてある
    if (told.includes(bare(key).split(" ").at(-1) as string)) continue;
    expect([key, now.get(key)], sql).toEqual([key, body]);
  }

  const next = await planFor(mine, host, name);
  const left = idsOf(next);
  expect([...left.included, ...left.omitted].sort(), sql).toEqual(idsOf(plan).omitted);
  return { plan, sql, counts };
}

/** 案内した指定だけを選ぶ */
export const offered = (a: Alteration): string[][] =>
  a.omitted.flatMap((o) => (o.include === undefined ? [] : [o.include]));
