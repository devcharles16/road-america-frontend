// In-memory stand-in for the Supabase query builder, for route scenario tests.
// Supports the calls the quote, booking, status and journey routes make:
// select / insert / update / upsert, eq / neq / in / is / gte / lte / gt / lt,
// order / limit / range, maybeSingle / single, and rpc via an optional handler.
// Unique constraints are declared per table, so a duplicate insert returns
// Postgres error 23505 like the real database. Nothing external is contacted.
// projectSelect: true makes a select of plain column names return only those
// columns, like the real database, so a route that forgets a column it reads
// fails in tests (opt-in; '*' and embedded or aliased selects return all).

export function createMemorySupabase({ unique = {}, rpc = null, projectSelect = false } = {}) {
  const tables = {};
  let nextId = 1;
  const rows = (t) => (tables[t] ||= []);

  function violates(table, record) {
    for (const cols of unique[table] || []) {
      const hit = rows(table).some((r) => cols.every((c) => r[c] !== undefined && r[c] !== null && r[c] === record[c]));
      if (hit) return { code: '23505', message: `duplicate key value violates unique constraint "${table}_${cols.join('_')}_key"` };
    }
    return null;
  }

  function from(table) {
    const st = { columns: null, op: 'select', payload: null, filters: [], order: [], limit: null, range: null, single: false, maybe: false, returning: false, upsertOpts: null };
    const exec = () => {
      const all = rows(table);
      const matched = all.filter((r) => st.filters.every((f) => f(r)));
      if (st.op === 'insert' || st.op === 'upsert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload];
        const inserted = [];
        for (const p of list) {
          if (st.op === 'upsert' && st.upsertOpts?.onConflict) {
            const cols = st.upsertOpts.onConflict.split(',').map((c) => c.trim());
            const existing = all.find((r) => cols.every((c) => r[c] === p[c]));
            if (existing) {
              if (!st.upsertOpts.ignoreDuplicates) Object.assign(existing, p);
              continue;
            }
          }
          const err = violates(table, p);
          if (err) return { data: null, error: err };
          const rec = { id: p.id ?? nextId++, created_at: p.created_at ?? new Date(Date.now() + nextId).toISOString(), ...p };
          all.push(rec);
          inserted.push({ ...rec });
        }
        if (!st.returning) return { data: null, error: null };
        return { data: st.single ? inserted[0] ?? null : inserted, error: null };
      }
      if (st.op === 'update') {
        matched.forEach((r) => Object.assign(r, st.payload));
        const out = matched.map((r) => ({ ...r }));
        return { data: st.returning ? (st.single ? out[0] ?? null : out) : null, error: null };
      }
      let out = [...matched];
      for (const [c, asc] of [...st.order].reverse()) {
        out.sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1));
      }
      if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
      if (st.limit != null) out = out.slice(0, st.limit);
      out = out.map((r) => ({ ...r }));
      if (projectSelect && st.columns) out = out.map((r) => Object.fromEntries(st.columns.map((c) => [c, r[c]])));
      if (st.single) {
        if (!st.maybe && out.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'expected one row' } };
        return { data: out[0] ?? null, error: null };
      }
      return { data: out, error: null };
    };
    const b = {
      select(cols) {
        if (st.op === 'select') {
          const list = typeof cols === 'string' ? cols.split(',').map((c) => c.trim()) : null;
          st.columns = list && list.every((c) => /^[a-z_][a-z0-9_]*$/i.test(c)) ? list : null;
          return b;
        }
        st.returning = true; return b;
      },
      insert(p) { st.op = 'insert'; st.payload = p; return b; },
      upsert(p, opts) { st.op = 'upsert'; st.payload = p; st.upsertOpts = opts || null; return b; },
      update(p) { st.op = 'update'; st.payload = p; return b; },
      eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
      neq(c, v) { st.filters.push((r) => r[c] !== v); return b; },
      in(c, a) { st.filters.push((r) => a.includes(r[c])); return b; },
      is(c, v) { st.filters.push((r) => (r[c] ?? null) === v); return b; },
      not(c, op, v) { if (op !== 'is') throw new Error(`not.${op} unsupported`); st.filters.push((r) => (r[c] ?? null) !== v); return b; },
      gte(c, v) { st.filters.push((r) => r[c] >= v); return b; },
      lte(c, v) { st.filters.push((r) => r[c] <= v); return b; },
      gt(c, v) { st.filters.push((r) => r[c] > v); return b; },
      lt(c, v) { st.filters.push((r) => r[c] < v); return b; },
      order(c, o) { st.order.push([c, o?.ascending !== false]); return b; },
      limit(n) { st.limit = n; return b; },
      range(a, z) { st.range = [a, z]; return b; },
      maybeSingle() { st.single = true; st.maybe = true; return b; },
      single() { st.single = true; return b; },
      then(res, rej) { return Promise.resolve().then(exec).then(res, rej); },
    };
    return b;
  }

  return {
    tables,
    rows,
    reset() { for (const k of Object.keys(tables)) delete tables[k]; },
    client: {
      from,
      rpc: async (name, args) => (rpc ? rpc(name, args, tables) : { data: null, error: { message: `rpc ${name} not available` } }),
      auth: { admin: { async getUserById() { return { data: { user: null }, error: null }; } } },
    },
  };
}
