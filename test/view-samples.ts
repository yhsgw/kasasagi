// ビューの SELECT 文の見本。元になるテーブルとカラムを正しく読み取れるかを、本物の DB と比べるために使う。
import { emptyModel, type Model, type View } from "../src/core/model.ts";
import { forBigQuery } from "./bigquery-samples.ts";
import { forSqlite } from "./sqlite-samples.ts";

const id = { name: "id", type: "integer", notNull: true };
const key = { primaryKey: { columns: ["id"] } };

/** SELECT 文が読むテーブル。型は PostgreSQL の書き方 */
export function shopTables(): Model {
  return {
    ...emptyModel("views"),
    tables: [
      {
        name: "customer",
        columns: [
          id,
          { name: "name", type: "varchar(50)", notNull: true },
          { name: "status", type: "varchar(10)" },
          { name: "region", type: "varchar(20)" },
          { name: "introduced_by", type: "integer" },
        ],
        ...key,
      },
      {
        name: "orders",
        columns: [
          id,
          { name: "customer_id", type: "integer" },
          { name: "status", type: "varchar(10)" },
          { name: "amount", type: "numeric(12,2)" },
          { name: "ordered_at", type: "timestamptz" },
        ],
        ...key,
      },
      {
        name: "items",
        columns: [
          id,
          { name: "order_id", type: "integer" },
          { name: "product_id", type: "integer" },
          { name: "quantity", type: "integer" },
          { name: "price", type: "numeric(12,2)" },
        ],
        ...key,
      },
      {
        name: "product",
        columns: [
          id,
          { name: "category_id", type: "integer" },
          { name: "name", type: "varchar(50)" },
          { name: "cost", type: "numeric(12,2)" },
        ],
        ...key,
      },
      {
        name: "category",
        columns: [id, { name: "parent_id", type: "integer" }, { name: "name", type: "varchar(50)" }],
        ...key,
      },
      {
        name: "payment",
        columns: [
          id,
          { name: "order_id", type: "integer" },
          { name: "method", type: "varchar(10)" },
          { name: "amount", type: "numeric(12,2)" },
        ],
        ...key,
      },
    ],
    views: [{ name: "base_view", sql: ["select id from customer"], columns: [{ name: "id" }] }],
  };
}

/** 顧客ごとの売上の集計。WITH を重ね、中と外で同じ別名を使い回す */
const SALES = `
-- 顧客ごとの売上。支払い済みの注文だけを数える
with recursive tree (id, root_id, depth) as (
    select c.id, c.id, 0
    from category c
    where c.parent_id is null
    union all
    select c.id, t.root_id, t.depth + 1
    from category c
    join tree t on t.id = c.parent_id
),
paid as (
    select p.order_id, sum(p.amount) as amount
    from payment p
    where p.method in ('card', 'bank; transfer', 'it''s from items')
    group by p.order_id
),
sales_lines as (
    select
        o.customer_id,
        o.id as order_id,
        t.root_id,
        sum(i.quantity * i.price) as sales,
        sum(i.quantity * (i.price - coalesce(p.cost, 0))) as profit
    from orders o
    join items i on i.order_id = o.id
    left join product p on p.id = i.product_id
    left join tree t on t.id = p.category_id
    where o.status <> 'canceled'
      and exists (select 1 from paid p where p.order_id = o.id and p.amount >= o.amount)
    group by o.customer_id, o.id, t.root_id
),
ranked as (
    select
        l.customer_id,
        l.root_id,
        sum(l.sales) as sales,
        sum(l.profit) as profit,
        count(distinct l.order_id) as orders,
        row_number() over (partition by l.customer_id order by sum(l.sales) desc, l.root_id) as place
    from sales_lines l
    group by l.customer_id, l.root_id
)
select
    c.id as customer_id,
    c.name,
    coalesce(c.region, '(なし)') as region, /* 住所の from は使わない */
    r.orders,
    r.sales,
    case
        when r.sales = 0 then 0
        else round(100 * r.profit / r.sales, 1)
    end as profit_rate,
    g.name as top_category,
    (
        select count(*)
        from customer c2
        where c2.introduced_by = c.id
          and c2.id in (select o.customer_id from orders o where o.status = 'done')
    ) as introduced
from customer c
left join ranked r on r.customer_id = c.id and r.place = 1
left join category g on g.id = r.root_id
where c.status is null or c.status not in ('closed', 'test') -- order by は付けない`;

