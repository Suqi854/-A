"""Evidence intake. All comparisons are at the supplied cutoff, all routes shadow-only."""
from datetime import date
import hashlib
import json
import re
from .rules import (RULE, ROUTES, U, features, status, stamp, valid, number, conjunction,
                    research, plan, risk_free)


def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,ensure_ascii=False,allow_nan=False,
                                     separators=(",",":")).encode()).hexdigest()


def board(code):
    for prefix, label in (("sh60[0135]", "MAIN"), ("sz00[0123]", "MAIN"),
                          ("sz30[01]", "GEM"), ("sh688","STAR"), ("bj920","BSE")):
        if re.fullmatch(prefix+"[0-9]{3}",code):
            return label
    raise ValueError("unsupported exchange or identity")


def timely(e, cutoff):
    try:
        return bool(e.get("source","").strip() and e.get("version","").strip()
                and e["source"].upper()!=U and e["version"].upper()!=U
                and stamp(e["published_at"]) <= stamp(e["received_at"]) <= cutoff)
    except (KeyError, ValueError, TypeError, AttributeError):
        return False


def business(e, cutoff, code, close):
    # Evidence is reviewed structured input. A valid hash alone cannot establish truth.
    names = ("primary","scope","ownership","sales_profit","orders","catalyst","valuation","no_warning")
    checks = dict.fromkeys(names)
    out = dict(checks=checks, inputs_hash=digest(e))
    if not e or not timely(e,cutoff) or e.get("symbol")!=code:
        return out
    refs = e.get("documents",[])
    if not isinstance(refs,list) or not refs:
        return out
    if any(not timely(r,cutoff) or r.get('symbol')!=code or not r.get("page")
           or not re.fullmatch("[0-9a-f]{64}",r.get("sha256","")) or
           not re.fullmatch(r"https://(?:[a-zA-Z0-9-]+\.)*(?:cninfo\.com\.cn|sse\.com\.cn|szse\.cn)/[^ ]+",r["source"])
           or r.get("verified") is not True for r in refs):
        return out
    checks["primary"]=True
    out["documents"]=[{k:r[k] for k in ("version","published_at","received_at","source","page","sha256")}
                      for r in refs]
    refs_by_version={r["version"]:r for r in refs}
    if len(refs_by_version)!=len(refs) or any(stamp(r["received_at"])>stamp(e["received_at"]) for r in refs) or any(e.get('bindings',{}).get(k) not in refs_by_version
        for k in names[1:]):
        return out
    checks["scope"]=all(isinstance(e.get(k),str) and e[k].strip() for k in
                        ("chain","segment","issuer","period","counterevidence","consolidation"))
    pct=e.get("stake_pct")
    if number(pct):
        checks["ownership"]=0<pct<=100 and e.get("relationship") in ("direct","controlled","minority") and (
            e["relationship"]!="direct" or pct==100)
    # Never multiply a controlled entity's already attributable profit a second time.
    s,total,p,net=(e.get(k) for k in ("segment_sales","total_sales","attributable_segment_profit","net_profit"))
    if all(number(i) for i in (s,total,p,net)):
        checks["sales_profit"]=0<s<=total and p>0 and net>0 and e.get("currency")=="CNY"
        if total>0 and net>0:
            out.update(sales_share=s/total,profit_share=p/net)
    if "order_cny" in e:
        checks["orders"]=bool(e.get("customer")) and e.get("binding") is True and number(e["order_cny"]) and e["order_cny"]>0
    if "event_at" in e:
        checks["catalyst"]=bool(e.get("event")) and stamp(e["event_at"])>cutoff and e.get("event_active") is True
    shares,profit,pe = (e.get(k) for k in ("diluted_shares","conservative_profit_cny","benchmark_pe"))
    if all(number(i) and i>0 for i in (shares,profit,pe)) and e.get("scenario_basis"):
        implied=close*shares/pe
        out.update(implied_profit_cny=implied, headroom=profit/implied-1)
        checks["valuation"]=profit>implied
    if type(e.get("material_warning")) is bool:
        checks["no_warning"]=not e["material_warning"]
    return out


