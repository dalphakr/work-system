import assert from "node:assert/strict";

// A different top-N bound for each OFFSET can reorder ties even when no
// transaction has changed the table. Follow the public cursor to exhaustion.
export async function exerciseSortedTies(pg, rows, viewer) {
  await pg`create table public.tied_rows(id integer unique, category integer)`;
  await pg`insert into public.tied_rows select n,n%3 from generate_series(1,1800)n`;
  async function collect(table, direction = "asc") {
    const items = [];
    let cursor;
    do {
      const page = await rows(viewer, table, {
        sort: { column: "category", direction },
        ...(cursor && { cursor }),
      });
      assert.equal(page.rows.length, 100);
      assert.equal(page.row_count, 1800);
      items.push(...page.rows);
      assert.ok(items.length <= 1800);
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(items.length, 1800);
    const groups = items.map((r) => Number(r.values.category));
    assert.deepEqual(
      groups,
      groups.toSorted((a, b) => (direction === "asc" ? a - b : b - a)),
    );
    return items;
  }
  const ids = (rows) =>
    rows.map((r) => Number(r.values.id)).sort((a, b) => a - b);
  const all = Array.from({ length: 1800 }, (_, i) => i + 1);
  const unique = await collect("tied_rows");
  const distinct = new Set(unique.map((r) => r.values.id));
  assert.equal(
    distinct.size,
    1800,
    `18 product pages contained ${distinct.size} distinct IDs`,
  );
  assert.deepEqual(ids(unique), all);
  assert.ok(unique.every((r) => r.rowKey?.kind === "unique"));
  await pg`alter table public.tied_rows add column marker int`;
  await pg`update public.tied_rows set marker=id, id=case when id%5<>0 then id end`;
  const nullable = await collect("tied_rows", "desc");
  assert.deepEqual(
    nullable.map((r) => Number(r.values.marker)).sort((a, b) => a - b),
    all,
  );
  assert.equal(nullable.filter((r) => r.rowKey === null).length, 360);
  await pg`create table public.tied_keyless as select (n+1)/2 as id, ((n+1)/2)%3 as category from generate_series(1,1800)n`;
  await pg`create view public.tied_view as select id,category from public.tied_keyless`;
  await pg`grant select on public.tied_keyless,public.tied_view to ws_sql_reader`;
  const pairs = all.map((n) => Math.ceil(n / 2));
  for (const name of ["tied_keyless", "tied_view"]) {
    const items = await collect(name);
    assert.deepEqual(ids(items), pairs);
    assert.ok(items.every((r) => r.rowKey === null));
  }
}
