const assert = require('node:assert/strict');
const { createHash, createHmac, pbkdf2Sync, randomBytes, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');

const source = readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8');
const functions = ['sj', 'publicStrategyView', 'staticApi', 'updateMon', 'poll', 'privateStatus', 'refreshPrivate', 'unlockPrivate', 'autoUnlock', 'loadResearchPreview', 'researchRun', 'staticQuotes', 'quoteValues', 'checkedSelection', 'pickRunCaption', 'shadowResearch', 'researchProgressText', 'renderResearchPreview', 'stopResearchProgress', 'readResearchStatus', 'watchResearchProgress'];
const app = functions.map(name => source.match(new RegExp(`^  (?:async )?function ${name}\\(.*?^  }`, 'ms'))?.[0] || '').join('\n');
const live = source.slice(source.indexOf('  const LIVE_AGE ='), source.indexOf('  // ================================================================== F1 监控'));
const formatters = source.slice(source.indexOf('  const esc ='), source.indexOf('  const S ='));
const oldTime = '2026-10-28 10:01:00', newTime = '2026-10-28 10:02:00';
const account = (name, equity = 100) => ({ name, equity, positions: [] });
const pack = (time, equity) => ({ time, watchlist: [], me: account('我的模拟盘'),
  plan: { exists: true, account: account('计划模拟盘', equity) } });
const overview = (time = oldTime) => ({ time, watchlist: [], indices: [], overseas: [], top: [], inflow: [], events: [],
  accounts: { ai: account('AI自动盘') }, last_run: { date:'2026-10-28', finished:'10:01:00', items: [{ code: 'sh600000', price: 10, stop: 9, target1: 11 }] },
  pick_quotes: { sh600000: { price: 10.5, pct: 0, time:'20261028100200' } } });

function harness({ snapshot = overview(), encrypted, isStatic = true, relay, preview, quotes, analysis, strategyStatus, learn, ai } = {}) {
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { children: [], dataset: {}, querySelectorAll: () => [] });
    return nodes.get(selector);
  };
  const requests = [];
  let deriveCalls = 0, simRenders = 0, remembered, now = Date.parse('2026-10-28T10:02:10+08:00');
  class Clock extends Date { static now() { return now; } }
  const S = { page: 'sim', acct: 'plan' };
  const context = vm.createContext({ $, S, STATIC: isStatic, TextDecoder, TextEncoder, Uint8Array, DataView,
    Response, Blob, DecompressionStream, URL, URLSearchParams, AbortSignal, Date: Clock, document: { hidden: false }, window: { crypto: webcrypto },
    crypto: { subtle: {
      deriveBits(...args) { deriveCalls++; return webcrypto.subtle.deriveBits(...args); },
      importKey: webcrypto.subtle.importKey.bind(webcrypto.subtle),
      sign: webcrypto.subtle.sign.bind(webcrypto.subtle),
      digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
    } },
    normCode: code => code,
    nameCell: (_, code) => code,
    lsGet: () => remembered,
    lsSet: (_, value) => { remembered = value; },
    panel(title, body) { return title + body; },
    header() {}, async renderSim() { simRenders++; },
    api(route) { requests.push(route); return !isStatic && route.startsWith('quotes?') ? Promise.resolve({}) : context.staticApi(route); },
    async fetch(url) {
      requests.push(url);
      if (url.startsWith('data/latest.json')) return Response.json(snapshot);
      if (url.startsWith('data/strategy-status.json') && strategyStatus) return Response.json(strategyStatus);
      if (url.startsWith('data/learn.json') && learn) return Response.json(learn);
      if (url.startsWith('data/ai.json') && ai) return Response.json(ai);
      if (url.startsWith('data/private.enc')) return new Response(encrypted);
      if (url.startsWith('data/quotes.json') && quotes) return Response.json(quotes);
      if (url.startsWith('data/analysis/') && analysis) return Response.json(analysis);
      if (url.startsWith('data/research.json')) return Response.json(preview);
      if (relay && url.startsWith(relayURL)) return relay(url);
      throw new Error('Unexpected request');
    },
  });
  vm.runInContext(formatters + '\n' + app + '\n' + live, context);
  return { S, context, $, requests, advance: ms => { now += ms; }, derives: () => deriveCalls, renders: () => simRenders };
}

test('locked overview omits plan, unlocked overview and monitor show its private account', async () => {
  const h = harness();
  assert.deepEqual(Object.keys((await h.context.staticApi('overview')).accounts), ['ai']);
  assert.equal(h.requests.some(url => url.startsWith('data/private.enc')), false);
  h.S.priv = pack(oldTime, 100);
  const ov = await h.context.staticApi('overview');
  assert.equal(ov.accounts.plan.equity, 100);
  h.context.updateMon(ov);
  assert.match(h.$('#monAcct').innerHTML, /计划模拟盘/);
  assert.match(h.$('#monAcct').innerHTML, /10:01/);
  h.S.priv = { ...h.S.priv, plan: null };
  assert.equal((await h.context.staticApi('overview')).accounts.plan, undefined);
});

test('concurrent overview reads share a network response and keep separate views', async () => {
  const h = harness();
  const [first, second] = await Promise.all([h.context.staticApi('overview'), h.context.staticApi('overview')]);
  first.accounts.ai.name = 'local edit';
  assert.notEqual(first.accounts.ai.name, second.accounts.ai.name);
  assert.equal(h.requests.filter(url => url.startsWith('data/latest.json')).length, 1);
});

test('default cloud research preview reads an existing publication even when unlocked', async () => {
  const h = harness({ preview: { kind:'research_preview', generated_at:newTime } });
  h.S.priv = {};
  h.S.privateSession = {key:{}};
  const snapshot = await h.context.staticApi('research/preview');
  assert.equal(snapshot.generated_at, newTime);
  assert.equal(h.requests.length, 1);
  assert.match(h.requests[0], /^data\/research\.json\?/);
});

