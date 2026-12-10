// Fake supabase client reproducing the auth-js 2.86 locking that matters here:
//  - one exclusive auth lock (FIFO);
//  - initialize/_recoverAndRefresh emits SIGNED_IN for a stored session UNDER the lock;
//  - onAuthStateChange emits INITIAL_SESSION under the lock after initialize;
//  - signInWithPassword emits SIGNED_IN without the lock (awaiting subscribers);
//  - signOut runs under the lock and emits SIGNED_OUT inside it;
//  - every PostgREST query first calls auth.getSession(), which takes the lock.
// Callbacks are awaited, exactly like _notifyAllSubscribers.
export function createFakeSupabase({ users, storedUser = null, storedExpired = false, profileBehavior = {} } = {}) {
  let session = storedUser ? mkSession(storedUser) : null;
  const subs = new Map();
  let nextId = 0;
  let tail = Promise.resolve();
  const lock = (fn) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
  const notify = async (event, s) => {
    for (const cb of [...subs.values()]) await cb(event, s);
  };
  const requests = []; // profiles requests that actually got a token and were sent
  const lookupCount = new Map(); // per-user count, for scripted behaviours

  function mkSession(email) {
    return { user: { id: users[email].id, email }, access_token: `token-${email}` };
  }

  const initializePromise = lock(async () => {
    // _recoverAndRefresh: an expired stored token is refreshed first (TOKEN_REFRESHED), then SIGNED_IN, all under the lock.
    if (session && storedExpired) { session = { ...session, access_token: session.access_token + '-refreshed' }; await notify('TOKEN_REFRESHED', session); }
    if (session) await notify('SIGNED_IN', session);
  });

  const auth = {
    getSession: () => lock(async () => ({ data: { session }, error: null })),
    onAuthStateChange(cb) {
      const id = ++nextId;
      subs.set(id, cb);
      (async () => {
        await initializePromise;
        await lock(async () => {
          if (subs.has(id)) await cb('INITIAL_SESSION', session);
        });
      })();
      return { data: { subscription: { unsubscribe: () => subs.delete(id) } } };
    },
    async signInWithPassword({ email }) {
      await initializePromise;
      const s = mkSession(email);
      session = s;
      await notify('SIGNED_IN', s);
      return { data: { session: s, user: s.user }, error: null };
    },
    signOut: () =>
      lock(async () => {
        session = null;
        await notify('SIGNED_OUT', null);
        return { error: null };
      }),
    // Fire an event to current subscribers synchronously (callbacks not awaited), so a test
    // can unmount in the same tick, after the callback ran but before any queued work.
    emitSync(event, email) {
      session = email ? mkSession(email) : null;
      for (const cb of [...subs.values()]) cb(event, session);
    },
    // Visibility change / token refresh: recovery notification under the lock.
    recover: () =>
      lock(async () => {
        if (session) await notify('TOKEN_REFRESHED', session);
      }),
  };

  function profileQuery(filters) {
    return (async () => {
      const { data } = await auth.getSession(); // needs the lock, like fetchWithAuth
      const token = data.session?.access_token ?? null;
      const userId = filters.id;
      const n = (lookupCount.get(userId) ?? 0) + 1;
      lookupCount.set(userId, n);
      requests.push({ userId, token, n, at: Date.now() });
      const entry = Object.values(users).find((u) => u.id === userId);
      const script = profileBehavior[userId]?.[n - 1] ?? profileBehavior[userId]?.default ?? {};
      await new Promise((r) => setTimeout(r, script.delayMs ?? 5));
      if (script.throws) throw new Error(script.throws);
      if (script.error) return { data: null, error: { message: script.error } };
      return { data: entry ? { role: entry.role, full_name: entry.name } : null, error: null };
    })();
  }

  function from(table) {
    if (table !== 'profiles') throw new Error('unexpected table ' + table);
    const filters = {};
    const q = {
      select: () => q,
      eq: (k, v) => ((filters[k] = v), q),
      maybeSingle: () => profileQuery(filters),
      upsert: async () => {
        await auth.getSession();
        return { error: null };
      },
    };
    return q;
  }

  return { auth, from, requests };
}
