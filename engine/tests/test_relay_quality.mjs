import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker, {LiveSnapshot} from '../cloudflare-relay/worker.js';
import {quoteFreshness} from '../cloudflare-relay/live.js';
import {dispatchState} from '../cloudflare-relay/dispatch-response.js';

const now = Date.parse('2026-12-15T02:00:00.000Z');
const quote = (time = '20261215100000', price = 10) => ({time, price});
const snapshot = (rows, stamp = null) => ({indices: rows, quote_time: stamp, time: '2026-12-15 10:00:00'});
const at = (...args) => quoteFreshness(snapshot(...args), now);
const req = (path, init) => new Request('https://relay.test' + path, init);

test('freshness parses Beijing, UTC and explicit offsets without the host timezone', () => {
  for (const time of ['20261215095957', '2026-12-15 09:59:57', '2026-12-15T09:59:57+08:00', '2026-12-15T01:59:57Z']) {
    const f = at([quote(time)]);
    assert.equal(f.status, 'fresh');
    assert.equal(f.quote_age_ms, 3000);
    assert.equal(f.quote_time, '2026-12-15 09:59:57');
  }
  assert.equal(at([quote('2026-12-15T09:59:56.999')]).status, 'delayed');
  assert.equal(at([quote('20261215095915')]).status, 'delayed');
  assert.equal(at([quote('20261215095914')]).status, 'stale');
});

test('no fabricated source from a new heartbeat, aggregate or invalid date', () => {
  for (const time of [null, '10:00:00', '2026-02-30 10:00:00', '20261215240000', 'not a date', 1, {}]) {
    const f = at([quote(time)], '20261215100000');
    assert.equal(f.status, 'unknown');
    assert.equal(f.quote_age_ms, null);
  }
  assert.equal(at([], '20261215100000').status, 'unknown');
  assert.equal(at([quote(), quote(null)]).status, 'partial');
  assert.equal(at([quote('20261215100000', null)]).status, 'partial');
  assert.equal(at([quote('20261215100000', 0)]).status, 'partial');
  const future = at([quote('20261215100001')]);
  assert.equal(future.status, 'clock_skew');
  assert.equal(future.quote_age_ms, null);
  assert.equal(at([quote()], '20261215100001').status, 'clock_skew');
});

test('oldest pick or index wins, including stale plus partial evidence', () => {
  const data = {...snapshot([quote(), quote(null)], '20261215100000'),
    pick_quotes: {sh600522: quote('20261214150000')}};
  const f = quoteFreshness(data, now);
  assert.equal(f.status, 'stale');
  assert.equal(f.source_count, 3);
  assert.equal(f.valid_time_count, 2);
  assert.equal(f.missing_time_count, 1);
  assert.equal(f.quote_age_ms, 19 * 3600 * 1000);
  assert.equal(at([quote()], '20261214150000').status, 'stale');
});

function harness(t, fetch) {
  const saved = new Map(), storage = {
    get: async k => structuredClone(saved.get(k)),
    put: async (k,v) => saved.set(k, structuredClone(v)),
    delete: async k => saved.delete(k),
    list: async ({prefix}) => new Map([...saved].filter(([k]) => k.startsWith(prefix))),
    transaction: async fn => fn(storage)
  };
  const env = {GH_TOKEN: 'fixture', FORECAST_KEY: 'fixture', KV: storage};
  const object = new LiveSnapshot({storage}, env);
  env.LIVE = {idFromName: k => k, get: () => object};
  t.mock.method(Date, 'now', () => now);
  const calls = t.mock.method(globalThis, 'fetch', fetch || (async () => {throw Error('offline');}));
  const read = (path, init) => worker.fetch(req(path, init), env);
  const post = (path, body) => read(path, {method:'POST', headers:{'x-aq5-forecast-token':'fixture'}, body:JSON.stringify(body)});
  return {saved, calls, read, post, env};
}