/** 種類の違う行を UNION ALL でつないだ、入出金の一覧 */
const LEDGER = `
select x.kind, x.order_id, x.customer_id, x.amount, sum(x.amount) over (partition by x.customer_id) as total
from (
    select 'order' as kind, o.id as order_id, o.customer_id, o.amount
    from orders o
    where not exists (select 1 from payment where payment.order_id = o.id and payment.method = 'void')
    union all
    select 'payment', p.order_id, o.customer_id, -p.amount
    from (payment p join orders o on o.id = p.order_id)
    union all
    select concat('gift', ''), null, c.id, 0
    from customer as c, category as g
    where c.region = g.name and g.parent_id is null
) x
where x.amount <> 0`;

/** どの DB でも同じように書けるもの */
export const COMMON: readonly string[] = [
  "select id, name from customer",
  "select c.id, c.name from customer c where c.status='from orders'",
  "select c.id from customer as c join orders o on o.customer_id=c.id left join items i on i.order_id=o.id",
  "select c.id from customer c, orders o where o.customer_id=c.id",
  "select id from customer where id in (select customer_id from orders where amount > (select avg(price) from items))",
  "with x as (select id from customer), y(k) as (select customer_id from orders) select x.id from x join y on y.k=x.id",
  "with orders as (select id from customer) select id from orders",
  "with recursive r(n) as (select 1 union all select n+1 from r where n<3) select r.n, c.id from r join customer c on c.id=r.n",
  "with a as (with b as (select id from orders) select id from b) select id from a",
  "select id from (with q as (select id from items) select id from q) z",
  "select id from customer union all select id from orders",
  "select s.id from (select id from customer) s",
  "select s.id from (select c.id from customer c join orders o on o.id=c.id) s join items on items.id=s.id",
  "select a.id from (customer a join orders b on a.id=b.id) join items i on i.id=a.id",
  "select a.id from ((customer a join orders b on a.id=b.id) join items i on i.id=a.id)",
  "select (select count(*) from orders o where o.customer_id=c.id) as n, c.id from customer c",
  "select case when exists (select 1 from items) then 1 else 0 end as f",
  "select id -- from orders\n from customer /* join items */",
  "select 'it''s from orders' as s, id from customer",
  "select count(*) as orders from customer",
  "select id as \n items from customer",
  "select status from customer group by status having count(*)>1 order by status",
  "select v.id from base_view v join orders on orders.id=v.id",
  "select c.id from customer c join customer d on c.id=d.id",
  "select c.id from customer c cross join orders o",
  "select 1 as a",
  "select sum(amount) over (partition by customer_id order by id) as s from orders",
  "select c.id, x.m from customer c join (select customer_id, max(id) m from orders group by customer_id) x on x.customer_id=c.id",
  "select id from customer where name like '%;%'",
  "SELECT ID FROM customer",
  "select customer.id, customer.name label from customer",
  "select c.id from customer c left outer join orders o using (id)",
  "select id from customer order by (select count(*) from orders)",
  SALES,
  LEDGER,
];