test('forecast route opens before the overview returns', async () => {
  const boot = source.match(/^  async function boot\(.*?^  }/ms)[0];
  const h = harness();
  const shows = [];
  Object.assign(h.context, {
    initAssistant() {},
    location: { hash: '#forecast/sh600522' },
    api: async () => ({}),
    syncLook() {},
    show(...args) { shows.push(args); },
    poll: () => new Promise(() => {}),
  });
  vm.runInContext(boot, h.context);
  await h.context.boot();
  assert.deepEqual(shows, [['forecast', 'sh600522']]);
});

test('open cloud AI simulation refreshes when its public snapshot advances', async () => {
  const h = harness({ snapshot: overview(newTime) });
  h.S.acct = 'ai';
  h.S.ov = overview(oldTime);
  await h.context.poll();
  assert.equal(h.renders(), 1);
  await h.context.poll();
  assert.equal(h.renders(), 1);
});

test('published trading-session snapshot does not claim the market is currently trading', () => {
  const body = source.match(/^  function header\(.*?^  }/ms)[0];
  for (const isStatic of [true, false]) {
    const h = harness({isStatic});
    h.context.PHASE = {trading:['交易中','up']};
    h.context.updateBell = () => {};
    h.S.seen = new Set();
    vm.runInContext(body,h.context);
    h.context.header({...overview(),phase:'trading'});
    assert.match(h.$('#phase').innerHTML,isStatic ? /行情快照/ : /交易中/);
    assert.equal(h.$('#phase').className.includes(' live'),!isStatic);
    if(isStatic) assert.equal(h.$('#mockTag').textContent,'云端版');
  }
});

test('static quotes are visible immediately, 0% survives, and old snapshots show placeholders', () => {
  const h = harness();
  const ov = overview();
  h.context.updateMon(ov);
  assert.match(h.$('#monPick').innerHTML, />10\.50<.*>0\.00%<.*>\+5\.00%</s);
  assert.deepEqual(h.requests, []);
  delete ov.pick_quotes;
  h.S.pq = { sh600000: { price: 99, pct: 10 } };
  h.context.updateMon(ov);
  assert.match(h.$('#monPick').innerHTML, /title="暂缺可用报价">--<.*<b>--<\/b>/s);
  assert.doesNotMatch(h.$('#monPick').innerHTML, /99\.00/);
});

test('live monitor retains its quote polling', () => {
  const h = harness({ isStatic: false });
  h.S.pq = { sh600000: { price: 10.2, pct: 0 } };
  h.context.updateMon(overview());
  assert.match(h.$('#monPick').innerHTML, />10\.20</);
  assert.deepEqual(h.requests, ['quotes?codes=sh600000']);
});

test('published strategy review augments an older snapshot only within its applicable dates', async () => {
  const policy = {protocol:'strict-a-v1', mode:'observe', checked_at:oldTime};
  const status = {schema:1, source_day:'2026-10-28', updated:newTime, pick_policy:{close:policy},
    entry_feedback:{trading_day:'2026-10-29', multiplier:1.1}};
  const h = harness({strategyStatus:status, learn:{}, ai:{equity:100}});
  assert.equal((await h.context.staticApi('learn')).pick_policy.close.mode, 'observe');
  assert.equal((await h.context.staticApi('sim?acct=ai')).entry_feedback.multiplier, 1.1);
  h.advance(2 * 86400000);
  assert.equal((await h.context.staticApi('sim?acct=ai')).entry_feedback, undefined);
  const newer = harness({strategyStatus:status, learn:{pick_policy:{close:{...policy,mode:'all_a',checked_at:newTime}}}});
  assert.equal((await newer.context.staticApi('learn')).pick_policy.close.mode, 'all_a');
  const revoked = harness({strategyStatus:status, learn:{pick_policy:{close:{...policy,mode:'all_a'}}}});
  assert.equal((await revoked.context.staticApi('learn')).pick_policy.close.mode, 'observe');
  const unavailable = {...status, pick_policy:{close:{...policy, status:'unavailable', checked_at:null}}};
  const blocked = harness({strategyStatus:unavailable, learn:{pick_policy:{close:{...policy,mode:'all_a'}}}});
  assert.equal((await blocked.context.staticApi('learn')).pick_policy.close.status, 'unavailable');
});

test('monitor requires a dated post-selection quote and distinguishes shadow candidates from entries', () => {
  const h = harness(), ov = overview();
  ov.pick_quotes.sh600000.time = '20261028100059';
  ov.last_run.items[0].tier = 'B';
  h.context.updateMon(ov);
  assert.match(h.$('#monPick').innerHTML, /历史分级榜 · A 级 0 只 · B 级 1 只/);
  assert.match(h.$('#monPick').innerHTML, /较选出暂无可比报价/);
  assert.doesNotMatch(h.$('#monPick').innerHTML, /\+5\.00%/);
  ov.last_run.items = [];
  ov.last_run.research = {selection:{protocol:'strict-a-v1', tier_counts:{A:2}, reason:'成本后验证未通过'}};
  h.context.updateMon(ov);
  assert.match(h.$('#monPick').innerHTML, /强信号 2 只 · 正式入选 0 只 · 成本后验证未通过/);
  assert.match(h.context.shadowResearch(null, {pick_policy:{close:{mode:'observe', reason:'样本不足',mature_signal_dates:0}}}), /尾盘选股.*仅观察.*样本不足.*完整结果的信号日 0 天/);
});