def series(obj, code, expected, cutoff):
    if obj.get("symbol")!=code or obj.get("source") not in ("tencent","sina") or obj.get("adjustment")!="none":
        raise ValueError("identity_source_or_adjustment")
    if obj.get("interval")!="1d" or obj.get("cache",{}).get("used") is not False or obj.get("cache",{}).get("status") in ("stale","fallback"):
        raise ValueError("interval_or_cache")
    received=stamp(obj["fetched_at"])
    start=stamp(obj.get("started_at") or obj["completion_cutoff"]) if obj.get("started_at") or obj.get("completion_cutoff") else None
    if received>cutoff or (start and start>received):
        raise ValueError("receipt_after_cutoff")
    bars=obj["bars"]
    rows=[]
    for b in bars:
        if b.get("complete") is not True or not (b.get("calendar_completion") is True or
              (obj.get("calendar_basis")=="downstream" and b["date"] in expected)):
            continue
        if b["date"]>expected[-1] or b.get("source",obj["source"])!=obj["source"] or (
            b.get("adjustment","none")!="none"):
            raise ValueError("future_or_mixed_bars")
        if b["date"] in expected and received<stamp(b["date"]+"T15:00:00+08:00"):
            raise ValueError("preclose_daily")
        if b.get("source_timestamp"):
            observed=stamp(b["source_timestamp"])
            if observed>received or observed.date().isoformat()!=b["date"]:
                raise ValueError("bar_clock")
        if b["date"] in expected and b.get("action") is True:
            raise ValueError("action_inside_raw_window")
        rows.append(dict(date=b["date"],open=b["open"],close=b["close"],high=b["high"],low=b["low"],
                         volume=b["volume_shares"]))
    if ([b["date"] for b in rows[-65:]]!=expected or not all(map(valid,rows[-65:]))
        or len(set(b["date"] for b in rows))!=len(rows)):
        raise ValueError("gap_stale_duplicate_or_invalid")
    fresh=bool(start and start>stamp(expected[-1]+"T15:30:03+08:00"))
    return rows[-65:],fresh