export const POSTGRESQL: readonly string[] = [
  "select extract(year from ordered_at) as y from orders",
  "select substring(name from 1 for 2) as s from customer",
  "select trim(both ' ' from name) as t from customer",
  "select id from customer where name is distinct from status",
  "select name is not distinct from status as same, id from customer",
  "select c.id, l.id as oid from customer c, lateral (select o.id from orders o where o.customer_id=c.id limit 1) l",
  "select id from only customer",
  "table customer",
  "select id from orders union all (table base_view)",
  "select g from generate_series(1,3) g",
  "select c.id, g.x from customer c, generate_series(1,2) as g(x)",
  "select g.v, g.n, c.id from unnest(array[1,2]) with ordinality as g(v, n) join customer c on c.id = g.v",
  "select $$from items$$ as t, id from customer",
  "select $q$ $$ from items $q$ as t, id from customer",
  "select E'a\\'from items' as t, id from customer",
  "select 'a\\' as t, id from customer",
  "select /* a /* from items */ b */ id from customer",
  "select id from public.customer",
  "select public.customer.id from public.customer",
  'select "id" from "customer"',
  "select distinct on (status) id from customer order by status, id",
  "values (1),(2)",
  "select id from customer tablesample system(10)",
  "with x as materialized (select id from customer) select id from x",
  "with x as not materialized (select id from customer) select id from x",
  "with customer as (select id from customer) select id from customer",
  "select u.x from customer c cross join lateral unnest(array[c.id]) as u(x)",
  "select filter_from.id from customer filter_from",
  "select id from customer for update",
  "select count(*) filter (where id>1) as n from customer",
  'select id::text collate "C" as t from customer',
  "select a.id from rows from (generate_series(1,2)) as a(id)",
  "select overlay(name placing 'x' from 1) as o from customer",
  "select id from customer intersect select id from orders",
  "select (c).id from customer c",
  "select id from orders where ordered_at > now() - interval '1 day'",
  "select id from customer order by id fetch first 3 rows with ties",
  "select cast(ordered_at as timestamp with time zone) as t from orders",
  "SELECT ID AS Shown FROM CUSTOMER",
  // 期間ごとの指標。集計の中の並べ替えと条件、LATERAL、GROUPING SETS
  `with days as (
    select d::date as day
    from generate_series(date '2026-01-01', date '2026-12-31', interval '1 day') as d
)
select
    days.day,
    s.region,
    count(o.id) filter (where o.status = 'done') as done,
    percentile_cont(0.5) within group (order by o.amount) as median,
    string_agg(distinct s.name, ', ' order by s.name) as names,
    jsonb_build_object('last', max(last.name), 'n', count(*)) as info,
    grouping(s.region) = 1 as is_total
from days
left join orders o on o.ordered_at >= days.day and o.ordered_at < days.day + 1
left join customer s on s.id = o.customer_id
left join lateral (
    select p.name
    from items i join product p on p.id = i.product_id
    where i.order_id = o.id
    order by i.price desc nulls last
    limit 1
) last on true
where extract(dow from days.day) not in (0, 6)
group by grouping sets ((days.day, s.region), (days.day))
window w as (order by days.day)`,
];

export const MYSQL: readonly string[] = [
  "select extract(year from ordered_at) as y from orders",
  "select substring(name from 1 for 2) as s from customer",
  "select trim(both ' ' from name) as t from customer",
  "select `id` from `customer`",
  "select 'a\\'from items' as t, id from customer",
  'select "from items" as t, id from customer',
  "select id from customer # from items\n",
  "select id from customer use index (primary)",
  "select id from orders where ordered_at > now() - interval 1 day",
  "select c.id from customer c join (orders o, items i) on o.id=c.id and i.id=c.id",
  "select c.id from customer c straight_join orders o on o.id=c.id",
  "select j.a from customer c, json_table('[1]', '$[*]' columns(a int path '$')) j",
  "select 5--1 as n, id from customer",
  // 月ごとの集計。DATE_FORMAT の % と、集計の中の並べ替え
  `with monthly as (
    select
        date_format(o.ordered_at, '%Y-%m') as month,
        o.customer_id,
        sum(if(o.status = 'done', o.amount, 0)) as sales
    from orders o
    where o.ordered_at >= date_sub(current_date, interval 12 month)
    group by date_format(o.ordered_at, '%Y-%m'), o.customer_id
)
select
    m.month,
    c.region,
    sum(m.sales) as sales,
    group_concat(distinct c.name order by c.name separator ' / ') as names,
    (select max(p.amount) from payment p join orders o on o.id = p.order_id where o.customer_id = min(c.id)) as top
from monthly m
inner join customer c on c.id = m.customer_id
group by m.month, c.region`,
];

export const SQLITE: readonly string[] = [
  "select [id] from [customer]",
  "select id from main.customer",
  "select id from customer indexed by cx",
  "select id from customer not indexed",
  "select j.value from customer, json_each('[1]') j",
  'select "id" from "customer"',
  "values (1)",
  "select trim(name) as t from customer",
  "with a as (select id from b), b as (select id from customer) select id from a",
  `select
    strftime('%Y-%m', o.ordered_at) as month,
    json_group_array(json_object('id', c.id, 'name', c.name)) as customers,
    total(i.quantity * i.price) as sales,
    max(case when p.name glob '[a-z]*' then p.name end) as [Last Product]
from orders as o
    natural left join (select id as order_no, customer_id from orders) as same
    inner join customer as c on c.id is o.customer_id
    left join items as i on i.order_id = o.id
    left join product as p on p.id = i.product_id
group by 1`,
];

