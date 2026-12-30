/* A-QUANT TERMINAL 前端 */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 2) => v == null || isNaN(v) ? '--' : Number(v).toFixed(d);
  const sgn = (v, d = 2) => v == null || isNaN(v) ? '--' : (v > 0 ? '+' : '') + Number(v).toFixed(d);
  const pct = (v, d = 2) => v == null || isNaN(v) ? '--' : sgn(v, d) + '%';
  const cls = v => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
  const money = v => { if (v == null || isNaN(v)) return '--'; const a = Math.abs(v); return a >= 1e8 ? (v / 1e8).toFixed(2) + '亿' : a >= 1e4 ? (v / 1e4).toFixed(a >= 1e6 ? 0 : 1) + '万' : v.toFixed(0); };
  const yuan = v => v == null ? '--' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const short = c => (c || '').replace(/^(sh|sz|bj)/, '');
  const PHASE = { closed: ['休市', 'muted'], before: ['盘前', 'muted'], auction: ['集合竞价', 'amber'], pre: ['竞价结束', 'amber'],
    trading: ['交易中', 'up'], noon: ['午间休市', 'muted'], close_auction: ['收盘竞价', 'amber'], after: ['已收盘', 'muted'] };
  const SESSION = { auction: '竞价选股', close: '尾盘选股', manual: '手动选股' };
  const TIER = { A: '达到本场强信号门槛', B: '接近门槛的研究候选', C: '观察候选' };
  const S = { page: null, ov: null, settings: null, anly: null, kchart: null, ichart: null, acct: 'me', run: null, timers: {}, seen: new Set() };

  let STATIC = !!window.AQ_STATIC;
  if (STATIC) document.body.classList.add('static');
  const normCode = c => { c = String(c || '').trim().toLowerCase(); return /^\d{6}$/.test(c) ? (/^[65]/.test(c) ? 'sh' : 'sz') + c : c; };
  async function sj(file) {
    const url = 'data/' + file + '?t=' + Math.floor(Date.now() / 60000);
    const pending = S.staticReads ||= new Map();
    if (!pending.has(url)) {
      const read = fetch(url, { signal: AbortSignal.timeout(10000) }).then(r => {
        if (!r.ok) throw new Error('公开数据里没有这项内容');
        return r.text();
      }).finally(() => pending.delete(url));
      pending.set(url, read);
    }
    return JSON.parse(await pending.get(url));
  }
  async function publicStrategyView(file, field) {
    const [page, status] = await Promise.all([sj(file), sj('strategy-status.json').catch(() => null)]);
    const asof = sourceStamp(status?.updated), day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (status?.schema !== 1 || !Number.isFinite(asof) || asof > Date.now() + 5000 ||
        !/^\d{4}-\d\d-\d\d$/.test(status.source_day) || day < status.source_day ||
        day > (status.entry_feedback?.trading_day || status.source_day)) return page;
    if (field === 'entry_feedback') {
      const fresh = status.entry_feedback;
      if (fresh?.trading_day && (!page.entry_feedback?.trading_day || fresh.trading_day > page.entry_feedback.trading_day)) {
        page.entry_feedback = fresh;
      }
    } else {
      const merged = {...page.pick_policy};
      for (const session of ['auction', 'close']) {
        const candidate = status.pick_policy?.[session], prior = merged[session];
        const newer = sourceStamp(candidate?.checked_at), older = sourceStamp(prior?.checked_at);
        const revoked = candidate?.mode === 'observe' && prior?.mode !== 'observe' &&
          (Number.isFinite(newer) ? newer === older : !Number.isFinite(older) || asof >= older);
        if (candidate?.protocol === 'strict-a-v1' && (!prior ||
            Number.isFinite(newer) && (!Number.isFinite(older) || newer > older) || revoked)) merged[session] = candidate;
      }
      if (Object.keys(merged).length) page.pick_policy = merged;
    }
    return page;
  }
  async function staticApi(path, body) {
    if (path === 'decision/confirm' && body !== undefined) return requestDecision('confirm', body.code, body);
    if (body !== undefined) throw new Error('这是公开只读版：下单、选股、设置等操作请在电脑端进行');
    const [p, qs] = path.split('?'); const q = new URLSearchParams(qs || ''); const code = normCode(q.get('code'));
    switch (p) {
      case 'overview': {
        const o = await sj('latest.json');
        if (S.priv) await refreshPrivate(o);
        const priv = S.priv;
        if (priv) {
          o.watchlist = priv.watchlist;
          o.accounts = { me: { ...priv.me, positions: priv.me.positions || [] }, ...o.accounts };
          const a = priv.plan?.account;
          if (a) o.accounts.plan = { ...a, positions: a.positions || [] };
          o.private_time = priv.time;
          o.private_refresh_failed = !!(S.privateSession?.error ||
            (o.private_pack_sha256 && S.privateSession?.marker !== o.private_pack_sha256));
        }
        return o;
      }
      case 'picks/runs': return sj('runs.json');
      case 'picks/candidates': { const r = (await sj('runs.json')).find(x => String(x.id) === q.get('run')); return r ? r.cand_list || [] : []; }
      case 'picks/state': return { running: false };
      case 'research/preview': {
        const session = S.privateSession, key = q.get('cache_key');
        if (!S.priv || !session?.key || q.get('read_only') !== '1' || !/^[a-f0-9]{32}$/.test(key || '')) return sj('research.json');
        if (session.researchSnapshot?.key === key) return session.researchSnapshot.data;
        const data = await requestDecision('screen', null, {read_only:true, cache_key:key});
        session.researchSnapshot = {key,data};
        return data;
      }
      case 'analyze': if (S.priv && S.privateSession?.key) return requestDecision('analysis', code);
        if (S.priv?.analysis?.[code]?.kline?.length) return S.priv.analysis[code];
        try { return await sj('analysis/' + code + '.json'); } catch {
          try { const k = await Lite.klines(code, 'day', 320); S.liteCache = { code, rows: k.rows }; return Lite.analyze(code, k.rows, k.qt); }
          catch { throw new Error('此股的云端分析尚未就绪，浏览器行情源也暂不可用，请稍后刷新。'); }
        }
      case 'kline': { const per = q.get('period') || 'day';
        if (per !== 'day') { const k = /^m(\d+)$/.test(per) ? await Lite.minutes(code, +per.slice(1), 320) : await Lite.klines(code, per, 320); return { code, rows: k.rows, source: k.source }; }
        const freshAnalysis = S.decisionResults?.[code];
        const privateAnalysis = S.priv && freshAnalysis && freshAnalysis.session === S.privateSession ? freshAnalysis.data : S.priv?.analysis?.[code];
        const x = privateAnalysis?.kline?.length ? privateAnalysis : await sj('analysis/' + code + '.json').catch(() => null);
        if (x?.kline?.length) return { code, rows: x.kline, source: '云端发布 · 日K截至 ' + (x.kline.at(-1)?.date || '未知') }; if (S.liteCache && S.liteCache.code === code) return { code, rows: S.liteCache.rows, source: '腾讯（浏览器直连）' };
        const k = await Lite.klines(code, 'day', 320); return { code, rows: k.rows, source: k.source }; }
      case 'intraday': return sj('intraday/' + code + '.json').catch(() => Lite.intraday(code));
      case 'sim': { const priv = privateForDisplay(); return q.get('acct') === 'me' && priv ? priv.me : publicStrategyView('ai.json', 'entry_feedback'); }
      case 't/live': { const priv = privateForDisplay(); return { signals: priv?.intraday || {}, status: priv?.intraday_status, training: priv?.training }; }
      case 'forecast': {
        const cached = code && S.forecastResults?.[code];
        if (S.priv && cached?.session === S.privateSession) return cached.data;
        return privateForDisplay()?.forecast || {locked: !S.priv, status:{phase:'awaiting_private_snapshot'},predictions:[]};
      }
      case 'forecast/evaluation': return privateForDisplay()?.forecast?.evaluation || {};
      case 'forecast/models': return privateForDisplay()?.forecast?.model_status || {};
      case 'plan': {
        const priv = privateForDisplay(), p = priv?.plan, mini = livePrivate();
        const failed = mini ? mini.hash !== activeRelay()?.private_pack_sha256 : !!S.privateSession?.error;
        if (p) return { ...p, static_time: priv.time, static_refresh_failed: failed };
        return S.priv ? { exists: false, static_time: priv.time, static_refresh_failed: failed }
          : { exists: false, error: '解锁个人数据后可以看计划模拟' };
      }
      case 'learn': return publicStrategyView('learn.json', 'pick_policy');
      case 'events': { const e = await sj('events.json'); return S.priv ? [...S.priv.events, ...e].sort((x, y) => y.time < x.time ? -1 : 1) : e; }
      case 'settings': return sj('settings.json');
      case 'strategies': return sj('strategies.json');
      case 'sectors': return sj('sectors.json');
      case 'track': return sj('track.json');
      case 'market/state': return sj('market.json');
      case 't/stats': return sj('t.json');
      case 'watch/signals': return [];
      case 'watch/signal': {  // 电脑发布的当日信号；没有或不是今天的，就在浏览器里现算
        const pub = S.priv && S.priv.signals && S.priv.signals[code];
        if (pub && pub.latest && String(pub.latest.time || '').slice(0, 10) === Lite.session().ymd) return pub;
        const a = await staticApi('analyze?code=' + code);
        if (!a.kline) { const k = await Lite.klines(code, 'day', 320); a.kline = k.rows; }
        const pos = S.priv && S.priv.me && (S.priv.me.positions || []).find(p => p.code === code);
        const d = await Lite.plan(code, a, pos || null); return { latest: d, phases: { [d.phase]: d }, lite: true }; }
      case 'sector': throw new Error('公开版只有板块排行，成分股请在电脑端或局域网完整版查看');
      case 'quotes': return staticQuotes((q.get('codes') || '').split(',').map(normCode));
      case 'search': { const v = (q.get('q') || '').toLowerCase(); try { const r = await Lite.search(v); if (r.length) return r; } catch { }
        const idx = [...(S.priv ? Object.values(S.priv.analysis).map(x => ({ code: x.code, name: x.name })) : []), ...await sj('analysis/index.json').catch(() => [])];
        return idx.filter(x => x.code.includes(v) || (x.name || '').toLowerCase().includes(v)).slice(0, 12); }
      default: throw new Error('公开只读版不支持此功能，请在电脑端使用');
    }
  }
  async function staticQuotes(codes) {
    const minute = Math.floor(Date.now() / 60000);
    if (S.publicQuotes?.minute !== minute) {
      const data = await sj('quotes.json').catch(() => null);
      S.publicQuotes = { minute, quotes: data?.quotes || S.publicQuotes?.quotes || {} };
    }
    const ov = S.ov || await sj('latest.json').catch(() => ({}));
    const result = {};
    const sources = [S.publicQuotes.quotes, ov.pick_quotes || {},
      Object.fromEntries((privateForDisplay()?.watchlist || []).map(x => [x.code, x])), activePublic()?.pick_quotes || {}];
    for (const source of sources) for (const code of codes) {
      const quote = source[code];
      if (!quote || !Number.isFinite(Number(quote.price)) || Number(quote.price) <= 0) continue;
      const stamp = sourceStamp(quote.quote_time || quote.time), prior = sourceStamp(result[code]?.quote_time || result[code]?.time);
      if (!result[code] || !Number.isFinite(prior) || (Number.isFinite(stamp) && stamp >= prior)) result[code] = quote;
    }
    return result;
  }
  function quoteValues(q, base, selectedAt) {
    const price = q && Number.isFinite(Number(q.price)) && Number(q.price) > 0 ? Number(q.price) : null;
    const stamp = sourceStamp(q?.quote_time || q?.time), selected = sourceStamp(selectedAt);
    const comparable = Number.isFinite(stamp) && stamp <= Date.now() + 5000 && (selectedAt === undefined || Number.isFinite(selected) && stamp >= selected);
    return { price, change: price === null ? null : q.pct,
      relative: price !== null && comparable && Number(base) > 0 ? (price / Number(base) - 1) * 100 : null,
      note: price === null ? '暂缺可用报价' : '行情时点 ' + sourceTime(q.quote_time || q.time) +
        (q.source ? ' · ' + q.source : '') + (!comparable ? ' · 较选出暂无可比报价' : '') };
  }
  function checkedSelection(run) {
    const pol = run?.research?.selection;
    if (pol?.protocol !== 'strict-a-v1' || run.reviewBlock) return run;
    const items = run.items, base = pol.baseline_codes;
    const stop = reviewBlock => ({...run, reviewBlock, items:[], picks:0});
    if (pol.quality_blocked === true) return stop('报价质量阻断 · 暂停引用 · ' + (pol.reason || '数据不足'));
    if (!Array.isArray(items) || Number.isInteger(run.picks) && run.picks !== items.length)
      return stop('数量冲突 · 暂停引用');
    if (!items.length) return run;
    if (pol.status !== 'passed' || pol.quality_blocked !== false || !['all_a','top1'].includes(pol.mode) ||
        !Array.isArray(base) || new Set(base).size !== base.length ||
        (pol.mode === 'top1' ? 1 : base.length) !== items.length ||
        items.some((x,i)=>!x || x.tier !== 'A' || x.eligible !== true || !x.code || x.code !== base[i]))
      return stop('榜单证据冲突 · 暂停引用');
    return run;
  }
  function pickRunCaption(run) {
    if (run.reviewBlock) return run.reviewBlock;
    const items = run.items || [], policy = run.research?.selection;
    if (policy?.protocol === 'strict-a-v1') {
      if (policy.quality_blocked === true) return '报价质量阻断 · 暂停引用 · ' + (policy.reason || '数据不足');
      if (Number.isInteger(run.picks) && run.picks !== items.length) return '数量冲突 · 暂停引用';
      const count = policy.tier_counts?.A ?? '待核';
      const mode = {observe:'仅观察', top1:'仅首名可入选', all_a:'强 A 榜可入选'}[policy.mode];
      const status = {insufficient:'证据不足', rejected:'验证未通过', passed:'验证通过'}[policy.status];
      const gate = [mode, status].filter(Boolean).join(' / ');
      return `${gate ? gate + ' · ' : ''}研究 A 档强信号 ${count} 只 · 正式入选 ${items.length} 只 · ${policy.reason || '按本场验证结果筛选'}`;
    }
    const counts = ['A', 'B', 'C'].map(t => `${t} 级 ${items.filter(p => p.tier === t).length} 只`);
    return items.some(p => p.tier) ? '历史分级榜 · ' + counts.join(' · ') : '历史选股记录';
  }
  async function remoteApi(path, body) {
    const opt = { headers: { Authorization: 'Bearer ' + S.remote.token } };
    if (body !== undefined) { opt.method = 'POST'; opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let r;
    try { r = await fetch(S.remote.url + '/api/' + path, opt); }
    catch (e) { S.remote = null; STATIC = true; document.body.classList.add('static'); setRemoteBadge(); toast('本机连接已结束，已切回云端数据', 1); return staticApi(path, body); }
    const j = await r.json().catch(() => ({ error: '电脑引擎没有响应' }));
    if (!r.ok || (j && j.error)) throw new Error(j.error || r.statusText);
    return j;
  }
  function setRemoteBadge() { const b = $('#unlockBtn'); if (!b) return; b.textContent = S.remote ? '已连电脑' : S.priv ? '已解锁' : '解锁个人'; b.classList.toggle('pri', !S.remote); }
  async function connectRemote(explicit = false) {
    if (!explicit) return false; // 本机探测只由用户点击触发，云端解锁不触发。
    const session = S.privateSession, r = session?.remote; if (!r || !r.url || S.remote) return !!S.remote;
    const tryOnce = async url => { const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
      try { return await fetch(url + '/api/auth/me', { headers: { Authorization: 'Bearer ' + r.token }, signal: ctl.signal, cache: 'no-store' }).then(x => x.json()); }
      finally { clearTimeout(t); } };
    try {
      let m = null;  // 固定地址优先，连不上再试一次、再试隧道直连地址（网络抖动时常常第二次就通）
      for (const u of [r.url, r.url, r.tunnel].filter(Boolean)) { try { m = await tryOnce(u); if (m && m.authorized) { r.url = u; break; } } catch { } }
      if (S.privateSession !== session) return false;
      if (!m || !m.authorized) { toast('本机服务暂不可用，继续使用云端数据', 1); return false; }
      S.remote = { url: r.url, token: r.token }; STATIC = false; document.body.classList.remove('static'); document.body.classList.add('remote');
      setRemoteBadge(); restartPoll(); initAssistant(); toast('已连上你的电脑：现在是完整版，可以下单、改设置、用 AI');
      api('settings').then(s => syncLook(s.look)).catch(() => { }); return true;
    } catch { return false; }
  }
  async function api(path, body) {
    if (S.remote) return remoteApi(path, body);
    if (STATIC) return staticApi(path, body);
    const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch('/api/' + path, opt);
    const j = await r.json().catch(() => ({ error: '服务无响应' }));
    if (r.status === 401 && j.need_login) { showLogin(); throw new Error('请先登录'); }
    if (!r.ok || (j && j.error)) throw new Error(j.error || r.statusText);
    return j;
  }
  async function requestDecision(kind, code, body = {}) {
    const session = S.privateSession, page = kind === 'screen' ? 'pick' : 'forecast';
    if (!S.priv || !session?.key) throw new Error('请先解锁个人数据，再使用云端融合研究');
    code = kind === 'screen' ? null : normCode(code);
    if (code && !/^(sh|sz)\d{6}$/.test(code)) throw new Error('请选择有效股票代码');
    const origin = relayBase(); if (!origin) throw new Error('云端分析地址未就绪');
    const request = {kind,code,session}; S.decisionRequest = request;
    const deadline = Date.now() + 8*60*1000;
    const check = () => {
      if (!S.priv || S.privateSession !== session || S.decisionRequest !== request || S.page !== page ||
          (code && normCode(S.anlyCode) !== code)) throw new Error('页面或解锁状态已变化，本次结果不再显示');
      if (Date.now() >= deadline) throw new Error('云端研究暂未完成，请稍后重新分析');
    };
    check();
    const bits = new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode('aq5-forecast-request-v1'),iterations:200000,hash:'SHA-256'},session.key,256));
    check();
    const token = Array.from(bits,b=>b.toString(16).padStart(2,'0')).join('');
    const headers = {'x-aq5-forecast-token':token}, endpoint=origin+'/__aq5/forecast/request';
    const payload = kind === 'screen' ? {kind,...(body.read_only===true?{read_only:true,cache_key:body.cache_key}:{})} : kind === 'analysis' ? {kind,code} :
      {kind,code,route:body.route,proposal_id:body.proposal_id,source_request_id:body.source_request_id,previous_id:body.previous_id || null};
    const read = async response => { const result=await response.json().catch(()=>null);check();
      if(!response.ok || result?.error || !['queued','processing','ready'].includes(result?.status))
        throw new Error(typeof result?.error==='string' ? result.error : '云端研究暂不可用，请稍后重试');
      return result;
    };
    let response;
    try {response=await fetch(endpoint,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.timeout(15000)});}
    catch {check();throw new Error('提交状态未知，为避免重复确认，本次不自动重复提交');}
    let task=await read(response); const id=task.id;
    if(!/^[a-f0-9]{32}$/.test(id || ''))throw new Error('云端研究任务编号无效');
    let failures=0;
    while(true){
      check(); if(task.id!==id)throw new Error('云端研究任务不匹配');
      if(task.status==='ready'){
        if(!/^[a-f0-9]{64}$/.test(task.sha256 || ''))throw new Error('研究结果缺少校验信息');
        const data=await unlockPrivate(session.key,task.sha256,origin+'/__aq5/forecast/result?id='+encodeURIComponent(id),Math.min(15000,deadline-Date.now()));check();
        if(kind==='screen'){
          if(data?.kind!=='screen' || !data.routes?.value || !data.routes?.emotion)throw new Error('双路线结果不完整');
          return {...data,kind:'research_preview',source_request_id:id};
        }
        if(data?.code!==code)throw new Error('研究结果与股票不匹配');
        if(kind==='analysis'){
          if(data.fusion?.code!==code || !data.plan || !Array.isArray(data.kline))throw new Error('融合分析结果不完整');
          data.fusion.cloud_request_id=id;
          S.decisionResults ||= {}; S.decisionResults[code]={session,data,id};
          return data;
        }
        if(data.kind!=='confirm' || data.route!==body.route || data.confirmed_target?.id!==body.proposal_id)
          throw new Error('目标确认结果不匹配');
        if(S.decisionResults)delete S.decisionResults[code];
        return data.confirmed_target;
      }
      await new Promise(resolve=>setTimeout(resolve,Math.min(5000,Math.max(1,deadline-Date.now()))));check();
      try {response=await fetch(endpoint+'?id='+id,{headers,cache:'no-store',signal:AbortSignal.timeout(Math.min(15000,deadline-Date.now()))});}
      catch {check();if(++failures>=3)throw new Error('云端研究状态暂不可用');continue;}
      task=await read(response); failures=0;
    }
  }
  async function requestForecast(code, options = {}) {
    code = normCode(code);
    if (!/^(sh|sz)\d{6}$/.test(code)) throw new Error('请选择有效的股票代码');
    const session = S.privateSession;
    if (!S.priv || !session?.key) throw new Error('请先解锁个人数据，再请求云端预测');
    const origin = relayBase();
    if (!origin) throw new Error('云端分析地址暂未就绪，请刷新后重试');
    const request = { code, session };
    S.forecastRequest = request;
    S.forecastSelection = code;
    const deadline = Date.now() + 8 * 60 * 1000;
    const current = () => S.privateSession === session && !!S.priv && S.forecastRequest === request && S.forecastSelection === code;
    const check = () => {
      if (!current()) throw Object.assign(new Error('已切换股票或锁定，本次预测请求已停止等待'), { code: 'FORECAST_CANCELLED' });
      if (Date.now() >= deadline) throw Object.assign(new Error('云端预测等待超时，请稍后刷新；后台任务可能仍在运行'), { code: 'FORECAST_TIMEOUT' });
    };
    const progress = status => {
      if (current() && typeof options.onProgress === 'function') options.onProgress(status === 'processing' ? '云端正在分析，请稍候…' : '云端任务已排队，等待运行…', status);
    };
    const bits = new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode('aq5-forecast-request-v1'),iterations:200000,hash:'SHA-256'},session.key,256));
    check();
    const token = Array.from(bits, b => b.toString(16).padStart(2,'0')).join('');
    const headers = {'x-aq5-forecast-token':token};
    const endpoint = origin + '/__aq5/forecast/request';
    const readResponse = async response => {
      const body = await response.json().catch(() => null);
      check();
      if (!response.ok || body?.error) throw new Error(body?.error?.message || (typeof body?.error === 'string' ? body.error : '云端请求暂不可用，请稍后重试'));
      if (!body || !['queued','processing','ready'].includes(body.status)) throw new Error('云端返回的任务状态无法确认，请稍后刷新');
      return body;
    };
    let response;
    try {
      response = await fetch(endpoint, {method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({code}),cache:'no-store',signal:AbortSignal.timeout(Math.min(15000,deadline-Date.now()))});
    } catch {
      check();
      throw new Error('请求状态暂无法确认，请稍后刷新；为避免重复任务，本次不会重复提交');
    }
    let task = await readResponse(response);
    const id = task.id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('云端任务编号无效，请稍后重试');
    let networkFailures = 0;
    while (true) {
      check();
      if (task.id && task.id !== id) throw new Error('云端任务编号不一致，请重新选择股票');
      if (task.status === 'ready') {
        if (!/^[a-f0-9]{64}$/.test(task.sha256 || '')) throw new Error('云端结果校验信息不完整，请稍后重试');
        let data = await unlockPrivate(session.key,task.sha256,origin + '/__aq5/forecast/result?id=' + encodeURIComponent(id),Math.min(15000,deadline-Date.now()));
        check();
        const matchesCode = result => {
          const resultCode = result?.code || result?.symbol?.code || (typeof result?.symbol === 'string' && /^(?:sh|sz)?\d{6}$/i.test(result.symbol) ? result.symbol : null);
          return !!result && typeof result === 'object' && !!resultCode && normCode(resultCode) === code;
        };
        if (!matchesCode(data)) throw new Error('云端结果与所选股票不一致，请重试');
        if (data.summary?.quality?.eligible !== true) {
          const attemptedAt = new Date(Date.now()).toISOString(), seen = new Set([id]);
          const previous = (Array.isArray(task.previous_results) ? task.previous_results : [])
            .map(row => ({...row, at:typeof row?.updated === 'number' ? row.updated : Date.parse(row?.updated)}))
            .filter(row => /^[a-zA-Z0-9_-]{1,128}$/.test(row.id || '') && /^[a-f0-9]{64}$/.test(row.sha256 || '') &&
              Number.isFinite(row.at) && row.at <= Date.now() && Date.now()-row.at < 60*60*1000 && !seen.has(row.id) && seen.add(row.id))
            .sort((a,b) => b.at-a.at).slice(0,3);
          for (const row of previous) {
            check();
            try {
              const older = await unlockPrivate(session.key,row.sha256,origin + '/__aq5/forecast/result?id=' + encodeURIComponent(row.id),Math.min(15000,deadline-Date.now()));
              check();
              if (!matchesCode(older) || older.summary?.quality?.eligible !== true) continue;
              // Display-only copy: retain historical times and never promote old predictions to a fresh result.
              data = {...older, predictions:[], status:{...older.status,phase:'data_blocked'},
                analysis_fallback:{failed_result_id:id,previous_result_id:row.id,attempted_at:attemptedAt},
                summary:{...older.summary,quality:{...data.summary?.quality,eligible:false},
                  warnings:['最新行情校验失败，显示上次已验证分析；以下结构仅供历史参考。',...(older.summary.warnings || [])]}};
              break;
            } catch {
              // Unavailable, mismatched or undecryptable history must not expose transport details.
              check();
            }
          }
        }
        check();
        S.forecastResults ||= {};
        S.forecastResults[code] = {session,data,id,receivedAt:Date.now()};
        return {status:'ready',data};
      }
      progress(task.status);
      await new Promise(resolve => setTimeout(resolve,Math.min(5000,Math.max(1,deadline-Date.now()))));
      check();
      try {
        response = await fetch(endpoint + '?id=' + encodeURIComponent(id),{headers,cache:'no-store',signal:AbortSignal.timeout(Math.min(15000,deadline-Date.now()))});
      } catch {
        check();
        if (++networkFailures >= 3) throw new Error('云端状态暂时不可用，请稍后刷新查看结果');
        continue;
      }
      task = await readResponse(response);
      networkFailures = 0;
    }
  }
  function toast(msg, err) {
    const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), err ? 5000 : 2600);
  }
  // ---- 可折叠面板：点标题折叠/展开，状态记在本机；不太重要的默认折叠
  const FOLD_DEFAULT = new Set(['pick:RUNS', 'pick:CANDIDATES', 'learn:HISTORY', 'learn:SCORECARD', 'learn:HOW', 'sim:ORDERS', 'mon:OVERSEAS', 'mon:FEED',
    'anly:LEARN', 'set:SOURCES', 'set:MOBILE', 'set:PUBLISH', 'set:NOTIFY', 'set:LISTS', 'set:SYSTEM', 'set:EDIT', 'bt:TRADES']);
  let FOLDS = {}; try { FOLDS = JSON.parse(localStorage.getItem('aq5_folds') || '{}') || {}; } catch { FOLDS = {}; }
  const foldKey = title => (S.page || 'x') + ':' + String(title).replace(/<[\s\S]*$/, '').trim().split(/\s+/)[0];
  const isFold = k => (k in FOLDS ? FOLDS[k] : FOLD_DEFAULT.has(k));
  const panel = (title, body, opts = {}) => { const k = opts.nofold ? '' : foldKey(title);
    return `<div class="panel ${opts.cls || ''}${k && isFold(k) ? ' fold' : ''}" ${opts.id ? `id="${opts.id}"` : ''}${k ? ` data-fk="${esc(k)}"` : ''}>
    <div class="ph"><h3${k ? ' class="fold-h" title="点击折叠 / 展开"' : ''}>${title}</h3><div class="r">${opts.right || ''}</div></div><div class="pb ${opts.np ? 'np' : ''}">${body}</div></div>`; };
  document.addEventListener('click', e => {
    const h = e.target.closest && e.target.closest('.ph h3.fold-h'); if (!h || h.closest('.modal')) return;
    const p = h.closest('.panel'), k = p && p.dataset.fk; if (!k) return;
    const f = !p.classList.contains('fold'); p.classList.toggle('fold', f); FOLDS[k] = f;
    try { localStorage.setItem('aq5_folds', JSON.stringify(FOLDS)); } catch { }
  });

  // ---- 外观：皮肤 / 界面风格 / 密度 / 涨跌色（每台设备单独保存）
  const THEMES = [
    ['terminal', '琥珀终端', '黑底琥珀，默认', ['#050608', '#ffb000', '#2fd3e6']],
    ['ocean', '深海蓝', '彭博风深蓝', ['#030a14', '#4da3ff', '#7fe7ff']],
    ['neon', '赛博霓虹', '紫黑发光', ['#07030f', '#ff3cd8', '#00f0ff']],
    ['ths', '同花顺经典', '纯黑红格黄字', ['#000000', '#ffd800', '#ff3333']],
    ['matrix', '矩阵绿', '磷光屏', ['#010501', '#3dff6e', '#c6ff3d']],
    ['graphite', '石墨灰', '低对比护眼', ['#15171b', '#8ab4f8', '#81c995']],
    ['sakura', '樱绯', '暗梅樱花粉', ['#120a10', '#ff8fbf', '#b9a6ff']],
    ['light', '晨光白', '浅色，白天用', ['#eef1f5', '#d9730d', '#0b84c6']]];
  const UIS = [['term', '直角终端'], ['card', '圆角卡片'], ['glass', '玻璃拟态'], ['flat', '极简扁平']];
  const DENS = [['compact', '紧凑'], ['normal', '标准'], ['cozy', '宽松']];
  const UPDN = [['rg', '红涨绿跌'], ['gu', '绿涨红跌']];
  const LOOK = (() => { try { return JSON.parse(localStorage.getItem('aq5_look') || '{}') || {}; } catch { return {}; } })();
  // 外观各端同步：引擎设置里存一份（带修改时间），本机/局域网/固定地址/GitHub 网页版谁改得晚以谁为准
  const canWrite = () => !STATIC || !!S.remote;
  function saveLook() { if (canWrite()) api('look', LOOK).then(syncLook).catch(() => { }); }
  function syncLook(srv) {
    if (!srv || typeof srv !== 'object') return;
    const st = +srv.t || 0, lt = +LOOK.t || 0;
    if (st > lt) { Object.keys(LOOK).forEach(k => delete LOOK[k]); Object.assign(LOOK, srv); applyLook(); if (S.page === 'set') renderSet(); }
    else if (lt > st && canWrite()) saveLook();
    else if (!st && !lt && canWrite() && Object.keys(LOOK).length) { LOOK.t = 1; saveLook(); }  // 引擎里还没有：先用这台设备的
  }
  function applyLook() {
    const d = document.documentElement;
    [['theme', 'terminal'], ['ui', 'term'], ['density', 'normal'], ['updown', 'rg']].forEach(([k, def]) => {
      if (LOOK[k] && LOOK[k] !== def) d.dataset[k] = LOOK[k]; else delete d.dataset[k]; });
    try { localStorage.setItem('aq5_look', JSON.stringify(LOOK)); } catch { }
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = getComputedStyle(d).getPropertyValue('--bg').trim() || '#050608';
    if (window.Charts && Charts.retheme) Charts.retheme();
  }
  function lookPanel() {
    const cur = LOOK.theme || 'terminal', seg = (id, arr, v) => `<div class="seg" id="${id}">${arr.map(([k, t]) => `<button data-v="${k}" class="${k === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    return panel(`LOOK <small>外观 · 皮肤和界面风格 · ${canWrite() ? '电脑、手机、网页版自动同步' : '网页版只读：在这里改只对这台设备生效，连上电脑或在电脑上改会同步到所有设备'}</small>`, `<div class="skins" id="lkTheme">${THEMES.map(([k, n, d, c]) => `<button class="skin ${k === cur ? 'on' : ''}" data-v="${k}">
        <div class="sw" style="background:${c[0]}"><i style="background:${c[1]}"></i><i style="background:${c[2]}"></i><i style="background:${c[1]};opacity:.4"></i></div><b>${n}</b><small>${d}</small></button>`).join('')}</div>
      <div class="optrow"><span>界面风格</span>${seg('lkUi', UIS, LOOK.ui || 'term')}</div>
      <div class="optrow"><span>信息密度</span>${seg('lkDen', DENS, LOOK.density || 'normal')}</div>
      <div class="optrow"><span>涨跌颜色</span>${seg('lkUd', UPDN, LOOK.updown || 'rg')}<span class="sp"></span><button class="btn sm" id="lkUnfold">展开所有折叠的面板</button><button class="btn sm" id="lkReset">恢复默认外观</button></div>
      <p class="hint">点任意面板的标题可以折叠 / 展开，选股历史、迭代记录这类次要内容默认是折叠的。</p>`, { cls: 'c12', nofold: true });
  }
  function bindLook() {
    const pick = (id, key) => $$('#' + id + ' [data-v]').forEach(b => b.onclick = () => { LOOK[key] = b.dataset.v; LOOK.t = Date.now(); applyLook(); saveLook(); renderSet(); });
    pick('lkTheme', 'theme'); pick('lkUi', 'ui'); pick('lkDen', 'density'); pick('lkUd', 'updown');
    $('#lkUnfold').onclick = () => { Object.keys(FOLDS).forEach(k => delete FOLDS[k]); FOLD_DEFAULT.forEach(k => FOLDS[k] = false);
      try { localStorage.setItem('aq5_folds', JSON.stringify(FOLDS)); } catch { } toast('已全部展开'); renderSet(); };
    $('#lkReset').onclick = () => { Object.keys(LOOK).forEach(k => delete LOOK[k]); LOOK.t = Date.now(); applyLook(); saveLook(); renderSet(); };
  }
  applyLook();
  // ---- 长说明默认收成一行：点一下展开 / 收起
  const clipHints = () => document.querySelectorAll('.hint:not([data-nc])').forEach(h => {
    h.dataset.nc = '1';
    if (h.tagName === 'SMALL' || h.classList.contains('mono') || h.closest('.modal, details.note, #aiDrawer, label')) return;
    if (h.querySelector('button, input, select, textarea, a, .chip, .tier, b, .up, .down')) return;
    if ((h.textContent || '').trim().length < 40) return;
    h.classList.add('clip'); h.title = '点击展开 / 收起说明';
  });
  new MutationObserver(() => { clearTimeout(clipHints.t); clipHints.t = setTimeout(clipHints, 30); }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('click', e => { const h = e.target.closest && e.target.closest('.hint.clip'); if (h) h.classList.toggle('open'); });
  (() => { const c = $('#cmd'); const f = () => { if (c) c.placeholder = innerWidth <= 600 ? '代码 / 名称 / 拼音' : '输入代码或名称，回车分析 · F1-F8 切换页面'; }; f(); addEventListener('resize', f); })();
  function md(t) {
    const lines = esc(t || '').split(/\n/); let html = '', inList = false;
    const inline = s => s.replace(/\*\*(.+?)\*\*/g, '<b class="amber">$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
    for (const l of lines) {
      const m = /^\s*[-*]\s+(.*)/.exec(l), h = /^(#{1,4})\s+(.*)/.exec(l);
      if (m) { if (!inList) { html += '<ul class="why">'; inList = true; } html += '<li>' + inline(m[1]) + '</li>'; continue; }
      if (inList) { html += '</ul>'; inList = false; }
      if (h) html += `<div class="mdh">${inline(h[2])}</div>`; else if (l.trim()) html += `<p class="mdp">${inline(l)}</p>`;
    }
    return html + (inList ? '</ul>' : '');
  }
  const nameCell = (name, code) => `<span class="nm">${esc(name || '')}</span><span class="cd">${short(code)}</span>`;

  // ------------------------------------------------------------------ 路由与快捷键
  const PAGES = ['mon', 'pick', 'anly', 'sim', 'learn', 'bt', 'log', 'set', 'forecast'];
  function go(p, arg) {
    if (!PAGES.includes(p)) p = 'mon';
    if (location.hash.slice(1).split('/')[0] !== p || arg) location.hash = p + (arg ? '/' + arg : '');
    else show(p);
  }
  function show(p, arg) {
    stopResearchProgress(); S.researchPreviewRequest = null;
    const fullReport = p === 'anly' && !!arg;
    if (fullReport) p = 'forecast';
    clearStockReport();
    if (p !== 'forecast') { S.forecastRequest = null; S.forecastSelection = null; }
    else if (arg) {
      const selected = normCode(arg);
      if (S.forecastSelection && S.forecastSelection !== selected) S.forecastRequest = null;
      S.forecastSelection = selected;
    }
    S.page = p;
    $$('#nav a').forEach(a => {
      const on = a.dataset.p === p;
      a.classList.toggle('on', on);
      a.ariaCurrent = on ? 'page' : null;
    });
    $$('.page').forEach(s => s.classList.toggle('on', s.id === 'p-' + p));
    $('#main').scrollTop = 0;
    ({ mon: renderMon, pick: renderPick, anly: renderWatch, sim: renderSim, learn: renderLearn, bt: renderBt, log: renderLog, set: renderSet,
      forecast: () => {
        const code = arg ? normCode(arg) : null;
        window.ForecastUI.render({api,code,staticMode:STATIC,unlock:showUnlock,
          isVisible:() => S.page === 'forecast',
          getReport:selected => S.anly?.code === selected ? S.anly : null,
          selectCode:(selected, quick) => {
            if (S.anlyCode && S.anlyCode !== selected) clearStockReport();
            if (S.forecastSelection !== selected) S.forecastRequest = null;
            S.forecastSelection = selected;
            history.replaceState(null, '', '#' + (quick ? 'forecast/' : 'anly/') + selected);
          },
          requestAnalysis:renderAnly,requestForecast:STATIC ? requestForecast : null});
        if (fullReport) renderAnly(code);
      } })[p]();
  }
  window.addEventListener('hashchange', () => { const [p, a] = location.hash.slice(1).split('/'); show(PAGES.includes(p) ? p : 'mon', a); });
  document.addEventListener('keydown', e => {
    const m = /^F([1-8])$/.exec(e.key);
    if (m) { e.preventDefault(); go(PAGES[+m[1] - 1]); }
    else if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); $('#cmd').focus(); }
    else if (e.key === 'Escape') { $('.modal')?.remove(); $('#suggest').style.display = 'none'; }
  });

  // ------------------------------------------------------------------ 命令栏
  let sugIdx = 0, sugList = [], sugTimer;
  $('#cmd').addEventListener('input', e => {
    clearTimeout(sugTimer);
    const v = e.target.value.trim();
    const request = S.cmdSearch = {};
    sugList = []; sugIdx = 0; drawSug();
    if (!v) return;
    sugTimer = setTimeout(async () => {
      const rows = await api('search?q=' + encodeURIComponent(v)).catch(() => []);
      if (S.cmdSearch !== request || $('#cmd').value.trim() !== v || document.activeElement !== $('#cmd')) return;
      sugList = rows; sugIdx = 0; drawSug();
    }, 150);
  });
  function drawSug() {
    const el = $('#suggest');
    if (!sugList.length) { el.style.display = 'none'; return; }
    el.innerHTML = sugList.map((s, i) => `<div class="${i === sugIdx ? 'on' : ''}" data-c="${s.code}"><span>${esc(s.name)}</span><span>${short(s.code)}</span></div>`).join('');
    el.style.display = 'block';
  }
  $('#suggest').addEventListener('mousedown', e => { const d = e.target.closest('[data-c]'); if (d) pickCode(d.dataset.c); });
  $('#cmd').addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') { sugIdx = Math.min(sugList.length - 1, sugIdx + 1); drawSug(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sugIdx = Math.max(0, sugIdx - 1); drawSug(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      const v = e.target.value.trim().toUpperCase();
      const m = /^F([1-8])$/.exec(v);
      if (m) { go(PAGES[+m[1] - 1]); e.target.value = ''; return; }
      if (/^(SH|SZ)?\d{6}$/.test(v)) pickCode(v.toLowerCase());
      else if (sugList[sugIdx]) pickCode(sugList[sugIdx].code);
      else if (v) {
        clearTimeout(sugTimer);
        const request = S.cmdSearch = {};
        api('search?q=' + encodeURIComponent(v)).then(rows => {
          if (request !== S.cmdSearch || $('#cmd').value.trim().toUpperCase() !== v || document.activeElement !== $('#cmd')) return;
          if (rows.length === 1) pickCode(rows[0].code);
          else if (rows.length) { sugList = rows; sugIdx = 0; drawSug(); }
          else toast('未匹配到股票，请输入六位代码', 1);
        }).catch(() => { if (request === S.cmdSearch) toast('搜索暂不可用，可直接输入六位代码', 1); });
      }
    }
  });
  $('#cmd').addEventListener('blur', () => {
    S.cmdSearch = null; clearTimeout(sugTimer);
    setTimeout(() => { if (document.activeElement !== $('#cmd')) $('#suggest').style.display = 'none'; }, 150);
  });
  function pickCode(c) { $('#cmd').value = ''; $('#suggest').style.display = 'none'; $('#cmd').blur(); go('anly', normCode(c)); }

  // ------------------------------------------------------------------ 顶栏、跑马灯
  const domesticTapeIndex = code => /^(sh000|sz399)\d{3}$/.test(code || '');
  const overseasTapeIndex = code => /^(hkHSI|hkHSCEI|hkHSTECH|usIXIC|usDJI|usINX)$/i.test(code || '');
  setInterval(() => {
    $('#clock').textContent = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 19);
    if (document.hidden || !S.ov) return;
    if (STATIC && S.overlayShown && !activePublic()) paintLive();
    else paintFeed(displayOverview(S.ov));
  }, 1000);
  $('#clock').title = '北京时间';
  // A cached pre-upgrade document can still load the new script during rollout.
  if ($('#feedPanel')) {
    const toggleFeed = open => {
      $('#feedPanel').hidden = !open;
      $('#phase').setAttribute('aria-expanded', String(open));
      if (open) paintFeed(displayOverview(S.ov || {}));
    };
    $('#phase').onclick = () => toggleFeed($('#feedPanel').hidden);
    $('#feedClose').onclick = () => { toggleFeed(false); $('#phase').focus(); };
    document.addEventListener('click', e => {
      if (!$('#feedPanel').hidden && !e.target.closest('#feedPanel,#phase')) toggleFeed(false);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') toggleFeed(false); });
    $('#feedRefresh').onclick = async e => {
      const button = e.currentTarget;
      button.disabled = true; button.textContent = '读取中…';
      try { await poll(); await pollLive(); }
      finally { button.disabled = false; button.textContent = '重新读取'; paintFeed(displayOverview(S.ov || {})); }
    };
  }
  function header(ov) {
    S.overlayShown = STATIC && !!ov.live_quote_time;
    paintFeed(ov);
    const items = [...(ov.indices || []).filter(q => domesticTapeIndex(q.code)),
                   ...(ov.overseas || []).filter(q => overseasTapeIndex(q.code))];
    const html = items.map(q => `<span class="it" data-c="${q.code}"><b>${esc(q.name)}</b><span class="${cls(q.pct)}">${num(q.price)} ${pct(q.pct)}</span></span>`).join('');
    const inner = $('#tapeInner'); if (inner.dataset.h !== html) { inner.innerHTML = html + html; inner.dataset.h = html; }
    const lr = checkedSelection(ov.last_run);
    const badge = $('#pickBadge');
    if (lr && lr.date === ov.time.slice(0, 10) && lr.picks > 0) { badge.hidden = false; badge.textContent = lr.picks; } else badge.hidden = true;
    // 新事件提醒
    const fresh = S.seen.size > 0;
    (ov.events || []).slice().reverse().forEach(ev => {
      if (S.seen.has(ev.id)) return;
      S.seen.add(ev.id);
      if (fresh && (ev.kind === 'pick' || ev.kind === 'trade' || ev.kind === 'alert' || ev.kind === 'market' || ev.kind === 'announce')) toast(ev.title, ev.level === 'error');
    });
    updateBell(ov.events || []);
  }
  $('#tape').addEventListener('click', e => { const it = e.target.closest('[data-c]');
    if (it && domesticTapeIndex(it.dataset.c)) openIndex(it.dataset.c, it.querySelector('b').textContent);
  });

  // ---- 小喇叭：大盘异动 / 提醒 / 选股 / 成交，红点 = 未读条数（已读位置记在本机浏览器）
  const BELL_KINDS = ['market', 'announce', 'alert', 'pick', 'trade'];
  const bellList = evs => evs.filter(e => BELL_KINDS.includes(e.kind));
  const bellSeen = () => +(lsGet('aq5_bell_seen') || 0);
  function updateBell(evs) {
    const d = $('#bellDot'); if (!d) return;
    const n = bellList(evs).filter(e => e.id > bellSeen()).length;
    d.hidden = !n; d.textContent = n > 9 ? '9+' : n;
  }
  $('#bell').onclick = () => {
    const evs = bellList((S.ov && S.ov.events) || []), seen = bellSeen();
    const m = document.createElement('div'); m.className = 'modal'; m.onclick = e => { if (e.target === m) m.remove(); };
    m.innerHTML = `<div class="box" style="max-width:480px">${panel('ALERT <small>大盘异动 · 提醒 · 选股 · 成交</small>', evs.length
      ? evs.map(e => `<div style="${e.id > seen ? 'border-left:3px solid #e53935;padding-left:6px' : ''}">${evHtml(e)}</div>`).join('') : '<div class="empty">暂无消息</div>',
      { right: '<button class="btn sm" data-x>×</button>', np: true })}</div>`;
    document.body.appendChild(m); $('[data-x]', m).onclick = () => m.remove();
    if (evs.length) { try { localStorage.setItem('aq5_bell_seen', String(Math.max(...evs.map(e => e.id)))); } catch { } }
    updateBell(S.ov ? S.ov.events || [] : []);
  };

  // ---- 指数详情：分时（不带分时量）+ 日/周/月/分钟 K
  async function openIndex(code, name) {
    const m = document.createElement('div'); m.className = 'modal'; let timer = null;
    const close = () => { clearInterval(timer); m.remove(); };
    m.onclick = e => { if (e.target === m) close(); };
    const per = [['i', '分时'], ['day', '日K'], ['week', '周K'], ['month', '月K'], ['m60', '60分'], ['m30', '30分'], ['m15', '15分'], ['m5', '5分']];
    m.innerHTML = `<div class="box" style="max-width:920px;width:96vw">${panel(`INDEX <small>${esc(name || code)} · ${short(code)}</small>`,
      `<div class="chartbar"><div class="seg" id="ixPer">${per.map(([k, t]) => `<button data-p="${k}" class="${k === 'i' ? 'on' : ''}">${t}</button>`).join('')}</div></div>
       <div class="legend" id="ixLg" style="padding:4px 10px;min-height:22px"></div><div class="chartbox" id="ixBox" style="height:380px"><canvas id="ixCv"></canvas></div>
       <div class="hint mono" id="ixSrc" style="padding:3px 10px 6px"></div>`, { right: '<button class="btn sm" data-x>×</button>', np: true })}</div>`;
    document.body.appendChild(m); $('[data-x]', m).onclick = close;
    let cur = 'i', ich = null;
    const load = async () => {
      const box = $('#ixBox', m); box.innerHTML = '<canvas id="ixCv"></canvas>'; ich = null;
      try {
        if (cur === 'i') { ich = new Charts.Intraday($('#ixCv', m), $('#ixLg', m)); ich.noVol = true; const d = await api('intraday?code=' + code); ich.setData(d); $('#ixSrc', m).textContent = d.source ? '数据源：' + d.source : ''; return; }
        const kc = new Charts.KChart($('#ixCv', m), $('#ixLg', m)); kc.maN = [5, 10, 20, 60]; kc.main = 'ma'; kc.sub = 'macd';
        const k = cur === 'day' ? await api(`kline?code=${code}&n=400`) : await api(`kline?code=${code}&n=${cur === 'month' ? 200 : 320}&period=${cur}`);
        kc.setData(k.rows); $('#ixSrc', m).textContent = '数据源：' + (k.source || '腾讯/同花顺/新浪 自动切换');
      } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    };
    $$('#ixPer button', m).forEach(b => b.onclick = () => { cur = b.dataset.p; $$('#ixPer button', m).forEach(x => x.classList.toggle('on', x === b)); load(); });
    timer = setInterval(async () => { if (cur === 'i' && ich && S.ov && S.ov.phase === 'trading') { try { ich.setData(await api('intraday?code=' + code)); } catch { } } }, 5000);
    await load();
  }

  async function poll() {
    if (S.polling) return;
    S.polling = true;
    const wasStatic = STATIC, remote = S.remote;
    try {
      const ov = await api('overview');
      if (wasStatic !== STATIC || remote !== S.remote) return;
      const old = S.ov;
      S.ov = ov; S.overviewError = false;
      const shown = displayOverview(ov); header(shown);
      if (S.page === 'mon') { updateMon(shown); drawLive(); }
      if (STATIC && !S.priv && !S.unlocking) autoUnlock(ov);
      if (STATIC && S.page === 'sim' && S.acct === 'ai' && old?.time !== ov.time) {
        await renderSim({ refresh: true });
      }
      if (STATIC && S.page === 'sim' && S.acct === 'plan' && S.priv &&
          (old?.private_time !== ov.private_time || old?.private_refresh_failed !== ov.private_refresh_failed ||
            old?.private_pack_sha256 !== ov.private_pack_sha256)) {
        await renderSim();
      }
    } catch (e) {
      if (wasStatic === STATIC && remote === S.remote) {
        S.overviewError = true;
        paintFeed(displayOverview(S.ov || {}));
      }
    } finally { S.polling = false; }
  }
  function restartPoll() { clearInterval(S.timers.poll); const sec = STATIC ? +(lsGet('aq5_refresh') || 60) : 5; S.timers.poll = setInterval(() => { if (!document.hidden) poll(); }, sec * 1000); }
  restartPoll();

  const LIVE_AGE = 45000;
  function sourceStamp(value) {
    if (typeof value !== 'string') return NaN;
    if (/^\d{14}$/.test(value)) value = value.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6+08:00');
    if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(value)) value = value.replace(' ', 'T') + '+08:00';
    return Date.parse(value);
  }
  function sourceTime(value) {
    const ms = sourceStamp(value);
    return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(5, 19).replace('T', ' ') : '--';
  }
  function relayBase() {
    try {
      const url = new URL(S.ov?.live_relay);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url.href.replace(/\/+$/, '');
    } catch { }
    return null;
  }
  function activeRelay() {
    const p = S.relayPacket;
    return p && p.relay === relayBase() && p.age_ms + Date.now() - p.loadedAt <= LIVE_AGE ? p : null;
  }
  // Heartbeat age measures the transport only. Never substitute it for a provider timestamp.
  function relayQuality() {
    const p = activeRelay(), f = p?.freshness;
    if (!p) return {status: S.relayPacket ? 'stale' : 'offline'};
    const source = p.public?.quote_time;
    const stamp = sourceStamp(source), oldest = f ? sourceStamp(f.quote_time) : stamp;
    const clock = Date.now();
    if (f && !['fresh','delayed','partial'].includes(f.status))
      return {status: ['clock_skew','stale'].includes(f.status) ? f.status : 'unknown'};
    if (!Number.isFinite(stamp) || !Number.isFinite(oldest) ||
        (f && (!Number.isFinite(f.quote_age_ms) || f.quote_age_ms < 0))) return {status:'unknown'};
    if (stamp > clock + 5000 || oldest > clock + 5000 || clock < p.loadedAt) return {status:'clock_skew'};
    const age = Math.max(0, clock - Math.min(stamp, oldest), f ? f.quote_age_ms + clock - p.loadedAt : 0);
    const status = age > LIVE_AGE ? 'stale' : f?.status === 'partial' ? 'partial'
      : age > 3000 || f?.status === 'delayed' ? 'delayed' : 'fresh';
    return {status, age, source: oldest < stamp ? f.quote_time : source, data: age <= LIVE_AGE ? p.public : null};
  }
  function activePublic() { return relayQuality().data || null; }
  function paintFeed(ov) {
    const q = STATIC ? relayQuality() : {}, phase = PHASE[ov.phase] || ['时段未知','muted'];
    const overlay = STATIC && !!q.data && !!ov.live_quote_time;
    const gap = q.status === 'delayed' || q.status === 'partial';
    const snapshot = STATIC && !overlay, mock = !!ov.mock || !!q.data?.mock;
    const state = !ov.time ? (S.overviewError ? '读取失败' : '待同步') : mock ? '模拟行情' : snapshot ? '行情快照'
      : q.status === 'partial' ? '部分报价' : q.status === 'delayed' ? '延迟报价' : phase[0];
    const active = !mock && !gap && !snapshot && !!ov.time && ['trading','auction','close_auction'].includes(ov.phase);
    const ph = $('#phase');
    ph.className = 'phase ' + (mock || gap ? 'amber' : snapshot ? 'muted' : phase[1]) + (active ? ' live' : '');
    const mark = '<i></i>' + state;
    if (ph.innerHTML !== mark) ph.innerHTML = mark;
    $('#mockTag').hidden = !mock && !STATIC;
    $('#mockTag').textContent = mock ? '模拟行情' : '云端版';
    const seconds = ms => Number.isFinite(ms) ? (ms / 1000).toFixed(1) + ' 秒' : '未知';
    const label = {fresh:'报价在 3 秒内', delayed:'报价超过 3 秒', partial:'部分时点未核实', stale:'已过期',
      unknown:'时点未核实', clock_skew:'时间异常', offline:STATIC && relayBase() ? '暂无有效中转' : '未连接中转'}[q.status];
    const detail = overlay ? '中转报价 ' + sourceTime(q.source) + ' · ' + seconds(q.age)
      : STATIC ? '快照 ' + sourceTime(ov.time) : '更新 ' + sourceTime(ov.time);
    $('#lastUpd').textContent = S.overviewError && !overlay ? (STATIC ? '云端数据暂未更新' : '服务暂未更新') : detail;
    const panel = $('#feedPanel');
    if (!panel || panel.hidden) return;
    const packet = STATIC && activeRelay();
    const rows = [['当前显示', state + (overlay ? ' · ' + phase[0] : '')],
      [STATIC ? '公开快照生成' : '引擎更新时间', sourceTime(S.ov?.time || ov.time)]];
    if (STATIC) {
      rows.push(['中转状态',label],['最早可核报价',sourceTime(q.source || packet?.freshness?.quote_time || packet?.public?.quote_time)],
        ['距源报价', seconds(q.age)],['距中转心跳',packet ? seconds(packet.age_ms + Date.now() - packet.loadedAt) : '未知']);
    }
    const note = S.overviewError ? '最近读取失败，未取得新快照。' : '';
    const tip = !ov.time ? '暂无完整数据。' : mock ? '模拟数据，不是真实行情。' : snapshot ? '快照不是实时行情。' : overlay
      ? '中转仅覆盖部分指数和选股报价，其他数据仍按各自时点显示。' : '交易时段不代表行情实时。';
    $('#feedInfo').innerHTML = rows.map(([k,v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') +
      `<p>${esc(note + tip)}</p>`;
  }
  function livePrivate() {
    const p = activeRelay(), mini = S.livePrivate;
    return S.priv && mini?.session === S.privateSession && mini.stream === p?.stream_id &&
      mini.data.time >= S.priv.time ? mini : null;
  }
  function privateForDisplay() {
    const mini = livePrivate();
    return mini ? { ...S.priv, ...mini.data } : S.priv;
  }
  function displayOverview(base) {
    if (!STATIC) return base;
    const data = activePublic(), mini = livePrivate();
    if (!data && !mini) return base;
    const ov = { ...base };
    if (data) {
      for (const k of ['time', 'phase', 'version', 'pick_quotes', 'indices', 'quote_time']) {
        if (data[k] != null) ov[k] = data[k];
      }
      ov.live_quote_time = data.quote_time;
    }
    if (mini) {
      const { me, plan, time } = mini.data;
      ov.accounts = { ...base.accounts };
      if (me) ov.accounts.me = { ...me, positions: me.positions || [] };
      if (plan?.account) ov.accounts.plan = { ...plan.account, positions: plan.account.positions || [] };
      else if (plan && !plan.exists) delete ov.accounts.plan;
      ov.private_time = time;
      ov.private_refresh_failed = mini.hash !== activeRelay()?.private_pack_sha256;
    }
    return ov;
  }
  function paintLive() {
    if (S.ov && STATIC) {
      const ov = displayOverview(S.ov);
      header(ov);
      if (S.page === 'mon') updateMon(ov);
      const marker = livePrivate()?.hash || S.ov.private_pack_sha256 || S.priv?.time;
      if (S.page === 'sim' && S.priv && S.acct !== 'ai' && marker && marker !== S.simLiveMarker) {
        S.simLiveMarker = marker;
        renderSim().catch(() => {});
      }
    }
    drawLive();
  }
  async function pollLive() {
    if (document.hidden || S.livePolling) return;
    const wasStatic = STATIC, remote = S.remote, relay = STATIC ? relayBase() : null;
    const sameRoute = () => wasStatic === STATIC && remote === S.remote && (!STATIC || relay === relayBase());
    S.livePolling = true;
    try {
      if (!wasStatic) {
        const data = await api('t/live');
        if (sameRoute()) S.engineLive = { ...data, loadedAt: Date.now() };
        return;
      }
      if (!relay) { S.relayPacket = null; return; }
      const r = await fetch(relay + '/__aq5/live', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error('中转暂不可用');
      const p = await r.json();
      if (!sameRoute()) return;
      if (!p.available || p.schema !== 1 || !['pc', 'cloud'].includes(p.role) || !p.stream_id ||
          !Number.isSafeInteger(p.sequence) || !Number.isFinite(p.age_ms) || p.age_ms < 0 || p.age_ms > LIVE_AGE) {
        S.relayPacket = null;
        return;
      }
      const prior = S.liveSeen;
      if (prior?.relay === relay && prior.stream === p.stream_id && p.sequence < prior.sequence) return;
      S.liveSeen = { relay, stream: p.stream_id, sequence: p.sequence };
      S.relayPacket = { ...p, relay, loadedAt: Date.now() };
      paintLive();
      const session = S.privateSession, hash = p.private_pack_sha256;
      if (!S.priv || !session || !/^[a-f0-9]{64}$/.test(hash || '') ||
          (S.livePrivate?.session === session && S.livePrivate.stream === p.stream_id && S.livePrivate.hash === hash)) return;
      try {
        const data = await unlockPrivate(session.key, hash, relay + '/__aq5/live/private.enc?v=' + hash, 5000);
        if (sameRoute() && S.privateSession === session && activeRelay()?.private_pack_sha256 === hash &&
            data.time && data.time >= (S.priv?.time || '') &&
            (S.livePrivate?.stream !== p.stream_id || data.time >= S.livePrivate.data.time)) {
          const fields = ['time', 'me', 'plan', 'intraday', 'intraday_status', 'training', 'forecast', 'look'];
          const mini = Object.fromEntries(fields.filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]]));
          S.livePrivate = { session, stream: p.stream_id, hash, data: mini };
        }
      } catch { /* A newer relay publish can replace this digest before download. */ }
    } catch {
      if (sameRoute()) {
        if (wasStatic) S.relayPacket = null;
        else S.engineLive = null;
      }
    } finally {
      S.livePolling = false;
      paintLive();
    }
  }

  const T_PHASE = { candidate: '候选', watch: '观察', confirmed: '已确认', invalid: '失效', unknown: '未知' };
  const T_SETUP = { trend_pullback: '趋势回踩', breakout_retest: '突破回踩', range_edge: '区间边沿', risk_exit: '风险退出' };
  const T_REASON = { market_risk_off: '大盘急跌或防守', market_context_unavailable: '大盘数据缺失或陈旧',
    quote_missing_or_stale: '个股报价缺失或陈旧', macd_warming_up: '等待连续完成的 1 分钟样本，早盘最早约 10:30',
    quote_window_incomplete: '连续报价窗口不足', out_of_continuous_session: '非连续竞价时段',
    no_structural_entry: '暂无可用价格结构', net_space_too_small: '目标空间不足以覆盖研究费用',
    target_outside_research_reach: '目标超出当前时段波动估计', market_conflict: '大盘或相对强弱冲突',
    vwap_conflict: '量价均线方向冲突', waiting_for_direction_volume_and_macd: '等待方向、量能与 MACD 确认',
    structure_and_turn_confirmed: '结构与量价转折确认', opportunity_expired: '机会已过期',
    structure_crossed: '已触及目标或失效价', structure_replaced: '价格结构已变更' };
  const tReason = s => T_REASON[s] || s || '暂无';
  const probability = v => v == null ? '--' : num(v * 100, 0) + '%';
  const tSide = s => s === 'buy' ? '低吸' : s === 'sell' ? '高抛' : '—';
  function tPhase(s) {
    const expires = sourceStamp(s?.expires_at);
    return Number.isFinite(expires) && Date.now() >= expires && ['candidate', 'watch', 'confirmed'].includes(s.phase)
      ? '已过期' : T_PHASE[s?.phase] || '未知';
  }
  function trainingView(t) {
    if (!t || t.status === 'unconfigured') return '<div class="empty">尚无独立做 T 训练记录</div>';
    if (t.status === 'awaiting_session') return '<div class="empty">等待有效交易时段和报价，冻结训练起点</div>';
    const cards = Object.entries(t.experiments || {}).map(([name, x]) => {
      const v = x.valuation || {}, observed = x.opportunities || {}, closed = x.closed_cycles || {}, open = x.open_risk || {};
      const valid = v.status === 'recorded' && v.matches_last_tick;
      const blocks = Object.entries(observed.blocked_reasons || {}).map(([reason, n]) => `${esc(tReason(reason))} ${esc(n)}`).join(' · ');
      return `<div class="c4"><div class="pb"><b>${esc(({ fast: '快', balanced: '均衡', slow: '慢' })[name] || name)}</b> <span class="chip">${x.mode === 'paper' ? '主版本 · 模拟成交' : '影子对照'}</span>
        <div data-nc class="hint">机会 ${num(observed.seen, 0)} · 确认 ${num(observed.confirmed, 0)} · 待成交 ${num(x.orders?.pending ?? 0, 0)} · 未成交 ${num(x.orders?.unfilled ?? 0, 0)}</div>
        <div data-nc class="hint">闭环 ${num(closed.count, 0)} · 费用后 ${sgn(closed.net_after_fees)} · 未闭环 ${num(open.cycles, 0)}</div>
        <div data-nc class="hint">${valid ? `净值 ${yuan(v.equity)} · 对照 ${yuan(v.hold_equity)} · 相对持有 ${pct(v.excess)}<br>估值 ${esc(sourceTime(v.asof))}` : '本轮估值证据不足'}</div>
        ${blocks ? `<div data-nc class="hint">阻断 ${blocks}</div>` : ''}</div></div>`;
    }).join('');
    return `<div data-nc class="hint">独立模拟训练 · 冻结持有对照 · 起点 ${esc(sourceTime(t.opened_at))} · 最近评估 ${esc(sourceTime(t.last_tick))}</div><div class="grid">${cards}</div>`;
  }
  function drawLive() {
    const el = $('#tLive'), train = $('#tTraining');
    if (!el) return;
    if (STATIC && !S.priv) { el.innerHTML = '<div class="empty">解锁个人数据后可查看日内影子信号</div>'; if (train) train.innerHTML = ''; return; }
    const priv = STATIC ? privateForDisplay() : null;
    const local = S.engineLive && Date.now() - S.engineLive.loadedAt <= LIVE_AGE ? S.engineLive : null;
    const data = STATIC ? { signals: priv?.intraday, status: priv?.intraday_status, training: priv?.training } : local;
    const relay = STATIC && activeRelay(), mini = STATIC && livePrivate();
    const channel = STATIC ? (relay ? (mini && mini.hash === relay.private_pack_sha256 ? '加密中转' : '个人快照 · 中转更新中')
                                    : '个人快照 · 中转不可用或过期') : (local ? '引擎读数' : '引擎读数暂不可用');
    const status = data?.status || {};
    const rows = Object.entries(data?.signals || {}).map(([code, versions]) => {
      const s = versions.balanced || {}, side = tSide(s.side);
      const variants = [['fast','快'], ['balanced','均衡'], ['slow','慢']].map(([key, label]) =>
        `<span class="chip">${label} ${esc(tPhase(versions[key]))} · ${tSide(versions[key]?.side)}</span>`).join('');
      const z = Array.isArray(s.entry_zone) ? s.entry_zone.map(x => num(x)).join('～') : '--';
      return `<div class="c4"><div class="pb"><div class="row"><button class="btn sm" data-intra-code="${esc(code)}">${esc(code)}</button><b>${esc(tPhase(s))} · ${side}</b><span>${esc(T_SETUP[s.setup] || '—')}</span></div>
        <div data-nc class="hint mono">报价 ${esc(sourceTime(s.quote_time))} · 评估 ${esc(sourceTime(s.evaluated_at))} · 有效至 ${esc(sourceTime(s.expires_at))}</div>
        <div data-nc class="hint mono">入区 ${z} · 目标 ${num(s.target)} · 失效 ${num(s.invalidation)}</div>
        <div data-nc class="hint">${esc(tReason(s.reason))}${s.missing?.length ? ' · 缺 ' + esc(s.missing.join('、')) : ''}</div>
        <div class="modechips">${variants}</div></div></div>`;
    }).join('');
    el.innerHTML = `<div data-nc class="hint">${esc(channel)} · 影子信号 · 最近源报价 ${esc(sourceTime(status.last_quote))} · 已接收 ${num(status.accepted, 0)} 次</div>` +
      (rows ? `<div class="grid">${rows}</div>` : '<div class="empty">暂无可显示的日内信号</div>');
    el.querySelectorAll('[data-intra-code]').forEach(b => b.onclick = () => go('anly', b.dataset.intraCode));
    if (train) train.innerHTML = trainingView(data?.training);
  }
  function shownEquity(a) { return a.performance ? a.performance.verified_equity : a.equity; }
  function dayPnl(a) {
    if (a.today_pnl == null) return `<span class="muted" title="${esc(a.daily_pnl_status?.reason || '')}">未知</span>`;
    return `<b class="${cls(a.today_pnl)}">${sgn(a.today_pnl)}</b>${a.daily_pnl_status ? '' : ' <small>旧口径</small>'}`;
  }
  function accountingNote(a) {
    if (!a.performance) return '<div data-nc class="hint">旧快照，估值与日盈亏口径未标注</div>';
    const reason = a.today_pnl == null ? a.daily_pnl_status?.reason : a.daily_pnl_status?.code === 'ok' ? '' : a.daily_pnl_status?.reason;
    return `<div data-nc class="hint">估值 ${esc(a.performance.valuation_asof || '未知')} · ${esc(a.performance.valuation_status?.reason || '')}${reason ? ' · 日盈亏 ' + esc(reason) : ''}</div>`;
  }
  function planReturns(p, a) {
    const cost = p.performance?.historical_cost, inception = p.performance?.inception_mark;
    if (!p.performance) return `<div data-nc class="hint">旧快照收益（历史成本口径） ${pct(a.total_pct)} · 旧版持有参考 ${pct(p.baseline?.pct)}</div>`;
    const part = (label, x) => `<div>${label} <b class="${cls(x?.return_pct)}">${pct(x?.return_pct)}</b> · 基准 ${yuan(x?.basis)} · ${esc(x?.status?.reason || '')}</div>`;
    return `<div data-nc class="hint">${part('录入成本盈亏', cost)}${part('建盘后收益', inception)}<div>冻结持有对照 · ${esc(p.performance.holding_comparison?.status?.reason || '未知')}</div></div>`;
  }
  // ================================================================== F1 监控
  function renderMon() {
    $('#p-mon').innerHTML = `<div class="grid">
      ${panel('INDEX <small>主要指数 · 分时</small>', '<div class="idx" id="idxCards"></div>', { cls: 'c12', np: true })}
      ${panel('MARKET <small>大盘状态 · 放量/缩量/阴跌/异动 · 每分钟更新</small>', '<div id="mktBox" class="loading">载入</div>', { cls: 'c12' })}
      ${panel('BREADTH <small>市场温度 · 沪深主板</small>', '<div id="breadth" class="loading">载入</div>', { cls: 'c4' })}
      ${panel('SIGNAL <small>最新选股</small>', '<div id="monPick" class="loading">载入</div>', { cls: 'c4', right: '<button class="btn sm" onclick="location.hash=\'pick\'">全部 ›</button>' })}
      ${panel('ACCOUNT <small>模拟账户</small>', '<div id="monAcct"></div>', { cls: 'c4', right: '<button class="btn sm" onclick="location.hash=\'sim\'">模拟盘 ›</button>' })}
      ${panel('SECTORS <small>板块热度</small>', '<div id="secBox" class="scroll" style="max-height:380px"><div class="loading">载入</div></div>', { cls: 'c8', np: true, right: '<div class="seg" id="secSeg"><button data-m="ind" class="on">行业强度</button><button data-m="con">热门概念</button></div>' })}
      ${panel('AI BRIEF <small>AI 今日简报</small>', '<div id="aiBrief" class="scroll" style="max-height:380px"><div class="loading">载入</div></div>', { cls: 'c4', right: '<button class="btn sm rw" id="aiBriefGo">生成</button>' })}
      ${STATIC && !S.priv ? '' : panel('WATCHLIST <small>自选监控 · 3秒刷新</small>', '<div class="scroll" style="max-height:420px"><table class="t" id="wlT"></table></div>',
        { cls: 'c8', np: true, right: `<span class="rw" style="position:relative"><input class="in" id="wlAdd" placeholder="搜索名称/代码 加自选" autocomplete="off" style="width:170px;height:22px"><div class="suggest" id="wlSug" style="top:24px;left:0;right:auto;min-width:220px"></div></span>` })}
      ${panel('OVERSEAS <small>外围市场</small>', '<table class="t" id="ovsT"></table>', { cls: 'c4', np: true })}
      ${panel('TOP <small>涨幅榜</small>', '<div class="scroll" style="max-height:330px"><table class="t" id="topT"></table></div>', { cls: 'c4', np: true })}
      ${panel('INFLOW <small>大单净流入榜（来源口径）</small>', '<div class="scroll" style="max-height:330px"><table class="t" id="inT"></table></div>', { cls: 'c4', np: true })}
      ${panel('FEED <small>实时动态</small>', '<div class="scroll" style="max-height:330px" id="feed"></div>', { cls: 'c4', np: true })}
    </div>`;
    if (!STATIC && $('#wlAdd')) bindWlSearch();
    if (S.ov) updateMon(displayOverview(S.ov));
    drawLive();
    $$('#secSeg button').forEach(b => b.onclick = () => { S.secMode = b.dataset.m; drawSectors(); });
    loadSectors(); loadBrief(); loadMarket(); clearInterval(S.timers.mkt); S.timers.mkt = setInterval(() => S.page === 'mon' && !document.hidden && loadMarket(), 60000); clearInterval(S.timers.sec); S.timers.sec = setInterval(() => S.page === 'mon' && !document.hidden && loadSectors(), 60000);
    loadIdxSpark(); clearInterval(S.timers.spark); S.timers.spark = setInterval(() => S.page === 'mon' && loadIdxSpark(), 60000);
  }
  async function loadMarket() {
    const box = $('#mktBox'); if (!box) return;
    let m; try { m = await api('market/state'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    S.mkt = m; box.className = '';
    const tc = m.risk_off ? 'down' : m.temperature >= 60 ? 'up' : m.temperature < 40 ? 'down' : 'amber';
    const ltone = l => /跳水|下跌|阴跌|回落/.test(l || '') ? 'd' : /拉升|上涨|反转/.test(l || '') ? 'u' : 'a';
    box.innerHTML = `<div class="mkt"><div class="mktl"><div class="hint">市场温度</div><div class="temp ${tc}">${num(m.temperature, 0)}</div><div class="tbar"><i style="left:${m.temperature}%"></i></div>
        <div><span class="chip ${ltone(m.label)}" style="font-size:13px">${esc(m.label || '--')}</span> <b class="${tc}">${esc(m.stance)}</b></div><div class="hint" style="margin-top:4px">${esc(m.advice)}</div></div>
      <div class="mkti">${m.indices.map(x => `<div><div class="row"><b>${esc(x.name)}</b><span class="sp"></span><span class="${cls(x.pct)}">${x.pct == null ? '--' : pct(x.pct)}</span></div>
        <div class="row" style="margin-top:3px"><span class="chip ${ltone(x.label)}">${esc(x.label || '--')}</span><span class="sp"></span><span class="hint mono">量比 ${x.vol_ratio == null ? '--' : num(x.vol_ratio)}</span></div>
        <div class="hint mono">5分 ${x.speed5 == null ? '--' : pct(x.speed5)} · 15分 ${x.speed15 == null ? '--' : pct(x.speed15)} · 近5日 ${x.sum5 == null ? '--' : pct(x.sum5)}${x.yin ? ' · <b class="down">阴跌</b>' : ''}</div></div>`).join('')}</div>
      <div class="mkts"><div class="hint">今日状态变化（变化时自动重新分析自选、AI 写盘中更新）</div>${(m.shifts || []).slice().reverse().map(x => `<div class="mono" style="font-size:12px">${esc(x.time.slice(0, 5))} <span class="muted">${esc(x.from)}</span> → <b>${esc(x.to)}</b></div>`).join('') || '<div class="muted">暂无</div>'}</div></div>`;
  }
  async function loadSectors() {
    if (!$('#secBox')) return;
    try { S.sec = await api('sectors'); } catch (e) { $('#secBox').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    drawSectors();
  }
  const secCol = v => v >= 65 ? 'var(--up)' : v < 35 ? 'var(--down)' : 'var(--amber)';
  function drawSectors() {
    const box = $('#secBox'), v = S.sec; if (!box || !v) return;
    const mode = S.secMode || 'ind';
    $$('#secSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
    if (mode === 'ind') {
      if (!v.industries.length) {
        box.innerHTML = `<div class="empty">${v.map && v.map.running ? '正在下载行业分类（约 1 分钟）…' : '还没有行业分类数据'}${STATIC ? '' : '<br><br><button class="btn sm rw" id="secRefresh">下载行业分类</button>'}</div>`;
        const b = $('#secRefresh'); if (b) b.onclick = async () => { await api('sectors/refresh', {}); toast('开始下载行业分类，约 1 分钟'); setTimeout(loadSectors, 30000); };
        return;
      }
      box.innerHTML = `<table class="t"><tr><th>#</th><th class="l">行业</th><th class="l">强度</th><th>涨跌</th><th class="hide-m">上涨</th><th>涨停</th><th class="hide-m">5日</th><th class="l">领涨</th></tr>` +
        v.industries.map(x => `<tr class="click" data-sec="${x.code}"><td class="muted">${x.rank}</td><td class="l nm">${esc(x.name)} <small class="muted">${x.n}</small></td>
          <td class="l"><div class="sbar"><i style="width:${x.score}%;background:${secCol(x.score)}"></i><span>${num(x.score, 0)}</span></div></td>
          <td class="${cls(x.pct)}">${pct(x.pct)}</td><td class="hide-m">${num(x.up_ratio * 100, 0)}%</td><td class="${x.limit_up ? 'up' : 'muted'}">${x.limit_up}</td>
          <td class="hide-m ${cls(x.mom5)}">${x.mom5 == null ? '--' : pct(x.mom5, 1)}</td><td class="l nm">${esc(x.leader.name || '')} <small class="${cls(x.leader.pct)}">${pct(x.leader.pct, 1)}</small></td></tr>`).join('') +
        `</table><div class="hint" style="padding:6px 10px">强度 0~100：今日涨幅、上涨家数、涨停数、近5日动量的排名合成。${(v.industries[0].hist_days || 0) < 2 ? '近5日数据在积累中（每天收盘记录一次）。' : ''}点行业看成分股 · ${esc(v.time)}</div>`;
    } else {
      const c = v.concepts_top || [];
      box.innerHTML = c.length ? `<table class="t"><tr><th class="l">概念</th><th>涨跌</th><th class="hide-m">成分</th><th class="l">领涨</th></tr>` +
        c.map(x => `<tr class="click" data-sec="${x.code}"><td class="l nm">${esc(x.name)}</td><td class="${cls(x.pct)}">${pct(x.pct)}</td><td class="hide-m muted">${x.count}</td>
          <td class="l nm">${esc(x.leader_name || '')} <small class="${cls(x.leader_pct)}">${pct(x.leader_pct, 1)}</small></td></tr>`).join('') + `</table><div class="hint" style="padding:6px 10px">共 ${v.concept_total} 个概念，显示涨幅前 20</div>`
        : '<div class="empty">暂时取不到概念板块</div>';
    }
    box.querySelectorAll('[data-sec]').forEach(tr => tr.onclick = () => openSector(tr.dataset.sec));
  }
  async function openSector(code) {
    const m = document.createElement('div'); m.className = 'modal'; m.onclick = e => { if (e.target === m) m.remove(); };
    m.innerHTML = `<div class="box" style="max-width:640px">${panel('SECTOR <small>板块成分</small>', '<div class="loading">载入</div>', { right: '<button class="btn sm" data-x>×</button>' })}</div>`;
    document.body.appendChild(m); $('[data-x]', m).onclick = () => m.remove();
    const body = $('.pb', m);
    try {
      const d = await api('sector?code=' + encodeURIComponent(code)), i = d.info || {};
      $('.ph h3', m).innerHTML = `SECTOR <small>${esc(d.name)} · 主板 ${d.total} 只</small>`;
      body.innerHTML = (i.score != null ? `<div class="row hint mono" style="margin-bottom:8px"><span>强度 <b style="color:${secCol(i.score)}">${num(i.score, 0)}</b>（第 ${i.rank} 名 · ${esc(i.tag)}）</span><span>均涨 <b class="${cls(i.pct)}">${pct(i.pct)}</b></span><span>上涨 ${num(i.up_ratio * 100, 0)}%</span><span>涨停 ${i.limit_up}</span></div>` : '') +
        `<div class="scroll" style="max-height:60vh"><table class="t"><tr><th class="l">股票</th><th>现价</th><th>涨跌</th><th class="hide-m">换手</th><th>成交额</th></tr>${d.stocks.map(x => `<tr class="click" data-c="${x.code}"><td class="l">${star(x.code, x.name)} ${nameCell(x.name, x.code)}</td><td class="${cls(x.pct)}">${num(x.price)}</td><td class="${cls(x.pct)}">${pct(x.pct)}</td><td class="hide-m">${num(x.turnover)}%</td><td>${money(x.amount)}</td></tr>`).join('')}</table></div>`;
      body.querySelectorAll('[data-c]').forEach(tr => tr.onclick = () => { m.remove(); go('anly', tr.dataset.c); });
    } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  async function loadBrief() {
    const el = $('#aiBrief'); if (!el) return;
    let n = null;
    if (STATIC) { if (!S.priv) { el.innerHTML = '<div class="empty">解锁个人数据后可以看 AI 简报</div>'; return; } n = S.priv.ai && S.priv.ai.brief; }
    else { try { n = (await api('ai/notes?kinds=brief&limit=1'))[0]; } catch { } }
    el.innerHTML = n ? md(n.content) + `<div class="hint mono">${esc(n.created)}</div>` : '<div class="empty">还没有今日简报<br><small>交易日 9:00 自动生成，也可以点「生成」</small></div>';
    const b = $('#aiBriefGo'); if (b) b.onclick = async () => { b.disabled = true; b.textContent = '生成中…'; el.innerHTML = '<div class="loading">AI 读盘中</div>';
      try { const r = await api('ai/brief', {}); el.innerHTML = md(r.content) + `<div class="hint mono">${esc(r.created)}</div>`; } catch (e) { el.innerHTML = `<div class="up">${esc(e.message)}</div>`; } b.disabled = false; b.textContent = '生成'; };
  }
  const inWatch = c => !!(S.ov && S.ov.watchlist.some(w => w.code === c));
  const star = (c, name) => STATIC ? '' : `<button class="btn sm star rw ${inWatch(c) ? 'on' : ''}" data-star="${c}" data-n="${esc(name || '')}" title="${inWatch(c) ? '移出自选' : '加入自选'}">${inWatch(c) ? '★' : '☆'}</button>`;
  async function toggleWatch(code, name) {
    const on = inWatch(code);
    try { await api('watchlist', { code, op: on ? 'remove' : 'add' }); toast((on ? '已移出自选：' : '已加入自选：') + (name || code)); await poll();
      $$(`[data-star="${code}"]`).forEach(b => { b.classList.toggle('on', !on); b.textContent = on ? '☆' : '★'; });
    } catch (e) { toast(e.message, 1); }
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-star]'); if (!b) return; e.stopPropagation(); e.preventDefault(); toggleWatch(b.dataset.star, b.dataset.n); }, true);
  function bindWlSearch(inId = 'wlAdd', boxId = 'wlSug') {
    const inp = $('#' + inId), box = $('#' + boxId); let list = [], idx = 0, t;
    const draw = () => { if (!list.length) { box.style.display = 'none'; return; }
      box.innerHTML = list.map((s, i) => `<div class="${i === idx ? 'on' : ''}" data-i="${i}"><span>${esc(s.name)} <small class="muted">${short(s.code)}</small></span><span>${inWatch(s.code) ? '已自选' : '+ 加入'}</span></div>`).join('');
      box.style.display = 'block'; };
    const add = async s => { if (!s) return; if (inWatch(s.code)) return toast('已经在自选里了'); inp.value = ''; list = []; draw(); await toggleWatch(s.code, s.name); };
    inp.oninput = () => { clearTimeout(t); const v = inp.value.trim(); if (!v) { list = []; return draw(); }
      t = setTimeout(async () => { try { list = await api('search?q=' + encodeURIComponent(v)); } catch { list = []; } idx = 0; draw(); }, 150); };
    inp.onkeydown = e => { if (e.key === 'ArrowDown') { idx = Math.min(list.length - 1, idx + 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); draw(); e.preventDefault(); }
      else if (e.key === 'Enter') add(list[idx]); else if (e.key === 'Escape') { list = []; draw(); } };
    box.onmousedown = e => { const d = e.target.closest('[data-i]'); if (d) { e.preventDefault(); add(list[+d.dataset.i]); } };
    inp.onblur = () => setTimeout(() => { box.style.display = 'none'; }, 150);
  }
  async function loadIdxSpark() {
    if (!S.ov) return;
    for (const q of S.ov.indices) {
      try { const d = await api('intraday?code=' + q.code); const cv = $(`#sp-${q.code}`); if (cv) Charts.spark(cv, d.points.map(p => p.p), d.prev); } catch { }
    }
  }
  function updateMon(ov) {
    if (!$('#idxCards')) return;
    // 指数
    const ic = $('#idxCards');
    if (ic.children.length !== ov.indices.length) {
      ic.innerHTML = ov.indices.map(q => `<div class="card click" data-c="${q.code}" style="cursor:pointer" title="点开看分时和K线"><div class="n"><span>${esc(q.name)}</span><span class="mono">${short(q.code)}</span></div>
        <div class="p mono"></div><div class="c"></div><canvas id="sp-${q.code}"></canvas></div>`).join('');
      loadIdxSpark();
    }
    ic.onclick = e => { const c = e.target.closest('[data-c]'); if (c) { const q = ov.indices.find(x => x.code === c.dataset.c); openIndex(c.dataset.c, q && q.name); } };
    ov.indices.forEach(q => { const c = ic.querySelector(`[data-c="${q.code}"]`); if (!c) return;
      c.querySelector('.p').className = 'p mono ' + cls(q.pct); c.querySelector('.p').textContent = num(q.price);
      c.querySelector('.c').innerHTML = `<span class="${cls(q.pct)}">${sgn(q.chg)}  ${pct(q.pct)}</span> <span class="muted">额 ${money(q.amount)}</span>`; });
    // 宽度
    const b = ov.breadth;
    if (b && b.total) {
      const tot = b.total, w = x => (x / tot * 100).toFixed(1) + '%';
      const mx = Math.max(...b.dist, 1), labels = ['<-7', '-5', '-3', '-1', '<0', '0', '>0', '1', '3', '5', '>7'];
      const rg = ov.regime || {}, rc = rg.code === 'bull' ? 'up' : rg.code === 'bear' ? 'down' : 'amber';
      $('#breadth').className = '';
      $('#breadth').innerHTML = `<div class="breadth-bar"><div style="width:${w(b.up)};background:var(--up)">${b.up}</div><div style="width:${w(b.flat)};background:var(--dim)">${b.flat}</div><div style="width:${w(b.down)};background:var(--down)">${b.down}</div></div>
        <div class="stat4"><div><div class="l">涨停</div><div class="v up">${b.limit_up}</div></div><div><div class="l">跌停</div><div class="v down">${b.limit_down}</div></div>
        <div><div class="l">成交额</div><div class="v">${b.amount_yi >= 10000 ? (b.amount_yi / 10000).toFixed(2) + '万亿' : b.amount_yi + '亿'}</div></div><div><div class="l">大单净额（来源口径）</div><div class="v ${cls(b.main_net_yi)}">${sgn(b.main_net_yi, 1)}亿</div></div></div>
        <div class="dist">${b.dist.map((v, i) => `<div style="height:${(v / mx * 100).toFixed(0)}%;background:${i < 5 ? 'var(--down)' : i > 5 ? 'var(--up)' : 'var(--dim)'}"><span>${v}</span></div>`).join('')}</div>
        <div class="distl">${labels.map(l => `<span>${l}</span>`).join('')}</div>
        <div class="regime"><span class="s ${rc}">${esc(rg.state || '--')}</span><span class="hint">${esc(rg.desc || '')}<br>中位涨幅 <b class="${cls(b.median_pct)}">${pct(b.median_pct)}</b></span></div>`;
    } else if (b && b.error) $('#breadth').innerHTML = `<div class="empty">全市场快照获取失败<br><small>${esc(b.error)}</small></div>`;
    // 最新选股
    const lr = checkedSelection(ov.last_run), mp = $('#monPick'); mp.className = '';
    const pq = (STATIC ? ov.pick_quotes : S.pq) || {};
    if (!lr) mp.innerHTML = `<div class="empty">还没有选股记录<br><br>交易日 09:26 / 14:45 自动运行<br><br><button class="btn pri" onclick="location.hash='pick'">去手动选股</button></div>`;
    else mp.innerHTML = `<div class="row"><span class="chip a">${SESSION[lr.session] || lr.session}</span><span class="mono muted">${lr.date} ${lr.finished || ''}</span><span class="sp"></span><span class="mono muted">扫描${lr.scanned}·精评${lr.candidates}</span></div>
        <div data-nc class="hint">${esc(pickRunCaption(lr))}</div>
        ${lr.items.length ? `<table class="t" style="margin-top:6px"><tr><th>股票</th><th>评分</th><th class="hide-m">选出价</th><th>现价</th><th class="hide-m">涨幅</th><th>较选出</th><th>止损</th><th>目标</th></tr>${lr.items.map(p => { const q = quoteValues(pq[p.code], p.price, lr.finished ? lr.date + ' ' + lr.finished : '');
          const rel = v => v && p.price ? (v / p.price - 1) * 100 : null;
          return `<tr class="click" data-c="${p.code}"><td>${p.tier ? `<span class="tier t${p.tier}">${p.tier}</span>` : ''}${nameCell(p.name, p.code)}</td><td class="amber">${num(p.score, 1)}</td><td class="hide-m muted">${num(p.price)}</td>
          <td class="${cls(q.change)}" title="${esc(q.note)}">${num(q.price)}</td><td class="hide-m ${cls(q.change)}">${pct(q.change)}</td><td class="${cls(q.relative)}"><b>${pct(q.relative)}</b></td>
          <td class="down" title="止损价 ${num(p.stop)}">${pct(rel(p.stop), 1)}</td><td class="up" title="目标价 ${num(p.target1)}">${pct(rel(p.target1), 1)}</td></tr>`; }).join('')}</table>
          <div class="hint" style="margin-top:4px">较选出为选出后报价的毛涨跌。1、3、5 日到期收益见迭代页成绩单。</div>`
        : `<div class="nopick" style="margin-top:8px"><b>本场无正式入选</b></div>`}`;
    mp.querySelectorAll('[data-c]').forEach(tr => tr.onclick = () => go('anly', tr.dataset.c));
    if (!STATIC && lr && lr.items.length && (!S.pqT || Date.now() - S.pqT > 4000)) { S.pqT = Date.now();
      api('quotes?codes=' + lr.items.map(p => p.code).join(',')).then(r => { S.pq = { ...(S.pq || {}), ...r }; }).catch(() => { }); }
    // 账户
    const privateNote = ov.private_time ? `<div class="hint">${esc(privateStatus(ov.private_time, ov.private_refresh_failed))}</div>` : '';
    $('#monAcct').innerHTML = privateNote + Object.values(ov.accounts).map(a => `<div style="margin-bottom:10px"><div class="row"><b>${esc(a.name)}</b><span class="sp"></span><span class="mono">${yuan(shownEquity(a))}</span></div>
      <div class="row hint mono"><span>今日 ${dayPnl(a)}</span><span>累计 <b class="${cls(a.total_pnl)}">${sgn(a.total_pnl)} (${pct(a.total_pct)})</b></span><span class="sp"></span><span>持仓 ${a.positions.length}</span></div>${accountingNote(a)}
      ${a.positions.slice(0, 4).map(p => `<div class="row mono" style="font-size:12px;cursor:pointer" data-c="${p.code}"><span>${esc(p.name)}</span><span class="sp"></span><span class="${cls(p.pnl_pct)}">${pct(p.pnl_pct)}</span><span class="muted">距止损 ${pct(p.to_stop, 1)}</span></div>`).join('')}</div>`).join('<div class="sep"></div>');
    $('#monAcct').querySelectorAll('[data-c]').forEach(r => r.onclick = () => go('anly', r.dataset.c));
    // 自选
    const wl = $('#wlT') || document.createElement('table'); const old = {}; wl.querySelectorAll('tr[data-c]').forEach(tr => old[tr.dataset.c] = +tr.dataset.p);
    wl.innerHTML = `<thead><tr><th>股票</th><th>现价</th><th>涨跌幅</th><th>涨跌</th><th class="hide-m">量比</th><th class="hide-m">换手</th><th class="hide-m">振幅</th><th class="hide-m">成交额</th><th class="hide-m">市盈</th><th></th></tr></thead><tbody>` +
      ov.watchlist.map(q => `<tr class="click" data-c="${q.code}" data-p="${q.price || 0}"><td>${nameCell(q.name || '--', q.code)}</td><td class="${cls(q.pct)} ${old[q.code] && q.price !== old[q.code] ? (q.price > old[q.code] ? 'flash-up' : 'flash-down') : ''}">${num(q.price)}</td>
        <td class="${cls(q.pct)}">${pct(q.pct)}</td><td class="${cls(q.chg)}">${sgn(q.chg)}</td><td class="hide-m ${q.vr > 2 ? 'amber' : ''}">${num(q.vr)}</td><td class="hide-m">${num(q.turnover)}%</td><td class="hide-m">${num(q.amp)}%</td>
        <td class="hide-m">${money(q.amount)}</td><td class="hide-m">${num(q.pe, 1)}</td><td><button class="btn sm rw" data-up="${q.code}" title="上移">↑</button> <button class="btn sm rw" data-rm="${q.code}" title="移出自选">×</button></td></tr>`).join('') + '</tbody>';
    wl.querySelectorAll('tr[data-c]').forEach(tr => tr.onclick = e => { if (e.target.dataset.rm || e.target.dataset.up) return; go('anly', tr.dataset.c); });
    wl.querySelectorAll('[data-up]').forEach(b => b.onclick = async () => { await api('watchlist', { code: b.dataset.up, op: 'move', dir: -1 }); poll(); });
    wl.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { await api('watchlist', { code: b.dataset.rm, op: 'remove' }); poll(); });
    $('#ovsT').innerHTML = `<tr><th>市场</th><th>点位</th><th>涨跌幅</th></tr>` + ov.overseas.map(q => `<tr><td class="nm">${esc(q.name)}</td><td>${num(q.price)}</td><td class="${cls(q.pct)}">${pct(q.pct)}</td></tr>`).join('');
    const rowT = r => `<tr class="click" data-c="${r.code}"><td>${star(r.code, r.name)} ${nameCell(r.name, r.code)}</td><td class="${cls(r.pct)}">${num(r.price)}</td><td class="${cls(r.pct)}">${pct(r.pct)}</td><td class="${cls(r.main_net)}">${money(r.main_net)}</td></tr>`;
    $('#topT').innerHTML = `<tr><th>股票</th><th>现价</th><th>涨幅</th><th>大单</th></tr>` + ov.top.map(rowT).join('');
    $('#inT').innerHTML = `<tr><th>股票</th><th>现价</th><th>涨幅</th><th>大单</th></tr>` + ov.inflow.map(rowT).join('');
    [$('#topT'), $('#inT')].forEach(t => t.querySelectorAll('[data-c]').forEach(tr => tr.onclick = () => go('anly', tr.dataset.c)));
    $('#feed').innerHTML = ov.events.length ? ov.events.map(evHtml).join('') : '<div class="empty">暂无动态</div>';
  }
  const evHtml = e => `<div class="ev ${e.level}"><div class="tm">${e.time.slice(5, 16).replace(' ', '<br>')}</div><div><div class="tt">${esc(e.title)}</div>${e.body ? `<div class="bd">${esc(e.body)}</div>` : ''}</div></div>`;

  // ================================================================== F2 选股
  async function renderPick() {
    const st = S.settings || await api('settings').catch(() => null); S.settings = st;
    const times = st ? st.pick.times : ['09:26', '14:45'];
    $('#p-pick').innerHTML = `<div class="grid">
      ${panel('AUTO PICK <small>自动选股 · 宁缺毋滥</small>', `<div class="row"><span class="chip a">竞价选股 ${times[0]}</span><span class="chip a">尾盘选股 ${times[1]}</span>
          <span class="hint">研究分档不是正式入选。先看本场验证结果，再看候选；正式入选也不等于模拟成交。</span>
          <span class="sp"></span><button class="btn pri rw" id="runPick">▶ 立即选股</button></div><div id="pickProg"></div>`, { cls: 'c12', right: '<div class="seg" id="pkTab"><button data-t="res" class="on">选股结果</button><button data-t="trk">跟踪复盘</button></div>' })}
      <div class="c12 grid" id="pkRes" style="padding:0">${panel('RUNS <small>历史</small>', '<div id="runList" class="scroll" style="max-height:70vh"></div>', { cls: 'c3', np: true })}
      <div class="c9" id="runDetail"><div class="loading">载入</div></div>
      <div class="c12" id="researchPreview" hidden></div></div>
      <div class="c12" id="pkTrk" style="display:none"></div>
    </div>`;
    $$('#pkTab button').forEach(b => b.onclick = () => { $$('#pkTab button').forEach(x => x.classList.toggle('on', x === b)); const t = b.dataset.t === 'trk';
      $('#pkRes').style.display = t ? 'none' : ''; $('#pkTrk').style.display = t ? '' : 'none'; if (t) renderTrack(); });
    $('#runPick').onclick = async () => { try { await api('picks/run', { session: 'manual' }); toast('开始选股…'); watchPick(); } catch (e) { toast(e.message, 1); } };
    await loadRuns();
    if (!STATIC) watchPick();
  }
  async function loadRuns(sel) {
    const token = S.runsRequest = {}, el = $('#runList');
    const current = () => el && el === $('#runList') && S.runsRequest === token && S.page === 'pick';
    let runs;
    try { runs = await api('picks/runs?limit=40'); }
    catch {
      if (current()) {
        el.innerHTML = '<button class="btn">重新读取</button>';
        $('button', el).onclick = () => loadRuns(sel);
        $('#runDetail').innerHTML = panel('RESULT', '<div class="empty">批次读取失败，不代表没有入选。</div>');
      }
      return;
    }
    if (!current()) return;
    loadResearchPreview(!STATIC || !!S.priv || !runs[0]?.research);
    if (!runs.length) { el.innerHTML = '<div class="empty">暂无记录</div>'; $('#runDetail').innerHTML = panel('RESULT', STATIC ? '<div class="empty">还没有已发布的批次</div>' : '<div class="empty">点「立即选股」先跑一次看看<br><small>收盘后跑会用当天收盘数据</small></div>'); return; }
    S.runs = runs; S.run = runs.find(r => r.id === sel)?.id ?? runs[0].id;
    el.innerHTML = `<table class="t">${runs.map(r => `<tr class="click ${r.id === S.run ? 'bgup' : ''}" data-id="${r.id}"><td><div class="mono">${r.date.slice(5)} ${(r.started || '').slice(0, 5)}</div><div class="muted" style="font-size:11px">${SESSION[r.session] || r.session}</div></td>
      <td>${r.picks ? `<span class="chip a">${r.picks} 只</span>` : '<span class="chip">观望</span>'}</td></tr>`).join('')}</table>`;
    el.querySelectorAll('[data-id]').forEach(tr => tr.onclick = () => { S.run = +tr.dataset.id; loadRuns(S.run); });
    showRun(runs.find(r => r.id === S.run));
  }
  function researchProgressText(status) {
    const b=status?.build;
    if(!b)return status?.ok===false ? '研究进度暂不可用，保留现有快照' : '';
    const label={queued:'排队等待',running:'采集中',checkpoint:'采集中，已保存进度',complete:'采集完成',partial:'部分完成，仍有缺口',error:'采集中断',unavailable:'进度暂不可用'}[b.phase] || '等待进度';
    const parts=['全主板研究：'+label];
    if(Number.isFinite(b.completed)&&Number.isFinite(b.total)&&b.total>0)parts.push(`${b.completed}/${b.total}`);
    for(const [key,name] of [['value','价值'],['emotion','情绪']]){const c=b.coverage?.[key];if(c&&Number.isFinite(c.total)&&c.total>0)parts.push(`${name} ${Number.isFinite(c.completed)?c.completed:'--'}/${c.total}，缺口 ${Number.isFinite(c.unknown)?c.unknown:'--'}`);}
    if(b.updated_at)parts.push('进度更新 '+sourceTime(b.updated_at));
    return parts.join(' · ');
  }
  function renderResearchPreview(el, report) {
    const stamp = report.quote_time_status === 'known' ? '行情时点 ' + sourceTime(report.asof)
      : report.quote_time_status === 'partial' ? '行情时点部分可核对 · 最早 ' + sourceTime(report.quote_time_min)
      : '行情时点未提供';
    const note=[stamp,'快照生成 '+sourceTime(report.generated_at),report.routes ? '双路线观察候选；点个股进入结构确认' : '等待下一交易日真实选股样本',researchProgressText(report.full_research)].filter(Boolean).join(' · ');
    el.innerHTML=panel('RESEARCH PREVIEW <small>研究预览</small>',`<div data-nc data-research-progress class="hint">${esc(note)}</div>`+researchRun(report),{});
    el.researchBaseNote=[stamp,'快照生成 '+sourceTime(report.generated_at),report.routes ? '双路线观察候选；点个股进入结构确认' : '等待下一交易日真实选股样本'].join(' · ');
  }
  function stopResearchProgress() {
    if(S.timers?.researchProgress!==undefined){clearTimeout(S.timers.researchProgress);delete S.timers.researchProgress;}
    S.researchMonitor?.request?.statusAbort?.abort();
    S.researchMonitor=null;
  }
  async function readResearchStatus(request) {
    const current=()=>S.researchPreviewRequest===request&&S.page==='pick'&&STATIC===request.staticMode&&
      (!request.staticMode||(!!S.priv&&S.privateSession===request.session));
    if(!current())throw new Error('研究页面已变化');
    if(!request.staticMode)return api('research/status');
    const base=relayBase();if(!base||!request.session?.key)throw new Error('请先解锁云端研究');
    if(!request.statusToken){const bits=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode('aq5-forecast-request-v1'),iterations:200000,hash:'SHA-256'},request.session.key,256));
      if(!current())throw new Error('研究页面已变化');request.statusToken=Array.from(bits,b=>b.toString(16).padStart(2,'0')).join('');}
    const ctl=new AbortController();request.statusAbort=ctl;const timeout=setTimeout(()=>ctl.abort(),10000);
    try{const response=await fetch(base+'/__aq5/research/status',{headers:{'x-aq5-forecast-token':request.statusToken},cache:'no-store',signal:ctl.signal});
      const result=await response.json();if(!current())throw new Error('研究页面已变化');
      if(!response.ok||result?.ok!==true)throw new Error('研究进度暂不可用');return result;
    }finally{clearTimeout(timeout);if(request.statusAbort===ctl)request.statusAbort=null;}
  }
  function watchResearchProgress(el, report, request) {
    if (!report.full_research?.build && !(request.staticMode && request.session?.key)) return;
    stopResearchProgress();
    const monitor={request,el,seen:new Set(),failures:0};S.researchMonitor=monitor;S.timers ||= {};
    const current=()=>S.researchMonitor===monitor&&S.researchPreviewRequest===request&&S.page==='pick'&&
      el===$('#researchPreview')&&!el.hidden&&STATIC===request.staticMode&&(!request.staticMode||(!!S.priv&&S.privateSession===request.session));
    const note=text=>{const node=el.querySelector('[data-research-progress]');if(node)node.textContent=el.researchBaseNote+' · '+text;};
    const schedule=()=>{if(current())S.timers.researchProgress=setTimeout(()=>tick(),20000);};
    const tick=async supplied=>{
      if(!current())return;
      if(document.hidden&&!supplied){schedule();return;}
      let status;
      try{status=supplied||await readResearchStatus(request);if(!current())return;monitor.failures=0;report.full_research=status;note(researchProgressText(status));}
      catch{if(!current())return;note('研究进度暂不可用，保留现有快照');if(++monitor.failures<3)schedule();return;}
      const b=status.build;if(!b)return;
      if(['queued','running','checkpoint'].includes(b.phase))schedule();
      const key = /^[a-f0-9]{40}$/.test(b.snapshot_commit||'') ? b.snapshot_commit.slice(0,32)
        : ['complete','partial','error'].includes(b.phase) && /^[a-f0-9]{32}$/.test(b.build_id||'') ? b.build_id : null;
      if (!key || monitor.seen.has(key)) return;
      monitor.seen.add(key);
      if(b.snapshot_commit&&b.snapshot_commit===report.snapshot_commit)return;
      try{const fresh=await api('research/preview?read_only=1&cache_key='+key);
        if(!current())return;if(!fresh||fresh.kind!=='research_preview')throw new Error('invalid summary');
        if (!report.generated_at || sourceStamp(fresh.generated_at) >= sourceStamp(report.generated_at)) {
          report={...fresh,full_research:status};renderResearchPreview(el,report);
        }
      }catch{if(current())note(researchProgressText(status)+' · 摘要刷新失败，保留原快照，可重新进入查看');}
    };
    tick(report.full_research);
  }
  async function loadResearchPreview(needed) {
    const el = $('#researchPreview');
    if (!el) return;
    el.hidden = !needed;
    if(!needed){stopResearchProgress();S.researchPreviewRequest=null;return;}
    if(el.dataset.requested)return;
    stopResearchProgress();
    const request={el,session:S.privateSession,staticMode:STATIC};S.researchPreviewRequest=request;
    el.dataset.requested = '1';
    el.innerHTML = panel('RESEARCH PREVIEW <small>研究预览</small>', '<div class="loading">正在读取最近研究快照与全主板采集进度…</div>', {});
    let requestError = '';
    const current = () => S.page === 'pick' && el === $('#researchPreview') && !el.hidden &&
      S.researchPreviewRequest === request && STATIC === request.staticMode && (!STATIC || S.privateSession === request.session);
    const r = await api(STATIC ? 'research/preview' : 'research/preview?read_only=1').catch(e => { requestError = e.message; return null; });
    if (!current()) return;
    if (!r || r.kind !== 'research_preview') {
      el.innerHTML = panel('RESEARCH PREVIEW <small>研究预览</small>', `<div data-nc class="hint">${requestError ? esc(requestError) + '；稍后重新进入选股页重试。' : '等待下一交易日的真实研究样本'}</div>`, {});
    } else {
      renderResearchPreview(el,r);
    }
    watchResearchProgress(el, r || {}, request);
  }
  function researchRun(r) {
    if (!r) return '';
    if (r.routes) {
      return `<div class="grid" style="margin-top:8px">${['emotion','value'].map(key => {
        const g = r.routes[key], rows = [...g.candidates, ...g.watch].slice(0,8);
        return panel(`${key === 'emotion' ? 'SHORT TERM' : 'VALUE'} <small>${esc(g.label)}</small>`,
          `<div data-nc class="hint">证据覆盖 ${num(g.covered,0)}/${num(g.universe_count,0)} · 条件候选 ${num(g.candidate_count,0)}</div><div data-nc class="hint">${esc(g.note)}</div>` +
          (rows.length ? rows.map(x => `<div class="row"><button class="btn sm" data-a="${esc(x.code)}">${esc(x.name)}</button><span>${esc(x.branch)}</span><span>${esc(x.eligible ? x.stage : '待补：' + x.missing.join('、'))}</span><span title="只作加分项，不淘汰大市值核心">总市值 ${num(x.mcap,0)}亿</span></div>`).join('') : '<div class="empty">暂无证据完整的候选；等待核对业绩、催化或主线游资资料</div>'), {cls:'c6'});
      }).join('')}</div>`;
    }
    const s = r.short_term || {}, v = r.value_quality || {};
    const short = (s.leaders?.length ? s.leaders : s.candidates || []).slice(0, 8);
    const value = (v.candidates || []).slice(0, 8);
    const names = rows => rows.length ? rows.join('') : '<div class="empty">暂无满足数据条件的候选</div>';
    return `<div class="grid" style="margin-top:8px">
      ${panel('SHORT TERM <small>短线情绪与板块强度</small>', `<div data-nc class="hint">行情覆盖 ${num(s.quote_count, 0)}/${num(s.snapshot_count, 0)} · 行业覆盖 ${num(s.industry_count, 0)} · 量价覆盖 ${num(s.vwap_count, 0)}</div><div data-nc class="hint">${esc(s.data_note || '')}</div>` +
        names(short.map(x => `<div class="row"><button class="btn sm" data-a="${esc(x.code)}">${esc(x.name || x.code)}</button><span>${esc(x.industry || '行业未知')}</span><span>相对强度 ${pct(x.relative_pct)}</span><span>成交额名次 ${num(x.amount_rank, 0)}</span></div>`)), { cls: 'c6' })}
      ${panel('VALUE <small>价值与质量 · 有披露覆盖的候选</small>', `<div data-nc class="hint">披露覆盖 ${num(v.disclosure_count, 0)}/${num(v.universe_count, 0)} · 估值覆盖 ${num(v.valuation_count, 0)} · 候选 ${num(v.candidate_count, 0)}</div><div data-nc class="hint">${esc(v.data_note || '')}</div>` +
        names(value.map(x => `<div class="row"><button class="btn sm" data-a="${esc(x.code)}">${esc(x.name || x.code)}</button><span>PE ${num(x.pe, 1)} · 质量 ${num(x.quality, 1)} · 披露 ${esc(x.published_at || '未知')}</span></div>`)), { cls: 'c6' })}
    </div>`;
  }
  function shadowResearch(r, l) {
    const admission = ['auction', 'close'].map(session => {
      const p = l.pick_policy?.[session], mode = {observe:'仅观察', all_a:'强 A 榜可入选', top1:'仅第一名可入选'};
      const scope = p?.validation?.[p.mode === 'top1' ? 'top1' : 'all_a'];
      const sample = Number.isInteger(p?.mature_signal_dates) ? ` · 已有完整结果的信号日 ${num(p.mature_signal_dates, 0)} 天` : '';
      return `<div class="row"><b>${SESSION[session]}</b><span>${mode[p?.mode] || '等待验证'}</span><span class="hint">${esc(p?.reason || '这份快照尚无新版验证记录。')}${sample}${p?.checked_at ? ' · ' + esc(sourceTime(p.checked_at)) : ''}</span></div>` +
        (scope ? `<div class="hint">样本外信号日 ${num(p.validation.days, 0)} 天 · 假设往返成本 ${num(p.cost_bps, 0)} 基点 · 平均净收益 ${pct(scope.net_pct)} · 净收益为正 ${num(scope.win * 100, 1)}%</div>` : '');
    }).join('');
    const info = admission + `<div data-nc class="hint">概率模型 ${esc(l.active_model_version ?? '未启用')} · ${esc(l.prob_label || '暂无已标注概率模型')}</div>`;
    if (!r) return info;
    const rows = Object.values(r.factors || {}).map(f => {
      const windows = f.folds || [], runs = windows.reduce((sum, row) => sum + (row.n || 0), 0);
      const coverage = Object.entries(f.coverage || {}).map(([k, x]) => `${esc(SESSION[k] || k)} ${num(x.observed, 0)}/${num(x.samples, 0)}`).join(' · ');
      return `<div class="row"><b>${esc(f.title)}</b><span>${windows.length} 轮 · ${runs} 个选股场次</span><span>${f.eligible ? '通过影子门槛' : '影子证据未达门槛'}</span><span data-nc class="hint">${coverage}</span></div>`;
    }).join('');
    return info + `<div data-nc class="hint">${esc(r.baseline || '')} ${esc(r.limits || '')}</div>` + rows;
  }
  async function showRun(r) {
    r = checkedSelection(r);
    const request = S.runRequest = {};
    const current = () => S.runRequest === request && S.run === r.id && S.page === 'pick';
    const m = r.market || {}, br = m.breadth || {}, rg = m.regime || {};
    const foldPicks = innerWidth <= 600;  // 手机默认折叠，只看结论；点开看说明
    const cards = r.items.map(p => {
      const pl = { stop: p.stop, target1: p.target1, target2: p.target2 };
      return `<div class="pick${foldPicks ? ' fold' : ''}"><div class="hd" data-tg>${p.tier ? `<span class="tier t${p.tier}" title="${TIER[p.tier]}">${p.tier}</span><span class="muted mono" style="margin-right:6px">#${p.rank}</span>` : ''}<span class="nm">${esc(p.name)}</span><span class="cd">${short(p.code)}</span></div>
        <div class="score"><b>${num(p.score, 1)}</b></div>
        <div class="row mono livep" data-lp="${p.code}" data-base="${p.price}" data-selected="${esc(r.finished ? r.date + ' ' + r.finished : '')}" style="margin-top:6px"><span class="muted">现价</span><b class="lpx">--</b><b class="lpc">--</b><span class="muted">较选出</span><b class="lps">--</b></div><div class="hint mono lpt" style="margin-top:3px">等待报价</div><div class="hint pk-score-note" style="font-size:10px">综合评分 · ${p.prob_src === 'model' ? '3日毛收益&gt;1%估计' : '旧版／经验分'} ${p.prob_src === 'model' ? probability(p.prob) : p.prob == null ? '--' : num(p.prob*100,0)+'分'}${p.eligible === false ? ' · 仅观察' : ''}</div>
        <div class="pk-foot row"><span class="chip ${p.industry ? 'c' : ''} pk-mini">${esc(p.industry || (p.strategies[0] || {}).name || '')}</span><span class="sp"></span><button class="btn sm pk-tg" data-tg>${foldPicks ? '展开说明 ▾' : '收起 ▴'}</button><button class="btn sm pri" data-a="${p.code}">分析 ›</button></div>
        <div class="pk-body"><div class="row" style="margin-top:6px">${p.industry ? `<span class="chip c">${esc(p.industry)}</span>` : ''}${p.strategies.slice(0, 3).map(s => `<span class="chip a">${esc(s.name)}</span>`).join('')}</div>
        <div class="plan"><div><div class="l">选出价</div><div class="v">${num(p.price)}</div></div>
          <div><div class="l">止损</div><div class="v down">${num(pl.stop)}</div><div class="p down">${pct((pl.stop / p.price - 1) * 100, 1)}</div></div>
          <div><div class="l">止盈①</div><div class="v up">${num(pl.target1)}</div><div class="p up">${pct((pl.target1 / p.price - 1) * 100, 1)}</div></div>
          <div><div class="l">止盈②</div><div class="v up">${num(pl.target2)}</div><div class="p up">${pct((pl.target2 / p.price - 1) * 100, 1)}</div></div></div>
        <div class="hint">机会：</div><ul class="why">${p.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        ${p.risks.length ? `<div class="hint" style="margin-top:4px">风险：</div><ul class="why risk">${p.risks.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${p.ret_1d != null ? `<div class="sep"></div><div class="row mono" style="font-size:12px"><span class="muted">事后验证</span><span>1日 <b class="${cls(p.ret_1d)}">${pct(p.ret_1d)}</b></span><span>3日 <b class="${cls(p.ret_3d)}">${pct(p.ret_3d)}</b></span><span>5日 <b class="${cls(p.ret_5d)}">${pct(p.ret_5d)}</b></span><span class="chip">${esc(p.outcome || '')}</span></div>` : ''}
        <div class="row" style="margin-top:8px">${star(p.code, p.name)}<span class="sp"></span><button class="btn sm buy rw" data-b='${esc(JSON.stringify({ code: p.code, name: p.name, price: p.price, stop: p.stop, target1: p.target1, target2: p.target2, pick_id: p.id }))}'>模拟买入</button></div></div></div>`;
    }).join('');
    $('#runDetail').innerHTML = panel(`RESULT <small>${r.date} ${SESSION[r.session] || r.session} · ${r.started || ''}</small>`,
      `<div class="row hint mono" style="margin-bottom:10px"><span>扫描 <b class="amber">${r.scanned}</b></span><span>精评 <b class="amber">${r.candidates}</b></span><span>门槛 <b class="amber">${num(m.min_score, 0)}</b></span>
        <span>大盘 <b>${esc(rg.state || '--')}</b></span><span>上涨 <b class="up">${br.up ?? '--'}</b> / 下跌 <b class="down">${br.down ?? '--'}</b></span><span>涨停 <b class="up">${br.limit_up ?? '--'}</b></span></div>
       <div class="run-verdict">${esc(pickRunCaption(r))}<div class="run-actions"></div></div>
       ${r.items.length ? `<div class="picks">${cards}</div>` : '<div class="nopick"><b>本场无正式入选</b><span class="hint">可在下方查阅研究候选，不代表全市场没有机会。</span></div>'}`, {}) +
      `<div style="height:10px"></div>` + panel('AI <small>AI 解读这次选股</small>', '<div id="runAi"><div class="loading">载入</div></div>', { right: '<button class="btn sm rw" id="runAiGo">生成解读</button>' }) +
      `<div style="height:10px"></div>` + panel('CANDIDATES <small>候选前30（参考，不是推荐）</small>', '<div class="scroll" style="max-height:420px"><table class="t" id="candT"><tr><td class="loading">载入</td></tr></table></div>', { np: true });
    if (r.research) $('#runDetail').insertAdjacentHTML('beforeend', researchRun(r.research));
    $$('#runDetail [data-a]').forEach(b => b.onclick = e => { e.stopPropagation(); go('anly', b.dataset.a); });
    $$('#runDetail .pick [data-tg]').forEach(b => b.onclick = e => { if (e.target.closest('[data-a], .star')) return; const c = b.closest('.pick'); const f = !c.classList.contains('fold');
      c.classList.toggle('fold', f); const t = c.querySelector('.pk-tg'); if (t) t.textContent = f ? '展开说明 ▾' : '收起 ▴'; });
    $$('#runDetail [data-b]').forEach(b => b.onclick = () => openOrder(JSON.parse(b.dataset.b)));
    const showRunAi = n => { if (!current()) return; const el = $('#runAi'); if (el) el.innerHTML = n && n.content ? md(n.content) + `<div class="hint mono">${esc(n.created || '')}</div>` : `<div class="hint">${STATIC ? '这次还没有 AI 解读' : '还没有 AI 解读。配置了 AI 后，每次选股会自动生成；也可以点「生成解读」。'}</div>`; };
    if (STATIC) showRunAi(r.ai); else api('ai/run?id=' + r.id).then(showRunAi).catch(() => showRunAi(null));
    const rg2 = $('#runAiGo'); if (rg2) rg2.onclick = async () => { rg2.disabled = true; $('#runAi').innerHTML = '<div class="loading">AI 解读中</div>'; try { showRunAi(await api('ai/run', { id: r.id })); } catch (e) { $('#runAi').innerHTML = `<div class="up">${esc(e.message)}</div>`; } rg2.disabled = false; };
    const upd = async () => { const els = $$('#runDetail [data-lp]'); if (!els.length) return; try {
        const qs = await api('quotes?codes=' + els.map(e => e.dataset.lp).join(','));
        els.forEach(e => { const v = quoteValues(qs[e.dataset.lp], e.dataset.base, e.dataset.selected);
          $('.lpx', e).textContent = num(v.price); $('.lpx', e).className = 'lpx ' + cls(v.change); $('.lpc', e).textContent = pct(v.change); $('.lpc', e).className = 'lpc ' + cls(v.change);
          $('.lps', e).textContent = pct(v.relative); $('.lps', e).className = 'lps ' + cls(v.relative);
          e.nextElementSibling.textContent = v.note; }); } catch { } };
    upd(); clearInterval(S.timers.lp); S.timers.lp = setInterval(() => { if (S.page !== 'pick') return clearInterval(S.timers.lp); if (!document.hidden) upd(); }, 5000);
    let c;
    try { c = await api('picks/candidates?run=' + r.id); }
    catch {
      if (current()) $('#candT').innerHTML = '<tr><td>候选读取失败，请重选批次。</td></tr>';
      return;
    }
    if (!current()) return;
    const names = { breakout:'突破', pullback:'回踩', volume_start:'放量', oversold:'超跌', macd_cross:'金叉',
      accumulate:'吸筹形态', tail_strong:'尾盘强势', auction_strong:'竞价强势', auction_gap_hold:'竞价站上昨高',
      auction_flat_volume:'竞价平开放量', close_new_high:'尾盘创新高', close_vwap:'尾盘回踩均价',
      reg_lower:'回归通道低位', mean_revert:'均值回归', squeeze_break:'收敛突破', trend_quality:'趋势质量',
      limit_pullback:'涨停回踩', pocket_pivot:'口袋支点', rs_high:'强势新高' };
    const qualified = r.research?.selection?.protocol === 'strict-a-v1';
    const table = $('#candT'), formal = new Set(r.items.map(item => item.code));
    const filters = {all: c, research: c.filter(x => x.tier === 'A'), formal: c.filter(x => formal.has(x.code))};
    let selected = 'all', cq = {};
    if (qualified) {
      const toolbar = document.createElement('div');
      toolbar.className = 'cand-filters';
      toolbar.innerHTML = Object.entries({all:'表内全部', research:'研究 A 档', formal:'正式入选'}).map(([key, title]) =>
        `<button class="btn" data-filter="${key}" aria-pressed="${key === selected}">${title} ${filters[key].length}</button>`).join('');
      table.parentElement.before(toolbar);
      if (filters.research.length) {
        const link = document.createElement('button');
        link.className = 'btn'; link.textContent = '查看表内研究 A 档 ›';
        $('.run-actions', $('#runDetail')).append(link);
        link.onclick = () => {
          table.closest('.panel').classList.remove('fold');
          const tab = $('[data-filter="research"]', toolbar);
          tab.click(); tab.focus({preventScroll:true}); toolbar.scrollIntoView({block:'start'});
        };
      }
      toolbar.onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        selected = b.dataset.filter;
        $$('button', toolbar).forEach(el => el.setAttribute('aria-pressed', String(b === el)));
        paintCandidates(); table.parentElement.scrollTop = 0;
      };
    }
    function paintCandidates() {
      const rows = filters[selected];
      const titles = ['#','股票',...(qualified ? ['资格'] : []),'评分','参考价','最近报价','涨幅','信号'];
      table.innerHTML = '<thead><tr>' + titles.map(t => `<th>${t}</th>`).join('') + '</tr></thead><tbody>' +
        (rows.map(x => {
          const q = cq[x.code], v = quoteValues(q);
          const cell = (k,value,color = '') => `<td data-label="${k}" class="${color}">${value}</td>`;
          return `<tr class="click" data-c="${esc(x.code)}">
            ${cell('#',c.indexOf(x) + 1,'muted')}
            ${cell('股票',star(x.code,x.name) + '<button class="cand-open">' + nameCell(x.name,x.code) + '</button>','l')}
            ${qualified ? cell('资格',esc(x.tier || '—') + (formal.has(x.code) ? ' · 入选' : ' · 观察')) : ''}
            ${cell('评分',num(x.score,1),x.score >= m.min_score ? 'amber' : '')}
            ${cell('参考价',num(x.price),'muted')}
            ${cell('最近报价',num(v.price) + '<small>' + esc(sourceTime(q?.quote_time || q?.time)) + '</small>',cls(v.change))}
            ${cell('涨幅',pct(v.change),cls(v.change))}
            ${cell('信号',(x.strategies || []).map(s => `<span class="chip">${esc(names[s] || s)}</span>`).join(' '),'l')}
          </tr>`;
        }).join('') || `<tr><td class="empty" colspan="${titles.length}">候选表中没有符合此筛选的记录</td></tr>`) + '</tbody>';
      $$('[data-c]', table).forEach(tr => tr.onclick = e => {
        if (!e.target.closest('.star')) go('anly',tr.dataset.c);
      });
    }
    paintCandidates();
    if (c.length) {
      cq = await api('quotes?codes=' + c.map(x => x.code).join(',')).catch(() => ({}));
      if (current() && table === $('#candT')) paintCandidates();
    }
  }
  // ------------------------------------------------------------------ 选股跟踪复盘
  async function renderTrack() {
    const box = $('#pkTrk'); box.innerHTML = '<div class="loading">计算跟踪数据</div>';
    let d; try { d = await api('track'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const sm = d.summary, VC = { '符合预期': 'u', '不符合': 'd', '一般': 'a', '跟踪中': '' };
    const grp = (title, arr) => `<table class="t"><tr><th class="l">${title}</th><th>样本</th><th>符合</th><th>不符合</th><th>3日均</th><th>超额</th></tr>${arr.map(x => `<tr><td class="l">${esc(x.key)}</td><td>${x.n}</td><td class="up">${num(x.hit * 100, 0)}%</td><td class="down">${num(x.miss * 100, 0)}%</td><td class="${cls(x.avg3)}">${x.avg3 == null ? '--' : pct(x.avg3)}</td><td class="${cls(x.alpha)}">${x.alpha == null ? '--' : pct(x.alpha)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无</td></tr>'}</table>`;
    const spark = p => { if (!p || !p.length) return ''; const w = 90, h = 22, mx = Math.max(...p.map(Math.abs), 1); const pts = [0, ...p].map((v, i) => `${(i / p.length * w).toFixed(1)},${(h / 2 - v / mx * (h / 2 - 2)).toFixed(1)}`).join(' ');
      return `<svg width="${w}" height="${h}"><line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="var(--line2)" stroke-dasharray="2 2"/><polyline points="${pts}" fill="none" stroke="${p[p.length - 1] >= 0 ? 'var(--up)' : 'var(--down)'}" stroke-width="1.5"/></svg>`; };
    box.innerHTML = `<div class="grid">
      ${panel('SUMMARY <small>近20天入选股跟踪</small>', `<div class="stat4"><div><div class="l">入选</div><div class="v">${sm.n}</div></div><div><div class="l">已出结果</div><div class="v">${sm.done}</div></div>
        <div><div class="l">符合预期</div><div class="v up">${sm.hit == null ? '--' : num(sm.hit * 100, 0) + '%'}</div></div><div><div class="l">不符合</div><div class="v down">${sm.miss == null ? '--' : num(sm.miss * 100, 0) + '%'}</div></div></div>
        <div class="hint" style="margin-top:6px">判定：先到止盈①、或3日涨≥2%、或3日跑赢大盘≥2% = 符合；先到止损、或3日跌≥2%且跑输大盘 = 不符合；不满3个交易日 = 跟踪中。</div>
        <div class="sep"></div><div class="hint">改进建议</div><ul class="why">${sm.advice.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        ${sm.fail_reasons.length ? `<div class="hint">不符合的常见原因</div><div class="row">${sm.fail_reasons.map(([k, n]) => `<span class="chip d">${esc(k)} ×${n}</span>`).join('')}</div>` : ''}`, { cls: 'c4' })}
      ${panel('BY TIER / SESSION <small>按级别、场次</small>', grp('级别', sm.by_tier) + '<div style="height:8px"></div>' + grp('场次', sm.by_session.map(x => ({ ...x, key: SESSION[x.key] || x.key }))), { cls: 'c4', np: true })}
      ${panel('BY STRATEGY <small>按主策略</small>', grp('策略', sm.by_strategy) + (sm.factor_diff.length ? `<div class="hint" style="padding:8px 10px 2px">因子：成功样本 vs 失败样本 选出时的平均分</div><table class="t">${sm.factor_diff.slice(0, 6).map(f => `<tr><td class="l">${f.label}</td><td class="up">${f.win}</td><td class="down">${f.loss}</td><td class="${cls(f.diff)}">${sgn(f.diff, 1)}</td></tr>`).join('')}</table>` : ''), { cls: 'c4', np: true })}
      ${panel('TRACK <small>逐只跟踪：走势、是否符合预期、为什么</small>', `<div class="scroll" style="max-height:70vh"><table class="t trk"><tr><th>日期</th><th class="l">股票</th><th>级别</th><th class="l">主策略</th><th>选出价</th><th>走势(10日)</th><th>1日</th><th>3日</th><th>超额</th><th>最大涨/跌</th><th>结论</th><th class="l hide-m">为什么</th><th class="rw"></th></tr>
        ${d.items.map(x => `<tr><td class="muted">${x.date.slice(5)}<br><small>${SESSION[x.session] || x.session}</small></td><td class="l click" data-c="${x.code}">${nameCell(x.name, x.code)}</td><td>${x.tier ? `<span class="tier t${x.tier}">${x.tier}</span>` : ''}</td>
          <td class="l">${esc(x.strategy || '--')}</td><td>${num(x.price)}</td><td>${spark(x.path)}</td><td class="${cls(x.r1)}">${x.r1 == null ? '--' : pct(x.r1)}</td><td class="${cls(x.r3)}">${x.r3 == null ? '--' : pct(x.r3)}</td>
          <td class="${cls(x.alpha)}">${x.alpha == null ? '--' : pct(x.alpha)}</td><td><span class="up">${x.max_up == null ? '--' : pct(x.max_up, 1)}</span><br><span class="down">${x.max_dn == null ? '' : pct(x.max_dn, 1)}</span></td>
          <td><span class="chip ${VC[x.verdict]}">${x.verdict}</span></td><td class="l hide-m why-cell">${x.why.map(w => `<div>· ${esc(w)}</div>`).join('') || '<span class="muted">数据积累中</span>'}</td>
          <td class="rw">${x.verdict !== '跟踪中' ? `<button class="btn sm" data-pr="${x.id}">AI复盘</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="13" class="empty">还没有入选记录</td></tr>'}</table></div>`, { cls: 'c12', np: true })}
    </div>`;
    box.querySelectorAll('[data-c]').forEach(e => e.onclick = () => go('anly', e.dataset.c));
    box.querySelectorAll('[data-pr]').forEach(b => b.onclick = async () => { b.disabled = true; b.textContent = '复盘中…'; try { mdModal('AI 选股复盘', await api('ai/pick', { id: +b.dataset.pr })); } catch (e) { toast(e.message, 1); } b.disabled = false; b.textContent = 'AI复盘'; });
  }
  async function watchPick() {
    clearInterval(S.timers.pick);
    const tick = async () => {
      const st = await api('picks/state').catch(() => null); const el = $('#pickProg'); if (!st || !el) return;
      if (st.running) { el.innerHTML = `<div class="hint mono" style="margin-top:8px">${esc(st.stage)} ${st.progress}/${st.total || '?'}</div><div class="prog"><i style="width:${st.total ? st.progress / st.total * 100 : 5}%"></i></div>`; $('#runPick').disabled = true; }
      else { if ($('#runPick').disabled) { $('#runPick').disabled = false; el.innerHTML = st.error ? `<div class="up">失败：${esc(st.error)}</div>` : ''; S.run = null; loadRuns(); clearInterval(S.timers.pick); } }
    };
    tick(); S.timers.pick = setInterval(tick, 1000);
  }

  // ================================================================== F3 个股
  // ================================================================== F3 自选（列表）
  const ACT_CLS = { up: 'u', down: 'd', amber: 'a', neutral: '' };
  async function renderWatch() {
    $('#p-anly').innerHTML = `<div class="grid">${panel('WATCHLIST <small>自选股 · 只用于我的模拟盘和个人分析，AI自动盘不参考</small>', `
      <div class="row" style="margin-bottom:8px"><span class="rw" style="position:relative;flex:1;max-width:340px"><input class="in" id="wl2Add" placeholder="搜索名称 / 代码 / 拼音首字母，回车加入自选" autocomplete="off" style="width:100%"><div class="suggest" id="wl2Sug" style="top:30px;left:0;right:auto;min-width:240px"></div></span>
        <span class="sp"></span><span class="hint mono" id="wlTime"></span><button class="btn sm rw" id="wlRun">全部重新分析</button></div>
      <div class="scroll"><table class="t wlt" id="wlTable"><tr><td class="loading">载入</td></tr></table></div>
      <p class="hint">每个交易日自动分析三次：盘前 9:05、盘中每 30 分钟、盘后 15:10；盘中每 2 分钟检查做T信号。点任意一行看个股行情和当日信号。</p>`, { cls: 'c12' })}</div>`;
    if (!STATIC) bindWlSearch('wl2Add', 'wl2Sug');
    const rb = $('#wlRun'); if (rb) rb.onclick = async () => { rb.disabled = true; rb.textContent = '分析中…'; try { const r = await api('watch/run', {}); toast(`已分析 ${r.ok} 只`); await loadWatchSig(); } catch (e) { toast(e.message, 1); } rb.disabled = false; rb.textContent = '全部重新分析'; };
    await loadWatchSig();
    clearInterval(S.timers.wl); S.timers.wl = setInterval(() => { if (S.page !== 'anly' || S.anlyCode) return clearInterval(S.timers.wl); drawWatch(); }, 3000);
    clearInterval(S.timers.wls); S.timers.wls = setInterval(() => { if (S.page === 'anly' && !S.anlyCode) loadWatchSig(); else clearInterval(S.timers.wls); }, 60000);
  }
  async function loadWatchSig() { try { S.wsig = Object.fromEntries((await api('watch/signals')).map(x => [x.code, x])); } catch { S.wsig = {}; } drawWatch(); }
  function drawWatch() {
    const t = $('#wlTable'); if (!t || !S.ov) return;
    const mine = {}; ((S.ov.accounts.me || {}).positions || []).forEach(p => mine[p.code] = p);
    const PH = { pre: '盘前', intra: '盘中', post: '盘后' };
    const old = {}; t.querySelectorAll('tr[data-c]').forEach(tr => old[tr.dataset.c] = +tr.dataset.p);
    t.innerHTML = `<tr><th class="hide-m">#</th><th class="l">名称 / 代码</th><th>现价</th><th>涨幅</th><th class="hide-m">涨跌</th><th class="hide-m">量比</th><th class="hide-m">换手</th><th class="hide-m">成交额</th><th class="l">今日信号</th><th class="hide-m">评分</th><th class="hide-m">我的持仓</th><th class="rw hide-m"></th></tr>` +
      (S.ov.watchlist.length ? S.ov.watchlist.map((q, i) => { const g = (S.wsig || {})[q.code], m = mine[q.code];
        return `<tr class="click" data-c="${q.code}" data-p="${q.price || 0}"><td class="muted hide-m">${i + 1}</td><td class="l">${nameCell(q.name || '--', q.code)}</td>
        <td class="${cls(q.pct)} ${old[q.code] && q.price !== old[q.code] ? (q.price > old[q.code] ? 'flash-up' : 'flash-down') : ''}">${num(q.price)}</td><td class="${cls(q.pct)}"><b>${pct(q.pct)}</b></td><td class="hide-m ${cls(q.chg)}">${sgn(q.chg)}</td>
        <td class="hide-m ${q.vr > 2 ? 'amber' : ''}">${num(q.vr)}</td><td class="hide-m">${num(q.turnover)}%</td><td class="hide-m">${money(q.amount)}</td>
        <td class="l">${g ? `<span class="chip ${ACT_CLS[g.tone] || ''}">${esc(g.action)}</span> <small class="muted sigt">${PH[g.phase] || ''} ${esc((g.time || '').slice(11, 16))}</small>` : '<span class="muted">--</span>'}</td>
        <td class="hide-m amber">${g ? num(g.score, 0) : '--'}</td><td class="hide-m">${m ? `${m.qty}股 <span class="${cls(m.pnl_pct)}">${pct(m.pnl_pct)}</span>` : '<span class="muted">-</span>'}</td>
        <td class="rw hide-m"><button class="btn sm" data-up="${q.code}" title="置顶">↑</button> <button class="btn sm" data-rm="${q.code}" title="移出">×</button></td></tr>`; }).join('')
        : '<tr><td colspan="12" class="empty">还没有自选股，在上面搜索添加</td></tr>');
    t.querySelectorAll('tr[data-c]').forEach(tr => tr.onclick = e => { if (e.target.closest('button')) return; go('anly', tr.dataset.c); });
    t.querySelectorAll('[data-up]').forEach(b => b.onclick = async () => { await api('watchlist', { code: b.dataset.up, op: 'move', dir: 'top' }); await poll(); drawWatch(); });
    t.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { await api('watchlist', { code: b.dataset.rm, op: 'remove' }); await poll(); drawWatch(); });
    const tm = $('#wlTime'); if (tm) tm.textContent = '行情 ' + (S.ov.time || '').slice(11, 19);
  }

  // ------------------------------------------------------------------ 个股：今日信号卡 / 五档
  async function loadSig(code, phase) {
    const box = $('#sigBox'); if (!box) return;
    let r = null;
    try { r = await api('watch/signal?code=' + code); } catch { }
    if (!box.isConnected) return;
    let d = r && (phase ? r.phases?.[phase] : r.latest);
    if ((!d || d.code !== code) && !STATIC) { try { d = await api('watch/plan', { code }); r = { latest: d, phases: { [d.phase]: d } }; } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; } }
    if (!box.isConnected) return;
    if (!d || d.code !== code) { box.innerHTML = '<div class="empty">公开版暂无这只股票的当日信号（电脑连上后可用）</div>'; return; }
    const PH = { pre: '盘前计划', intra: '盘中', post: '盘后总结' };
    $('#sigPh').innerHTML = Object.keys(PH).filter(k => r.phases && r.phases[k]).map(k => `<button data-ph="${k}" class="${k === d.phase ? 'on' : ''}">${PH[k]}</button>`).join('');
    $$('#sigPh button').forEach(b => b.onclick = () => loadSig(code, b.dataset.ph));
    const L = d.levels || {}, tone = { up: 'var(--up)', down: 'var(--down)', amber: 'var(--amber)', neutral: 'var(--muted)' };
    const lv = (k, v, c) => `<div><div class="l">${k}</div><div class="v ${c || ''}">${v == null ? '--' : Array.isArray(v) ? v.map(x => num(x)).join('~') : num(v)}</div></div>`;
    box.className = '';
    box.innerHTML = `<div class="sigcard"><div class="sigact" style="border-color:${tone[d.tone]};color:${tone[d.tone]}"><b>${esc(d.action === '做T' ? '旧规则观察' : d.action)}</b><small>旧版参考 · ${esc(PH[d.phase] || '')} ${esc((d.time || '').slice(11, 16))}${d.lite ? '<br>手机本地计算' : ''}</small></div>
      <div class="sigmain"><p style="margin:0 0 6px">${esc(d.summary)}</p>
        ${d.position ? `<div class="hint mono">我的持仓 ${d.position.qty} 股（可卖 ${d.position.avail}）· 成本 ${d.position.cost} · 浮盈 <b class="${cls(d.position.pnl_pct)}">${pct(d.position.pnl_pct)}</b></div>` : '<div class="hint">未持有（「我的模拟盘」）</div>'}
        <div class="plan siglv">${lv('买入区', L.buy_zone)}${lv('旧规则低位参考', L.t_low, 'up')}${lv('旧规则高位参考', L.t_high, 'down')}${lv('止损', L.stop, 'down')}${lv('止盈①', L.target1, 'up')}${lv('止盈②', L.target2, 'up')}${lv('枢轴 P', L.pivot)}${lv('VWAP 均价', L.vwap)}</div>
        <div class="hint mono">R1 ${num(L.r1)} · S1 ${num(L.s1)} · R2 ${num(L.r2)} · S2 ${num(L.s2)} · VWAP ${num(L.vwap)} · 5分RSI ${num(L.rsi5, 0)} · ATR ${num(L.atr, 3)}</div></div>
      <div class="siglist"><div class="hint">旧日线价位和触发记录仅供背景参考，日内新信号见监控。</div>${d.signals.map(x => `<div class="sg"><span class="lab" style="color:${tone[x.tone] || 'var(--text)'}">${esc(x.label)}</span><b class="mono">${x.price == null ? '' : num(x.price)}</b><div class="hint">${esc(x.why)}</div></div>`).join('')}
        <div class="hint" style="margin-top:4px">${esc(d.t_note || '')}</div></div></div>`;
  }
  function drawOB(q) {
    const el = $('#obBox'); if (!el) return;
    if (!q || !q.bids || !q.asks || !q.bids.length) { el.innerHTML = '<div class="empty">暂无五档数据</div>'; return; }
    const sb = q.bids.reduce((s, x) => s + (x[1] || 0), 0), sa = q.asks.reduce((s, x) => s + (x[1] || 0), 0);
    const mx = Math.max(1, ...q.bids.map(x => x[1] || 0), ...q.asks.map(x => x[1] || 0));
    const wb = sb + sa ? (sb - sa) / (sb + sa) * 100 : 0, io = (q.outer || 0) + (q.inner || 0), strength = io ? q.outer / io * 100 : null;
    const row = (lab, x, side) => `<tr><td class="l muted">${lab}</td><td class="${cls((x[0] || 0) - (q.prev || 0))}">${x[0] ? num(x[0]) : '--'}</td><td class="r">${x[1] || ''}</td><td class="obbar"><i style="width:${(x[1] || 0) / mx * 100}%;background:${side === 'b' ? 'var(--up)' : 'var(--down)'}"></i></td></tr>`;
    el.innerHTML = `<table class="t ob">${[...q.asks].slice(0, 5).reverse().map((x, i) => row('卖' + (5 - i), x, 's')).join('')}
      <tr class="obmid"><td class="l">现价</td><td class="${cls(q.pct)}"><b>${num(q.price)}</b></td><td colspan="2" class="${cls(q.pct)}">${pct(q.pct)}</td></tr>
      ${q.bids.slice(0, 5).map((x, i) => row('买' + (i + 1), x, 'b')).join('')}</table>
      <dl class="kv obkv"><dt>委比</dt><dd class="${cls(wb)}">${sgn(wb)}%</dd><dt>委差</dt><dd class="${cls(sb - sa)}">${sb - sa} 手</dd>
        <dt>外盘（主动买）</dt><dd class="up">${money((q.outer || 0) * 100)}股</dd><dt>内盘（主动卖）</dt><dd class="down">${money((q.inner || 0) * 100)}股</dd>
        <dt>买卖强度</dt><dd class="${strength == null ? '' : strength >= 50 ? 'up' : 'down'}">${strength == null ? '--' : num(strength, 1) + '% 买方'}</dd><dt>量比</dt><dd>${num(q.vr)}</dd>
        <dt>换手</dt><dd>${num(q.turnover)}%</dd><dt>振幅</dt><dd>${num(q.amp)}%</dd><dt>均价</dt><dd>${num(q.avg)}</dd><dt>成交额</dt><dd>${money(q.amount)}</dd></dl>
      ${strength != null ? `<div class="iobar"><i style="width:${strength}%"></i></div><div class="hint mono" style="display:flex;justify-content:space-between"><span>外盘 ${num(strength, 0)}%</span><span>内盘 ${num(100 - strength, 0)}%</span></div>` : ''}`;
  }

  function decisionSignals(fusion) {
    return Object.values(fusion.routes).map(x => `<div class="row"><b>${esc(x.label)}</b><span class="chip">${esc(x.branch)}</span><span>${esc(x.verdict)}</span></div><ul class="why"><li>触发：${esc(x.trigger)}</li><li>持有：${esc(x.hold)}</li><li>失效：${esc(x.invalidation)}</li><li>结构：${esc(x.structure_evidence.join('；'))}</li></ul>`).join('');
  }
  function decisionRating(fusion) {
    const rows=Object.values(fusion.routes), primary=rows.find(r=>r.confirmed_target && ['exit','take_profit'].includes(r.state)) ||
      rows.find(r=>r.confirmed_target) || rows.find(r=>r.eligible) || rows[0];
    if(primary.state==='exit' && !primary.confirmed_target)return '不符合路线条件';
    return {exit:'退出',take_profit:'兑现',participate:'条件确认',track:'持续跟踪',await_target:'待确认目标',watch:'观察'}[primary.state] || '观察';
  }
  function openDecisionTargets(a) {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box">${panel('研究目标确认', Object.values(a.fusion.routes).map(x => {
      const p = x.proposal, old = x.confirmed_target;
      return `<b>${esc(x.label)}</b><p>${old ? '已确认：' + num(old.target_zone[0]) + '～' + num(old.target_zone[1]) + ' · 失效位 ' + num(old.stop) + ' · ' + esc(old.confirmed_at) : '尚未确认目标'}</p>` +
        (p ? `<p>新提案：${num(p.target_zone[0])}～${num(p.target_zone[1])} · 失效位 ${num(p.stop)}</p><p>${esc(p.reason)}</p><p>${esc(p.invalidation)}</p><p class="hint">${esc(x.verdict)}；${esc(x.structure_evidence.join('；'))}</p><button class="btn pri" data-confirm-route="${x.route}">确认此研究目标</button>` : '<p class="hint">缺少已核对价格口径或有效的上下方中枢边界，暂不编造目标。</p>');
    }).join('<div class="sep"></div>') + '<p class="hint">仅保存研究目标；不下单、不视作持仓。新确认保留旧版本。</p><button class="btn" id="decisionClose">关闭</button>')}</div>`;
    document.body.appendChild(m); $('#decisionClose', m).onclick = () => m.remove();
    $$('[data-confirm-route]',m).forEach(button => button.onclick = async () => {
      const x = a.fusion.routes[button.dataset.confirmRoute]; button.disabled = true;
      try { const saved = await api('decision/confirm', {code:a.code, route:x.route, proposal_id:x.proposal.id, source_request_id:a.fusion.cloud_request_id, previous_id:x.confirmed_target?.id || null});
        x.confirmed_target = saved; toast('研究目标已确认，原版本保留'); m.remove(); if (S.anly === a) renderAnly(a.code);
      } catch(e) { toast(e.message,1); button.disabled = false; }
    });
  }
  function clearStockReport() {
    clearInterval(S.timers.anly);
    S.anly = null; S.anlyCode = null;
    $('#stock-report').replaceChildren();
  }
  async function renderAnly(code) {
    if (S.page !== 'forecast' || !/^(sh|sz)\d{6}$/.test(code || '')) return;
    clearStockReport();
    S.anlyCode = code;
    S.lastCode = code;
    const report = document.createElement('div');
    $('#stock-report').appendChild(report);
    const active = () => S.page === 'forecast' && S.anlyCode === code && report.isConnected;
    report.innerHTML = `<div class="loading" role="status">正在完整分析 ${short(code)}</div>`;
    let a;
    try {
      a = await api('analyze?code=' + code);
      if (a?.code !== code) throw new Error('返回结果与当前股票不匹配');
    } catch (e) {
      if (!active()) return;
      const index = STATIC ? await staticIndex() : '';
      if (active()) report.innerHTML = `<div class="empty">完整分析暂不可用 · ${esc(e.message)}</div>` + index;
      return;
    }
    if (!active()) return;
    S.anly = a;
    window.ForecastUI.useAnalysis(a);
    const q = a.quote, pl = a.plan, mf = a.main_force;
    const comment = S.priv?.ai?.comments?.[a.code];
    const ring = (v, col) => `<div class="ring"><svg width="96" height="96"><circle cx="48" cy="48" r="42" fill="none" stroke="var(--line)" stroke-width="7"/><circle cx="48" cy="48" r="42" fill="none" stroke="${col}" stroke-width="7" stroke-dasharray="${(v / 100 * 264).toFixed(1)} 264" style="filter:drop-shadow(0 0 6px ${col})"/></svg><b style="color:${col}">${num(v, 0)}</b></div>`;
    const tone = { buy: 'var(--up)', watch_buy: 'var(--amber)', hold: 'var(--muted)', reduce: 'var(--down)', avoid: 'var(--down)' }[a.tone];
    const mfc = mf.tone === 'up' ? 'up' : mf.tone === 'down' ? 'down' : 'amber';
    const maxF = Math.max(...a.flows.map(f => Math.abs(f.main)), 1);
    const inWl = S.ov && S.ov.watchlist.some(w => w.code === a.code);
    report.innerHTML = `<div class="grid">
      <div class="panel c12"><div class="qhead"><button class="btn sm" onclick="location.hash='anly'" title="返回自选列表">‹ 自选</button><span class="nm">${esc(a.name)}</span><span class="mono muted">${a.code.toUpperCase()}</span>
        <span class="px ${cls(q.pct)}" id="aPx">${num(q.price)}</span><span class="ch ${cls(q.pct)}" id="aCh">${sgn(q.chg)} ${pct(q.pct)}</span><span class="sp"></span>
        <span class="hint mono" id="aQuoteTime">行情时点 ${esc(sourceTime(q.quote_time || q.time))}</span>${Object.hasOwn(a,'breadth_asof') ? `<span class="hint mono">大盘广度 ${a.breadth_asof ? esc(sourceTime(a.breadth_asof)) : '待同步'}</span>` : ''}<button class="btn rw" id="aWl">${inWl ? '已自选' : '+ 自选'}</button><button class="btn buy rw" id="aBuy">模拟买入</button><button class="btn sell rw" id="aSell">模拟卖出</button><button class="btn rw" id="aBt">回测</button></div>
        <div class="qgrid"><div><span>今开</span>${num(q.open)}</div><div><span>最高</span><b class="up">${num(q.high)}</b></div><div><span>最低</span><b class="down">${num(q.low)}</b></div><div><span>昨收</span>${num(q.prev)}</div>
          <div><span>量比</span>${num(q.vr)}</div><div><span>换手</span>${num(q.turnover)}%</div><div><span>成交额</span>${money(q.amount)}</div><div><span>大单净额（来源口径）</span><b class="${cls(q.main_net)}">${money(q.main_net)}</b></div>
          <div><span>市盈</span>${num(q.pe, 1)}</div><div><span>市净</span>${num(q.pb)}</div><div><span>总市值</span>${num(q.mcap, 0)}亿</div><div><span>流通</span>${num(q.fmcap, 0)}亿</div>
          <div><span>涨停</span>${num(q.up_limit)}</div><div><span>跌停</span>${num(q.dn_limit)}</div><div><span>大盘</span>${esc(a.regime.state)}${a.market && a.market.label ? ` · <b class="${a.market.risk_off ? 'down' : 'amber'}">${esc(a.market.label)}</b>` : ''}</div><div class="${a.sector ? 'click' : ''}" id="aSec"><span>行业</span>${a.sector ? `${esc(a.sector.name)} <b style="color:${secCol(a.sector.score)}">${num(a.sector.score, 0)}</b><small class="muted"> ${a.sector.rank}/${a.sector.total}</small>` : '--'}</div></div></div>
      ${panel('SIGNAL <small>今日信号 · 进出场 / 做T / 止盈止损 / 加减仓</small>', '<div id="sigBox" class="loading">载入</div>', { cls: 'c12', right: '<div class="seg" id="sigPh"></div><button class="btn sm rw" id="sigRe">重新分析</button>' })}
      <div class="panel c8"><div class="chartbar"><div class="seg" id="chPer">${[['i', '分时'], ['day', '日K'], ['week', '周K'], ['month', '月K'], ['m60', '60分'], ['m30', '30分'], ['m15', '15分'], ['m5', '5分']].map(([k, t]) => `<button data-p="${k}" class="${k === 'day' ? 'on' : ''}">${t}</button>`).join('')}</div>
          <div class="seg" id="chMain"><button data-m="ma" class="on">均线</button><button data-m="boll">BOLL</button></div>
          <div class="seg" id="chSub">${['macd', 'kdj', 'rsi', 'obv', 'wr', 'cci', 'bias'].map(k => `<button data-s="${k}" class="${k === 'macd' ? 'on' : ''}">${k.toUpperCase()}</button>`).join('')}</div></div>
        <div class="chartbar" style="border-top:0;padding-top:0"><span class="hint">均线</span>${[5, 10, 20, 30, 60, 120, 250].map(k => `<label class="hint"><input type="checkbox" data-ma="${k}"> ${k}</label>`).join('')}
          <span class="sp"></span><label class="hint"><input type="checkbox" id="chPlan" checked> 交易计划</label><label class="hint"><input type="checkbox" id="chReg"> 回归通道</label><label class="hint"><input type="checkbox" id="chChips" checked> 筹码</label></div>
        <div class="legend" id="chLg" style="padding:4px 10px;min-height:22px"></div><div class="chartbox"><canvas id="chK"></canvas></div>
        <div class="hint mono" id="chSrc" style="padding:3px 10px 6px"></div></div>
      <div class="c4" style="display:flex;flex-direction:column;gap:10px">
        ${panel('ORDER BOOK <small>五档 · 内外盘 · 委比</small>', '<div id="obBox"></div>', { np: false })}
        ${panel('VERDICT <small>综合结论</small>', `<div class="big-score">${ring(a.score, tone)}<div><div class="rating" style="color:${tone}">${esc(a.rating)}</div>
          <div class="hint mono" style="margin-top:6px">因子 ${num(a.fscore, 0)} · 策略 ${num(a.sscore, 0)}</div><div class="hint mono">${a.prob_src === 'model' ? '模型估计3日毛收益&gt;1%的概率' : '经验分（未经概率校准）'} <b class="amber">${a.prob_src === 'model' ? probability(a.prob) : a.prob == null ? '--' : num(a.prob*100,0)+'分'}</b></div></div></div>
          <p id="aDecisionAdvice" style="margin:10px 0 0">${esc(a.advice)}</p>${a.prob_src !== 'model' ? '<p class="hint" style="margin:4px 0 0">经验分没有胜率含义。模型标签和验证状态以对应批次回执为准。</p>' : ''}`)}
        ${panel('PLAN <small>交易计划</small>', `<div class="plan" style="margin-top:0"><div><div class="l">买入区间</div><div class="v">${num(pl.buy_zone[0])}~${num(pl.buy_zone[1])}</div></div>
            <div><div class="l">止损</div><div class="v down">${num(pl.stop)}</div><div class="p down">${pct(pl.stop_pct, 1)}</div></div>
            <div><div class="l">${a.fusion ? '目标下沿' : '止盈①'}</div><div class="v up" id="aTarget" ${a.fusion ? 'role="button" tabindex="0" aria-label="查看并确认研究目标"' : ''}>${num(pl.target1)}</div><div class="p up">${pct(pl.target1_pct, 1)}</div></div>
            <div><div class="l">${a.fusion ? '目标上沿' : '止盈②'}</div><div class="v up">${num(pl.target2)}</div><div class="p up">${pct(pl.target2_pct, 1)}</div></div></div>
          <div class="row hint mono"><span>盈亏比 <b class="amber">${num(pl.rr, 1)}</b></span><span>ATR ${num(pl.atr, 2)}</span><span>${a.fusion ? '持有：逻辑与结构持续有效' : '最长持有 ' + pl.hold_days + ' 天'}</span></div>
          <div class="row hint mono" style="margin-top:4px"><span>支撑 <b class="down">${pl.supports.map(x => num(x)).join(' / ') || '--'}</b></span><span>压力 <b class="up">${pl.resistances.map(x => num(x)).join(' / ') || '--'}</b></span></div>
          <ul class="why">${pl.rules.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`)}
      </div>
      ${panel('SMART MONEY <small>量价解释假设 · ' + (mf.has_flow ? '资金流+量价' : '仅量价') + '</small>', `<div class="mf"><div class="row"><span class="lab ${mfc}">${esc(mf.label)}</span><span class="sp"></span>${mf.main5_yi != null ? `<span class="mono hint">5日 <b class="${cls(mf.main5_yi)}">${sgn(mf.main5_yi)}亿</b> · 10日 <b class="${cls(mf.main10_yi)}">${sgn(mf.main10_yi)}亿</b> · 20日 <b class="${cls(mf.main20_yi)}">${sgn(mf.main20_yi)}亿</b></span>` : ''}</div>
          <p style="margin:6px 0">${esc(mf.desc)}</p>
          ${mf.phases ? `<div class="phases">${mf.phases.map(ph => `<span class="${ph === mf.phase ? 'on' : ''}">${ph}</span>`).join('<i>›</i>')}</div>` : ''}
          ${(mf.tags || []).map(t => `<div class="fbar" title="${esc(t.why)}"><span style="width:auto">${esc(t.label)}</span><div class="bar"><i style="width:${t.score}%;background:${t.tone === 'up' ? 'var(--up)' : t.tone === 'down' ? 'var(--down)' : 'var(--amber)'}"></i></div><span class="mono">${t.score}</span></div><div class="hint" style="margin:-3px 0 4px">${esc(t.why)}</div>`).join('')}
          <ul class="why">${mf.evidence.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
          ${a.flows.length ? `<div class="flowbars">${a.flows.map(f => `<div title="${f.date} ${money(f.main)}"><i style="${f.main >= 0 ? `bottom:50%;height:${(f.main / maxF * 50).toFixed(1)}%;background:var(--up)` : `top:50%;height:${(-f.main / maxF * 50).toFixed(1)}%;background:var(--down)`}"></i></div>`).join('')}</div>
          <div class="hint mono" style="display:flex;justify-content:space-between"><span>${a.flows[0].date.slice(5)}</span><span>近20日大单净额（来源口径）</span><span>${a.flows[a.flows.length - 1].date.slice(5)}</span></div>` : ''}`, { cls: 'c4' })}
      ${panel('FACTORS <small>多维度因子</small>', a.factors.map(f => `<div class="fbar" title="${esc(f.explain + '\n公式：' + (f.formula || ''))}"><span>${f.label}</span><div class="bar"><em></em><i style="width:${f.score}%;background:${f.score >= 60 ? 'var(--up)' : f.score < 40 ? 'var(--down)' : 'var(--amber)'}"></i></div><span class="mono">${num(f.score, 0)}</span></div>`).join('') +
        `<div class="hint" style="margin-top:6px">每根条 = 0~100 分，中线 = 50。权重 v${a.weights_ver}，会随实战结果自动迭代（见「迭代」页）。</div>
          <details class="fx"><summary>查看全部公式</summary>${a.factors.map(f => `<div><b>${f.label}</b>（权重 ${num(f.weight * 100, 1)}%）：<code>${esc(f.formula || '')}</code></div>`).join('')}<div><b>综合</b>：<code>${esc(a.composite || '')}</code></div></details>`, { cls: 'c4' })}
      ${panel('SIGNALS <small>策略信号</small>', (a.signals.length ? a.signals.map(s => `<div style="margin-bottom:8px"><div class="row"><span class="chip a">${esc(s.name)}</span><span class="mono hint">置信度 ${num(s.conf * 100, 0)}% · 权重 ${num(s.weight, 2)}</span></div><div style="margin-top:3px">${esc(s.why)}</div><div class="hint">${esc(a.strategy_desc[s.id])}</div>${a.strategy_formula && a.strategy_formula[s.id] ? `<code class="fxl">${esc(a.strategy_formula[s.id])}</code>` : ''}</div>`).join('')
        : '<div class="empty" style="padding:12px">当前没有触发任何买点策略</div>') +
        `<div class="sep"></div><div class="hint">看多理由</div><ul class="why">${a.reasons.map(x => `<li>${esc(x)}</li>`).join('') || '<li>暂无明显优势</li>'}</ul>
         <div class="hint">风险提示</div><ul class="why risk">${a.risks.map(x => `<li>${esc(x)}</li>`).join('') || '<li>暂无明显风险项</li>'}</ul>`, { cls: 'c4' })}
      ${a.models ? panel('MODELS <small>数学模型 · 回归 / 均值回归 / Hurst / 波动率 / 凯利</small>', `<ul class="why">${a.models.summary.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
          <div class="stat4" style="margin-top:8px"><div><div class="l">期望值 EV</div><div class="v ${cls(a.models.kelly.ev)}">${sgn(a.models.kelly.ev)}R</div></div><div><div class="l">凯利仓位</div><div class="v">${num(a.models.kelly.full, 0)}%</div></div>
            <div><div class="l">仓位口径</div><div class="v muted">待独立验证</div></div><div><div class="l">3日毛收益&gt;1%标签</div><div class="v">${a.prob_src === 'model' ? probability(a.prob) : '--'}</div></div></div>
          ${a.chips ? `<div class="sep"></div><div class="row hint mono"><span>筹码：获利盘 <b class="amber">${a.chips.profit_ratio}%</b></span><span>平均成本 <b>${a.chips.avg_cost}</b></span><span>筹码峰 ${a.chips.peak}</span><span>90%集中度 ${a.chips.c90}%（${a.chips.range90.join('~')}）</span>${a.chips.estimated ? '<span>（流通股本未知，换手按估算）</span>' : ''}</div>` : ''}
          <details class="fx"><summary>查看模型公式</summary>${Object.entries(a.models.formulas).map(([k, v]) => `<div><code>${esc(v)}</code></div>`).join('')}</details>`, { cls: 'c8' }) : ''}
      ${STATIC ? (comment ? panel('AI <small>AI 点评 · 电脑端生成</small>', md(comment.content) + `<div class="hint mono">${esc(comment.created)}</div>`, { cls: 'c12' }) : '') : panel('AI <small>AI 点评 · ' + esc(S.aiStatus?.cfg?.model || '未配置') + '</small>', '<div id="aiCmt" class="hint">载入中…</div>', { cls: 'c8', right: '<button class="btn sm" id="aiCmtGo">生成 / 刷新</button>' })}
      ${STATIC ? '' : panel('NEWS <small>公告与新闻</small>', '<div id="aiNews" class="scroll" style="max-height:330px"><div class="loading">抓取中</div></div>', { cls: 'c4', np: true })}
      ${STATIC ? '' : panel('ASK <small>问 AI 关于这只股票</small>', `<div class="row"><input class="in" id="aiQ" style="flex:1" placeholder="例如：现在缩量回调，适合低吸吗？止损为什么设在这里？"><button class="btn pri" id="aiQGo">提问</button></div><div id="aiA" style="margin-top:8px"></div>`, { cls: 'c12' })}
      ${panel('LEARN <small>学习要点 · 这只股票教会你什么</small>', a.lessons.map(x => `<div class="lesson">${esc(x)}</div>`).join(''), { cls: 'c12' })}
    </div>`;
    if (!STATIC) loadAiStock(a, report);
    drawOB(q);
    if (a.fusion) {
      $('#sigBox').innerHTML = decisionSignals(a.fusion); $('#sigBox').className = '';
      $('#aTarget').onclick = () => openDecisionTargets(a);
      $('#aTarget').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDecisionTargets(a); } };
    } else loadSig(a.code);
    const sr = $('#sigRe'); if (sr) sr.onclick = async () => { sr.disabled = true; try { if (a.fusion) { await renderAnly(a.code); } else { await api('watch/plan', { code: a.code }); if (active()) await loadSig(a.code); } toast('已重新分析'); } catch (e) { toast(e.message, 1); } sr.disabled = false; };
    const st = { p: 'day', main: 'ma', sub: 'macd' };
    let maSel = (lsGet('aq5_ma') || '5,10,20,60').split(',').map(Number);
    $$('[data-ma]', report).forEach(c => { c.checked = maSel.includes(+c.dataset.ma); c.onchange = () => { maSel = $$('[data-ma]', report).filter(x => x.checked).map(x => +x.dataset.ma); lsSet('aq5_ma', maSel.join(',')); if (S.kchart) S.kchart.setMA(maSel); }; });
    const ov = () => {
      if (!$('#chPlan').checked || st.p !== 'day') return [];
      if (!a.fusion) return [{zone:pl.buy_zone,fill:`rgba(${Charts.C.accRGB},.07)`},{price:pl.stop,color:Charts.C.down,label:'止损'},
        {price:pl.target1,color:Charts.C.up,label:'止盈①'},{price:pl.target2,color:'#ff8a8a',label:'止盈②'}];
      const basis=a.fusion.chart_basis, ref=a.fusion.chart_reference;
      const bar=kDay?.rows?.find(r => r.date.slice(0,10) === ref?.source_time?.slice(0,10));
      if (!basis?.verified || !bar || !Number.isFinite(ref?.price) || Math.abs(bar.close-ref.price)>.02) return [];
      const levels=[[pl.stop,Charts.C.down,'失效位'],[pl.target1,Charts.C.up,'目标下沿'],[pl.target2,'#ff8a8a','目标上沿']]
        .filter(([p])=>a.fusion.chart_plan_compatible && Number.isFinite(p)).map(([p,color,label])=>({price:p*basis.a+basis.b,color,label}));
      return [...(a.fusion.chart_centers||[]).map(c=>({zone:[c.low,c.high],fill:`rgba(${Charts.C.accRGB},.07)`})),...levels];
    };
    const regLines = () => { const m = a.models; if (!$('#chReg').checked || st.p !== 'day' || !m || !m.reg_line) return [];
      const k = Math.exp(2 * m.reg.sd); return [{ values: m.reg_line, color: Charts.C.white, dash: [4, 3] }, { values: m.reg_line.map(x => x * k), color: '#ff8a8a', dash: [2, 3] }, { values: m.reg_line.map(x => x / k), color: '#7cfc7c', dash: [2, 3] }]; };
    let kDay = null;
    const loadChart = async () => {
      const box = $('.chartbox', report); box.innerHTML = '<canvas id="chK"></canvas>';
      const canvas = $('#chK', report);
      const current = () => active() && box.firstElementChild === canvas;
      try {
        if (st.p === 'i') { S.kchart = null; S.ichart = new Charts.Intraday(canvas, $('#chLg')); const d = await api('intraday?code=' + a.code); if (current()) { S.ichart.setData(d); $('#chSrc').textContent = d.source ? '数据源：' + d.source : ''; } return; }
        S.ichart = null; S.kchart = new Charts.KChart($('#chK'), $('#chLg')); S.kchart.maN = maSel; S.kchart.main = st.main; S.kchart.sub = st.sub;
        const k = st.p === 'day' ? (kDay = kDay || await api(`kline?code=${a.code}&n=400`)) : await api(`kline?code=${a.code}&n=${st.p === 'month' ? 200 : 320}&period=${st.p}`);
        if (!current()) return;
        S.kchart.chips = st.p === 'day' ? a.chips : null; S.kchart.showChips = $('#chChips').checked;
        S.kchart.setData(k.rows); S.kchart.setOverlays(ov()); S.kchart.setLines(regLines());
        $('#chSrc').textContent = '数据源：' + (k.source || '本地缓存（腾讯/同花顺/东财/新浪 自动切换）') + (a.cross_check && a.cross_check.note ? ' · 校验：' + a.cross_check.note : '');
      } catch (e) { if (current()) box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    };
    await loadChart();
    if (!active()) return;
    $('#chPlan').onchange = () => S.kchart && S.kchart.setOverlays(ov());
    $('#chReg').onchange = () => S.kchart && S.kchart.setLines(regLines());
    $('#chChips').onchange = () => { if (S.kchart) { S.kchart.showChips = $('#chChips').checked; S.kchart.draw(); } };
    $$('#chPer button').forEach(b => b.onclick = () => { st.p = b.dataset.p; $$('#chPer button').forEach(x => x.classList.toggle('on', x === b)); loadChart(); });
    $$('#chMain button').forEach(b => b.onclick = () => { st.main = b.dataset.m; $$('#chMain button').forEach(x => x.classList.toggle('on', x === b)); if (S.kchart) S.kchart.setMain(st.main); });
    $$('#chSub button').forEach(b => b.onclick = () => { st.sub = b.dataset.s; $$('#chSub button').forEach(x => x.classList.toggle('on', x === b)); if (S.kchart) S.kchart.setSub(st.sub); });
    $('#aBuy').onclick = () => openOrder({ code: a.code, name: a.name, price: q.price, stop: pl.stop, target1: pl.target1, target2: pl.target2 });
    $('#aSell').onclick = () => openOrder({ code: a.code, name: a.name, price: q.price, side: 'sell' });
    $('#aBt').onclick = () => { S.btCode = a.code; go('bt'); };
    if (a.sector) $('#aSec').onclick = () => openSector(a.sector.code);
    $('#aWl').onclick = async () => { await api('watchlist', { code: a.code, op: inWl ? 'remove' : 'add' }); toast(inWl ? '已移出自选' : '已加入自选'); await poll(); if (active()) renderAnly(a.code); };
    clearInterval(S.timers.anly);
    S.timers.anly = setInterval(async () => {
      if (!active()) return;
      try { const r = await api('quotes?codes=' + a.code); const x = r[a.code]; if (!active() || !x) return; if (x.bids?.length) drawOB(x);
        $('#aQuoteTime').textContent = '行情时点 ' + sourceTime(x.quote_time || x.time);
        $('#aPx').textContent = num(x.price); $('#aPx').className = 'px ' + cls(x.pct); $('#aCh').textContent = x.chg == null ? pct(x.pct) : `${sgn(x.chg)} ${pct(x.pct)}`; $('#aCh').className = 'ch ' + cls(x.pct);
        if (a.fusion && !STATIC) { const f = await api('decision/status?code=' + a.code); if (active()) { a.fusion = f; $('#sigBox').innerHTML = decisionSignals(f); $('#aDecisionAdvice').textContent = Object.values(f.routes).map(r => r.label + '：' + r.verdict).join('；'); $('.rating', report).textContent = decisionRating(f); } }
        if (active() && S.ichart && S.ov?.phase === 'trading') {
          const chart = S.ichart, d = await api('intraday?code=' + a.code);
          if (active() && S.ichart === chart) chart.setData(d);
        }
      } catch { }
    }, 5000);
  }

  async function staticIndex() {
    const idx = await sj('analysis/index.json').catch(() => []);
    if (!idx.length) return '';
    return panel('PUBLIC <small>公开版可查看的个股</small>', `<table class="t"><tr><th>股票</th><th>评分</th><th>评级</th><th>分析时间</th></tr>${idx.map(x => `<tr class="click" data-c="${x.code}"><td>${nameCell(x.name, x.code)}</td><td class="amber">${num(x.score, 1)}</td><td>${esc(x.rating)}</td><td class="muted">${esc(x.time)}</td></tr>`).join('')}</table>`, { np: true })
      .replace('<table', '<table onclick="var t=event.target.closest(\'[data-c]\');if(t)location.hash=\'anly/\'+t.dataset.c"');
  }

  async function loadAiLearn(L) {
    const st = await aiStatus();
    if (!$('#aiRev')) return;
    const ready = st && st.ready;
    const showRev = r => { $('#aiRev').className = ''; $('#aiRev').innerHTML = r && r.content ? md(r.content) + `<div class="hint mono">${esc(r.date)} · ${esc(r.model || '')}</div>` : '<div class="hint">还没有复盘。收盘后 15:40 自动生成，或点「立即生成」。</div>'; };
    if (!ready) $('#aiRev').innerHTML = '配置 AI 接口后可用（设置 → 密钥保险箱 / AI 接口）。'; else showRev(st.review);
    $('#aiRevSel').innerHTML = (st && st.reviews || []).map(r => `<option value="${r.id}">${r.date}</option>`).join('');
    $('#aiRevSel').onchange = async e => showRev(await api('ai/note?id=' + e.target.value));
    $('#aiRevGo').onclick = async () => { $('#aiRev').innerHTML = '<div class="loading">AI 写复盘中</div>'; try { showRev(await api('ai/review', {})); } catch (e) { $('#aiRev').innerHTML = `<div class="up">${esc(e.message)}</div>`; } };
    const lab = L.labels;
    const showSug = r => {
      if (!r || !r.meta || !r.meta.weights) { $('#aiSug').innerHTML = '<p>AI 会读因子 IC、策略胜率和成绩单，提出一组新权重。系统先在<b class="amber">最近 30% 时间段的样本外数据</b>上验证：前 10 名股票之后 3 日平均收益要比现在高 0.05% 以上、胜率不变差，才算通过；最后由你决定是否采用。</p>'; return; }
      const m = r.meta;
      $('#aiSug').className = '';
      $('#aiSug').innerHTML = `<div class="row"><span class="chip ${m.passed ? 'u' : ''}">${m.passed ? '验证通过' : '未通过验证'}</span><span class="hint mono">${esc(r.created)}</span></div>
        <p>${esc(m.reason)}</p>
        <table class="t"><tr><th>因子</th><th>现在</th><th>建议</th></tr>${Object.keys(m.weights).map(k => `<tr><td>${lab[k] || k}</td><td>${num(m.old[k] * 100, 1)}%</td><td class="${cls(m.weights[k] - m.old[k])}">${num(m.weights[k] * 100, 1)}%</td></tr>`).join('')}</table>
        <div class="hint mono" style="margin-top:6px">样本外（${esc(m.cut)} 之后）前10名3日：现在 均${m.test_base.avg ?? '--'}% 胜${m.test_base.win != null ? num(m.test_base.win * 100, 0) : '--'}% → 建议 均${m.test_new.avg ?? '--'}% 胜${m.test_new.win != null ? num(m.test_new.win * 100, 0) : '--'}%</div>
        ${m.passed ? '<div class="row" style="margin-top:8px"><span class="sp"></span><button class="btn pri" id="aiAdopt">采用这组权重</button></div>' : ''}`;
      const ad = $('#aiAdopt'); if (ad) ad.onclick = async () => { if (!confirm('采用后下一次选股就会用新权重，确定？')) return; await api('ai/adopt', {}); toast('已采用，记入迭代历史'); renderLearn(); };
    };
    showSug(st && st.suggest);
    $('#aiSugGo').onclick = async () => { $('#aiSug').innerHTML = '<div class="loading">AI 分析中，并在样本外回测验证</div>'; try { showSug(await api('ai/suggest', {})); } catch (e) { $('#aiSug').innerHTML = `<div class="up">${esc(e.message)}</div>`; } };
  }
  async function aiStatus() { try { S.aiStatus = await api('ai/status'); } catch { S.aiStatus = null; } return S.aiStatus; }
  async function loadAiStock(a, report) {
    const st = S.aiStatus || await aiStatus();
    if (!report.isConnected) return;
    const box = $('#aiCmt', report);
    const showCmt = c => { box.className = '';
      box.innerHTML = c && c.content ? md(c.content) + `<div class="hint mono" style="margin-top:6px">${esc(c.model || '')} · ${esc(c.created || '')}</div>` : '<div class="hint">还没有今天的 AI 点评，点右上角「生成」。</div>'; };
    if (!st || !st.ready) { box.innerHTML = '还没有配置 AI 接口。到「设置 → 密钥保险箱」填 DeepSeek Key，再到「AI 接口」点「测试连接」。'; }
    else { try { showCmt(await api('ai/comment?cached=1&code=' + a.code)); } catch (e) { box.textContent = e.message; } }
    if (!report.isConnected) return;
    const b = $('#aiCmtGo', report);
    b.onclick = async () => { b.disabled = true; b.textContent = 'AI 思考中…';
      try { showCmt(await api('ai/comment?refresh=1&code=' + a.code)); } catch (e) { toast(e.message, 1); } b.disabled = false; b.textContent = '生成 / 刷新'; };
    const input = $('#aiQ', report), answer = $('#aiA', report), ask = $('#aiQGo', report);
    ask.onclick = async () => { const q = input.value.trim(); if (!q) return; answer.innerHTML = '<div class="loading">AI 思考中</div>';
      try { const r = await api('ai/ask', { code: a.code, question: q }); answer.innerHTML = md(r.answer); } catch (e) { answer.innerHTML = `<div class="up">${esc(e.message)}</div>`; } };
    input.onkeydown = e => { if (e.key === 'Enter') ask.click(); };
    const news = $('#aiNews', report);
    try {
      const ns = await api('ai/news?code=' + a.code);
      news.innerHTML = ns.length ? ns.map(n => `<div class="ev"><div class="tm">${esc(n.date.slice(5, 10))}<br><span class="${n.kind === '公告' ? 'amber' : 'cyan'}">${n.kind}</span></div><div><a href="${esc(n.url)}" target="_blank" rel="noopener" class="tt" style="color:var(--text)">${esc(n.title)}</a><div class="bd">${esc(n.source)}</div></div></div>`).join('') : '<div class="empty">没有抓到公告或新闻</div>';
    } catch (e) { news.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  // ------------------------------------------------------------------ 下单弹窗
  function openOrder(o) {
    const emo = (S.settings && S.settings.emotions) || ['逻辑驱动', '计划内', '跟随系统', '追涨', '抄底', '恐慌', '贪心', '跟风'];
    const side = o.side || 'buy';
    const m = document.createElement('div'); m.className = 'modal';
    const cash = S.ov ? S.ov.accounts.me.cash : 0;
    const suggest = o.price ? Math.max(100, Math.floor(Math.min(cash * 0.2, cash) / o.price / 100) * 100) : 100;
    m.innerHTML = `<div class="box">${panel(`ORDER <small>${esc(o.name || '')} ${short(o.code)}</small>`, `
      <div class="ticket">
        <label>方向<div class="seg" id="oSide"><button data-v="buy" class="${side === 'buy' ? 'on' : ''}">买入</button><button data-v="sell" class="${side === 'sell' ? 'on' : ''}">卖出</button></div></label>
        <label>账户<select class="in" id="oAcct"><option value="me">我的模拟盘</option></select></label>
        <label>类型<select class="in" id="oKind"><option value="market">市价（现价+滑点）</option><option value="limit">限价</option></select></label>
        <label>价格<input class="in" id="oPrice" value="${o.price ?? ''}" inputmode="decimal"></label>
        <label>数量（股）<input class="in" id="oQty" value="${side === 'buy' ? suggest : (o.qty || 100)}" inputmode="numeric"></label>
        <label>可用资金<div class="mono" style="height:28px;line-height:28px">${yuan(cash)}</div></label>
        <label>止损价<input class="in" id="oStop" value="${o.stop ?? ''}"></label>
        <label>止盈① / ②<div class="row" style="flex-wrap:nowrap"><input class="in" id="oT1" value="${o.target1 ?? ''}" style="width:50%"><input class="in" id="oT2" value="${o.target2 ?? ''}" style="width:50%"></div></label>
        <label class="full"><span><input type="checkbox" id="oAuto" checked> 到价自动执行止损/止盈（推荐：帮你守纪律）</span></label>
        <label>下单心态<select class="in" id="oEmo">${emo.map(e => `<option>${e}</option>`).join('')}</select></label>
        <label>理由<input class="in" id="oWhy" placeholder="为什么买/卖？" value="${o.pick_id ? '系统选股' : ''}"></label>
      </div>
      <p class="hint">A股规则：100股一手、T+1（今天买明天才能卖）、涨停买不进/跌停卖不出、佣金万2.5最低5元、卖出印花税0.05%。非交易时间下单会挂起，开盘后自动成交。</p>
      <div id="oAi"></div>
      <div class="row"><button class="btn rw" id="oChk" title="让 AI 按你的规矩、仓位和行情检查这笔单">AI 检查</button><span class="sp"></span><button class="btn" id="oCancel">取消</button><button class="btn pri" id="oOk">确认下单</button></div>`)}</div>`;
    document.body.appendChild(m);
    let sd = side;
    $$('#oSide button', m).forEach(b => b.onclick = () => { sd = b.dataset.v; $$('#oSide button', m).forEach(x => x.classList.toggle('on', x === b)); });
    m.onclick = e => { if (e.target === m) m.remove(); };
    $('#oCancel', m).onclick = () => m.remove();
    $('#oChk', m).onclick = async () => {
      const box = $('#oAi', m), b = $('#oChk', m); b.disabled = true; box.innerHTML = '<div class="loading">AI 检查中</div>';
      try {
        const r = await api('ai/check', { code: o.code, side: sd, qty: +$('#oQty', m).value, price: $('#oPrice', m).value });
        const c = { '通过': 'd', '谨慎': 'a', '不建议': 'u' }[r.verdict] || 'a';
        box.innerHTML = `<div class="aichk"><div class="row"><span class="chip ${c}">${esc(r.verdict)}</span><span class="hint">${esc(r.tip)}</span></div>
          <ul class="why">${r.points.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
          <div class="row hint mono"><span>建议仓位 <b class="amber">${esc(r.position || '--')}</b></span><span>AI 止损 <b class="down">${r.stop ? num(r.stop) : '--'}</b></span><span>系统止损 <b class="down">${num(r.system.stop)}</b></span>${r.stop ? '<span class="sp"></span><button class="btn sm" id="oUseStop">用 AI 止损</button>' : ''}</div></div>`;
        const us = $('#oUseStop', m); if (us) us.onclick = () => { $('#oStop', m).value = r.stop; toast('已填入 AI 建议的止损价'); };
      } catch (e) { box.innerHTML = `<div class="up">${esc(e.message)}</div>`; }
      b.disabled = false;
    };
    $('#oOk', m).onclick = async () => {
      try {
        const r = await api('sim/order', { acct: $('#oAcct', m).value, code: o.code, side: sd, qty: +$('#oQty', m).value, kind: $('#oKind', m).value,
          price: $('#oPrice', m).value, stop: $('#oStop', m).value, target1: $('#oT1', m).value, target2: $('#oT2', m).value,
          emotion: $('#oEmo', m).value, reason: $('#oWhy', m).value, pick_id: o.pick_id, auto: $('#oAuto', m).checked });
        toast(r.message || '已提交'); m.remove(); poll(); if (S.page === 'sim') renderSim();
      } catch (e) { toast(e.message, 1); }
    };
  }

  // ================================================================== F4 模拟盘
  const acctSeg = () => `<div class="seg rw pv" id="acctSeg"><button data-a="me" class="${S.acct === 'me' ? 'on' : ''}">我的模拟盘</button><button data-a="ai" class="${S.acct === 'ai' ? 'on' : ''}">AI自动盘</button>${STATIC && !S.priv ? '' : `<button data-a="plan" class="${S.acct === 'plan' ? 'on' : ''}">计划模拟</button>`}</div>`;
  const bindSimAccounts = () => $$('#acctSeg button').forEach(b => b.onclick = () => {
    S.acct = b.dataset.a; S.planEdit = false; renderSim();
  });
  async function renderSim({ refresh = false } = {}) {
    if (STATIC && !S.priv) S.acct = 'ai';
    const acct = S.acct;
    let P = null;
    if (S.acct === 'plan') {
      P = await api('plan').catch(e => ({ error: e.message }));
      if (S.page !== 'sim' || S.acct !== acct) return;
      if (P.error) return planError(P.error);
      if (!P.exists || S.planEdit) {
        if (refresh && canWrite()) return;
        return canWrite() ? planSetup(P) : planInitialSnapshot(P);
      }
    }
    const a = P ? P.account : await api('sim?acct=' + acct).catch(e => ({ error: e.message }));
    if (S.page !== 'sim' || S.acct !== acct) return;
    if (a.error) {
      if (!refresh) $('#p-sim').innerHTML = `<div class="empty">${esc(a.error)}</div>`;
      return;
    }
    const st = a.stats;
    $('#p-sim').innerHTML = `<div class="grid">
      <div class="panel c12"><div class="ph"><h3>SIM <small>模拟盘</small></h3><div class="r">${acctSeg()}
        ${P ? '<button class="btn sm" id="simReset">初始状态</button>' : '<span class="rw row"><input class="in" id="simCode" placeholder="代码" style="width:90px;height:22px"><button class="btn sm buy" id="simNew">下单</button><button class="btn sm" id="simReset">重置</button></span>'}</div></div>
        <div class="summary"><div><div class="l">总资产</div><div class="v">${yuan(shownEquity(a))}</div></div><div><div class="l">可用现金</div><div class="v">${yuan(a.cash)}</div></div>
          <div><div class="l">持仓市值</div><div class="v">${yuan(a.market_value)}</div></div><div><div class="l">今日盈亏</div><div class="v">${dayPnl(a)}</div></div>
          <div><div class="l">累计盈亏</div><div class="v ${cls(a.total_pnl)}">${sgn(a.total_pnl)}</div></div><div><div class="l">${P ? '录入成本收益率' : '累计收益率'}</div><div class="v ${cls(a.total_pct)}">${pct(a.total_pct)}</div></div></div>
         ${accountingNote(a)}
        ${a.margin ? `<div class="summary" style="border-top:1px solid var(--line)"><div><div class="l">多头市值</div><div class="v">${yuan(a.margin.long_mv)}</div></div><div><div class="l">融券市值（空头）</div><div class="v down">${yuan(a.margin.short_mv)}</div></div>
          <div><div class="l">融资负债</div><div class="v ${a.margin.borrowed ? 'down' : ''}">${yuan(a.margin.borrowed)}</div></div><div><div class="l">杠杆（总敞口/净资产）</div><div class="v">${a.margin.leverage == null ? '--' : num(a.margin.leverage) + ' 倍'}</div></div>
          <div><div class="l">维持担保比例</div><div class="v ${a.margin.maint_ratio != null && a.margin.maint_ratio < 1.5 ? 'down' : ''}">${a.margin.maint_ratio == null ? '--' : num(a.margin.maint_ratio * 100, 0) + '%'}</div></div><div><div class="l">净资产</div><div class="v">${yuan(a.margin.equity)}</div></div></div>` : ''}
        ${S.acct === 'ai' ? '<div class="pb" id="hfBox"><div class="loading">载入</div></div>' : ''}${P ? planBox(P, a) : ''}</div>
      ${panel('POSITIONS <small>持仓</small>', a.positions.length ? `<div class="scroll"><table class="t"><tr><th>股票</th><th>数量/可卖</th><th>成本</th><th>现价</th><th>盈亏</th><th>止损</th><th>止盈①</th><th class="hide-m">持有</th><th></th></tr>
        ${a.positions.map(p => `<tr><td class="click" data-c="${p.code}">${p.side === 'short' ? '<span class="chip d">空</span> ' : S.acct === 'ai' ? '<span class="chip u">多</span> ' : ''}${nameCell(p.name, p.code)}</td><td>${p.qty}/<span class="muted">${p.avail}</span></td><td>${num(p.cost, 3)}</td><td class="${cls(p.pct)}">${num(p.price)}</td>
          <td class="${cls(p.pnl)}">${sgn(p.pnl)}<br><small>${pct(p.pnl_pct)}</small></td><td class="down">${num(p.stop)}<br><small>${pct(p.to_stop, 1)}</small></td><td class="up">${num(p.target1)}<br><small>${pct(p.to_target, 1)}</small></td>
          <td class="hide-m">${p.hold_days}天${p.auto ? '<br><small class="amber">自动</small>' : ''}</td><td><button class="btn sm rw" data-ed="${p.code}">改</button> <button class="btn sm sell rw" data-sl='${esc(JSON.stringify({ code: p.code, name: p.name, price: p.price, side: 'sell', qty: p.avail }))}'>卖</button></td></tr>`).join('')}</table></div>` : '<div class="empty">空仓</div>', { cls: 'c8', np: !!a.positions.length, right: S.acct === 'me' ? `<button class="btn sm ${STATIC ? '' : 'rw'}" id="aiHold">AI 持仓体检</button>` : '' })}
      ${panel('STATS <small>交易统计</small>', `${st.cost_note ? `<p class="hint" data-nc="1">${esc(st.cost_note)}</p>` : ''}<dl class="kv"><dt>平仓次数</dt><dd>${st.sells}</dd><dt>胜率</dt><dd class="amber">${st.win_rate == null ? '--' : num(st.win_rate * 100, 1) + '%'}</dd>
        <dt>平均盈利</dt><dd class="up">${num(st.avg_win)}</dd><dt>平均亏损</dt><dd class="down">${num(st.avg_loss)}</dd><dt>盈亏比(PF)</dt><dd>${num(st.profit_factor)}</dd>
        <dt>最大回撤</dt><dd class="down">${num(st.max_dd)}%</dd><dt>平均持有</dt><dd>${st.avg_hold ?? '--'} 天</dd><dt>累计手续费</dt><dd>${num(st.fees)}</dd></dl>
        <div class="sep"></div><div class="hint">按下单心态统计（找出让你亏钱的情绪）</div>
        <table class="t"><tr><th>心态</th><th>次数</th><th>胜率</th><th>盈亏</th></tr>${Object.entries(st.by_emotion).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.n}</td><td>${num(v.win / v.n * 100, 0)}%</td><td class="${cls(v.pnl)}">${sgn(v.pnl)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">暂无平仓记录</td></tr>'}</table>`, { cls: 'c4' })}
      ${panel('EQUITY <small>资产曲线（每日收盘记录）</small>', '<div style="height:220px;position:relative"><canvas id="eqC" style="position:absolute;inset:0;width:100%;height:100%"></canvas></div>', { cls: 'c6', nofold: true })}
      ${panel('ORDERS <small>委托</small>', `<div class="scroll" style="max-height:240px"><table class="t"><tr><th>时间</th><th class="l">股票</th><th>方向</th><th>数量</th><th>成交价</th><th>状态</th><th></th></tr>
        ${a.orders.map(o => `<tr><td class="muted">${o.created.slice(5, 16)}</td><td class="l">${esc(o.name)}</td><td class="${o.side === 'buy' ? 'up' : 'down'}">${o.side === 'buy' ? '买' : '卖'}${o.kind === 'limit' ? '(限' + num(o.price) + ')' : ''}</td><td>${o.qty}</td><td>${num(o.fill_price)}</td>
          <td>${{ pending: '<span class="amber">挂单</span>', filled: '成交', cancelled: '<span class="muted">已撤</span>', rejected: '<span class="up">废单</span>' }[o.status] || o.status}</td><td>${o.status === 'pending' ? `<button class="btn sm" data-cx="${o.id}">撤</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">暂无</td></tr>'}</table></div>`, { cls: 'c6', np: true })}
      ${panel('TRADES <small>成交记录 · 复盘</small>', `<div class="scroll" style="max-height:360px"><table class="t"><tr><th>时间</th><th class="l">股票</th><th>方向</th><th>数量</th><th>价格</th><th>盈亏</th><th class="l hide-m">理由 / 心态</th><th></th></tr>
        ${a.trades.map(t => `<tr><td class="muted">${t.time.slice(5, 16)}</td><td class="l click" data-c="${t.code}">${esc(t.name)}</td><td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? '买入' : '卖出'}</td><td>${t.qty}</td><td>${num(t.price)}</td>
          <td class="${cls(t.pnl)}">${t.pnl == null ? '' : sgn(t.pnl)}</td><td class="l hide-m nm">${esc(t.reason || '')} <span class="chip">${esc(t.emotion || '')}</span></td>
          <td>${S.acct === 'me' && t.side === 'sell' && (!STATIC || (S.priv && S.priv.ai && S.priv.ai.trades[t.id])) ? `<button class="btn sm" data-tr="${t.id}">AI复盘</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">暂无</td></tr>'}</table></div>`, { cls: 'c12', np: true })}
    </div>`;
    bindSimAccounts();
    if (S.acct === 'ai') loadHF(a);
    if (P) bindPlan(P);
    $$('#p-sim [data-tr]').forEach(b => b.onclick = async () => {
      if (STATIC) return mdModal('AI 交易复盘', S.priv.ai.trades[b.dataset.tr]);
      b.disabled = true; b.textContent = '复盘中…';
      try { mdModal('AI 交易复盘', await api('ai/trade', { id: +b.dataset.tr })); } catch (e) { toast(e.message, 1); }
      b.disabled = false; b.textContent = 'AI复盘';
    });
    const ah = $('#aiHold'); if (ah) ah.onclick = async () => {
      if (STATIC) { const n = S.priv && S.priv.ai && S.priv.ai.holdings; return n ? mdModal('AI 持仓体检', n) : toast('电脑端还没有生成过持仓体检', 1); }
      ah.disabled = true; ah.textContent = '体检中…';
      try { mdModal('AI 持仓体检', await api('ai/holdings', {})); } catch (e) { toast(e.message, 1); }
      ah.disabled = false; ah.textContent = 'AI 持仓体检';
    };
    $$('#p-sim [data-c]').forEach(e => e.onclick = () => go('anly', e.dataset.c));
    $$('#p-sim [data-sl]').forEach(b => b.onclick = () => { const o = JSON.parse(b.dataset.sl); if (S.acct !== 'me') return toast(S.acct === 'plan' ? '计划模拟由 AI 按策略操作' : 'AI自动盘由系统按计划操作', 1); openOrder(o); });
    $$('#p-sim [data-cx]').forEach(b => b.onclick = async () => { await api('sim/cancel', { id: +b.dataset.cx }); renderSim(); });
    $$('#p-sim [data-ed]').forEach(b => b.onclick = () => editExit(a.positions.find(p => p.code === b.dataset.ed)));
    if ($('#simNew')) $('#simNew').onclick = async () => {
      if (S.acct === 'ai') return toast('AI自动盘由系统按计划操作，请切换到「我的模拟盘」', 1);
      const v = $('#simCode').value.trim(); if (!v) return toast('先输入股票代码', 1);
      try { const r = await api('search?q=' + encodeURIComponent(v)); if (!r.length) throw new Error('找不到该股票');
        const an = await api('analyze?code=' + r[0].code); const p = an.plan;
        openOrder({ code: an.code, name: an.name, price: an.quote.price, stop: p.stop, target1: p.target1, target2: p.target2 });
      } catch (e) { toast(e.message, 1); }
    };
    $('#simReset').onclick = async () => { if (P) { S.planEdit = true; return renderSim(); } if (!confirm(`确定把「${a.name}」重置为初始资金？所有持仓和记录会清空。`)) return; await api('sim/reset', { acct: S.acct }); toast('已重置'); renderSim(); };
    const eq = a.equity_curve;
    Charts.lines($('#eqC'), eq.map(e => e.date), [{ values: eq.map(e => e.equity), color: Charts.C.amber, width: 1.6 }], { base: a.init, fmt: v => (v / 1e4).toFixed(2) + '万' });
  }
  // ---- 计划模拟：设定初始资金、开局买入、初始持仓；AI 按初始条件自己选策略
  function planError(msg) {
    const old = /not found|404/i.test(msg);
    $('#p-sim').innerHTML = `<div class="grid"><div class="panel c12"><div class="ph"><h3>SIM <small>模拟盘</small></h3><div class="r">${acctSeg()}</div></div></div>
      ${panel('PLAN <small>计划模拟</small>', old ? `<div class="empty"><b>电脑上运行的引擎还是旧版本，没有「计划模拟」功能</b><br><br>网页已经是 5.1，但引擎要重启一次才会加载新代码（大约 10 秒）。<br><br>
          <button class="btn pri rw" id="plRestart">立即重启引擎</button><br><br><small class="muted">也可以双击 stop.cmd 再双击 launch.cmd</small></div>` : `<div class="empty">${esc(msg)}</div>`, { cls: 'c12', nofold: true })}</div>`;
    bindSimAccounts();
    const rb = $('#plRestart'); if (rb) rb.onclick = async () => {
      rb.disabled = true; rb.textContent = '重启中…';
      try { await api('admin/restart', {}); } catch (e) { if (/本机/.test(e.message)) { rb.disabled = false; rb.textContent = '立即重启引擎'; return toast('只能在电脑本机重启：请在电脑上打开页面点这个按钮，或双击 stop.cmd 再双击 launch.cmd', 1); } }
      for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 2000)); try { const p = await api('plan'); if (p && !p.error) { toast('引擎已重启，计划模拟可以用了'); return renderSim(); } } catch { } }
      rb.disabled = false; rb.textContent = '立即重启引擎'; toast('重启后还没连上，请稍等再刷新，或手动双击 launch.cmd', 1);
    };
  }
  function planBox(P, a) {
    const mo = Object.entries(P.modes).map(([k, m]) => `<option value="${k}" ${P.cfg.mode === k ? 'selected' : ''}>锁定：${esc(m.name)}</option>`).join('');
    const pend = P.pending || [];
    const enabled = P.active && P.auto_trade !== false;
    const waitingToBuild = enabled && P.cfg.mode === 't_trade' && !a.positions.length && !pend.some(o => o.side === 'buy');
    return `<div class="pb" id="planBox"><div class="row"><span class="hint">当前策略</span><span class="chip a" style="font-size:13px">${esc(P.mode_name || '选择中…')}</span>
        <span class="chip">${P.cfg.mode === 'auto' ? 'AI 自选' : '锁定 ' + esc(P.modes[P.cfg.mode]?.name || P.cfg.mode)}</span><span class="chip">风格 ${esc(P.cfg.risk)}</span>${enabled ? '' : `<span class="chip d">${P.active ? '自动交易未开启' : '已暂停'}</span>`}<span class="sp"></span>
        <select class="in rw" id="plModeSel" style="width:auto;height:24px"><option value="auto" ${P.cfg.mode === 'auto' ? 'selected' : ''}>策略：AI 自选</option>${mo}</select>
        <button class="btn sm rw" id="plToggle">${enabled ? '暂停' : P.active ? '开启自动交易' : '恢复'}</button></div>
      ${P.static_time ? `<div class="hint" style="margin-bottom:4px">${esc(privateStatus(P.static_time, P.static_refresh_failed))}。从「初始状态」连接电脑后可编辑或调整策略。</div>` : ''}
      ${waitingToBuild ? '<div class="hint">当前空仓。等竞价或尾盘出现合格 A/B 级候选，风控允许时先建一只股票，再继续持仓做T。</div>' : ''}
      <div class="hint" style="margin-top:4px">${esc(P.reason || 'AI 正在分析持仓和大盘，几秒后刷新就能看到它选的策略…')}${P.updated ? ` <span class="mono">（${esc(P.updated.slice(5, 16))}）</span>` : ''}</div>
      ${pend.length ? `<div class="row hint" style="margin-top:4px"><span class="amber">待成交</span>${pend.map(o => `<span class="chip">${esc(o.name)} ${o.side === 'buy' ? '买' : '卖'} ${o.qty} 股</span>`).join('')}<span>非交易时间下的单，开盘后按 A 股规则自动成交</span></div>` : ''}
      ${planReturns(P, a)}
      <div class="modechips" style="margin-top:6px">${Object.entries(P.stats).map(([k, s]) => `<span class="chip ${k === P.mode ? 'on' : ''}">${esc(s.name)} · ${s.n} 笔平仓${s.win == null ? '' : ' · 胜率 ' + num(s.win * 100, 0) + '%'}${s.n ? ' · ' + sgn(s.pnl, 0) : ''}</span>`).join('')}</div>
      ${P.history.length ? `<details class="fx"><summary>策略切换记录（${P.history.length}）</summary>${P.history.map(h => `<div style="font-size:12px;margin:4px 0"><span class="mono">${esc(h.time.slice(5, 16))}</span> ${esc(h.from ? P.modes[h.from].name : '开始')} → <b>${esc(P.modes[h.to].name)}</b><div class="hint">${esc(h.reason)}</div></div>`).join('')}</details>` : ''}
      <details class="note"><summary>AI 怎么选策略</summary><div class="hint">${Object.values(P.modes).map(m => `<b>${esc(m.name)}</b>：${esc(m.desc)}`).join('<br>')}<br>每天开盘、大盘立场变化、每次选股前都会重新判断；某个策略在本计划已平仓 ≥5 笔且胜率 &lt;35% 时自动降级到更稳的策略。计划模拟盘按真实 A 股规则：T+1、100 股一手、不融资融券、涨跌停限制、真实手续费。「一直不动」= 初始持仓和开局买入的股票一直拿着、现金不动的对照收益。</div></details></div>`;
  }
  function bindPlan(P) {
    const ms = $('#plModeSel'); if (ms) ms.onchange = async () => { try { const r = await api('plan/mode', { mode: ms.value }); toast('策略：' + (P.modes[r.mode] ? P.modes[r.mode].name : '已更新')); } catch (e) { toast(e.message, 1); } renderSim(); };
    const tg = $('#plToggle'); if (tg) tg.onclick = async () => {
      const pause = P.active && P.auto_trade !== false;
      if (pause && !confirm('暂停后 AI 停止交易及到价止损止盈，持仓和记录保留。确定暂停？')) return;
      try { await api(pause ? 'plan/stop' : 'plan/resume', {}); } catch (e) { toast(e.message, 1); }
      renderSim();
    };
    if (!STATIC && (!P.mode || !P.reason)) setTimeout(() => { if (S.page === 'sim' && S.acct === 'plan' && !S.planEdit) renderSim(); }, 6000);  // 刚建立：等 AI 选完策略自动刷新
  }
  function planInitialSnapshot(P) {
    const c = P.cfg || {};
    const buys = (c.buys || []).map(x => `${x.name || x.code} ${x.amount ? yuan(x.amount) + ' 元' : x.qty + ' 股'}`).join('、');
    const holds = (c.holdings || []).map(x => `${x.name || x.code} ${x.qty} 股 · 成本 ${num(x.cost)}`).join('、');
    $('#p-sim').innerHTML = `<div class="grid"><div class="panel c12"><div class="ph"><h3>SIM <small>模拟盘</small></h3><div class="r">${acctSeg()}</div></div></div>
      ${panel('PLAN <small>初始状态</small>', `${P.exists ? `<dl class="kv"><dt>初始资金</dt><dd>${yuan(c.cash)} 元</dd>
        <dt>开局买入</dt><dd>${esc(buys || '无')}</dd><dt>初始持仓</dt><dd>${esc(holds || '无')}</dd>
        <dt>风格与策略</dt><dd>${esc(c.risk || '均衡')} · ${esc(P.modes?.[c.mode]?.name || 'AI 自选')}</dd></dl>` : '<p>尚未设定计划模拟盘</p>'}
        <p class="hint">${esc(privateStatus(P.static_time, P.static_refresh_failed))}。连接正在运行的电脑引擎后可设置初始资金、开局买入和初始持仓。</p>
        <div class="row"><span class="sp"></span>${P.exists ? '<button class="btn" id="plCancel">返回</button>' : ''}<button class="btn pri" id="plConnect">连接电脑编辑</button></div>`, { cls: 'c12', nofold: true })}</div>`;
    bindSimAccounts();
    const cancel = $('#plCancel'); if (cancel) cancel.onclick = () => { S.planEdit = false; renderSim(); };
    const connect = $('#plConnect');
    connect.onclick = async () => {
      connect.disabled = true;
      try {
        if (!S.privateSession?.remote?.url) await api('overview').catch(() => {});
        if (!S.privateSession?.remote?.url) return toast('电脑端启动引擎并开启远程连接后可在这里编辑', 1);
        if (await connectRemote(true) && S.page === 'sim' && S.acct === 'plan') renderSim();
      } finally { connect.disabled = false; }
    };
  }
  function planSetup(P) {
    const c = (P.exists && P.cfg) || {};
    const RISKD = { '稳健': '单票 12%，最多 5 只', '均衡': '单票 18%，最多 6 只', '积极': '单票 25%，最多 8 只' };
    let risk = c.risk || '均衡';
    const mo = Object.entries(P.modes).map(([k, m]) => `<option value="${k}" ${c.mode === k ? 'selected' : ''}>锁定：${esc(m.name)} — ${esc(m.desc)}</option>`).join('');
    $('#p-sim').innerHTML = `<div class="grid"><div class="panel c12"><div class="ph"><h3>SIM <small>模拟盘</small></h3><div class="r">${acctSeg()}</div></div></div>
      ${panel('PLAN <small>初始状态 · 设置计划模拟</small>', `
        <div class="plstep"><b>① 资金与风格</b></div>
        <div class="planform">
          <label>初始资金（元）<input class="in" id="plCash" inputmode="decimal" value="${c.cash ?? 500000}">
            <span class="row" style="margin-top:4px">${[100000, 300000, 500000, 1000000].map(v => `<button class="btn sm" data-cash="${v}" type="button">${v / 1e4} 万</button>`).join('')}</span></label>
          <label>风格<div class="seg" id="plRisk">${P.risks.map(r => `<button type="button" data-r="${r}" class="${r === risk ? 'on' : ''}">${r}</button>`).join('')}</div><span class="hint" id="plRiskD">${RISKD[risk]}</span></label>
          <label class="full">策略<select class="in" id="plMode"><option value="auto">AI 根据初始条件自己选（推荐）</option>${mo}</select></label>
        </div>
        <div class="plstep"><b>② 开局买入</b><span class="hint">开始时用初始资金买入，按金额或股数，自动按整手（100 股）下单</span><span class="sp"></span><button class="btn sm" id="plAddB" type="button">+ 添加股票</button></div>
        <div class="planrows" id="plBuys"></div>
        <div class="plstep"><b>③ 初始持仓</b><span class="hint">你已经拿着的股票：不占初始资金，填数量和成本价（成本不填按现价）</span><span class="sp"></span><button class="btn sm" id="plImport" type="button">从我的模拟盘导入</button><button class="btn sm" id="plAddH" type="button">+ 添加持仓</button></div>
        <div class="planrows" id="plHolds"></div>
        <div class="plstep"><b>④ 预览</b><span class="hint">按现价估算，AI 会先选什么策略</span></div>
        <div id="plPrev" class="hint">填好后这里会显示资金合计和 AI 的策略预判</div>
        <p class="hint" style="margin-top:8px">开始计划会开启此计划的自动交易，按 A 股 T+1、整手和涨跌停规则模拟撮合。锁定「持仓做T」且空仓时，风控允许才从合格 A/B 级候选中建一只股票。${P.exists ? '<b class="down">重新设定会清空当前计划模拟盘的持仓和记录。</b>' : ''}</p>
        <div class="row"><span class="sp"></span>${P.exists ? '<button class="btn" id="plCancel" type="button">取消</button>' : ''}<button class="btn pri" id="plGo" type="button">开始计划模拟</button></div>`, { cls: 'c12', nofold: true })}</div>`;
    bindSimAccounts();
    $$('[data-cash]').forEach(b => b.onclick = () => { $('#plCash').value = b.dataset.cash; prev(); });
    $$('#plRisk button').forEach(b => b.onclick = () => { risk = b.dataset.r; $$('#plRisk button').forEach(x => x.classList.toggle('on', x === b)); $('#plRiskD').textContent = RISKD[risk]; prev(); });
    $('#plMode').onchange = () => prev(); $('#plCash').oninput = () => prev();
    const codeIn = x => `<span class="plcode"><input class="in" data-f="code" placeholder="代码 / 名称 / 拼音" autocomplete="off" value="${esc(x.name || x.code || '')}" data-code="${esc(x.code || '')}"><div class="suggest"></div></span>`;
    const rowB = (x = {}) => `<div class="prow"><div class="pin">${codeIn(x)}<select class="in" data-f="unit"><option value="amount" ${x.qty && !x.amount ? '' : 'selected'}>按金额（元）</option><option value="qty" ${x.qty && !x.amount ? 'selected' : ''}>按股数</option></select>
        <input class="in" data-f="val" inputmode="decimal" placeholder="例如 100000" value="${x.amount || x.qty || ''}"><button class="btn sm" data-del type="button" title="删除">×</button></div><div class="pinfo hint"></div></div>`;
    const rowH = (x = {}) => `<div class="prow"><div class="pin">${codeIn(x)}<input class="in" data-f="qty" inputmode="numeric" placeholder="数量（股）" value="${x.qty || ''}">
        <input class="in" data-f="cost" inputmode="decimal" placeholder="成本价" value="${x.cost || ''}"><button class="btn sm" data-del type="button" title="删除">×</button></div><div class="pinfo hint"></div></div>`;
    const bindCode = r => {
      const inp = $('[data-f="code"]', r), box = $('.suggest', r); let list = [], idx = 0, t;
      const draw = () => { if (!list.length) { box.style.display = 'none'; return; }
        box.innerHTML = list.map((s, i) => `<div class="${i === idx ? 'on' : ''}" data-i="${i}"><span>${esc(s.name)} <small class="muted">${short(s.code)}</small></span></div>`).join(''); box.style.display = 'block'; };
      const pick = s => { if (!s) return; inp.value = s.name; inp.dataset.code = s.code; list = []; draw(); prev(); };
      inp.oninput = () => { inp.dataset.code = ''; clearTimeout(t); const v = inp.value.trim(); if (!v) { list = []; return draw(); }
        t = setTimeout(async () => { try { list = await api('search?q=' + encodeURIComponent(v)); } catch { list = []; } idx = 0; draw(); }, 150); };
      inp.onkeydown = e => { if (e.key === 'ArrowDown') { idx = Math.min(list.length - 1, idx + 1); draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); draw(); e.preventDefault(); }
        else if (e.key === 'Enter') { pick(list[idx]); e.preventDefault(); } else if (e.key === 'Escape') { list = []; draw(); } };
      box.onmousedown = e => { const d = e.target.closest('[data-i]'); if (d) { e.preventDefault(); pick(list[+d.dataset.i]); } };
      inp.onblur = () => setTimeout(() => { if (!inp.dataset.code && list.length && inp.value.trim()) pick(list[0]); box.style.display = 'none'; }, 150);
    };
    const add = (box, html) => { box.insertAdjacentHTML('beforeend', html); const r = box.lastElementChild;
      $('[data-del]', r).onclick = () => { r.remove(); prev(); }; bindCode(r);
      r.querySelectorAll('input:not([data-f="code"]), select').forEach(i => { i.oninput = () => prev(); i.onchange = () => prev(); }); return r; };
    (c.buys || []).forEach(x => add($('#plBuys'), rowB(x))); (c.holdings || []).forEach(x => add($('#plHolds'), rowH(x)));
    if (!(c.buys || []).length) add($('#plBuys'), rowB());
    if (!(c.holdings || []).length) add($('#plHolds'), rowH());
    $('#plAddB').onclick = () => $('[data-f="code"]', add($('#plBuys'), rowB())).focus();
    $('#plAddH').onclick = () => $('[data-f="code"]', add($('#plHolds'), rowH())).focus();
    $('#plImport').onclick = async () => {
      try { const me = await api('sim?acct=me'); const ps = (me.positions || []).filter(p => p.qty > 0);
        if (!ps.length) return toast('我的模拟盘现在是空仓', 1);
        $$('.prow', $('#plHolds')).forEach(r => { if (!$('[data-f="code"]', r).value.trim()) r.remove(); });
        ps.forEach(p => add($('#plHolds'), rowH({ code: p.code, name: p.name, qty: p.qty, cost: +num(p.cost, 3) }))); toast(`已导入 ${ps.length} 只持仓`); prev();
      } catch (e) { toast(e.message, 1); }
    };
    const cc = $('#plCancel'); if (cc) cc.onclick = () => { S.planEdit = false; renderSim(); };
    const codeOf = r => { const inp = $('[data-f="code"]', r); if (inp.dataset.code) return inp.dataset.code; const v = inp.value.trim(); return /^(sh|sz)?\d{6}$/i.test(v) ? v : ''; };
    const body = (strict = false) => {  // 预览时跳过还没填完数量/金额的行；正式开始时全部校验
      const buys = $$('.prow', $('#plBuys')).map(r => { const code = codeOf(r), v = +($('[data-f="val"]', r).value || 0), u = $('[data-f="unit"]', r).value;
        return code && (strict || v > 0) ? { code, amount: u === 'amount' ? v : 0, qty: u === 'qty' ? v : 0 } : null; }).filter(Boolean);
      const holdings = $$('.prow', $('#plHolds')).map(r => { const code = codeOf(r), q = +($('[data-f="qty"]', r).value || 0);
        return code && (strict || q > 0) ? { code, qty: q, cost: +($('[data-f="cost"]', r).value || 0) } : null; }).filter(Boolean);
      return { cash: +$('#plCash').value || 0, risk, mode: $('#plMode').value, buys, holdings };
    };
    let pt, seq = 0, last = null;
    const showRows = d => {
      const by = {}; [...(d.buys || []), ...(d.holdings || [])].forEach(x => by[x.code] = x);
      $$('.prow', $('#plBuys')).forEach(r => { const x = by[normCode(codeOf(r))], el = $('.pinfo', r); const raw = $('[data-f="code"]', r).value.trim();
        el.innerHTML = x ? `${esc(x.name)} 现价 <b class="${cls(x.pct)}">${num(x.price)}</b>（${pct(x.pct)}）→ 买 <b class="amber">${x.qty}</b> 股，约 ${yuan(x.est)} 元${x.score != null ? `，评分 <b>${num(x.score, 0)}</b>` : ''}` : raw && !codeOf(r) ? '<span class="up">请从下拉列表选一只股票</span>' : raw ? '填写金额或股数后计入预览' : ''; });
      $$('.prow', $('#plHolds')).forEach(r => { const x = by[normCode(codeOf(r))], el = $('.pinfo', r); const raw = $('[data-f="code"]', r).value.trim();
        el.innerHTML = x ? `${esc(x.name)} 现价 <b class="${cls(x.pct)}">${num(x.price)}</b> · 市值 ${yuan(x.qty * x.price)} · 浮盈 <b class="${cls(x.price - x.cost)}">${pct((x.price / x.cost - 1) * 100)}</b>${x.score != null ? ` · 评分 <b>${num(x.score, 0)}</b>` : ''}` : raw && !codeOf(r) ? '<span class="up">请从下拉列表选一只股票</span>' : raw ? '填写持股数量后计入预览' : ''; });
    };
    async function prev() {
      clearTimeout(pt); pt = setTimeout(async () => {
        const my = ++seq, el = $('#plPrev'); if (!el) return;
        const b = body(); if (!b.cash && !b.holdings.length) { el.innerHTML = '填好初始资金或初始持仓后，这里会显示预览'; last = null; return; }
        el.innerHTML = '<span class="loading">按现价估算中</span>';
        let d; try { d = await api('plan/preview', b); } catch (e) { d = { ok: false, error: e.message }; }
        if (my !== seq) return;
        last = d;
        if (!d.ok) { el.innerHTML = `<span class="up">⚠ ${esc(d.error)}</span>`; return; }
        showRows(d);
        el.innerHTML = `<div class="summary"><div><div class="l">初始资金</div><div class="v">${yuan(d.cash)}</div></div><div><div class="l">开局买入（约）</div><div class="v">${yuan(d.spend)}</div></div>
            <div><div class="l">开局后现金</div><div class="v">${yuan(d.cash_after)}</div></div><div><div class="l">初始持仓市值</div><div class="v">${yuan(d.hold_mv)}</div></div>
            <div><div class="l">初始总值（按成本）</div><div class="v">${yuan(d.init_total)}</div></div><div><div class="l">开局后现金占比</div><div class="v">${d.cash_ratio == null ? '--' : num(d.cash_ratio * 100, 0) + '%'}</div></div></div>
          <div class="row" style="margin-top:6px"><span>AI 预判：</span><span class="chip a" style="font-size:13px">${esc(d.mode_name)}</span><span class="hint">${esc(d.reason)}</span></div>
          <div class="hint">建立后会按实时行情再判断一次；之后每天开盘、大盘立场变化、每次选股前都会重新选。</div>`;
      }, 500);
    }
    prev();
    $('#plGo').onclick = async () => {
      const b = $('#plGo'); b.disabled = true;
      try {
        const bd = body(true);
        const bad = [...$$('.prow', $('#plBuys')), ...$$('.prow', $('#plHolds'))].find(r => $('[data-f="code"]', r).value.trim() && !codeOf(r));
        if (bad) throw new Error('有股票没从下拉列表里选中：' + $('[data-f="code"]', bad).value);
        const chk = await api('plan/preview', bd); if (!chk.ok) throw new Error(chk.error);
        if (P.exists && !confirm('重新设定会清空当前计划模拟盘的持仓和记录，确定？')) { b.disabled = false; return; }
        const r = await api('plan/start', bd); toast(r.message || '计划已建立'); S.planEdit = false; renderSim();
      } catch (e) { toast(e.message, 1); b.disabled = false; }
    };
  }
  function hfFeedback(f) {
    if (!f?.trading_day) return `<div class="hint">${esc(f?.reason || '当前快照尚无高频开仓复核记录。')}</div>`;
    return `<div class="hint"><b>${esc(f.trading_day)} 高频开仓</b> · ${esc(f.reason)} · 门槛 ×${num(f.multiplier, 2)}<br>${esc(f.source_day || '日期待核')} 平仓 ${num(f.closes, 0)} 笔，双边费用可核对 ${num(f.matched, 0)} 笔${f.net == null ? '' : '，合计净额 ' + yuan(f.net) + ' 元'}</div>`;
  }
  async function loadHF(account) {
    const box = $('#hfBox'); if (!box) return;
    if (STATIC) { box.innerHTML = hfFeedback(account?.entry_feedback); return; }
    let h; try { h = await api('hf/status'); } catch (e) { box.innerHTML = `<div class="hint">高频状态暂不可用 · ${esc(e.message)}</div>`; return; }
    const hi = h.mode === 'high';
    box.innerHTML = hfFeedback(h.entry_feedback) + `<div class="row"><span class="hint">交易模式</span><div class="seg rw" id="hfSeg"><button data-m="high" class="${hi ? 'on' : ''}">高频（日内量化）</button><button data-m="low" class="${hi ? '' : 'on'}">低频（波段）</button></div>
        <span class="sp"></span>${hi ? `<span class="hint mono">tick ${h.ticks} 次 · 最近 ${esc(h.last_tick || '--')} · 决策→成交 ${h.latency_ms == null ? '--' : h.latency_ms + 'ms'} · 今日委托 ${h.orders_today}/${h.cfg.max_orders} · 候选刷新 ${esc(h.last_scan || '--')}</span><button class="btn sm rw" id="hfNow">手动跑一个 tick</button>` : ''}</div>
      <details class="note"><summary>模拟规则与策略说明</summary><div class="row hint" style="margin-top:4px">模拟规则：<span class="chip ${h.rules.t0 ? 'u' : ''}">T+0 ${h.rules.t0 ? '开' : '关'}</span><span class="chip ${h.rules.margin ? 'u' : ''}">融资 ${h.rules.margin ? '开' : '关'}（年息 ${num(h.rules.margin_rate * 100, 0)}%）</span>
        <span class="chip ${h.rules.short ? 'u' : ''}">融券 ${h.rules.short ? '开' : '关'}（年费 ${num(h.rules.short_rate * 100, 0)}%）</span><span class="chip">杠杆上限 ${h.rules.leverage} 倍</span><span class="chip">维持担保 ≥${num(h.rules.maint * 100, 0)}%</span><span class="muted">「我的模拟盘」仍按真实 A 股规则</span></div>
      <p class="hint" style="margin:6px 0">${hi ? `高频模式每 ${h.cfg.tick_sec} 秒评估一次。委比与两分钟动量需同向，价格位移需覆盖预估往返费用和滑点。同票同向当日止损后暂停重开。止盈 ${pct(h.cfg.take, 1)}，止损 −${num(h.cfg.stop, 1)}%。`
        : '低频模式根据竞价与尾盘已验证的正式入选信号开仓，持仓继续按止损、止盈和做 T 规则管理。'}</p></details>
      ${hi && h.candidates.length ? `<div class="hint">做多候选</div><div class="row" style="flex-wrap:wrap">${h.candidates.map(c => `<span class="chip click u" data-c="${c.code}">${esc(c.name)} ${num(c.score, 0)}分 <b class="${cls(c.pct)}">${pct(c.pct)}</b></span>`).join('')}</div>` : ''}
      ${hi && h.shorts && h.shorts.length ? `<div class="hint" style="margin-top:4px">融券做空候选</div><div class="row" style="flex-wrap:wrap">${h.shorts.map(c => `<span class="chip click d" data-c="${c.code}">${esc(c.name)} ${num(c.score, 0)}分 <b class="${cls(c.pct)}">${pct(c.pct)}</b></span>`).join('')}</div>` : ''}
      ${h.log.length ? `<details class="fx"><summary>高频运行日志（${h.log.length}）</summary>${h.log.map(x => `<div class="mono" style="font-size:12px">${esc(x)}</div>`).join('')}</details>` : ''}`;
    $$('#hfSeg button').forEach(b => b.onclick = async () => { await api('ai/mode', { mode: b.dataset.m }); toast(b.dataset.m === 'high' ? '已切换到高频：交易时间每 3 分钟运行一轮' : '已切换到低频'); loadHF(); });
    const hn = $('#hfNow'); if (hn) hn.onclick = async () => { hn.disabled = true; hn.textContent = '运行中…'; try { const r = await api('hf/step', {}); toast(r.acted && r.acted.length ? r.acted.join('；') : (r.skipped === true ? '现在不是连续交易时间' : r.paused ? '大盘风险，本轮暂停买入' : r.skipped || '本轮没有满足条件的交易')); } catch (e) { toast(e.message, 1); } renderSim(); };
    box.querySelectorAll('[data-c]').forEach(e => e.onclick = () => go('anly', e.dataset.c));
  }
  function mdModal(title, n) {
    const m = document.createElement('div'); m.className = 'modal'; m.onclick = e => { if (e.target === m) m.remove(); };
    m.innerHTML = `<div class="box" style="max-width:640px">${panel(`AI <small>${esc(title)}</small>`, (n && n.content ? md(n.content) + `<div class="hint mono">${esc(n.created || '')}</div>` : '<div class="empty">暂无内容</div>'), { right: '<button class="btn sm" data-x>×</button>' })}</div>`;
    document.body.appendChild(m); $('[data-x]', m).onclick = () => m.remove();
  }
  function editExit(p) {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box">${panel(`EXIT <small>${esc(p.name)} 止损/止盈</small>`, `<div class="ticket">
      <label>止损价<input class="in" id="eS" value="${p.stop ?? ''}"></label><label>止盈①<input class="in" id="e1" value="${p.target1 ?? ''}"></label>
      <label>止盈②<input class="in" id="e2" value="${p.target2 ?? ''}"></label><label>自动执行<select class="in" id="eA"><option value="1" ${p.auto ? 'selected' : ''}>开</option><option value="0" ${p.auto ? '' : 'selected'}>关</option></select></label></div>
      <div class="row" style="margin-top:10px"><span class="sp"></span><button class="btn" id="eC">取消</button><button class="btn pri" id="eO">保存</button></div>`)}</div>`;
    document.body.appendChild(m);
    $('#eC', m).onclick = () => m.remove();
    $('#eO', m).onclick = async () => { await api('sim/exit', { acct: S.acct, code: p.code, stop: $('#eS', m).value, target1: $('#e1', m).value, target2: $('#e2', m).value, auto: $('#eA', m).value === '1' }); m.remove(); renderSim(); };
  }

  // ================================================================== F5 自我迭代
  async function renderLearn() {
    const [L, shadow] = await Promise.all([api('learn'), STATIC ? Promise.resolve(null) : api('research').catch(() => null)]);
    setTimeout(async () => { const el = $('#fcBox'); if (!el) return; try { const f = await api('market/accuracy'); el.className = '';
      el.innerHTML = `<div class="row" style="padding:8px 10px">${Object.entries(f.by).map(([k, v]) => `<span class="chip ${v.acc >= 0.55 ? 'u' : 'd'}">${esc(k)}：${num(v.acc * 100, 0)}%（${v.n} 次）</span>`).join('') || '<span class="hint">每天 15:12 自动对照：早盘（10:00）大盘判断、自选股盘前信号 vs 收盘实际涨跌。积累几天后这里会显示准确率。</span>'}</div>
        <div class="scroll" style="max-height:300px"><table class="t"><tr><th>日期</th><th class="l">对象</th><th class="l">预判</th><th>实际</th><th>对错</th><th class="l">说明</th></tr>${f.recent.map(r => `<tr><td class="muted">${r.date.slice(5)}</td><td class="l">${esc(r.name || r.code)}</td><td class="l">${esc(r.predicted)}</td><td class="${cls(r.actual)}">${pct(r.actual)}</td><td>${r.correct ? '<b class="up">✓</b>' : '<b class="down">✗</b>'}</td><td class="l hint">${esc(r.note || '')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无</td></tr>'}</table></div>
        <div class="hint" style="padding:6px 10px">判断错了不是坏事：盘后 AI 复盘会写「预判对错复盘」，分析盘中大盘、板块发生了什么、下次怎么改；盘中大盘状态一变，系统会立刻重新分析自选并写「盘中更新」。</div>`;
    } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; } }, 80);
    setTimeout(async () => { const el = $('#tStats'); if (!el) return; try { const t = await api('t/stats');
      el.className = ''; el.innerHTML = `<table class="t"><tr><th class="l">做T策略</th><th>方向</th><th>样本</th><th>胜率</th><th>均收益</th><th>权重</th></tr>${t.stats.map(x => `<tr title="${esc(x.desc)}"><td class="l">${esc(x.name)}</td><td class="${x.side === 'buy' ? 'up' : 'down'}">${x.side === 'buy' ? '低吸' : '高抛'}</td><td>${x.n}</td><td>${x.win == null ? '--' : num(x.win * 100, 0) + '%'}</td><td class="${cls(x.avg)}">${x.avg == null ? '--' : pct(x.avg)}</td><td class="amber">${num(x.weight, 2)}</td></tr>`).join('')}</table>
        <div class="hint" style="padding:6px 10px">自选股和 AI 自动盘持仓盘中每 2 分钟检查一次；收盘后评估：低吸后日内最高 ≥+0.8% 或收盘 ≥+0.3% 算成功（高抛反之）。最近触发 ${t.recent.length} 次。</div>
        <details class="fx" style="padding:0 10px 8px"><summary>查看做T公式</summary>${t.stats.map(x => `<div><b>${esc(x.name)}</b>：<code>${esc(x.desc)}</code></div>`).join('')}<div><code>枢轴 P=(H+L+C)/3；R1=2P−L；S1=2P−H；低吸价=VWAP−0.45·ATR14（S1在区间内取S1）；高抛价=VWAP+0.45·ATR14（R1在区间内取R1）</code></div></details>`;
    } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; } }, 50);
    const hist = L.history, pk = L.picks;
    const def = { momentum: 0.13, trend: 0.16, volume: 0.10, capital: 0.14, strength: 0.12, volatility: 0.06, value: 0.08, position: 0.11, liquidity: 0.10 };
    const last = hist[0];
    const ic = last ? last.ic.mean || {} : {};
    const strat = last ? last.strat : {};
    const md = L.model ? L.model.metrics : null;
    const st = x => x.n ? `<b class="amber">${num(x.win * 100, 0)}%</b> <small class="muted">均${pct(x.avg)} · ${x.n}次</small>` : '<span class="muted">--</span>';
    $('#p-learn').innerHTML = `<div class="grid">
      ${panel('RESEARCH <small>分场次准入与影子验证</small>', shadowResearch(shadow, L), { cls: 'c12' })}
      ${panel('HOW <small>自动迭代依据</small>', `<div class="row" style="gap:18px;align-items:flex-start">
        ${[['① 记录', `每次选股把前150只候选的因子值存为样本（已存 <b class="amber">${L.samples}</b> 个）`], ['② 回填', `收盘后自动回填这些股票之后 1/3/5 日的真实涨跌（已回填 <b class="amber">${L.evaluated}</b> 个）`],
           ['③ 评估', '在竞价和尾盘分别对照完整强 A 榜与同场第一名，按信号日核算未来三日收益和假设往返成本。'], ['④ 决定准入', '只有跨期验证通过的规则才能用于后续正式选股。证据不足时继续记录候选。因子相关性用于生成影子建议。']]
          .map(([t, d]) => `<div style="flex:1;min-width:180px"><div class="amber mono" style="font-weight:700">${t}</div><div class="hint">${d}</div></div>`).join('')}
        <div class="rw" style="display:flex;flex-direction:column;gap:6px"><button class="btn pri" id="lrRun">▶ 立即学习</button><button class="btn" id="lrBoot">历史冷启动</button></div></div>
        <div class="hint mono" id="bootMsg" style="margin-top:6px">${L.boot.running ? `冷启动中：${esc(L.boot.msg)} ${L.boot.progress}/${L.boot.total}` : `历史回放样本 ${L.history_samples} 个（在历史K线上“回到过去”计算因子，再看之后的真实涨跌，让系统第一天就能学习）`}</div>`, { cls: 'c12' })}
      ${panel(`WEIGHTS <small>当前因子权重 v${L.version}</small>`, Object.keys(L.weights).map(k => { const w = L.weights[k], d = def[k];
          return `<div class="fbar" style="grid-template-columns:52px 1fr 100px"><span>${L.labels[k]}</span><div class="bar"><i style="width:${w / 0.3 * 100}%;background:var(--amber)"></i><em style="left:${d / 0.3 * 100}%;background:var(--hi)"></em></div><span class="mono">${num(w * 100, 1)}% <small class="${cls(w - d)}">${sgn((w - d) * 100, 1)}</small></span></div>`; }).join('') +
        '<div class="hint">白线 = 初始权重。IC：因子与未来3日收益的相关性，>0.03 说明有用，<0 说明反向。</div>' +
        `<table class="t" style="margin-top:6px"><tr><th>因子</th><th>最近IC</th><th>IR</th></tr>${Object.keys(L.weights).map(k => `<tr><td>${L.labels[k]}</td><td class="${cls(ic[k])}">${num(ic[k], 3)}</td><td>${num(last ? (last.ic.ir || {})[k] : null, 2)}</td></tr>`).join('')}</table>`, { cls: 'c4' })}
      ${panel('STRATEGIES <small>旧版策略统计（3日路径与模拟平仓）</small>', `<table class="t"><tr><th class="l">策略</th><th>样本</th><th>胜率</th><th>均收益</th><th>权重</th></tr>${L.strategies.map(s => { const x = strat[s.id] || {};
          return `<tr title="${esc(s.desc)}"><td class="l">${esc(s.name)}</td><td>${x.n ?? 0}</td><td>${x.win == null ? '--' : num(x.win * 100, 0) + '%'}</td><td class="${cls(x.avg)}">${x.avg == null ? '--' : pct(x.avg)}</td><td class="amber">${num(x.weight ?? 1, 2)}</td></tr>`; }).join('')}</table>
          <div class="hint" style="margin-top:6px">贝叶斯收缩：样本少时权重靠近 1.0、随样本增加逐步放开；胜率高、收益好→升（最高1.5），反之降（最低0.5）。AI 自动盘和计划模拟盘的真实平仓按 2 倍权重计入。</div>
          <details class="fx"><summary>查看每个策略的数学条件</summary>${L.strategies.map(s => `<div><b>${esc(s.name)}</b>：<code>${esc(s.formula || '')}</code></div>`).join('')}
          <div><b>权重迭代</b>：<code>目标权重ᵢ = 默认权重ᵢ·clip(1 + 4·ICᵢ, 0.3, 2)；新权重 = (1−αᵢ)·旧 + αᵢ·目标，αᵢ = clip(0.2 + 0.3·|IRᵢ|, 0.2, 0.5)，限制 2%~30% 后归一化；ICᵢ = Σ wₜ·Spearman(因子ᵢ, 收益) / Σ wₜ，wₜ = 0.5^(天数/15)，3日收益未出时用1日收益×0.6</code></div>
          <div><b>策略权重</b>：<code>胜率' = (胜率·n + 0.5·4)/(n + 4)；均值' = 均值·n/(n + 6)；w = clip(0.5 + 胜率' + 均值'/5, 0.5, 1.5)；n 为时间衰减后的有效样本数</code></div>
          <div><b>概率模型</b>：<code>P(选出后第3个完整交易日收盘毛收益超过1%) = σ(β₀ + Σβᵢ·因子ᵢ + Σγⱼ·策略ⱼ)，按时间切分检验 AUC ≥ 0.55 才启用</code></div></details>`, { cls: 'c4' })}
      ${panel('SESSIONS <small>分场次策略迭代 · 早盘 / 尾盘 / 手动</small>', (() => { const bs = (strat && strat._by_session) || {}; const names = Object.fromEntries(L.strategies.map(x => [x.id, x.name]));
          const sess = [['auction', '竞价选股'], ['close', '尾盘选股'], ['manual', '手动']];
          const rows = L.strategies.map(st => `<tr><td class="l">${esc(st.name)}</td>${sess.map(([k]) => { const x = (bs[k] || {})[st.id]; return x ? `<td>${x.n}</td><td class="${x.win >= 0.5 ? 'up' : 'down'}">${num(x.win * 100, 0)}%</td><td class="amber">${num(x.weight, 2)}</td>` : '<td class="muted">0</td><td>--</td><td class="muted">1.00</td>'; }).join('')}</tr>`).join('');
          return `<div class="scroll"><table class="t"><tr><th class="l" rowspan="2">策略</th>${sess.map(([, n]) => `<th colspan="3">${n}</th>`).join('')}</tr><tr>${sess.map(() => '<th>样本</th><th>胜率</th><th>权重</th>').join('')}</tr>${rows}</table></div>
            <div class="hint" style="padding:6px 10px">同一个策略在早盘和尾盘的表现往往不同：每个场次单独统计 3 日胜率和收益，样本 ≥5 后该场次用自己的权重（0.5~1.5）。</div>`; })(), { cls: 'c8', np: true })}
      ${panel('T STRATEGIES <small>旧版做T · 事后报价路径统计</small>', '<div id="tStats" class="loading">载入</div>', { cls: 'c4', np: true })}
      ${panel('FORECAST <small>预判 vs 实际 · 早盘判断和盘前信号对不对</small>', '<div id="fcBox" class="loading">载入</div>', { cls: 'c12', np: true })}
      ${panel('SCORECARD <small>历次发布选股的报价表现</small>', `<div class="hint">按各期限已回填的记录统计，从选出参考价到收盘价，未扣交易成本。历史分级榜含 B、C 级。</div><dl class="kv"><dt>次日上涨</dt><dd>${st(pk.d1)}</dd><dt>3日上涨</dt><dd>${st(pk.d3)}</dd><dt>5日上涨</dt><dd>${st(pk.d5)}</dd></dl><div class="sep"></div>
          <dl class="kv">${Object.entries(pk.outcomes).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl><div class="sep"></div>
          <div class="hint">概率模型</div>${md ? `<dl class="kv"><dt>训练时间</dt><dd>${L.model.created}</dd><dt>样本</dt><dd>${md.n}</dd><dt>基准成功率</dt><dd>${num(md.base_rate * 100, 1)}%</dd>
            <dt>检验AUC</dt><dd class="amber">${num(md.test_auc, 3)}</dd><dt>高分组命中</dt><dd>${md.top20_hit == null ? '--' : num(md.top20_hit * 100, 1) + '%'}</dd><dt>状态</dt><dd>${md.usable ? '<span class="up">已启用</span>' : '<span class="muted">效果不足，未启用</span>'}</dd></dl>`
            : `<div class="hint">样本不足 ${L.min_model} 个，暂未训练（当前 ${L.evaluated}）</div>`}`, { cls: 'c4' })}
      ${STATIC ? '' : panel('AI REVIEW <small>AI 盘后复盘（每天15:40自动）</small>', '<div id="aiRev" class="hint">载入中…</div>', { cls: 'c7', right: '<select class="in" id="aiRevSel" style="height:22px"></select><button class="btn sm" id="aiRevGo">立即生成</button>' })}
      ${STATIC ? '' : panel('AI ITERATE <small>AI 迭代建议 · 回测把关</small>', '<div id="aiSug" class="hint">载入中…</div>', { cls: 'c5', right: '<button class="btn sm" id="aiSugGo">让 AI 提建议</button>' })}
      ${panel('HISTORY <small>迭代记录</small>', `<div class="scroll" style="max-height:320px"><table class="t"><tr><th>版本</th><th>时间</th><th class="l">主要变化</th></tr>${hist.map(h => `<tr><td class="amber">v${h.version}</td><td class="muted">${h.created}</td><td class="l nm">${esc(h.note)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">还没有迭代记录：有效样本≥' + L.min_ic + ' 个后，每天15:30自动迭代</td></tr>'}</table></div>`, { cls: 'c12', np: true })}
      <details id="legacyDiagnostics" class="c12"><summary class="hint">查看历史模拟研究记录</summary><div id="legacyDiagnosticsBody"></div></details>
    </div>`;
    const diagnostics = $('#legacyDiagnostics');
    if (diagnostics) diagnostics.ontoggle = () => {
      const body = $('#legacyDiagnosticsBody');
      body.innerHTML = diagnostics.open ? panel('SIGNALS <small>历史日内信号</small>', '<div id="tLive"></div>') + panel('RECORDS <small>历史模拟对照记录</small>', '<div id="tTraining"></div>') : '';
      if (diagnostics.open) drawLive();
    };
    if (!STATIC) loadAiLearn(L);
    $('#lrBoot').onclick = async () => { try { const r = await api('learn/bootstrap', {}); toast(r.started ? '冷启动开始，约需1-3分钟' : r.message); setTimeout(() => S.page === 'learn' && renderLearn(), 4000); } catch (e) { toast(e.message, 1); } };
    if (L.boot.running) setTimeout(() => S.page === 'learn' && renderLearn(), 3000);
    $('#lrRun').onclick = async () => { try { const r = await api('learn/run', {}); toast(r.iterate.changed ? '权重已更新' : (r.iterate.reason || '已完成学习检查，请查看各场次的准入依据')); renderLearn(); } catch (e) { toast(e.message, 1); } };
  }

  // ================================================================== F6 回测
  async function renderBt() {
    const strats = await api('strategies');
    $('#p-bt').innerHTML = `<div class="grid">${panel('BACKTEST <small>个股策略回测</small>', `<div class="row">
      <input class="in" id="btCode" placeholder="代码" value="${short(S.btCode || S.lastCode || '600519')}" style="width:110px">
      <select class="in" id="btStrat"><option value="score">综合评分 ≥ 阈值 + 有信号</option>${strats.map(s => `<option value="${s.id}">${s.name}</option>`).join('')}</select>
      <select class="in" id="btDays"><option value="250">近1年</option><option value="500" selected>近2年</option><option value="750">近3年</option></select>
      <label class="hint">阈值 <input class="in" id="btTh" value="68" style="width:54px"></label><button class="btn pri" id="btGo">▶ 回测</button>
      <span class="hint">规则：信号次日开盘买入；止损2ATR；到止盈①卖一半并保本；止盈②清仓；最多持有10天；扣除手续费。</span></div>`, { cls: 'c12' })}
      <div class="c12" id="btOut"></div></div>`;
    $('#btGo').onclick = runBt;
    if (S.btCode) runBt();
  }
  async function runBt() {
    const out = $('#btOut'); out.innerHTML = '<div class="loading">回测中</div>';
    try {
      const r = await api(`backtest?code=${$('#btCode').value.trim()}&strategy=${$('#btStrat').value}&days=${$('#btDays').value}&threshold=${$('#btTh').value}`);
      out.innerHTML = `<div class="grid">
        <div class="panel c12"><div class="summary"><div><div class="l">策略收益</div><div class="v ${cls(r.total)}">${pct(r.total)}</div></div><div><div class="l">同期持股不动</div><div class="v ${cls(r.bench)}">${pct(r.bench)}</div></div>
          <div><div class="l">年化</div><div class="v ${cls(r.annual)}">${pct(r.annual)}</div></div><div><div class="l">胜率</div><div class="v amber">${r.win_rate == null ? '--' : num(r.win_rate * 100, 1) + '%'}</div></div>
          <div><div class="l">交易次数</div><div class="v">${r.n}</div></div><div><div class="l">最大回撤</div><div class="v down">${num(r.max_dd)}%</div></div></div>
          <div class="pb"><b class="amber">结论：</b>${esc(r.verdict)} <span class="hint">（${r.start} ~ ${r.end}，${esc(r.strategy_name)}）</span></div></div>
        ${panel('CURVE <small>策略净值 vs 持股不动</small>', '<div style="height:280px;position:relative"><canvas id="btC" style="position:absolute;inset:0;width:100%;height:100%"></canvas></div><div class="legend"><span style="color:var(--amber)">■ 策略</span><span style="color:var(--ch-axis)">■ 持股不动</span></div>', { cls: 'c7', nofold: true })}
        ${panel('TRADES <small>逐笔</small>', `<div class="scroll" style="max-height:310px"><table class="t"><tr><th>买入</th><th>卖出</th><th>收益</th><th>天</th><th class="l">离场</th></tr>${r.trades.map(t => `<tr title="${esc(t.why)}"><td>${t.buy_date.slice(2)}<br><small class="muted">${num(t.buy)}</small></td><td>${t.sell_date.slice(2)}<br><small class="muted">${num(t.sell)}</small></td><td class="${cls(t.ret)}">${pct(t.ret)}</td><td>${t.days}</td><td class="l">${esc(t.exit)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">期间没有触发信号</td></tr>'}</table></div>`, { cls: 'c5', np: true })}
      </div>`;
      Charts.lines($('#btC'), r.curve.map(c => c.date), [{ values: r.curve.map(c => c.bench), color: Charts.C.axis }, { values: r.curve.map(c => c.eq), color: Charts.C.amber, width: 1.8 }], { base: 1 });
    } catch (e) { out.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  // ================================================================== F7 日志
  // 日志分类：默认只展开大盘异动、资讯新闻；其他点标题展开，展开状态记在本机
  const LOG_CATS = [['market', '大盘异动', ['market']], ['news', '资讯新闻', ['announce', 'news']], ['alert', '个股提醒', ['alert']],
    ['pick', '选股', ['pick']], ['trade', '交易成交', ['trade']], ['plan', '计划模拟', ['plan']], ['learn', '学习迭代', ['learn']],
    ['ai', 'AI 报告', ['ai']], ['system', '系统运行', ['system', 'publish', 'notify']]];
  const LOG_OPEN = new Set(['market', 'news']);
  async function renderLog() {
    const ev = await api('events?per_kind=120&limit=400');
    let open = {}; try { open = JSON.parse(lsGet('aq5_logopen') || '{}') || {}; } catch { open = {}; }
    const known = new Set(LOG_CATS.flatMap(c => c[2]));
    const groups = LOG_CATS.map(([k, name, kinds]) => [k, name, ev.filter(e => kinds.includes(e.kind) || (k === 'system' && !known.has(e.kind)))]);
    const body = groups.map(([k, name, list]) => `<details class="logcat" data-k="${k}" ${(k in open ? open[k] : LOG_OPEN.has(k)) ? 'open' : ''}>
        <summary><b>${name}</b><span class="chip">${list.length}</span><span class="sp"></span><span class="hint mono">${list[0] ? esc(list[0].time.slice(5, 16)) : '暂无'}</span></summary>
        <div class="scroll" style="max-height:60vh">${list.map(evHtml).join('') || '<div class="empty">暂无</div>'}</div></details>`).join('');
    $('#p-log').innerHTML = panel('LOG <small>系统日志 · 按类型分类 · 点类型展开/收起</small>', body, { np: true, nofold: true });
    $$('#p-log details.logcat').forEach(d => d.ontoggle = () => { open[d.dataset.k] = d.open; lsSet('aq5_logopen', JSON.stringify(open)); });
  }

  // ================================================================== F8 设置
  async function loadRemote() {
    const box = $('#rmBox'); if (!box) return;
    let st; try { st = await api('remote/status'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    box.className = '';
    box.innerHTML = `<p>开启后，电脑会通过 Cloudflare 免费隧道得到一个 https 地址。手机在云端网页解锁后默认查看云端数据；如需使用本机功能，可在设置里主动选择<b class="amber">连接本机</b>，进入完整版：下单、改设置、AI、任意个股完整分析都能用，不在同一个 WiFi 也可以。</p>
      ${!st.installed ? `<div class="row"><span class="hint">需要先下载 cloudflared（Cloudflare 官方工具，约 60MB，来自 github.com/cloudflare/cloudflared，存到 data\\tools）</span><span class="sp"></span>
        <button class="btn pri" id="rmDl" ${st.downloading ? 'disabled' : ''}>${st.downloading ? '下载中 ' + st.progress + '%' : '下载 cloudflared'}</button></div>` : ''}
      <div class="row" style="margin-top:6px"><label class="hint"><input type="checkbox" id="rmOn" ${st.enabled ? 'checked' : ''} ${st.installed ? '' : 'disabled'}> 开启手机远程</label><span class="sp"></span>
        ${st.installed ? '<button class="btn sm" id="rmRe">重启隧道</button>' : ''}</div>
      <dl class="kv" style="margin-top:6px"><dt>状态</dt><dd>${st.running ? (st.connected && st.url ? '<b class="down">已连通</b>' : '<span class="amber">连接中…（拿到地址后还要等连上 Cloudflare）</span>') : '<span class="muted">未运行</span>'}</dd>
        <dt>固定地址</dt><dd class="mono" style="word-break:break-all">${st.relay_url ? `<a href="${esc(st.relay_url)}" target="_blank" rel="noopener"><b class="amber">${esc(st.relay_url)}</b></a> ${st.relay_ok ? `<span class="down">已同步 ${esc(st.relay_ok)}</span>` : '<span class="muted">等待同步</span>'}` : '<span class="hint">未设置：在电脑上双击运行 <code>量化平台5.0\\cloudflare-relay\\deploy_fixed_url.cmd</code> 一次（免费，需要登录 Cloudflare），以后手机就用一个不变的地址</span>'}</dd>
        <dt>隧道地址</dt><dd class="mono" style="word-break:break-all">${st.url ? `<a href="${esc(st.url)}" target="_blank" rel="noopener">${esc(st.url)}</a> <span class="muted">（每次重启会变）</span>` : '--'}</dd>
        ${st.since ? `<dt>建立时间</dt><dd>${esc(st.since)}</dd>` : ''}</dl>
      ${st.error ? `<p class="up">${esc(st.error)}</p>` : ''}
      ${st.running && !st.connected && st.log && st.log.length ? `<details class="fx"><summary>隧道日志</summary>${st.log.map(l => `<div><code>${esc(l)}</code></div>`).join('')}</details>` : ''}
      <p class="hint">安全：经过隧道的访问一律要登录或带手机专用 Token；改密钥、改密码、恢复备份只能在电脑本机做。地址每次重启会变，新地址会自动加密发布给手机。也可以直接用手机浏览器打开上面的地址并登录。</p>`;
    const dl = $('#rmDl'); if (dl) dl.onclick = async () => { await api('remote/download', {}); toast('开始下载 cloudflared'); pollRm(); };
    const on = $('#rmOn'); if (on) on.onchange = async () => { await api('remote/enable', { on: on.checked }); toast(on.checked ? '已开启，正在建立隧道（约10秒）' : '已关闭手机远程'); pollRm(); };
    const re = $('#rmRe'); if (re) re.onclick = async () => { await api('remote/restart', {}); toast('隧道重启中'); pollRm(); };
    if (st.downloading || (st.enabled && st.running && !(st.url && st.connected))) pollRm();
  }
  async function loadCloud() {
    const box = $('#cloudBox'); if (!box) return;
    let c; try { c = await api('cloud/status'); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const r = c.remote || {};
    box.className = '';
    box.innerHTML = `<dl class="kv"><dt>状态仓库</dt><dd>${esc(c.repo || '--')}（state 分支）</dd>
        <dt>加密口令</dt><dd>${c.key ? '<b class="down">已有（手机查看密码）</b>' : '<b class="up">未设置手机查看密码</b>'}</dd>
        <dt>本机最近上传</dt><dd>${esc(c.last_up || '--')}</dd><dt>最近接回云端数据</dt><dd>${esc(c.last_pull || '--')}</dd>
        <dt>云端最后状态</dt><dd>${r.owner ? `${r.owner === 'cloud' ? '<b class="amber">云端</b>' : '电脑'} · ${esc(r.updated || '')}${r.active ? ' · 运行中' : ''}` : '--'}</dd>
        ${c.waiting ? '<dt>交接</dt><dd class="amber">云端正在代跑，等它交接…</dd>' : ''}${c.error ? `<dt>错误</dt><dd class="up">${esc(c.error)}</dd>` : ''}</dl>
      <div class="row" style="margin-top:8px"><button class="btn sm rw" id="cloudSync">立即上传状态</button><a class="btn sm" href="https://github.com/${esc(c.repo)}/actions" target="_blank">查看云端运行记录</a></div>
      <details class="note"><summary>工作方式与一次性设置</summary><div class="hint" style="line-height:1.7">
        电脑交易时段每 5 分钟把核心数据（选股、模拟盘、学习样本、权重、信号，不含行情缓存和账号）加密上传到仓库的 state 分支。
        电脑关机后，GitHub 云端每 15 分钟检查一次：发现电脑离线就接手，按同样的规则自动选股、跑 AI 自动盘、生成自选信号并发布网页；电脑一开机，云端会存好状态退出，电脑自动接回。<br>
        <b class="amber">一次性设置：</b>打开 GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret，
        名称 <code>AQ5_KEY</code>，值填你的「手机查看密码」；想让云端也用 AI 复盘，再加 <code>AQ5_AI_KEY</code>。</div></details>`;
    const b = $('#cloudSync'); if (b) b.onclick = async () => { b.disabled = true; b.textContent = '上传中…'; try { const x = await api('cloud/sync', {}); toast(x.ok ? '已上传 ' + x.time : x.error, !x.ok); } catch (e) { toast(e.message, 1); } loadCloud(); };
  }
  function pollRm() { clearTimeout(S.timers.rm); S.timers.rm = setTimeout(() => S.page === 'set' && loadRemote(), 2500); }
  async function loadSources(probe) {
    const box = $('#srcBox'); if (!box) return;
    try {
      const d = await api('diag/sources'); box.className = '';
      const rows = Object.entries(d.stats || {});
      const tdx = d.tdx || {}, tdxStates = { ready: '可用', connected: '已连接', ok: '最近取数成功',
        idle: '等待报价', disabled: '已关闭', unavailable: '不可用', cooldown: '等待重试',
        fallback: '使用其它行情源', error: '请求失败', mock: '模拟行情模式',
        waiting_metadata: '等待同日证券资料', no_eligible_quotes: '数据未通过校验，使用现有源',
        warming_or_timeout: '连接预热或超时，使用现有源' };
      const tdxState = tdx.enabled === false ? '已关闭' : tdx.available === false ? '组件不可用，使用其它行情源'
        : tdxStates[tdx.state] || '等待报价';
      box.innerHTML = `<table class="t"><tr><th class="l">数据源</th><th>成功</th><th>失败</th><th>最近成功</th><th class="l">最近错误</th></tr>${rows.map(([k, v]) => `<tr><td class="l">${esc(k)}</td><td class="down">${v.ok}</td><td class="${v.fail ? 'up' : 'muted'}">${v.fail}</td><td class="muted">${esc(v.last_ok || '--')}</td><td class="l nm hint" title="${esc(v.last_err || '')}">${esc((v.last_err || '').slice(0, 40))}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">本次启动后还没有请求</td></tr>'}</table>
        <div class="sep"></div><div class="hint"><b>通达信</b> · ${esc(tdxState)} · 组件${tdx.available === true ? '可用' : tdx.available === false ? '不可用' : '状态未知'}</div>
        <div class="hint">最近成功：${esc(tdx.last_ok || '--')} · 失败次数：${num(tdx.failures || 0, 0)}${tdx.last_error ? ' · 最近一次通达信请求失败' : ''}${Number.isFinite(tdx.fallbacks) ? ' · 回退次数：' + num(tdx.fallbacks, 0) : ''}</div>
        <div class="hint">通达信与现有行情源共同取数，失败时使用其它源。行情日期或时间无法核实时保留未知；接收时间不等于行情更新时间。</div>
        <div class="hint" style="margin-top:6px">全市场快照：${esc((d.snap || {}).source || '--')} ${esc((d.snap || {}).time || '')}${Object.keys(d.blocked || {}).length ? ' · 暂停中：' + Object.entries(d.blocked).map(([h, t]) => `${h}（${Math.round(t / 60)}分钟）`).join('、') : ''}</div>
        <div class="hint">K线：腾讯 → 同花顺 → 东财 → 新浪；周/月K：腾讯 → 同花顺；分钟K：腾讯 → 新浪；分时：腾讯 → 同花顺；主力资金：东财 → 新浪。个股页会用腾讯和同花顺交叉校验收盘价。</div>
        <div id="srcProbeR"></div>`;
      if (probe) { $('#srcProbeR').innerHTML = '<div class="loading">逐个测试中</div>'; const r = await api('diag/net');
        $('#srcProbeR').innerHTML = `<table class="t" style="margin-top:6px"><tr><th class="l">接口</th><th>结果</th><th>耗时</th></tr>${r.probes.map(x => `<tr><td class="l">${esc(x.name)}</td><td class="${x.ok ? 'down' : 'up'}">${x.ok ? '正常' : '失败'}</td><td>${x.ms}ms</td></tr>`).join('')}</table>`; }
    } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  async function renderStaticSet() {
    const s = await api('settings').catch(() => ({})), p = S.priv, prof = (p && p.profile) || {};
    const refresh = +(lsGet('aq5_refresh') || 60), rem = !!lsGet('aq5_pw');
    $('#p-set').innerHTML = `<div class="grid">${lookPanel()}
      ${panel('PHONE <small>手机设置 · 只保存在这台手机</small>', `<dl class="kv"><dt>个人数据</dt><dd>${p ? '<b class="down">已解锁</b> · 数据时间 ' + esc(p.time.slice(5, 16)) : '<b class="up">未解锁</b>'}</dd>
        <dt>数据来源</dt><dd>云端加密实时数据 / 最近快照</dd><dt>本机连接（可选）</dt><dd>${!p ? '解锁后可手动选择，不影响云端查看' : S.privateSession?.remote ? '<button class="btn sm" id="phRe">连接本机</button> <span class="muted">仅点击时尝试</span>' : '<span class="muted">未配置本机连接，云端查看照常使用</span>'}</dd></dl>
        <div class="ticket"><label>自动刷新<select class="in" id="phRef">${[30, 60, 120, 300].map(x => `<option value="${x}" ${x === refresh ? 'selected' : ''}>${x < 60 ? x + ' 秒' : x / 60 + ' 分钟'}</option>`).join('')}</select></label>
          <label>解锁密码<select class="in" id="phRem"><option value="1" ${rem ? 'selected' : ''}>记住（自动解锁）</option><option value="0" ${rem ? '' : 'selected'}>不记住</option></select></label></div>
        <div class="row" style="margin-top:8px"><button class="btn ${p ? '' : 'pri'}" id="phLock">${p ? '锁定并清除密码' : '解锁个人数据'}</button><span class="sp"></span><button class="btn" id="phClear">清除本机缓存</button></div>
        <p class="hint">云端行情和个人数据按服务更新节奏发布；优先使用可用的加密实时数据，过期时显示最近快照及数据时间。电脑关闭不影响云端查看。</p>`, { cls: 'c6' })}
      ${panel('EDIT <small>在手机上改设置</small>', `<p>这里是 GitHub 上的只读版，不能直接改电脑上的设置。要在手机上改 AI 接口、选股参数、自选股或下单：</p>
        <ul class="why"><li>手机连上和电脑同一个 WiFi</li><li>打开 ${p && p.lan ? `<a class="amber mono" href="${esc(p.lan)}">${esc(p.lan)}</a>` : '电脑端「设置 → 手机访问」里的地址'}</li><li>用你的账号登录，就是完整版，所有设置都能改，和电脑上一样</li></ul>
        <p class="hint">不在家时：之后可以装 Tailscale，让手机在外面也能安全连回电脑。</p>`, { cls: 'c6' })}
      ${p ? panel('PROFILE <small>个人资料 · 只读</small>', `<dl class="kv"><dt>昵称</dt><dd>${esc(prof.nickname || '--')}</dd><dt>风险偏好</dt><dd>${esc(prof.risk || '--')}</dd><dt>交易风格</dt><dd>${esc(prof.style || '--')}</dd><dt>本金</dt><dd>${esc(prof.capital || '--')}</dd></dl>${prof.goal ? `<div class="hint">给自己的规矩</div><p>${esc(prof.goal)}</p>` : ''}`, { cls: 'c6' }) : ''}
      ${panel('SYSTEM <small>系统参数 · 只读</small>', `<dl class="kv"><dt>选股时间</dt><dd>${esc(((s.pick && s.pick.times) || []).join(' / '))}</dd><dt>入选门槛</dt><dd>${s.pick ? s.pick.min_score + ' 分' : '--'}</dd>
        <dt>每次最多</dt><dd>${s.pick ? s.pick.max_picks + ' 只' : '--'}</dd><dt>止损</dt><dd>${s.risk ? s.risk.stop_atr + ' × ATR，最多 ' + num(s.risk.max_stop_pct * 100, 0) + '%' : '--'}</dd>
        <dt>AI 模型</dt><dd>${s.ai ? esc(s.ai.provider + ' · ' + (s.ai.model || '默认')) : '--'}</dd></dl>`, { cls: 'c6' })}
    </div>`;
    const pr = $('#phRe'); if (pr) pr.onclick = async () => { if (await connectRemote(true)) renderSet(); };
    bindLook();
    $('#phRef').onchange = e => { lsSet('aq5_refresh', e.target.value); restartPoll(); toast('已保存'); };
    $('#phRem').onchange = e => { if (e.target.value === '0') lsSet('aq5_pw', null); else if (!S.priv) toast('下次解锁时勾选「记住」即可'); toast('已保存'); };
    $('#phLock').onclick = () => { if (S.priv) { S.priv = null; S.privateSession = null; S.livePrivate = null; S.forecastRequest = null; S.forecastResults = {}; S.decisionRequest = null; S.decisionResults = {}; lsSet('aq5_pw', null); location.reload(); } else showUnlock(); };
    $('#phClear').onclick = () => { if (!confirm('清除这台手机上保存的密码和设置？')) return; ['aq5_pw', 'aq5_refresh', 'aq5_chat'].forEach(k => lsSet(k, null)); location.reload(); };
  }
  async function renderSet() {
    if (STATIC) return renderStaticSet();
    const s = await api('settings'); S.settings = s;
    const me = await api('me').catch(() => null);
    const f = (id, label, val, hint = '') => `<label>${label}<input class="in" id="${id}" value="${esc(val)}">${hint ? `<small class="hint">${hint}</small>` : ''}</label>`;
    const prof = (me && me.user && me.user.profile) || {};
    const vs = (me && me.vault) || {};
    const keyRow = (k, label) => `<label class="full"><span class="row">${label} ${vs[k] ? `<span class="chip c">${esc(vs[k])}</span>` : '<span class="chip">未设置</span>'}</span>
        <input class="in vk" data-k="${k}" type="password" autocomplete="new-password" placeholder="${vs[k] ? '留空 = 不修改' : '填写后保存'}"></label>`;
    const personal = me ? `
      ${panel(`PROFILE <small>个人资料${me.user ? ' · ' + esc(me.user.username) : ''}</small>`, me.user ? `<div class="ticket">
        <label>昵称<input class="in" id="pfNick" value="${esc(prof.nickname || '')}"></label>
        <label>风险偏好<select class="in" id="pfRisk">${['保守', '均衡', '积极'].map(r => `<option ${prof.risk === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
        <label>实盘本金（仅自用参考）<input class="in" id="pfCap" value="${esc(prof.capital || '')}" placeholder="例如 100000"></label>
        <label>交易风格<select class="in" id="pfStyle">${['短线(1-5天)', '波段(1-4周)', '中线'].map(r => `<option ${prof.style === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
        <label class="full">投资目标 / 给自己的规矩<textarea class="in" id="pfGoal" placeholder="例如：单票亏损超过8%必须止损；不追涨停">${esc(prof.goal || '')}</textarea></label></div>
        <p class="hint">风险偏好会同步调整：保守＝AI盘单票10%、止损上限6%、选股门槛75；均衡＝20%/8%/72；积极＝25%/10%/70。</p>
        <div class="row"><span class="sp"></span><button class="btn pri" id="pfSave">保存资料</button></div>`
        : `<p>还没有账号。创建后，手机访问需要登录，个人数据也可以加密备份。</p><button class="btn pri" id="pfCreate">创建账号</button>`, { cls: 'c6' })}
      ${panel('SECURITY <small>账号安全</small>', me.user ? `<div class="ticket">
        <label>原密码<input class="in" id="pwOld" type="password" autocomplete="current-password"></label><label>新密码<input class="in" id="pwNew" type="password" autocomplete="new-password"></label></div>
        ${me.local ? `<div class="row" style="margin-top:6px"><span class="hint">忘记密码？用户名是 <b class="amber">${esc(me.user.username)}</b>（不区分大小写）</span><input class="in" id="pwReset" type="password" autocomplete="new-password" placeholder="直接设新密码（≥6位）" style="flex:1;min-width:120px"><button class="btn" id="pwResetGo">重置</button></div>` : ''}
        <div class="row" style="margin-top:6px"><label class="hint"><input type="checkbox" id="secLocal" ${me.security.local_no_login !== false ? 'checked' : ''} ${me.local ? '' : 'disabled'}> 本机（这台电脑）免登录</label><span class="sp"></span><button class="btn" id="pwGo">修改密码</button></div>
        <div class="sep"></div><div class="hint">已登录的设备</div>
        <table class="t"><tr><th>类型</th><th>设备 / 名称</th><th>登录时间</th><th>到期</th><th></th></tr>${me.sessions.map(x => `<tr><td>${x.kind === 'api' ? 'API' : '网页'}</td><td class="nm" title="${esc(x.ua)}">${esc(x.kind === 'api' ? x.name : (x.ip + ' ' + (x.ua || '').slice(0, 24)))}</td><td>${x.created}</td><td>${x.expires}</td><td><button class="btn sm" data-rv="${x.id}">注销</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">无</td></tr>'}</table>
        <div class="row" style="margin-top:8px"><input class="in" id="tkName" placeholder="Token 名称，如：手机Claude插件" style="flex:1"><button class="btn" id="tkGo">生成 API Token</button></div>
        <div class="hint">API Token 给插件或脚本调用本机引擎用（请求头 Authorization: Bearer …），可随时注销。</div>` : '<p class="hint">创建账号后可用。</p>', { cls: 'c6' })}
      ${panel('VAULT <small>密钥保险箱 · 只存本机，不进 Git、不会公开发布</small>', `<div class="ticket">
        ${keyRow('ai_key', 'AI 接口 Key（DeepSeek 等）')}${keyRow('pushplus_token', 'PushPlus token')}${keyRow('serverchan_key', 'Server酱 SendKey')}
        ${keyRow('backup_password', '备份密码（加密个人数据用，务必自己记住）')}
        ${keyRow('mobile_password', '手机查看密码（GitHub 网页上点「解锁个人」时输入，至少 8 位）')}</div>
        <p class="hint">手机解锁：${vs.mobile_password ? '<b class="down">已设置</b>，每次发布都会更新加密的个人数据' : '<b class="up">未设置</b>，手机上的「解锁个人」暂时用不了'}。设置或修改后会自动发布，约 1–2 分钟后手机刷新即可解锁。</p>
        <p class="hint">Windows 下用系统 DPAPI 加密，绑定你的 Windows 账户；拷走文件也解不开。建议把 E:\\A量化分析 里的明文密钥文件迁移进来后删除。</p>
        <div class="row"><span class="sp"></span><button class="btn pri" id="vkSave">保存密钥</button></div>`, { cls: 'c6' })}
      ${panel('BACKUP <small>个人数据加密备份 → GitHub 私有仓库</small>', `<div class="ticket">
        <label class="full">私有仓库地址<input class="in" id="bkRemote" value="${esc(me.backup.remote || '')}" placeholder="https://github.com/Suqi854/aq-private.git"></label>
        <label class="full"><span><input type="checkbox" id="bkOn" ${me.backup.enabled ? 'checked' : ''}> 每天 ${esc(me.backup.time || '15:50')} 自动备份</span></label></div>
        <p class="hint">备份内容：我的模拟盘、委托、成交、资产曲线、自选、个人资料、参数。先用备份密码加密，仓库里只有密文。<b class="amber">仓库必须设为 Private</b>，密钥不在备份里。</p>
        <div class="row"><span class="hint mono">${me.backup.last ? '上次备份 ' + esc(me.backup.last) : '还没有备份'}${me.backup.error ? ' · <span class="up">' + esc(me.backup.error) + '</span>' : ''}</span><span class="sp"></span>
          <button class="btn" id="bkSaveCfg">保存</button><button class="btn" id="bkLocal">仅本机备份</button><button class="btn pri" id="bkGo">立即备份并推送</button></div>
        <div class="row" style="margin-top:6px"><input class="in" id="rsPw" type="password" placeholder="恢复时输入备份密码（本机已保存可留空）" style="flex:1"><button class="btn sell" id="rsGo">从备份恢复</button></div>
        <div class="sep"></div><div class="row"><span class="hint">本机整库快照（行情缓存、学习样本、AI 笔记全部），每天 15:55 自动一份，保留 7 天${me.backup.db_last ? ' · 上次 ' + esc(me.backup.db_last) : ''}</span><span class="sp"></span><button class="btn sm" id="dbSnap">立即快照</button></div>`, { cls: 'c6' })}` : '';
    $('#p-set').innerHTML = `<div class="grid">${lookPanel()}${personal}
      ${panel('AI <small>AI 接口（Key 在密钥保险箱）</small>', `<div class="ticket">
        <label>服务商<select class="in" id="aiProv">${['DeepSeek', 'OpenAI', '通义千问', 'Kimi', 'Claude', '自定义'].map(p => `<option ${s.ai.provider === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <label>模型<span class="row" style="flex-wrap:nowrap;gap:4px"><input class="in" id="aiModel" value="${esc(s.ai.model)}" placeholder="留空用默认，如 deepseek-chat" style="flex:1;min-width:0"><button class="btn sm" id="aiPull" type="button" title="向服务商拉取可用模型">拉取</button></span>
          <select class="in" id="aiModelSel" style="display:none;margin-top:4px"></select></label>
        <label class="full">接口地址<input class="in" id="aiBase" value="${esc(s.ai.base_url)}" placeholder="留空用默认，如 https://api.deepseek.com"></label>
        <label>接口格式<select class="in" id="aiFmt"><option value="">自动</option><option value="openai" ${s.ai.format === 'openai' ? 'selected' : ''}>OpenAI 兼容</option><option value="anthropic" ${s.ai.format === 'anthropic' ? 'selected' : ''}>Claude</option></select></label>
        <label>每天最多调用<input class="in" id="aiLimit" value="${esc(s.ai.daily_limit)}"></label>
        <label class="full"><span><input type="checkbox" id="aiAutoRev" ${s.ai.auto_review ? 'checked' : ''}> 每天 15:40 自动生成 AI 盘后复盘</span></label>
        <label class="full"><span><input type="checkbox" id="aiAutoSen" ${s.ai.auto_sentiment ? 'checked' : ''}> 选股时让 AI 读前 8 名的新闻打情绪分（±4 分）</span></label>
        <label class="full"><span><input type="checkbox" id="aiAutoExp" ${s.ai.auto_explain !== false ? 'checked' : ''}> 每次选股后 AI 自动写解读</span></label>
        <label class="full"><span><input type="checkbox" id="aiAutoBrief" ${s.ai.auto_brief !== false ? 'checked' : ''}> 交易日 9:00 自动生成 AI 今日简报</span></label></div>
        <div class="row"><span class="hint mono" id="aiTestR"></span><span class="sp"></span><button class="btn" id="aiSave">保存</button><button class="btn pri" id="aiTest">测试连接</button></div>`, { cls: 'c6' })}
      ${panel('MOBILE <small>手机访问</small>', `<p>手机和电脑连同一个 WiFi，用手机浏览器打开：</p><div class="mono amber" style="font-size:20px;word-break:break-all">${esc(S.ov ? S.ov.lan : '')}</div>
        <p class="hint">打开后点浏览器菜单「添加到主屏幕」，就像 App 一样使用。若打不开，请在 Windows 防火墙允许 Python 访问专用网络。</p>`, { cls: 'c4' })}
      ${panel('CLOUD <small>云端代跑 · 电脑关机时 GitHub 接着跑</small>', '<div id="cloudBox" class="loading">载入</div>', { cls: 'c6' })}
      ${panel('REMOTE <small>手机远程连电脑 · 外网也能下单/改设置</small>', '<div id="rmBox" class="loading">载入</div>', { cls: 'c6' })}
      ${panel('SOURCES <small>数据源 · 通达信 / 腾讯 / 同花顺 / 新浪 / 东财</small>', `<div class="row"><label class="hint"><input type="checkbox" id="tdxEnabled" ${(s.net || {}).tdx_enabled !== false ? 'checked' : ''}> 启用通达信补充行情</label><span class="sp"></span><button class="btn sm" id="tdxSave">保存行情设置</button></div><div id="srcBox" class="loading">载入</div>`, { cls: 'c6', right: '<button class="btn sm" id="srcProbe">全面体检</button>' })}
      ${panel('PICK <small>自动选股</small>', `<div class="ticket">${f('sT1', '竞价选股时间', s.pick.times[0])}${f('sT2', '尾盘选股时间', s.pick.times[1])}
        ${f('sMin', 'A级门槛（分）', s.pick.min_score, '≥门槛且有可靠信号为A级，差8分内为B级')}${f('sMax', '每次取前 N 名', s.pick.top_n || 10)}
        ${f('sAmt', '最低成交额(亿)', s.pick.min_amount_yi)}${f('sPos', 'AI盘单票仓位', s.pick.position_pct, '0.2=20%')}
        <label class="full"><span><input type="checkbox" id="sAuto" ${s.pick.auto_trade ? 'checked' : ''}> AI自动盘跟随选股模拟买入</span></label></div>`, { cls: 'c4' })}
      ${panel('RISK <small>止损止盈参数</small>', `<div class="ticket">${f('rAtr', '止损 = N × ATR', s.risk.stop_atr)}${f('rMax', '最大止损幅度', s.risk.max_stop_pct, '0.08=8%')}
        ${f('rR1', '止盈① 盈亏比', s.risk.rr_1)}${f('rR2', '止盈② 盈亏比', s.risk.rr_2)}${f('rDays', '最长持有(交易日)', s.risk.max_hold_days)}${f('sCash', '模拟初始资金', s.init_cash, '重置账户后生效')}</div>`, { cls: 'c4' })}
      ${panel('LISTS <small>监控列表</small>', `<div class="ticket">
        <div class="full hint">自选股不在这里改：在「监控」页的自选栏搜索添加，或在任何股票旁点 ☆ / 个股页点「+ 自选」。当前 ${s.watchlist.length} 只。</div>
        <label class="full">指数<input class="in" id="lIdx" value="${esc(s.indices.join(','))}"></label>
        <label class="full">外围<input class="in" id="lOv" value="${esc(s.overseas.join(','))}"></label></div>`, { cls: 'c6' })}
      ${panel('NOTIFY <small>微信推送（可选）</small>', `<div class="ticket">
        <label class="full">PushPlus token<input class="in" id="nPP" value="${esc(s.notify.pushplus_token)}" placeholder="pushplus.plus 获取"></label>
        <label class="full">Server酱 SendKey<input class="in" id="nSC" value="${esc(s.notify.serverchan_key)}" placeholder="sct.ftqq.com 获取"></label>
        <label class="full"><span><input type="checkbox" id="nOn" ${s.notify.enabled ? 'checked' : ''}> 开启推送（选股结果、成交）</span></label></div>
        <div class="row"><button class="btn" id="nTest">发送测试</button></div>`, { cls: 'c6' })}
      ${panel('PUBLISH <small>公开发布到 Git（手机 / 插件查看）</small>', `<div class="ticket">
        <label class="full">仓库地址<input class="in" id="pRemote" value="${esc(s.publish.remote)}"></label>
        <label>分支<input class="in" id="pBranch" value="${esc(s.publish.branch)}"></label><label>盘中间隔(分钟)<input class="in" id="pInt" value="${esc(s.publish.interval_min)}"></label>
        <label class="full"><span><input type="checkbox" id="pOn" ${s.publish.enabled ? 'checked' : ''}> 开启自动发布（选股后、盘中定时、15:45 收盘）</span></label>
        <label class="full"><span><input type="checkbox" id="pPush" ${s.publish.push ? 'checked' : ''}> 自动 git push（需要本机已安装 Git 并登录过 GitHub）</span></label></div>
        <p class="hint">只发布：大盘行情、选股结果、入选股与AI持仓的分析、AI自动盘、因子迭代。<b class="amber">不发布</b>：我的模拟盘、自选股、推送 token。</p>
        <div class="row"><button class="btn" id="pNow">立即发布一次</button><span class="hint mono" id="pState">${S.ov && S.ov.publish ? `上次 ${esc(S.ov.publish.last || '--')} · 推送 ${esc(S.ov.publish.last_push || '--')}${S.ov.publish.error ? ' · <span class="up">' + esc(S.ov.publish.error.slice(0, 120)) + '</span>' : ''}` : ''}</span></div>`, { cls: 'c12' })}
      <div class="c12 row"><span class="sp"></span><button class="btn pri" id="sSave">保存设置</button></div>
    </div>`;
    bindLook();
    const v = id => $('#' + id).value.trim(), n = id => +v(id), list = id => v(id).split(/[,，\s]+/).filter(Boolean);
    $('#sSave').onclick = async () => {
      try {
        await api('settings', { pick: { times: [v('sT1'), v('sT2')], min_score: n('sMin'), top_n: n('sMax'), min_amount_yi: n('sAmt'), position_pct: n('sPos'), auto_trade: $('#sAuto').checked },
          risk: { stop_atr: n('rAtr'), max_stop_pct: n('rMax'), rr_1: n('rR1'), rr_2: n('rR2'), max_hold_days: n('rDays') }, init_cash: n('sCash'),
          indices: list('lIdx'), overseas: list('lOv'), net: { tdx_enabled: $('#tdxEnabled').checked }, publish: { remote: v('pRemote'), branch: v('pBranch'), interval_min: n('pInt'), enabled: $('#pOn').checked, push: $('#pPush').checked }, notify: { pushplus_token: v('nPP'), serverchan_key: v('nSC'), enabled: $('#nOn').checked } });
        toast('已保存'); S.settings = null; poll();
      } catch (e) { toast(e.message, 1); }
    };
    if (me) bindPersonal(me);
    const aiCfg = () => api('ai/config', { provider: $('#aiProv').value, model: $('#aiModel').value.trim(), base_url: $('#aiBase').value.trim(), format: $('#aiFmt').value, daily_limit: +$('#aiLimit').value || 300, auto_review: $('#aiAutoRev').checked, auto_sentiment: $('#aiAutoSen').checked, auto_explain: $('#aiAutoExp').checked, auto_brief: $('#aiAutoBrief').checked });
    loadRemote(); loadSources(); loadCloud();
    $('#srcProbe').onclick = () => loadSources(true);
    $('#tdxSave').onclick = async () => {
      const button = $('#tdxSave'); button.disabled = true;
      try { await api('settings', { net: { tdx_enabled: $('#tdxEnabled').checked } });
        S.settings = null; toast('行情设置已保存'); await loadSources();
      } catch (e) { toast(e.message, 1); } finally { button.disabled = false; }
    };
    $('#aiProv').onchange = () => { const p = ((S.aiStatus && S.aiStatus.presets) || {})[$('#aiProv').value]; if (p) { $('#aiModel').value = p.model; $('#aiBase').value = ''; $('#aiFmt').value = ''; } $('#aiModelSel').style.display = 'none'; };
    $('#aiPull').onclick = async () => {
      const b = $('#aiPull'); b.disabled = true; b.textContent = '…';
      try {
        const q = new URLSearchParams({ provider: $('#aiProv').value, base_url: $('#aiBase').value.trim(), format: $('#aiFmt').value });
        const r = await api('ai/models?' + q); const sel = $('#aiModelSel'), cur = $('#aiModel').value.trim();
        sel.innerHTML = `<option value="">— 从 ${r.models.length} 个模型中选择 —</option>` + r.models.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
        sel.style.display = ''; sel.onchange = () => { if (sel.value) $('#aiModel').value = sel.value; };
        toast(`拉取到 ${r.models.length} 个模型，选好后点「保存」`);
      } catch (e) { toast(e.message, 1); }
      b.disabled = false; b.textContent = '拉取';
    };
    $('#aiSave').onclick = async () => { try { await aiCfg(); toast('AI 设置已保存'); } catch (e) { toast(e.message, 1); } };
    $('#aiTest').onclick = async () => { $('#aiTestR').textContent = '连接中…'; try { await aiCfg(); const r = await api('ai/test', {}); $('#aiTestR').innerHTML = `<span class="up">成功</span> ${esc(r.model)} ${r.ms}ms：${esc(r.reply)}`; } catch (e) { $('#aiTestR').innerHTML = `<span class="up">失败：${esc(e.message)}</span>`; } };
    $('#pNow').onclick = async () => { try { await api('publish', { full: true }); toast('开始发布，约需 1 分钟，结果见日志'); } catch (e) { toast(e.message, 1); } };
    $('#nTest').onclick = async () => { try { const r = await api('notify/test', {}); toast(r.sent ? '已发送，去微信看看' : r.reason, !r.sent); } catch (e) { toast(e.message, 1); } };
  }

  function bindPersonal(me) {
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = async () => { try { await fn(); } catch (e) { toast(e.message, 1); } }; };
    on('pfCreate', () => showLogin({ has_user: false, local: me.local }));
    on('pfSave', async () => { await api('me/profile', { nickname: $('#pfNick').value, risk: $('#pfRisk').value, capital: $('#pfCap').value, style: $('#pfStyle').value, goal: $('#pfGoal').value }); toast('已保存，风险参数已同步'); renderSet(); });
    on('pwGo', async () => { const r = await api('me/password', { old: $('#pwOld').value, new: $('#pwNew').value }); toast(r.message); });
    const sl = $('#secLocal'); if (sl) sl.onchange = async () => { try { await api('me/security', { local_no_login: sl.checked }); toast(sl.checked ? '本机免登录已开启' : '本机也需要登录了'); } catch (e) { toast(e.message, 1); } };
    $$('#p-set [data-rv]').forEach(b => b.onclick = async () => { await api('me/revoke', { id: b.dataset.rv }); toast('已注销'); renderSet(); });
    on('tkGo', async () => { const r = await api('me/token', { name: $('#tkName').value }); prompt('API Token（只显示这一次，请复制保存）', r.token); renderSet(); });
    on('vkSave', async () => { const v = {}; $$('#p-set .vk').forEach(i => { if (i.value.trim()) v[i.dataset.k] = i.value.trim(); }); if (!Object.keys(v).length) return toast('没有填写新的密钥', 1); await api('me/vault', v);
      if (v.mobile_password) { await api('publish', { full: true }).catch(() => null); toast('已保存，正在加密发布个人数据，1–2 分钟后手机刷新再解锁'); } else toast('已加密保存到本机');
      renderSet(); });
    const cfg = () => api('me/security', { local_no_login: $('#secLocal') ? $('#secLocal').checked : true, remote: $('#bkRemote').value.trim(), enabled: $('#bkOn').checked });
    on('bkSaveCfg', async () => { await cfg(); toast('备份设置已保存'); });
    on('bkLocal', async () => { const r = await api('me/backup', { push: false }); toast('已加密备份到本机 ' + r.bytes + ' 字节'); renderSet(); });
    on('bkGo', async () => { await cfg(); toast('正在加密并推送…'); const r = await api('me/backup', { push: true }); toast(r.pushed ? '已推送到私有仓库' : '已备份'); renderSet(); });
    on('dbSnap', async () => { const r = await api('me/dbsnap', {}); toast(`已保存 ${r.file}（${(r.bytes / 1048576).toFixed(1)} MB）`); renderSet(); });
    on('pwResetGo', async () => { const v = $('#pwReset').value; if (!v) return toast('先输入新密码', 1); const r = await api('auth/reset', { password: v }); toast(`密码已重置（用户名 ${r.username}），手机需要用新密码重新登录`); renderSet(); });
    on('rsGo', async () => { if (!confirm('恢复会用备份覆盖「我的模拟盘」当前的持仓和记录，确定吗？')) return; const r = await api('me/restore', { password: $('#rsPw').value }); toast('已恢复（备份时间 ' + r.time + '）'); });
  }

  // ------------------------------------------------------------------ 公开网页：用密码在浏览器本地解密个人数据
  function privateStatus(time, failed) {
    return '个人数据时间 ' + time + (failed ? ' · 刷新失败，显示上次快照' : '');
  }
  async function refreshPrivate(ov) {
    const session = S.privateSession, marker = ov.private_pack_sha256 || ov.time;
    if (!session || !marker || marker === session.marker || ov.time < session.overviewTime) return;
    if (session.pending) return session.pending;
    session.overviewTime = ov.time;
    session.pending = unlockPrivate(session.key, ov.private_pack_sha256).then(priv => {
      if (S.privateSession !== session) return;
      if (priv.time < S.priv.time || (!ov.private_pack_sha256 && priv.time < ov.time)) throw new Error('个人快照早于当前发布');
      S.priv = priv;
      if (priv.remote) session.remote = priv.remote;  // 云端包不带电脑连接信息，保留本次会话已知的连接
      session.marker = marker;
      session.error = false;
    }).catch(() => {
      if (S.privateSession === session) session.error = true;
    }).finally(() => { session.pending = null; });
    return session.pending;
  }
  async function unlockPrivate(key, expectedHash, url, timeout = 15000) {
    const r = await fetch(url || 'data/private.enc?t=' + Date.now(),
      { cache: 'no-store', signal: globalThis.AbortSignal?.timeout?.(timeout) });
    if (!r.ok) throw new Error('云端加密数据暂未就绪，请稍后刷新重试');
    const buf = new Uint8Array(await r.arrayBuffer());
    if (expectedHash) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
      const actualHash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
      if (actualHash !== expectedHash) throw new Error('个人数据正在发布，请稍后重试');
    }
    if (new TextDecoder().decode(buf.slice(0, 5)) !== 'AQ5w1') throw new Error('文件格式不对');
    const salt = buf.slice(5, 21), nonce = buf.slice(21, 37), tag = buf.slice(37, 69), ct = buf.slice(69);
    const cs = crypto.subtle, te = new TextEncoder();
    const bits = new Uint8Array(await cs.deriveBits({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, key, 512));
    const hk = k => cs.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const ek = await hk(bits.slice(0, 32)), mk = await hk(bits.slice(32));
    const head = te.encode('AQ5w1'), msg = new Uint8Array(head.length + 32 + ct.length);
    msg.set(head, 0); msg.set(salt, 5); msg.set(nonce, 21); msg.set(ct, 37);
    const t2 = new Uint8Array(await cs.sign('HMAC', mk, msg));
    if (t2.some((b, i) => b !== tag[i])) throw Object.assign(new Error('密码不对'), { code: 'PRIVATE_PASSWORD' });
    const n = Math.ceil(ct.length / 32), ks = new Uint8Array(n * 32);
    for (let i = 0; i < n; i += 256) {
      const jobs = [];
      for (let j = i; j < Math.min(n, i + 256); j++) {
        const b = new Uint8Array(24); b.set(nonce, 0); new DataView(b.buffer).setBigUint64(16, BigInt(j));
        jobs.push(cs.sign('HMAC', ek, b).then(x => ks.set(new Uint8Array(x), j * 32)));
      }
      await Promise.all(jobs);
    }
    const plain = ct.map((b, i) => b ^ ks[i]);
    const txt = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    return JSON.parse(txt);
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function lsSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { } }
  function autoUnlock(ov) {
    const pw = lsGet('aq5_pw');
    if (pw) doUnlock(pw, false, ov).catch(e => {
      if (e.code === 'PRIVATE_PASSWORD') lsSet('aq5_pw', null);
    });
  }
  async function doUnlock(pw, remember, overview) {
    if (S.unlocking) throw new Error('正在解锁，请稍候');
    if (!window.crypto || !crypto.subtle || typeof DecompressionStream === 'undefined') throw new Error('这个浏览器不支持本地解密，请换用系统自带浏览器或 Chrome（需 https 地址）');
    S.unlocking = true;
    try {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
      const ov = overview || await sj('latest.json');
      const priv = await unlockPrivate(key, ov.private_pack_sha256);
      if (!ov.private_pack_sha256 && priv.time < ov.time) throw new Error('个人数据正在发布，请稍后重试');
      S.privateSession = { key, marker: ov.private_pack_sha256 || ov.time, overviewTime: ov.time, remote: priv.remote };
      S.priv = priv;
      if (remember) lsSet('aq5_pw', pw);
    } finally { S.unlocking = false; }
    document.body.classList.add('unlocked');
    syncLook(S.priv.look);
    const b = $('#unlockBtn'); if (b) b.textContent = '已解锁 ' + (S.priv.profile.nickname || '');
    toast('云端个人数据已解锁（数据时间 ' + S.priv.time.slice(5, 16) + '）');
    await pollLive();
    await poll(); const [p, a] = location.hash.slice(1).split('/'); show(PAGES.includes(p) ? p : 'mon', a);
    clearInterval(S.timers.rc); // 清理旧版本遗留的本机重连计时器；不再自动探测。
    delete S.timers.rc;
  }
  function showUnlock() {
    if (S.priv) { if (confirm('锁定并清除本机记住的密码？')) { S.priv = null; S.privateSession = null; S.livePrivate = null; S.forecastRequest = null; S.forecastResults = {}; S.decisionRequest = null; S.decisionResults = {}; lsSet('aq5_pw', null); location.reload(); } return; }
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box" style="max-width:380px">${panel('UNLOCK <small>解锁个人数据</small>', `<p class="hint">输入电脑端设置的「手机查看密码」。自选股、我的模拟盘只在你的浏览器里解密，GitHub 上只有密文。</p>
      <div class="ticket"><label class="full">密码<input class="in" id="ulP" type="password" autocomplete="current-password"></label>
      <label class="full"><span><input type="checkbox" id="ulR" checked> 在这台手机上记住（换设备或丢手机请在电脑端改密码）</span></label></div>
      <div class="row"><span class="sp"></span><button class="btn" id="ulC">取消</button><button class="btn pri" id="ulGo">解锁</button></div>`)}</div>`;
    document.body.appendChild(m);
    $('#ulC', m).onclick = () => m.remove();
    const go = async () => { $('#ulGo', m).textContent = '解密中…'; try { await doUnlock($('#ulP', m).value, $('#ulR', m).checked); m.remove(); } catch (e) { $('#ulGo', m).textContent = '解锁'; toast(e.message, 1); } };
    $('#ulGo', m).onclick = go; $('#ulP', m).onkeydown = e => { if (e.key === 'Enter') go(); };
  }

  // ------------------------------------------------------------------ 登录
  async function showLogin(me) {
    if ($('#loginBox')) return;
    me = me || await fetch('/api/auth/me').then(r => r.json()).catch(() => ({}));
    if (me.authorized || $('#loginBox')) return;
    const setup = me.has_user === false;
    const m = document.createElement('div'); m.className = 'modal'; m.id = 'loginBox';
    m.innerHTML = `<div class="box" style="max-width:380px">${panel(setup ? 'SETUP <small>创建你的账号</small>' : 'LOGIN <small>登录 A量化</small>', setup && !me.local
      ? '<p>还没有账号。请先在<b class="amber">电脑本机</b>打开 A量化，在「设置 → 账号安全」里创建账号，然后手机再来登录。</p>'
      : `<div class="ticket"><label class="full">用户名<input class="in" id="lgU" autocomplete="username" value="${setup ? 'me' : ''}"></label>
         <label class="full">密码<input class="in" id="lgP" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" placeholder="${setup ? '至少8位，字母+数字' : ''}"></label></div>
         <p class="hint">${setup ? '账号只保存在你自己的电脑上（密码加盐哈希），用于保护手机访问。' : `登录后半年内免登录；用户名不区分大小写${me.username_hint ? `，以「${esc(me.username_hint)}」开头` : ''}。建议让浏览器记住密码。`}</p>
         ${!setup && me.local ? '<p class="hint"><a href="#" id="lgForgot">忘记用户名或密码？在这台电脑上直接重置</a></p>' : !setup ? '<p class="hint">忘记了？回到电脑上打开 A量化，「设置 → 账号安全」可以直接重置。</p>' : ''}
         <div class="row"><span class="sp"></span><button class="btn pri" id="lgGo">${setup ? '创建并登录' : '登录'}</button></div>`)}</div>`;
    document.body.appendChild(m);
    const go = async () => {
      try {
        await api(setup ? 'auth/setup' : 'auth/login', { username: $('#lgU', m).value, password: $('#lgP', m).value });
        m.remove(); toast('欢迎回来'); boot();
      } catch (e) { toast(e.message, 1); }
    };
    const b = $('#lgGo', m); if (b) { b.onclick = go; $('#lgP', m).onkeydown = e => { if (e.key === 'Enter') go(); }; }
    const fg = $('#lgForgot', m); if (fg) fg.onclick = async e => { e.preventDefault();
      const pw = prompt('输入新密码（至少 6 位）'); if (!pw) return;
      try { const r = await api('auth/reset', { password: pw }); m.remove(); toast(`已重置，你的用户名是「${r.username}」`); boot(); } catch (er) { toast(er.message, 1); } };
  }
  // ------------------------------------------------------------------ 全局 AI 助手
  function initAssistant() {
    if (STATIC || $('#aiFab')) return;
    const fab = document.createElement('button'); fab.id = 'aiFab'; fab.title = 'AI 助手（Ctrl+K）'; fab.innerHTML = '<b>AI</b>';
    const dr = document.createElement('div'); dr.id = 'aiDrawer'; dr.hidden = true;
    dr.innerHTML = `<div class="ph"><h3>AI <small>助手 · 看得到平台实时数据</small></h3><div class="r"><button class="btn sm" id="aiClr">清空</button><button class="btn sm" id="aiX">×</button></div></div>
      <div id="aiMsgs"></div><div id="aiQuick"></div>
      <div class="aiIn"><textarea id="aiInput" rows="2" placeholder="问我：今天哪个板块最强？我的持仓要不要止损？这只股票能买吗？"></textarea><button class="btn pri" id="aiSend">发送</button></div>`;
    document.body.append(fab, dr);
    try { S.chat = JSON.parse(sessionStorage.getItem('aq5_chat') || '[]'); } catch { S.chat = []; }
    const save = () => { try { sessionStorage.setItem('aq5_chat', JSON.stringify(S.chat.slice(-20))); } catch { } };
    const draw = () => {
      $('#aiMsgs').innerHTML = S.chat.length ? S.chat.map(m => `<div class="msg ${m.role}">${m.role === 'user' ? esc(m.content) : md(m.content)}</div>`).join('')
        : '<div class="hint" style="padding:10px">我能看到大盘、板块、你的持仓、自选和最近的选股。在个股页打开我，我还会读那只股票的完整分析。</div>';
      $('#aiMsgs').scrollTop = 1e9;
      const qs = ['今天市场怎么样？', '哪些板块最强，为什么？', '我的持仓该怎么处理？'];
      if (S.page === 'forecast' && S.anly) qs.unshift(`${S.anly.name} 现在能买吗？`);
      if (S.page === 'pick') qs.unshift('解释一下最近这次选股');
      $('#aiQuick').innerHTML = qs.map(q => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('');
      $$('#aiQuick [data-q]').forEach(b => b.onclick = () => { $('#aiInput').value = b.dataset.q; send(); });
    };
    const send = async () => {
      const t = $('#aiInput').value.trim(); if (!t) return;
      $('#aiInput').value = ''; S.chat.push({ role: 'user', content: t }); draw();
      $('#aiMsgs').insertAdjacentHTML('beforeend', '<div class="msg assistant loading">思考中</div>'); $('#aiMsgs').scrollTop = 1e9;
      try {
        const r = await api('ai/chat', { messages: S.chat, page: S.page, code: S.page === 'forecast' && S.anly ? S.anly.code : null });
        S.chat.push({ role: 'assistant', content: r.answer });
      } catch (e) { S.chat.push({ role: 'assistant', content: '出错了：' + e.message }); }
      save(); draw();
    };
    const open = v => { dr.hidden = !v; fab.classList.toggle('on', v); if (v) { draw(); setTimeout(() => $('#aiInput').focus(), 50); } };
    fab.onclick = () => open(dr.hidden);
    $('#aiX').onclick = () => open(false);
    $('#aiClr').onclick = () => { S.chat = []; save(); draw(); };
    $('#aiSend').onclick = send;
    $('#aiInput').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(dr.hidden); } });
  }
  async function boot() {
    initAssistant();
    if (STATIC && !$('#unlockBtn')) {
      const b = document.createElement('button'); b.className = 'btn sm pri'; b.id = 'unlockBtn'; b.textContent = '解锁个人';
      b.onclick = showUnlock; $('.status').prepend(b);
    }
    if (!STATIC) {
      const me = await fetch('/api/auth/me').then(r => r.json()).catch(() => ({}));
      S.auth = me;
      if (!me.authorized) { showLogin(me); return; }
    }
    api('settings').then(s => { S.settings = s; syncLook(s.look); }).catch(() => { });
    const [page, arg] = location.hash.slice(1).split('/');
    if (STATIC && (page === 'forecast' || (page === 'anly' && arg))) {
      show(page, arg);
      poll();
      return;
    }
    poll().then(() => { const [p, a] = location.hash.slice(1).split('/'); show(PAGES.includes(p) ? p : 'mon', a); });
  }
  boot();
  S.timers.live = setInterval(pollLive, 3000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !STATIC || !S.ov) return;
    paintLive(); pollLive(); poll();
  });
})();