def inspect_one(stock, ctx):
    code=stock["symbol"]
    expected, cutoff, next_day, boards, live_window=ctx
    cat=board(code)
    mode=stock.get("origin")
    if mode not in ("system","manual","observe","excluded"):
        raise ValueError("origin")
    rows,fresh=series(stock["series"],code,expected,cutoff)
    f=features(rows)
    e=stock.get("context",{})
    if (not timely(e,cutoff) or e.get("symbol")!=code or e.get("session")!=expected[-1]
            or stamp(e["published_at"])<stamp(expected[-1]+"T15:00:00+08:00")):
        e={}
    def flag(key):
        z=e.get(key)
        return z if type(z) is bool else None
    cap,free,capacity,need=(e.get(k) for k in ("cap_cny","float_cny","capacity_cny","required_cny"))
    caps=all(number(n) for n in (cap,free)) and 0<free<=cap
    small=cap<=5e9 if caps else None
    liquid=(0<need<=capacity) if number(need) and number(capacity) and e.get('capacity_basis') else None
    extra={}
    for k in ("market","industry","leader"):
        d=e.get(k,{})
        if (d.get("id") and d["id"]!=code and d.get("from")==expected[-6] and d.get("to")==expected[-1]
            and number(d.get("return5")) and d["return5"]>-1 and d.get("basis") and timely(d,cutoff)
            and stamp(d["published_at"])>=stamp(expected[-1]+"T15:00:00+08:00")):
            extra[k]=d["return5"]
    ids=[e[k]["id"] for k in extra]
    if len(set(ids))!=len(ids):
        extra={}
    rel={k:f["values"]["return5"]-extra[k] if k in extra else None for k in ("market","industry","leader")}
    f["values"].update(excess5=rel,small_preference=small,float_ratio=free/cap if caps else None,
                       market_phase=e.get("market_phase",U),theme_phase=e.get("theme_phase",U))
    f["values"].update(below_ma20_and_ma60=f["reference"]<min(f["values"]["ma20"],f["values"]["ma60"]),
        cap_cny=cap if caps else None,float_cny=free if caps else None,capacity_cny=capacity if liquid is not None else None,
        required_cny=need if liquid is not None else None)
    gates=dict(in_scope=cat in boards,fresh_decision=True if live_window else None,session_receipt=True if fresh else None,
               tradable=flag("tradable"),ordinary=flag("non_st"),no_action=flag("clean_actions_65"),
               no_adverse=flag("no_material_risk"),liquid=liquid,cap_verified=True if caps else None,
               market_ok=e["market_phase"] in ("advance","range") if e.get("market_phase") in
               ("advance","range","decline") else None,theme_ok=e["theme_phase"] in ("early","rotation","stable")
               if e.get("theme_phase") in ("early","rotation","stable","climax","fading") else None)
    gates.update({"relative_"+k:val>=0 if val is not None else None for k,val in rel.items()})
    dossier=business(stock.get("business",{}),cutoff,code,f["reference"])
    if dossier["checks"]["no_warning"] is False:
        gates["no_adverse"]=False
    if mode=="manual":
        m=stock.get("manual",{})
        gates["manual_evidence"]=bool(timely(m,cutoff) and m.get("reason") and m.get("risk") and m.get("counterevidence")
                               and m.get("symbol")==code and m["source"]!=stock["series"]["source"])
    if mode in ("excluded","observe"):
        gates["permitted_origin"]=False
    hard=[k for k,v in f["hard"].items() if v]+[k for k in
          ("in_scope","tradable","ordinary","no_adverse","permitted_origin") if gates.get(k) is False]
    soft=[k for k,v in f["soft"].items() if v]+[k for k,v in gates.items() if v is False and k not in hard]
    missing=[k for k,v in gates.items() if v is None]
    lanes={}
    for lane,ver in ROUTES.items():
        if lane=="C":
            checks={**dossier["checks"],"price_confirm":f["turn"],
                    "rotation":e["theme_phase"] in ("early","rotation") if gates["theme_ok"] is not None else None}
            pool=checks["primary"] is True and checks["scope"] is True
        else:
            checks=dict(f["checks"][lane])
            pool=research(f,lane)
            if lane=="A":
                event=e.get("catalyst_reference",{})
                checks["catalyst_review"]=flag("catalyst_confirmed") if (timely(event,cutoff)
                    and event.get("symbol")==code and event.get("verified") is True and event.get("event")
                    and re.fullmatch(r"https://(?:[a-zA-Z0-9-]+\.)*(?:cninfo\.com\.cn|sse\.com\.cn|szse\.cn)/[^ ]+",event["source"])
                    and re.fullmatch("[0-9a-f]{64}",event.get("sha256","")) and event.get("page")
                    and stamp(event["event_at"])>cutoff) else None
        strategy=conjunction(checks.values())
        p=plan(f,lane,next_day)
        # All terminal rejections dominate both provenance and human preference.
        if hard or (lane=="C" and checks["no_warning"] is False):
            state,why="EXCLUDED","HARD"
        elif lane=="C" and (checks["primary"] is None or checks["scope"] is None):
            state,why="UNKNOWN","EVIDENCE"
        elif not pool:
            state,why="OUT","NO_SETUP"
        elif soft:
            state,why="RESEARCH","DOWNGRADE"
        elif missing or None in checks.values():
            state,why="RESEARCH","EVIDENCE"
        elif not strategy or not p["target"]:
            state,why="WAIT","NO_CONFIRMATION"
        elif mode=="manual":
            state,why="MANUAL_REVIEW","INDEPENDENT"
        else:
            state,why="CANDIDATE","CONFIRMED"
        lanes[lane]=dict(version=ver,state=state,reason=why,pool=pool,plan=p,
                         checks={k:status(v) for k,v in checks.items()})
    return dict(symbol=code,board=cat,origin=mode,source=stock["series"]["source"],
                received=stock["series"]["fetched_at"],session=expected[-1],basis="none",
                factors=f["values"],hard=hard,downgrade=soft,unknown=missing,
                gates={k:status(v) for k,v in gates.items()},legacy_formula=f["legacy"],
                risk_checks={k:status(not v) for k,v in {**f["hard"],**f["soft"]}.items()},
                context_source=e.get("source",U),context_version=e.get("version",U),
                reference=f["reference"],source_finality=stock["series"].get("source_finality",U),
                benchmarks={k:{a:e[k][a] for a in ("id","basis","return5","version","source")} for k in extra},
                manual_basis={k:m.get(k,U) for k in ("source","reason","risk","counterevidence")} if mode=="manual" and gates["manual_evidence"] else None,
                business=dossier,lanes=lanes,stock_hash=digest(stock))