/** 本物で確かめられない BigQuery のもの。読むテーブルの名前と、出力するカラムは手で書いた */
export const BIGQUERY: readonly [sql: string, tables: string[], outputs?: (string | undefined)[]][] = [
  ["select c.id from `my-project.shop.customer` c", ["customer"], ["id"]],
  ["select id from my-project.shop.customer", ["customer"], ["id"]],
  ["select id from `shop`.`customer` -- from shop.items", ["customer"], ["id"]],
  ["select 'a\\'from shop.items' as t from shop.customer", ["customer"], ["t"]],
  ["select '''it's from shop.items''' as t, r\"\\d\" as u from shop.customer", ["customer"], ["t", "u"]],
  ["select o.id, tag from shop.orders o, unnest(o.tags) as tag with offset as at", ["orders"], ["id", "tag"]],
  ["select o.id, t.x from shop.orders o cross join o.tags t", ["orders"], ["id", "x"]],
  ["select id from shop.orders for system_time as of timestamp '2026-01-01'", ["orders"], ["id"]],
  ["from shop.customer |> where id > 1", ["customer"]],
  ["select struct<a int64, b string>(1, 'x') as s, id from shop.customer", ["customer"], ["s", "id"]],
  ["select * except (name) from shop.customer", ["customer"], [undefined]],
  ["select extract(date from ordered_at at time zone 'Asia/Tokyo') as d from shop.orders", ["orders"], ["d"]],
  [
    `with events as (
    select
        o.id, o.customer_id, o.ordered_at,
        array_agg(struct(i.product_id, i.price) order by i.price desc limit 3) as top,
        any_value(o.amount having max o.ordered_at) as amount
    from \`shop.orders\` as o
    left join shop.items i on i.order_id = o.id
    where date(o.ordered_at) between date_sub(current_date('Asia/Tokyo'), interval 30 day) and current_date
    group by 1, 2, 3
    qualify row_number() over (partition by o.customer_id order by o.ordered_at desc) <= 10
)
select
    e.id,
    c.name as customer_name,
    (select sum(t.price) from unnest(e.top) as t) as top_total,
    array_length(e.top) as top_count,
    e.top[safe_offset(0)].product_id as best
from events as e
inner join \`shop.customer\` as c on c.id = e.customer_id
where not exists (select 1 from shop.payment p where p.order_id = e.id and regexp_contains(p.method, r'^(void|test)$'))`,
    ["customer", "items", "orders", "payment"],
    ["id", "customer_name", "top_total", "top_count", "best"],
  ],
];

const view = (name: string, sql: string, more: Partial<View> = {}): View => ({
  name,
  sql: sql.split("\n"),
  columns: [],
  ...more,
});

/** 難しい名前、コメント、重なったビュー、行のコメントで終わる SELECT 文。q は名前を囲む引用符 */
const trickyViews = (q: string): View[] => [
  view("a_top", `select b.id, b.${q}表示 名${q} from z_middle b`, {
    logicalName: "いちばん上",
    columns: [{ name: "id" }, { name: "名前", logicalName: "表示する名前", type: "varchar(50)" }],
  }),
  view("z_middle", "select c.id, c.name\nfrom customer c\nwhere c.status <> 'x' -- 最後はコメント", {
    logicalName: "顧客 '引用符' と \"記号\"",
    comment: "1 行目\n2 行目 */ ; -- 続き",
    columns: [
      { name: "id", logicalName: "番号", type: "integer" },
      { name: "表示 名", comment: "論理名なし\n2 行目", type: "varchar(50)" },
    ],
  }),
  view("select", "select o.id, o.amount\n\nfrom orders o\nwhere o.amount > 0", {
    columns: [{ name: "order" }, { name: "Total" }],
  }),
  view("no_columns", "select count(*) as n, max(id) as last from orders"),
];

const withViews = (model: Model, ...views: View[]): Model => ({
  ...model,
  views: [...model.views, ...views],
});

export const sqliteViews = (): Model => withViews(forSqlite(shopTables()), ...trickyViews('"'));

/** 権限と更新の検査は、MySQL と MariaDB でも同じように使える */
const UPDATABLE: View[] = [
  view("done_orders", "select id, amount from orders where status = 'done'", {
    security: "invoker",
    checkOption: "local",
    columns: [{ name: "id" }, { name: "amount" }],
  }),
  view("large_done_orders", "select id, amount from done_orders where amount > 100", {
    checkOption: "cascaded",
  }),
];

export const mysqlViews = (convert: (m: Model) => Model, schema?: string): Model => ({
  ...withViews(convert(shopTables()), ...trickyViews("`"), ...UPDATABLE),
  ...(schema === undefined ? {} : { schema }),
});