const password = 'synthetic test password';
function encryptedPack(snapshot) {
  const salt = randomBytes(16), nonce = randomBytes(16);
  const keys = pbkdf2Sync(password, salt, 200000, 64, 'sha256');
  const plain = gzipSync(JSON.stringify(snapshot)), encrypted = Buffer.alloc(plain.length);
  for (let offset = 0; offset < plain.length; offset += 32) {
    const block = Buffer.alloc(24);
    nonce.copy(block);
    block.writeBigUInt64BE(BigInt(offset / 32), 16);
    const stream = createHmac('sha256', keys.subarray(0, 32)).update(block).digest();
    for (let i = 0; i < 32 && offset + i < plain.length; i++) encrypted[offset + i] = plain[offset + i] ^ stream[i];
  }
  const head = Buffer.concat([Buffer.from('AQ5w1'), salt, nonce]);
  const tag = createHmac('sha256', keys.subarray(32)).update(head).update(encrypted).digest();
  return Buffer.concat([head, tag, encrypted]);
}

async function seed(h) {
  h.S.priv = pack(oldTime, 100);
  h.S.privateSession = { marker: oldTime, key: await webcrypto.subtle.importKey('raw',
    new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']) };
}

test('new matching private publication refreshes once and redraws the open plan page', async () => {
  const encrypted = encryptedPack(pack(newTime, 120));
  const snapshot = { ...overview(newTime), private_pack_sha256: createHash('sha256').update(encrypted).digest('hex') };
  const h = harness({ snapshot, encrypted });
  await seed(h);
  await Promise.all([h.context.poll(), h.context.staticApi('overview')]);
  await h.context.poll();
  assert.equal(h.S.ov.accounts.plan.equity, 120);
  assert.equal((await h.context.staticApi('plan')).static_time, newTime);
  assert.equal(h.requests.filter(url => url.startsWith('data/private.enc')).length, 1);
  assert.equal(h.derives(), 1);
  assert.equal(h.renders(), 1);
});

test('mismatched publication keeps the previous private data and marks refresh failure', async () => {
  const snapshot = { ...overview(newTime), private_pack_sha256: '0'.repeat(64) };
  const h = harness({ snapshot, encrypted: encryptedPack(pack(newTime, 120)) });
  await seed(h);
  await h.context.poll();
  assert.equal(h.S.ov.accounts.plan.equity, 100);
  assert.equal(h.derives(), 0);
  h.context.updateMon(h.S.ov);
  assert.match(h.$('#monAcct').innerHTML, /10:01.*刷新失败/s);
});
test('legacy publication accepts a new private snapshot and rejects an older one', async () => {
  const snapshot = overview(newTime);
  const newer = harness({ snapshot, encrypted: encryptedPack(pack(newTime, 120)) });
  await seed(newer);
  assert.equal((await newer.context.staticApi('overview')).accounts.plan.equity, 120);
  const older = harness({ snapshot, encrypted: encryptedPack(pack('2026-10-28 10:00:00', 80)) });
  await seed(older);
  const stale = await older.context.staticApi('overview');
  assert.equal(stale.accounts.plan.equity, 100);
  assert.equal(stale.private_refresh_failed, true);
});

test('automatic unlock retries transient failures and clears a confirmed invalid password', async () => {
  const h = harness();
  h.context.lsSet('aq5_pw', password);
  let attempts = 0;
  h.context.doUnlock = async () => {
    attempts++;
    if (attempts === 1) throw new Error('Temporary publication mismatch');
    throw Object.assign(new Error('Wrong password'), { code: 'PRIVATE_PASSWORD' });
  };
  await h.context.poll();
  assert.equal(h.context.lsGet('aq5_pw'), password);
  await h.context.poll();
  assert.equal(h.context.lsGet('aq5_pw'), null);
  await h.context.poll();
  assert.equal(attempts, 2);
});

const relayURL = 'https://relay.example';
const relaySnapshot = () => ({ ...overview(), live_relay: relayURL });
const relayPacket = (overrides = {}) => ({ available: true, schema: 1, role: 'cloud', stream_id: 'stream-a', sequence: 1,
  age_ms: 1000, public: { time: newTime, phase: 'trading', quote_time: '20261028100209', pick_quotes: { sh600000: { price: 11 } } },
  private_pack_sha256: 'a'.repeat(64), ...overrides });

test('locked relay poll is single flight and overlays only public fields', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const h = harness({ relay: () => pending });
  h.S.ov = relaySnapshot();
  const first = h.context.pollLive();
  await h.context.pollLive();
  assert.deepEqual(h.requests, [relayURL + '/__aq5/live']);
  release(Response.json(relayPacket()));
  await first;
  const shown = h.context.displayOverview(h.S.ov);
  assert.equal(shown.pick_quotes.sh600000.price, 11);
  assert.equal(shown.last_run, h.S.ov.last_run);
  assert.equal(shown.accounts.plan, undefined);
  assert.equal(h.S.livePrivate, undefined);
  assert.deepEqual(h.requests, [relayURL + '/__aq5/live']);
});

test('expired relay falls back to published snapshot and rejects old source quote', async () => {
  let packet = relayPacket();
  const h = harness({ relay: () => Response.json(packet) });
  h.S.ov = relaySnapshot();
  await h.context.pollLive();
  assert.equal(h.context.displayOverview(h.S.ov).pick_quotes.sh600000.price, 11);
  h.advance(45001);
  assert.equal(h.context.displayOverview(h.S.ov), h.S.ov);
  packet = relayPacket({ sequence: 2 });  // Transport is fresh, provider time remains stale.
  await h.context.pollLive();
  assert.equal(h.context.displayOverview(h.S.ov), h.S.ov);
  packet = relayPacket({ available: false });
  await h.context.pollLive();
  assert.equal(h.context.activeRelay(), null);
});

test('relay digest mismatch retains verified mini-pack, then unavailability restores static private data', async () => {
  const encrypted = encryptedPack({ ...pack(newTime, 120), intraday: { sh600000: { balanced: { phase: 'watch' } } } });
  const hash = createHash('sha256').update(encrypted).digest('hex');
  let packet = relayPacket({ private_pack_sha256: hash });
  const h = harness({ relay: url => url.includes('/private.enc') ? new Response(encrypted) : Response.json(packet) });
  h.S.ov = relaySnapshot();
  await seed(h);
  h.S.priv.profile = { nickname: 'kept locally' };
  await h.context.pollLive();
  assert.equal(h.context.privateForDisplay().plan.account.equity, 120);
  assert.equal(h.context.privateForDisplay().profile.nickname, 'kept locally');
  assert.equal(h.context.privateForDisplay().intraday.sh600000.balanced.phase, 'watch');
  packet = relayPacket({ sequence: 2, private_pack_sha256: 'b'.repeat(64) });
  await h.context.pollLive();
  assert.equal(h.context.privateForDisplay().plan.account.equity, 120);
  assert.equal(h.context.displayOverview(h.S.ov).private_refresh_failed, true);
  assert.equal(h.derives(), 1);
  packet = relayPacket({ available: false });
  await h.context.pollLive();
  assert.equal(h.context.privateForDisplay().plan.account.equity, 100);
});

test('an in-flight encrypted response cannot unlock a page after the session is cleared', async () => {
  const encrypted = encryptedPack(pack(newTime, 120));
  const hash = createHash('sha256').update(encrypted).digest('hex');
  let release, started;
  const privateStarted = new Promise(resolve => { started = resolve; });
  const privateResponse = new Promise(resolve => { release = resolve; });
  const h = harness({ relay: url => {
    if (url.includes('/private.enc')) { started(); return privateResponse; }
    return Response.json(relayPacket({ private_pack_sha256: hash }));
  } });
  h.S.ov = relaySnapshot();
  await seed(h);
  const polling = h.context.pollLive();
  await privateStarted;
  h.S.priv = null;
  h.S.privateSession = null;
  release(new Response(encrypted));
  await polling;
  assert.equal(h.context.privateForDisplay(), null);
  assert.equal(h.S.livePrivate, undefined);
});
test('research preview displays missing quote time without creating a new run', async () => {
  const h = harness({ preview: { kind: 'research_preview', not_new_selection: true, quote_time_status: 'unknown',
    generated_at: newTime, short_term: {}, value_quality: {} } });
  h.S.page = 'pick';
  await h.context.loadResearchPreview(true);
  assert.match(h.$('#researchPreview').innerHTML, /研究预览.*行情时点未提供.*等待下一交易日真实选股样本/s);
  assert.equal(h.requests.filter(url => url.startsWith('data/research.json')).length, 1);
  assert.equal(h.requests.some(url => url.startsWith('data/runs.json')), false);
  await h.context.loadResearchPreview(false);
  assert.equal(h.$('#researchPreview').hidden, true);
});



test('static pick quotes use published prices, preserve zero change, and filter requested codes', async () => {
  const h = harness();
  const qs = await h.context.staticApi('quotes?codes=sh600000,sz000001');
  assert.equal(qs.sh600000.price, 10.5);
  assert.equal(qs.sh600000.pct, 0);
  assert.equal(qs.sz000001, undefined);
});

test('public quote snapshot supports historical picks and never replaces a newer quote with an older one', async () => {
  const snapshot = overview();
  snapshot.pick_quotes.sh600000.time = '20261028100200';
  const h = harness({ snapshot, quotes: { quotes: {
    sh600000: { price: 9, time: '20261028100100' },
    sz000001: { price: 11, pct: -1, time: '20261028100100' },
    sz000002: { price: 0 },
  } } });
  const qs = await h.context.staticApi('quotes?codes=sh600000,sz000001,sz000002');
  assert.equal(qs.sh600000.price, 10.5);
  assert.equal(qs.sz000001.price, 11);
  assert.equal(qs.sz000002, undefined);
  await h.context.staticApi('quotes?codes=sz000001');
  assert.equal(h.requests.filter(x => x.startsWith('data/quotes.json')).length, 1);
});

test('relative return uses only an actual quote and a positive selection price', () => {
  const h = harness();
  assert.equal(h.context.quoteValues({ price: 10.5, pct: 0, time: '20261028100200' }, 10).relative.toFixed(1), '5.0');
  assert.equal(h.context.quoteValues({ price: 10.5 }, 0).relative, null);
  assert.equal(h.context.quoteValues(null, 10).price, null);
  assert.equal(h.context.quoteValues({ price: -1 }, 10).relative, null);
});

test('published analysis and daily candles work with no direct browser market provider', async () => {
  const h = harness({ analysis: { code: 'sh600000', score: 55, kline: [{ date: '2026-10-28', close: 10.5 }] } });
  assert.equal((await h.context.staticApi('analyze?code=sh600000')).score, 55);
  assert.equal((await h.context.staticApi('kline?code=sh600000')).rows.length, 1);
});


test('undated, future, or pre-selection quotes cannot create relative returns', () => {
  const h = harness();
  assert.equal(h.context.quoteValues({ price: 10.5 }, 10, oldTime).relative, null);
  assert.equal(h.context.quoteValues({ price: 10.5, time: '20261028100200' }, 10, '').relative, null);
  assert.equal(h.context.quoteValues({ price: 10.5, time: '20261028095900' }, 10, oldTime).relative, null);
  assert.equal(h.context.quoteValues({ price: 10.5, time: '20261029100200' }, 10, oldTime).relative, null);
});

test('an incomplete private analysis cannot hide published daily candles', async () => {
  const h = harness({ analysis: { code: 'sh600000', score: 55, kline: [{ date: '2026-10-28', close: 10.5 }] } });
  h.S.priv = { analysis: { sh600000: { code: 'sh600000', kline: [] } } };
  assert.equal((await h.context.staticApi('analyze?code=sh600000')).score, 55);
  assert.equal((await h.context.staticApi('kline?code=sh600000')).rows.length, 1);
});

const functionSource = name => source.match(new RegExp(`^  (?:async )?function ${name}\\(.*?^  }`, 'ms'))[0];

test('cloud unlock prefers encrypted cloud data without probing or warning about the computer', async () => {
  const calls=[], notices=[], S={timers:{rc:123}};
  const context=vm.createContext({S,TextEncoder,DecompressionStream,crypto:webcrypto,window:{crypto:webcrypto},
    document:{body:{classList:{add(){}}}},$:()=>({}),syncLook(){},lsSet(){},
    unlockPrivate:async()=>({...pack(newTime,100),profile:{},remote:{url:'https://computer.invalid',token:'private'}}),
    pollLive:async()=>calls.push('cloud-live'),poll:async()=>calls.push('cloud-snapshot'),
    connectRemote:async()=>{throw new Error('must not probe computer');},
    toast:message=>notices.push(message),show(){},location:{hash:'#mon'},PAGES:['mon'],
    clearInterval:id=>calls.push('clear-old-reconnect'),setInterval:()=>{throw new Error('must not schedule reconnect');}});
  vm.runInContext(functionSource('doUnlock'),context);
  await context.doUnlock('synthetic-password',false,{time:newTime,private_pack_sha256:'synthetic-hash'});
  assert.equal(calls[0],'cloud-live');
  assert.equal(calls[1],'cloud-snapshot');
  assert.equal(S.timers.rc,undefined);
  assert.equal(notices.length,1);
  assert.match(notices[0],/云端个人数据已解锁/);
  assert.doesNotMatch(notices.join(' '),/连不上|连接电脑|重连|重试/);
});

test('computer connection is opt-in even when an encrypted snapshot contains remote credentials', async () => {
  let requests=0;
  const context=vm.createContext({S:{privateSession:{remote:{url:'https://computer.invalid',token:'private'}}},
    fetch:async()=>{requests++;return Response.json({authorized:false});},AbortController,setTimeout,clearTimeout,
    toast(){},Response});
  vm.runInContext(functionSource('connectRemote'),context);
  assert.equal(await context.connectRemote(),false);
  assert.equal(requests,0);
  assert.equal(await context.connectRemote(true),false);
  assert.ok(requests>0);
});

test('cloud refresh failure is described as cloud staleness, not a computer disconnection', async () => {
  const h=harness();h.context.fetch=async()=>{throw new Error('cloud unavailable');};
  await h.context.poll();
  assert.equal(h.$('#lastUpd').textContent,'云端数据暂未更新');
});

test('default monitoring page retains original panels and omits internal training diagnostics', () => {
  const main={innerHTML:''};
  const context=vm.createContext({S:{priv:{},timers:{}},STATIC:true,$:sel=>sel==='#p-mon'?main:null,$$:()=>[],
    panel:(title,body)=>title+body,drawLive(){},loadSectors(){},loadBrief(){},loadMarket(){},loadIdxSpark(){},
    clearInterval(){},setInterval(){return 1;}});
  vm.runInContext(functionSource('renderMon'),context);context.renderMon();
  assert.match(main.innerHTML,/主要指数/);assert.match(main.innerHTML,/模拟账户/);
  assert.doesNotMatch(main.innerHTML,/INTRADAY|T LAB|id="tLive"|id="tTraining"/);
  const learn=functionSource('renderLearn');
  assert.match(learn,/<details id="legacyDiagnostics" class="c12">/);
  assert.doesNotMatch(learn,/<details[^>]*legacyDiagnostics[^>]*\bopen\b/);
});

test('command bar uses the full stock report from any page', () => {
  const calls=[],node={style:{},blur(){}};
  const context=vm.createContext({S:{page:'forecast'},$:()=>node,normCode:x=>x==='600000'?'sh600000':x,
    go:(...args)=>calls.push(args)});
  vm.runInContext(source.match(/^  function pickCode.*$/m)[0],context);
  context.pickCode('600000');assert.deepEqual(calls[0],['anly','sh600000']);
  context.S.page='mon';context.pickCode('sz000001');assert.deepEqual(calls[1],['anly','sz000001']);
});

test('legacy stock details open the unified analysis page with a full report', () => {
  let options, selected;
  const noOp=()=>{},node={classList:{toggle(){}},dataset:{},id:'p-forecast'};
  const context=vm.createContext({S:{},STATIC:true,$:()=>({}),$$:()=>[node],normCode:x=>'sh'+x,
    window:{ForecastUI:{render:o=>{options=o;}}},api:noOp,showUnlock:noOp,requestForecast:noOp,stopResearchProgress:noOp,clearStockReport:noOp,
    renderMon:noOp,renderPick:noOp,renderWatch:noOp,renderAnly:code=>{selected=code;},renderSim:noOp,renderLearn:noOp,renderBt:noOp,renderLog:noOp,renderSet:noOp});
  vm.runInContext(functionSource('show'),context);context.show('anly','600000');
  assert.equal(options.code,'sh600000');
  assert.equal(context.S.page,'forecast');assert.equal(selected,'sh600000');
  for(const key of ['api','selectCode','requestAnalysis','requestForecast','unlock'])assert.equal(typeof options[key],'function');
});

test('top tape contains domestic and overseas benchmark indices even with stocks in a configured list', () => {
  const els={phase:{},mockTag:{},lastUpd:{},pickBadge:{},tapeInner:{dataset:{}}};
  const context=vm.createContext({STATIC:false,PHASE:{closed:['休市','muted']},S:{seen:new Set()},
    $:id=>els[id.slice(1)],esc:String,cls:()=>'',num:String,pct:String,updateBell(){}});
  const predicates=['domesticTapeIndex','overseasTapeIndex'].map(name=>source.match(new RegExp('^  const '+name+'.*$','m'))[0]);
  vm.runInContext([...predicates,functionSource('sourceStamp'),functionSource('sourceTime'),functionSource('paintFeed'),functionSource('checkedSelection'),functionSource('header')].join('\n'),context);
  const quote=(code,name)=>({code,name,price:10,pct:0});
  context.header({time:'2026-11-17 15:00:00',phase:'closed',
    indices:[quote('sh000016','上证50'),quote('sh600522','中天科技')],
    overseas:[quote('usDJI','道琼斯'),quote('usAAPL','苹果')],
    watchlist:[quote('sz000001','平安银行')]});
  assert.match(els.tapeInner.innerHTML,/上证50.*道琼斯/);
  assert.doesNotMatch(els.tapeInner.innerHTML,/中天科技|苹果|平安银行/);
});

function forecastRequestHarness({fetchTask,decrypt,derive}={}) {
  let clock=1000;
  class Clock extends Date {static now(){return clock;}}
  const S={priv:{},privateSession:{key:{synthetic:true}},page:'forecast'};
  const requests=[],derivations=[],decryptions=[];
  const context=vm.createContext({S,Date:Clock,TextEncoder,Uint8Array,AbortSignal,Response,
    normCode:c=>/^[0-9]{6}$/.test(c)?'sh'+c:c,
    relayBase:()=> 'https://cloud.invalid',
    crypto:{subtle:{deriveBits:async(...args)=>{derivations.push(args);return derive?derive(...args):new Uint8Array(32).fill(42).buffer;}}},
    fetch:async(url,options)=>{requests.push({url,options});return fetchTask?fetchTask(url,options,S,requests.length):Response.json({id:'job-1',status:'ready',sha256:'a'.repeat(64)});},
    unlockPrivate:async(...args)=>{decryptions.push(args);return decrypt?decrypt(S,...args):{symbol:{code:'sh600000'},summary:'synthetic'};},
    setTimeout:(fn,ms)=>{clock+=ms;fn();},
  });
  vm.runInContext(functionSource('requestForecast'),context);
  return {context,S,requests,derivations,decryptions};
}

test('cloud forecast derives dedicated token and decrypts verified ready result without contacting the computer',async()=>{
  const progress=[];
  const h=forecastRequestHarness({fetchTask:(url,options,S,n)=>Response.json({id:'job-1',status:n===1?'queued':n===2?'processing':'ready',sha256:'a'.repeat(64)})});
  const result=await h.context.requestForecast('600000',{onProgress:(text,status)=>progress.push([text,status])});
  assert.equal(result.status,'ready');assert.equal(result.data.symbol.code,'sh600000');
  assert.equal(h.derivations.length,1);
  const [algorithm,key,bits]=h.derivations[0];
  assert.equal(new TextDecoder().decode(algorithm.salt),'aq5-forecast-request-v1');
  assert.equal(algorithm.iterations,200000);assert.equal(algorithm.hash,'SHA-256');assert.equal(bits,256);
  assert.equal(key,h.S.privateSession.key);
  assert.equal(h.requests.filter(r=>r.options.method==='POST').length,1);
  assert.equal(h.requests[0].options.headers['x-aq5-forecast-token'],'2a'.repeat(32));
  assert.equal(h.requests[0].options.body,'{"code":"sh600000"}');
  assert.ok(h.requests.every(r=>r.url.startsWith('https://cloud.invalid/__aq5/forecast/request')));
  assert.equal(h.decryptions[0][1],'a'.repeat(64));
  assert.equal(h.decryptions[0][2],'https://cloud.invalid/__aq5/forecast/result?id=job-1');
  assert.deepEqual(progress.map(x=>x[1]),['queued','processing']);
  assert.doesNotMatch(progress.map(x=>x[0]).join(' '),/电脑|本机/);
  assert.equal(h.S.forecastResults.sh600000.data,result.data);
});

test('cloud forecast stops polling after eight minutes and never repeats an uncertain POST',async()=>{
  const timeout=forecastRequestHarness({fetchTask:()=>Response.json({id:'job-1',status:'queued'})});
  await assert.rejects(timeout.context.requestForecast('sh600000'),e=>e.code==='FORECAST_TIMEOUT');
  assert.equal(timeout.requests.filter(r=>r.options.method==='POST').length,1);
  assert.ok(timeout.requests.length<=96);
  assert.equal(timeout.S.forecastResults,undefined);
  const uncertain=forecastRequestHarness({fetchTask:()=>{throw new Error('network');}});
  await assert.rejects(uncertain.context.requestForecast('sh600000'),/不会重复提交/);
  assert.equal(uncertain.requests.length,1);
});

test('late cloud forecast result cannot survive locking or a stock selection change',async()=>{
  for(const mutate of [S=>{S.privateSession=null;S.priv=null;},S=>{S.forecastSelection='sz000001';}]){
    const h=forecastRequestHarness({decrypt:S=>{mutate(S);return {symbol:{code:'sh600000'}};}});
    await assert.rejects(h.context.requestForecast('sh600000'),e=>e.code==='FORECAST_CANCELLED');
    assert.equal(h.S.forecastResults,undefined);
  }
});

test('cloud forecast requires unlock, validates response identity, and bounds network retries',async()=>{
  const locked=forecastRequestHarness();locked.S.priv=null;
  await assert.rejects(locked.context.requestForecast('sh600000'),/先解锁/);assert.equal(locked.requests.length,0);
  const wrong=forecastRequestHarness({decrypt:()=>({symbol:{code:'sz000001'}})});
  await assert.rejects(wrong.context.requestForecast('sh600000'),/所选股票不一致/);
  const missingIdentity=forecastRequestHarness({decrypt:()=>({summary:'no stock identity'})});
  await assert.rejects(missingIdentity.context.requestForecast('sh600000'),/所选股票不一致/);
  const retry=forecastRequestHarness({fetchTask:(url,opt,S,n)=>{if(n===1)return Response.json({id:'job-1',status:'queued'});throw new Error('network');}});
  await assert.rejects(retry.context.requestForecast('sh600000'),/云端状态暂时不可用/);
  assert.equal(retry.requests.length,4);
});

test('static forecast cache is scoped to requested code and the current unlocked session',async()=>{
  const h=harness();h.S.priv={...pack(oldTime,100),forecast:{marker:'original'}};h.S.privateSession={key:{}};
  const result={symbol:{code:'sh600000'},summary:'requested'};
  h.S.forecastResults={sh600000:{session:h.S.privateSession,data:result}};
  assert.equal(await h.context.staticApi('forecast?code=sh600000'),result);
  assert.equal((await h.context.staticApi('forecast?code=sz000001')).marker,'original');
  assert.equal((await h.context.staticApi('forecast')).marker,'original');
  h.S.privateSession={key:{}};
  assert.equal((await h.context.staticApi('forecast?code=sh600000')).marker,'original');
  h.S.priv=null;
  assert.equal((await h.context.staticApi('forecast?code=sh600000')).locked,true);
});

const previousResult=(id,updated=900)=>({id,updated,sha256:'b'.repeat(64)});
const forecastData=(eligible,code='sh600000')=>({symbol:{code},summary:{updated:'1970-01-01T00:00:00Z',quality:{eligible,reason:eligible?'ok':'missing_bars'},warnings:['原有提示']},
  status:{phase:'waiting_signal'},structures:{[code+':day']:{asof:'1970-01-01T00:00:00Z',structures:{klines:[{low:1,high:2}]}}},
  predictions:[{probability:0.8}]});

test('failed current quality shows a verified historical copy without changing its dates or original records',async()=>{
  const bad=forecastData(false),good=forecastData(true),before=JSON.stringify(good);
  const h=forecastRequestHarness({fetchTask:()=>Response.json({id:'new',status:'ready',sha256:'a'.repeat(64),previous_results:[previousResult('older',700),previousResult('newest',900)]}),
    decrypt:(_S,_key,_hash,url)=>url.endsWith('id=new')?bad:good});
  const {data}=await h.context.requestForecast('sh600000');
  assert.equal(h.decryptions.length,2);assert.ok(h.decryptions[1][2].endsWith('id=newest'));assert.equal(h.decryptions[1][1],'b'.repeat(64));
  assert.equal(data.summary.updated,good.summary.updated);assert.equal(data.structures['sh600000:day'].asof,good.structures['sh600000:day'].asof);
  assert.equal(data.summary.quality.eligible,false);assert.equal(data.summary.quality.reason,'missing_bars');assert.equal(data.status.phase,'data_blocked');assert.equal(data.predictions.length,0);
  assert.match(data.summary.warnings[0],/最新行情校验失败，显示上次已验证分析/);
  assert.equal(data.analysis_fallback.failed_result_id,'new');assert.equal(data.analysis_fallback.previous_result_id,'newest');assert.equal(data.analysis_fallback.attempted_at,'1970-01-01T00:00:01.000Z');
  assert.equal(JSON.stringify(good),before);assert.equal(bad.predictions.length,1);assert.equal(h.S.forecastResults.sh600000.data,data);
});

test('fallback skips failed integrity, wrong-stock and invalid-quality results and reads at most three',async()=>{
  const bad=forecastData(false);
  const h=forecastRequestHarness({fetchTask:()=>Response.json({id:'new',status:'ready',sha256:'a'.repeat(64),previous_results:[1,2,3,4].map(n=>previousResult('old-'+n,1000-n))}),
    decrypt:(_S,_key,_hash,url)=>{if(url.endsWith('id=new'))return bad;if(url.endsWith('id=old-1'))throw new Error('secret-token must stay private');if(url.endsWith('id=old-2'))return forecastData(true,'sz000001');if(url.endsWith('id=old-3'))return forecastData(false);throw new Error('fourth result must not be read');}});
  const {data}=await h.context.requestForecast('sh600000');
  assert.equal(data,bad);assert.equal(h.decryptions.length,4);assert.equal(data.analysis_fallback,undefined);assert.doesNotMatch(JSON.stringify(data),/secret-token/);
});

test('fallback rejects expired, future, malformed and duplicate references while accepting ISO timestamps',async()=>{
  const h=forecastRequestHarness({fetchTask:()=>Response.json({id:'new',status:'ready',sha256:'a'.repeat(64),previous_results:[
    previousResult('expired',-3599000),previousResult('future',1001),previousResult('bad-date','invalid'),previousResult('new'),previousResult('../invalid'),
    {...previousResult('bad-hash'),sha256:'wrong'},previousResult('valid','1970-01-01T00:00:00.900Z'),previousResult('valid','1970-01-01T00:00:00.800Z')]}),
    decrypt:(_S,_key,_hash,url)=>forecastData(!url.endsWith('id=new'))});
  const {data}=await h.context.requestForecast('sh600000');assert.equal(data.analysis_fallback.previous_result_id,'valid');assert.equal(h.decryptions.length,2);
});

test('a valid new result does not request historical results',async()=>{
  const good=forecastData(true),h=forecastRequestHarness({fetchTask:()=>Response.json({id:'new',status:'ready',sha256:'a'.repeat(64),previous_results:[previousResult('old')]}),decrypt:()=>good});
  assert.equal((await h.context.requestForecast('sh600000')).data,good);assert.equal(h.decryptions.length,1);
});

test('fallback cannot publish after lock, stock change, session replacement or leaving the page',async()=>{
  for(const mutate of [S=>{S.privateSession=null;S.priv=null;},S=>{S.forecastSelection='sz000001';},S=>{S.privateSession={key:{}};},S=>{S.forecastRequest=null;S.forecastSelection=null;}]){
    const h=forecastRequestHarness({fetchTask:()=>Response.json({id:'new',status:'ready',sha256:'a'.repeat(64),previous_results:[previousResult('old')]}),
      decrypt:(S,_key,_hash,url)=>{if(url.endsWith('id=new'))return forecastData(false);mutate(S);return forecastData(true);}});
    await assert.rejects(h.context.requestForecast('sh600000'),e=>e.code==='FORECAST_CANCELLED');assert.equal(h.S.forecastResults,undefined);
  }
});

test('historical fallback verifies actual encrypted bytes before displaying their structure',async()=>{
  const bad=encryptedPack(forecastData(false)),good=encryptedPack(forecastData(true)),corrupt=encryptedPack(forecastData(true,'sz000001'));
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const h=forecastRequestHarness({fetchTask:url=>url.includes('/result?')?new Response(url.endsWith('id=new')?bad:url.endsWith('id=corrupt')?corrupt:good):
    Response.json({id:'new',status:'ready',sha256:digest(bad),previous_results:[{...previousResult('corrupt',950),sha256:digest(good)},{...previousResult('good',900),sha256:digest(good)}]})});
  Object.assign(h.context,{crypto:webcrypto,TextDecoder,DataView,Blob,DecompressionStream});
  h.S.privateSession.key=await webcrypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  vm.runInContext(functionSource('unlockPrivate'),h.context);
  const {data}=await h.context.requestForecast('sh600000');assert.equal(data.analysis_fallback.previous_result_id,'good');assert.equal(data.structures['sh600000:day'].structures.klines.length,1);
  assert.equal(h.requests.filter(r=>r.url.includes('/result?')).length,3);
});

test('public feed distinguishes source age from heartbeat, including conservative relay fields', async () => {
  let packet;
  const h = harness({ relay: () => Response.json(packet) });
  h.S.ov = relaySnapshot();
  const update = async (status, age, stamp = '2026-10-28 10:02:09') => {
    packet = relayPacket({ freshness:{status, quote_age_ms:age, quote_time:stamp} });
    await h.context.pollLive();
    h.context.paintFeed(h.context.displayOverview(h.S.ov));
    return h.$('#phase').innerHTML;
  };
  assert.match(await update('fresh', 1000), /交易中/);
  assert.match(h.$('#phase').className, /live/);
  assert.match(await update('fresh', 3001), /延迟报价/);
  assert.doesNotMatch(h.$('#phase').className, /live/);
  assert.match(await update('partial', 1000), /部分报价/);
  assert.doesNotMatch(h.$('#phase').className, /live/);
  for (const status of ['unknown','clock_skew','stale','unexpected']) {
    assert.match(await update(status, 100), /行情快照/);
    assert.equal(h.context.activePublic(),null);
    assert.ok(h.context.activeRelay());
  }
  assert.match(await update('fresh', 1000, '2026-10-28 10:01:00'), /行情快照/);
  assert.match(await update('fresh', 1000, '2026-10-28 10:02:30'), /行情快照/);
  assert.match(await update('fresh', null), /行情快照/);
  assert.match(await update('fresh', 44999), /延迟报价/);
  h.advance(2);
  assert.equal(h.context.activePublic(), null);
  assert.ok(h.context.activeRelay());
});

test('a mock overview cannot present trading phase as live; legacy relay age advances locally', async () => {
  const h = harness({relay:()=>Response.json(relayPacket())});
  h.S.ov = {...relaySnapshot(),mock:true};
  await h.context.pollLive();
  h.context.paintFeed(h.context.displayOverview(h.S.ov));
  assert.match(h.$('#phase').innerHTML,/模拟行情/);
  assert.doesNotMatch(h.$('#phase').className,/live/);
  h.S.ov.mock=false;
  h.advance(2001);
  h.context.paintFeed(h.context.displayOverview(h.S.ov));
  assert.match(h.$('#phase').innerHTML,/延迟报价/);
});

test('strict A research, admission status and formal items are independent', () => {
  const h = harness();
  const run = {items:[],research:{selection:{protocol:'strict-a-v1',mode:'observe',status:'insufficient',
    tier_counts:{A:1},reason:'新规则的独立信号日或完整未来标签不足'}}};
  assert.match(h.context.pickRunCaption(run),/仅观察.*证据不足.*研究 A 档强信号 1 只.*正式入选 0 只.*未来标签不足/);
  Object.assign(run.research.selection,{mode:'top1',status:'passed',reason:'验证达标'});
  run.items=[{code:'sh600000'}];
  assert.match(h.context.pickRunCaption(run),/仅首名可入选.*验证通过.*正式入选 1 只/);
});

test('strict listing filter masks mismatches and preserves the source run', () => {
  const check=harness().context.checkedSelection;
  const selection={protocol:'strict-a-v1',mode:'top1',status:'passed',quality_blocked:false,baseline_codes:['sz001111']};
  const run={items:[{code:'sz001111',eligible:true,tier:'A'}],picks:1,research:{selection}};
  assert.equal(check(run).items.length,1);
  for(const patch of [{quality_blocked:true},{mode:'observe'},{baseline_codes:[]},{status:'rejected'}]){
    assert.equal(check({...run,research:{selection:{...selection,...patch}}}).items.length,0);
  }
  assert.equal(check({...run,picks:2}).items.length,0);
  assert.equal(run.items.length,1);
});