test('route: fresh heartbeat with yesterday’s quote never appears as fresh', async t => {
  const {saved, read, calls} = harness(t);
  const data = {received_at: now, public: snapshot([quote('20261214150000')]), private_b64:'opaque', sequence:1, role:'pc'};
  saved.set('snapshot', data);
  const response = await read('/__aq5/live');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const meta = await response.json();
  assert.equal(meta.available, true);
  assert.equal(meta.schema, 1);
  assert.equal(meta.age_ms, 0);
  assert.equal(meta.freshness.status, 'stale');
  assert.equal('private_b64' in meta, false);
  assert.deepEqual(meta.public, data.public);
  for (const received_at of [now - 45001, now + 1, null, undefined]) {
    saved.set('snapshot', {...data, received_at});
    assert.equal((await (await read('/__aq5/live')).json()).available, false);
  }
  assert.equal(calls.mock.callCount(), 0);
});

test('route: API outage cannot fall back to a cached page or claim live data', async t => {
  const {read, saved, calls} = harness(t);
  for (const target of [null, 'https://tunnel.test']) {
    saved.set('target', target);
    const res = await read('/api/status');
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('x-aq5-mode'), 'unavailable');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal((await res.json()).available, false);
  }
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(String(calls.mock.calls[0].arguments[0]), 'https://tunnel.test/api/status');
});

test('route: mutable files bypass edge caching, preserve query, HEAD and error status', async t => {
  const {read, calls} = harness(t, async u => u.includes('missing') ? new Response('gone', {status:404}) : new Response('fixture'));
  for (const path of ['/data/latest.json?t=10', '/data/private.enc?v=abc', '/data/missing.json']) {
    const res = await read(path);
    assert.equal(res.status, path.includes('missing') ? 404 : 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-aq5-source'), 'pages-snapshot');
    const [url, init] = calls.mock.calls.at(-1).arguments;
    assert.equal(url, 'https://suqi854.github.io/-A' + path);
    assert.equal(init.cf.cacheTtlByStatus['100-599'], -1);
  }
  assert.equal(await (await read('/data/latest.json',{method:'HEAD'})).text(), '');
  assert.equal(calls.mock.calls.at(-1).arguments[1].method, 'HEAD');
});

test('route: upstream disconnect yields an explicit uncached 503', async t => {
  const {read} = harness(t);
  const res = await read('/data/latest.json');
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-aq5-mode'), 'unavailable');
});

test('legacy and current dispatch receipts differ from rejection or uncertainty', async () => {
  assert.equal(await dispatchState(new Response(null, {status:204})), 'accepted');
  assert.equal(await dispatchState(Response.json({workflow_run_id:42})), 'accepted');
  assert.equal(await dispatchState(new Response(null, {status:403})), 'rejected');
  for (const r of [null, new Response('html'), new Response(null, {status:503}),
    Response.json({}), Response.json({workflow_run_id:-1})]) assert.equal(await dispatchState(r), 'unknown');
});

test('route: 200 + run ID is acknowledged for forecast, full research and duty', async t => {
  const {post, env, saved, calls} = harness(t, async u => u.includes('/runs?')
    ? Response.json({workflow_runs:[]}) : Response.json({workflow_run_id:42}));
  const forecast = await (await post('/__aq5/forecast/request',{code:'sh600522'})).json();
  assert.equal(forecast.status, 'queued');
  assert.equal(forecast.dispatch, undefined);
  const research = await (await post('/__aq5/research/start',{})).json();
  assert.equal(research.started, true);
  assert.equal(research.build.phase, 'queued');
  let pending;
  await worker.scheduled({}, env, {waitUntil:p=>{pending=p;}});
  await pending;
  assert.equal(JSON.parse(saved.get('kick')).started, true);
  assert.equal(calls.mock.calls.filter(c=>c.arguments[0].endsWith('/dispatches')).length, 3);
});

test('route: uncertain forecast retains one polling ID and does not blindly dispatch again', async t => {
  const {post, calls} = harness(t);
  const send = async () => (await post('/__aq5/forecast/request',{code:'sh600584'})).json();
  const initial = await send();
  assert.equal(initial.status, 'queued');
  assert.equal(initial.dispatch, 'unconfirmed');
  assert.equal((await send()).id, initial.id);
  assert.equal(calls.mock.callCount(), 1);
});

test('malformed duty run history is not evidence of an empty queue', async t => {
  const {env, saved, calls} = harness(t, async () => Response.json({}));
  let pending;
  await worker.scheduled({}, env, {waitUntil:p=>{pending=p;}});
  await pending;
  const result = JSON.parse(saved.get('kick'));
  assert.equal(result.ok, false);
  assert.equal(calls.mock.callCount(), 1);
});
