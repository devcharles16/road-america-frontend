// Test helper: just enough of the Supabase client API, backed by PGlite, for
// server/utils/visionProjects.js (select / eq / or / order / limit /
// maybeSingle, the ra_projects(title) embed, and rpc). Every statement runs as
// service_role, the same role the real server uses.
//
// Supported .or() terms (PostgREST syntax): col.is.null, col.eq.v, col.neq.v,
// col.in.(a,b), col.not.in.(a,b). Anything else throws, so a query this
// helper cannot model fails loudly instead of being silently ignored.

export function createQueue(pg) {
  let queue = Promise.resolve();
  return function asService(sql, params = []) {
    const run = queue.then(async () => {
      await pg.exec('set role service_role');
      try {
        return await pg.query(sql, params);
      } finally {
        await pg.exec('reset role');
      }
    });
    queue = run.catch(() => {});
    return run;
  };
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

function orTerm(term, params) {
  const m = term.match(/^([a-z_][a-z0-9_]*)\.(not\.)?(is|eq|neq|in)\.(.+)$/);
  if (!m) throw new Error(`unsupported or() term: ${term}`);
  const [, col, not, op, raw] = m;
  if (op === 'is') {
    if (raw !== 'null') throw new Error(`unsupported is value: ${raw}`);
    return `t.${col} is ${not ? 'not ' : ''}null`;
  }
  if (op === 'in') {
    const list = raw.replace(/^\(|\)$/g, '').split(',').map((v) => {
      params.push(v);
      return `$${params.length}`;
    });
    return `${not ? 'not ' : ''}(t.${col} in (${list.join(', ')}))`;
  }
  params.push(raw);
  const sqlOp = op === 'eq' ? '=' : '<>';
  return `${not ? 'not ' : ''}(t.${col} ${sqlOp} $${params.length})`;
}

export function createSupabaseLike(asService) {
  function from(table) {
    if (!IDENT.test(table)) throw new Error(`bad table ${table}`);
    const state = { filters: [], ors: [], orders: [], limit: null, join: false };
    const build = () => {
      const params = [];
      const where = state.filters.map(([col, val]) => {
        params.push(val);
        return `t.${col} = $${params.length}`;
      });
      for (const expr of state.ors) {
        const terms = expr.split(/,(?![^()]*\))/).map((t) => orTerm(t, params));
        where.push(`(${terms.join(' or ')})`);
      }
      const order = state.orders.map(([col, asc]) => `t.${col} ${asc ? 'asc' : 'desc'}`);
      const select = state.join
        ? `to_jsonb(t) || jsonb_build_object('ra_projects', jsonb_build_object('title', p.title))`
        : 'to_jsonb(t)';
      const join = state.join ? 'left join public.ra_projects p on p.id = t.project_id' : '';
      return {
        sql: `select ${select} as r from public.${table} t ${join}
          ${where.length ? `where ${where.join(' and ')}` : ''}
          ${order.length ? `order by ${order.join(', ')}` : ''}
          ${state.limit ? `limit ${Number(state.limit)}` : ''}`,
        params,
      };
    };
    const exec = async () => {
      try {
        const { sql, params } = build();
        const r = await asService(sql, params);
        return { data: r.rows.map((x) => x.r), error: null };
      } catch (e) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    };
    const q = {
      select(cols) {
        state.join = /ra_projects\(/.test(cols || '');
        return q;
      },
      eq(col, val) {
        if (!IDENT.test(col)) throw new Error(`bad column ${col}`);
        state.filters.push([col, val]);
        return q;
      },
      or(expr) {
        state.ors.push(expr);
        return q;
      },
      order(col, opts = {}) {
        if (!IDENT.test(col)) throw new Error(`bad column ${col}`);
        state.orders.push([col, opts.ascending !== false]);
        return q;
      },
      limit(n) {
        state.limit = n;
        return q;
      },
      async maybeSingle() {
        const r = await exec();
        return r.error ? r : { data: r.data[0] ?? null, error: null };
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };
    return q;
  }

  async function rpc(name, params) {
    if (!IDENT.test(name)) throw new Error(`bad function ${name}`);
    const keys = Object.keys(params);
    const args = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
    const values = keys.map((k) => (params[k] !== null && typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]));
    try {
      const r = await asService(`select to_jsonb(f) as r from public.${name}(${args}) f`, values);
      return { data: r.rows[0]?.r ?? null, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message, code: e.code } };
    }
  }

  return { from, rpc };
}