def screen(req):
    if req.get("schema")!="screen-input-v1":
        raise ValueError("schema")
    cutoff=stamp(req["as_of"])
    if "audit_only" in req and type(req["audit_only"]) is not bool:
        raise ValueError("audit flag")
    claimed=req.get("skills_used")
    cal=req["calendar"]
    days=cal["sessions"]
    if not timely(cal,cutoff) or days!=sorted(set(days)) or any(
        date.fromisoformat(s).weekday()>4 for s in days):
        raise ValueError("calendar")
    past=[s for s in days if stamp(s+"T15:30:03+08:00")<cutoff]
    if len(past)<65 or len(past)>=len(days) or req["session"]!=past[-1]:
        raise ValueError("cutoff_or_expiry")
    live_window=cutoff<stamp(days[len(past)]+"T09:15:00+08:00")
    if not live_window and req.get("audit_only") is not True:
        raise ValueError("missed_preopen_deadline")
    live_window=live_window and req.get("audit_only") is not True
    if live_window and (not isinstance(claimed,list) or not claimed or any(
            not isinstance(v,str) or not v.strip() or v==U for v in claimed)):
        raise ValueError("declare executed skills or use audit mode")
    scope=req["scope"]
    syms=scope["symbols"]
    if (not timely(scope,cutoff) or not syms or len(syms)!=len(set(syms))
            or any(not board(s) for s in syms)):
        raise ValueError("scope_or_duplicate")
    boards=scope.get("boards",["MAIN"])
    if not isinstance(boards,list) or not boards or not set(boards)<={"MAIN","GEM","STAR","BSE"}:
        raise ValueError("boards")
    stocks={x["symbol"]:x for x in req["stocks"]}
    if len(stocks)!=len(req["stocks"]) or not set(stocks)<=set(syms):
        raise ValueError("duplicate_or_outside_scope")
    records=[]
    for s in syms:
        if s not in stocks:
            records.append(dict(symbol=s,state="PENDING"))
            continue
        try:
            records.append(inspect_one(stocks[s],(past[-65:],cutoff,days[len(past)],boards,live_window)))
        except (KeyError,ValueError,AttributeError,TypeError,IndexError,ZeroDivisionError) as exc:
            records.append(dict(symbol=s,state="UNKNOWN",error=str(exc)[:100]))
    ranks={}
    for lane in ROUTES:
        items=[r for r in records if r.get("lanes",{}).get(lane,{}).get("state")=="CANDIDATE"]
        # Single relative-strength key (no sum). Preference only breaks otherwise exact ties.
        items.sort(key=lambda r:(-r["factors"]["excess5"]["industry"],
                                 r["factors"]["small_preference"] is not True if lane=="A" else False,
                                 r["symbol"]))
        ranks[lane]=[r["symbol"] for r in items]
    unique=sorted(set(s for ss in ranks.values() for s in ss))
    ok=sum("lanes" in r for r in records)
    pend=len(syms)-len(stocks)
    result=dict(schema="screen-result-v1",rule=RULE,strategies=ROUTES,run_type="SHADOW",
                skills_declared=req.get("skills_used",U),executor="screen.screen",
                skills_verified=False,scope_source=scope["source"],scope_version=scope["version"],
                calendar_source=cal["source"],calendar_version=cal["version"],boards=boards,audit_only=not live_window,
                as_of=req["as_of"],session=past[-1],next_session=days[len(past)],
                evaluation_sessions=days[len(past):len(past)+10],scope_hash=digest(scope),input_hash=digest(req),calendar_hash=digest(cal),
                coverage=dict(total=len(syms),evaluated=ok,pending=pend,unknown=len(stocks)-ok),
                ranking=ranks,unique=unique,records=records,
                verdict="影子候选，尚待次日触发" if unique else "暂无合适标的",
                alternative="等待下一批独立证据",orders=False)
    result["result_id"]=digest(result)
    return result