/** PostgreSQL のマテリアライズドビュー。インデックス、コメント、中身を入れないものを含む */
export const postgresqlViews = (schema = "public"): Model => ({
  ...withViews(
    shopTables(),
    ...trickyViews('"'),
    ...UPDATABLE,
    view(
      "sales_summary",
      "select o.customer_id, sum(o.amount) as total\nfrom orders o\ngroup by o.customer_id -- 顧客ごと",
      {
        materialized: true,
        logicalName: "売上の集計",
        columns: [
          { name: "customer_id", logicalName: "顧客" },
          { name: "Total", type: "numeric" },
        ],
        indexes: [
          { name: "sales_summary_uk", unique: true, columns: [{ name: "customer_id" }] },
          { name: "Sales Idx", columns: [{ name: "Total", order: "desc" }, { name: "customer_id" }] },
        ],
      },
    ),
    view("empty_summary", "select id from z_middle -- 中身なし", { materialized: true, noData: true }),
    view("reads_empty", "select id from empty_summary"),
    view("reads_summary", "select customer_id from sales_summary", { materialized: true }),
  ),
  schema,
});

export const bigqueryViews = (): Model => {
  const base = forBigQuery(shopTables());
  return {
    ...base,
    schema: "shop",
    tables: base.tables.map((t) => (t.name === "orders" ? { ...t, partitionBy: "DATE(ordered_at)" } : t)),
    views: [
      view("top_customers", "select c.id, c.name\nfrom shop.customer c\nqualify true -- 最後はコメント", {
        logicalName: "上位の顧客",
        comment: '"引用符" と \\',
        columns: [{ name: "id", logicalName: "番号" }, { name: "name" }],
      }),
      view(
        "daily_sales",
        "select o.ordered_at, o.customer_id, sum(o.amount) as total\nfrom shop.orders o\ngroup by o.ordered_at, o.customer_id",
        {
          materialized: true,
          logicalName: "日ごとの売上",
          columns: [
            { name: "ordered_at", type: "TIMESTAMP" },
            { name: "customer_id", type: "INT64", logicalName: "顧客" },
            { name: "total", type: "NUMERIC" },
          ],
          partitionBy: "DATE(ordered_at)",
          clusterBy: ["customer_id"],
          refreshMinutes: 60,
          stalenessMinutes: 270,
        },
      ),
      view("ranking", "select id, rank() over (order by amount) as place from shop.orders", {
        materialized: true,
        columns: [{ name: "id" }, { name: "place" }],
        autoRefresh: false,
        stalenessMinutes: 30,
        nonIncremental: true,
      }),
    ],
  };
};

/** 検査でエラーになり、本物も断るビュー。shopTables に足して使う */
export const REJECTED_VIEWS: [string, View[]][] = [
  ["テーブルと同じ名前", [view("orders", "select 1 as a")]],
  ["同じ名前のカラム", [view("v", "select id, id from orders")]],
  ["カラムが多い", [view("v", "select id from orders", { columns: [{ name: "a" }, { name: "b" }] })]],
  ["自分自身を読む", [view("v", "select id from v")]],
  [
    "循環",
    [view("v", "select w.id from w"), view("w", "select v.id from v"), view("x", "select w.id from w")],
  ],
];

/** WITH CHECK OPTION を付けられない、更新できないビュー */
export const NOT_UPDATABLE: [string, View[]][] = [
  "select status from orders group by status",
  "select distinct status from orders",
  "select id from orders union select id from items",
].map((sql) => [sql, [view("v", sql, { checkOption: "local" })]]);

export const REJECTED_MATERIALIZED: [string, View[]][] = [
  [
    "中身のないものを読む",
    [
      view("m", "select id from orders", { materialized: true, noData: true }),
      view("n", "select id from m", { materialized: true }),
    ],
  ],
  [
    "中身のないものを、普通のビューを通して読む",
    [
      view("m", "select id from orders", { materialized: true, noData: true }),
      view("n", "select id from m"),
      view("o", "select id from n", { materialized: true }),
    ],
  ],
  [
    "テーブルのものと同じ名前のインデックス",
    [
      view("m", "select id from orders", {
        materialized: true,
        columns: [{ name: "id" }],
        indexes: [{ name: "orders_pkey", columns: [{ name: "id" }] }],
      }),
    ],
  ],
];
