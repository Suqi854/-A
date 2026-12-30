"""Local-only historical diagnostic. Read the frozen public OHLCV cache, never a portfolio."""
from collections import Counter,defaultdict
import csv, hashlib, json, statistics, sys
from pathlib import Path
from .rules import features, research, risk_free, plan, HORIZONS, valid
from .outcomes import path, trigger, continuous
from .gate import digest

def save(path,rows):
    if not rows:
        return
    with path.open("w",encoding="utf-8-sig",newline="") as f:
        w=csv.DictWriter(f,fieldnames=rows[0].keys())
        w.writeheader()
        w.writerows(rows)


def rows_from_file(path, code, provider='tencent'):
    if not path.is_file():
        return {}
    o=json.loads(path.read_text("utf8"))
    symbol=code if len(code)==8 else ("sh" if code.startswith("6") else "sz")+code
    expected = {"tencent": f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={symbol},day,2026-01-01,2026-12-29,320,",
        "sina": f"https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol={symbol}&scale=240&ma=no&datalen=800"}
    if o["symbol"]!=symbol or o["source"]!=expected[provider]:
        raise ValueError("Wrong series "+code)
    m={}
    for t in o["day"]:
        d=t[0]
        if d in m:
            raise ValueError("duplicate "+code)
        m[d]=dict(date=d, open=float(t[1]), close=float(t[2]), high=float(t[3]), low=float(t[4]),
                  volume=float(t[5])*100, action=len(t)>6)
    return m


def average(a):
    v=[x for x in a if x is not None]
    return sum(v)/len(v) if v else None


def pct(v):
    return round(100*v,5) if v is not None else "UNKNOWN"


def summarize(part, group, h, ledger, count, items):
    views=[r for r in items if ledger=="ALL" or r["trigger"]=="TOUCHED"]
    ok=[(r,r[ledger][h]) for r in views if r[ledger][h]["gross"] is not None]
    gross=[o["gross"] for r,o in ok]
    byday=defaultdict(list)
    for r,o in ok:
        byday[r["date"]].append(o["gross"])
    first=Counter(o["first"] for r,o in ok)
    ex=[o["gross"]-r["market"][ledger][h] for r,o in ok if r["market"][ledger][h] is not None]
    ind=[o["gross"]-r["peers"][ledger][h] for r,o in ok if r["peers"][ledger][h] is not None]
    ret=dict(part=part,group=group,horizon=h,ledger=ledger,eligible=count,signals=len(items),
             trigger_unknown=sum(r["trigger"]=="UNKNOWN" for r in items),observed=len(views),
             coverage_pct=pct(len(views)/count if count else None),valid=len(ok),days=len(byday),
             missing=len(views)-len(ok),mature_pct=pct(len(ok)/len(views) if views else None),
             gross_pct=pct(average(gross)),median_pct=pct(statistics.median(gross) if gross else None),
             day_equal_pct=pct(average(average(y) for y in byday.values())),
             win_pct=pct(average(x>0 for x in gross)),down_pct=pct(average(x<0 for x in gross)),
             flat=sum(x==0 for x in gross),worst_pct=pct(min(gross) if gross else None),
             q05_pct=pct(sorted(gross)[int(.05*(len(gross)-1))] if gross else None),
             avg_loss_pct=pct(average(x for x in gross if x<0)),
             market_n=len(ex),market_excess_pp=pct(average(ex)),peer_n=len(ind),peer_excess_pp=pct(average(ind)),
             mae_pct=pct(average(o["mae"] for r,o in ok)),mfe_pct=pct(average(o["mfe"] for r,o in ok)),
             target_first=first["TARGET"],stop_first=first["STOP"],neither=first["NEITHER"],
             order_unknown=first["UNKNOWN"]+len(views)-len(ok),cost_net="UNKNOWN",actual_fills="UNKNOWN",
             paper_reason="REFERENCE" if ledger=="ALL" else "T_PLUS_ONE" if h==1 else "STATUS_FEES_UNKNOWN")
    for bps in [10,30,50]:
        can=ledger=="OPEN" and h>=2
        ret["stress_"+str(bps)+"bp_pct"]=pct(average(x-bps/10000 for x in gross) if can else None)
        ret["stress_win_"+str(bps)+"bp_pct"]=pct(average(x>bps/10000 for x in gross) if can else None)
    if group.endswith("_FULL"):
        ret.update({k:"UNKNOWN" for k in ret if k not in ("part","group","ledger","horizon")})
        ret.update(paper_reason="NO_PIT_CONTEXT")
    return ret


def run(root, out):
    protocol=json.loads((root/"protocol.json").read_text("utf8"))
    scope_path=root/"scope.json"
    if hashlib.sha256(scope_path.read_bytes()).hexdigest()!=protocol["scope_sha256"]:
        raise ValueError("scope mismatch")
    if protocol["locked"]!=1.5 or protocol["window"]!=list(HORIZONS):
        raise ValueError("unregistered parameters")
    scope=json.loads(scope_path.read_text("utf8"))
    days=scope["sessions"]
    names=scope["preselected"]
    if set(names)&set(scope["excluded"]):
        raise ValueError("case leakage")
    out.mkdir(exist_ok=True,parents=True)
    data={s:rows_from_file(root/"daily"/(s+".json"),s,protocol.get("provider","tencent")) for s in list(names)+["sh000300"]}
    idx=data.pop("sh000300")
    if sorted(idx)!=[d for d in days if d<=protocol["label_to"]]:
        raise ValueError("calendar mismatch")
    groups=defaultdict(list)
    for code,meta in names.items():
        if meta["group"] and meta["group"] not in ("-","其他"):
            groups[meta["group"]].append(code)
    checks=Counter()
    records=[]
    diary=[]
    paired=[]
    namesets=["POOL","HIGH20","V1","V1_PASS_RISK","A_POOL","A_TECH","B_POOL","B_TECH",
              "A_RANK1","B_RANK1","A_RANKABLE","B_RANKABLE","A_V1_REJECT","B_V1_REJECT","V1_VETO","OTHER",
              "A_VOL1","A_VOL2","B_VOL1","B_VOL2","C_FULL","A_FULL","B_FULL"]
    tests=defaultdict(list)
    universe=Counter()
    cut=protocol["label_to"]
    for i,day in enumerate(days):
        if not protocol["start"]<=day<=protocol["last_signal"]:
            continue
        part="TRAIN" if day<=protocol["train_to"] else "SELECT" if day<=protocol["select_to"] else day[:7]
        if part in ("TRAIN","SELECT") and days[i+10] > protocol["train_to" if part=="TRAIN" else "select_to"]:
            checks[part+"_purged_days"]+=1
            continue
        past=days[i-64:i+1]
        future=[d for d in days[i+1:i+11] if d<=cut]
        mkt=[idx[d]["close"] for d in past]
        regime="UP" if mkt[-1]>average(mkt[-20:])>average(mkt[-60:]) else (
            "DOWN" if mkt[-1]<average(mkt[-20:])<average(mkt[-60:]) else "MIXED")
        is_test=part not in ("TRAIN","SELECT")
        segments=[part]+(["OOS","OOS_"+regime] if is_test else [])
        def outcomes_for(bars):
            return {kind:{k:(bars[days[i+k]]["close"]/bars[day if kind=="ALL" else days[i+1]][
                "close" if kind=="ALL" else "open"]-1 if k<=len(future) and bars.get(day)
                and continuous([bars.get(d) for d in future[:k]],future[:k]) else None)
                    for k in HORIZONS} for kind in ("ALL","OPEN")}
        market=outcomes_for(idx)
        # All peer constituents are frozen before the signal, never selected by future coverage.
        paths={s:outcomes_for(data[s]) for codes in groups.values() for s in codes if len(codes)>=3}
        daily=[]
        excluded=Counter()
        for code,bars in data.items():
            hist=[bars.get(d) for d in past]
            if any(not r or not valid(r) for r in hist):
                excluded["gap_invalid"]+=1
                continue
            if any(r["action"] for r in hist):
                excluded["corporate_action"]+=1
                continue
            f=features(hist)
            v1=bool(f["legacy"]["phase"])
            ok=risk_free(f)
            labels={"POOL"}
            if f["reference"]>f["values"]["high20"]:
                labels.add("HIGH20")
            if v1:
                labels.update(["V1","V1_PASS_RISK" if ok else "V1_VETO"])
            for lane in ("A","B"):
                if research(f,lane):
                    labels.add(lane+"_POOL")
                if ok and all(f["checks"][lane].values()):
                    labels.add(lane+"_TECH")
                    if not v1:
                        labels.add(lane+"_V1_REJECT")
            if not v1 and "A_POOL" not in labels and "B_POOL" not in labels:
                labels.add("OTHER")
            if ok:
                for v in (1,2):
                    alt=features(hist,v)
                    for lane in ("A","B"):
                        if all(alt["checks"][lane].values()):
                            labels.add(lane+"_VOL"+str(v))
            peers=[s for s in groups.get(names[code]["group"],[]) if s!=code]
            # Other symbols' forward paths are only used for labels, not eligibility or rank.
            def peer_return(kind,h):
                if len(peers)<2:
                    return None
                rr=[paths[s][kind][h] for s in peers]
                return average(rr) if None not in rr else None
            peer={kind:{k:peer_return(kind,k) for k in HORIZONS} for kind in ("ALL","OPEN")}
            peer5=None
            if len(peers)>=2 and all(continuous([data[s].get(t) for t in past[-6:]],past[-6:]) for s in peers):
                peer5=average(data[s][day]["close"]/data[s][past[-6]]["close"]-1 for s in peers)
            diff=f["values"]["return5"]-peer5 if peer5 is not None else None
            daily.append(dict(code=code,date=day,labels=labels,features=f,excess=diff,
                              peers=peer,market=market,regime=regime))
        for lane in ("A","B"):
            qualified=[r for r in daily if lane+"_TECH" in r["labels"] and r["excess"] is not None and r["excess"]>=0]
            for r in qualified:
                r["labels"].add(lane+"_RANKABLE")
            if qualified:
                min(qualified,key=lambda r:(-r["excess"],r["code"]))["labels"].add(lane+"_RANK1")
        for seg in segments:
            universe[seg]+=len(daily)
        diary.append(dict(day=day,partition=part,regime=regime,total=len(names),eligible=len(daily),
                          gap=excluded["gap_invalid"],action=excluded["corporate_action"],
                          **{k:sum(k in r["labels"] for r in daily) for k in namesets if not k.endswith("_FULL")}))
        checks.update(excluded)
        paired_day=[]
        for rec in daily:
            code=rec["code"]
            f=rec["features"]
            obs=[data[code].get(d) for d in future]
            cache={}
            for group in sorted(rec["labels"]):
                lane=group[0] if group.startswith(("A_","B_")) else "base"
                key=(lane,group[-1] if "_VOL" in group else "main")
                if key not in cache:
                    ff=features([data[code][d] for d in past],int(key[1])) if key[1]!="main" else f
                    p=plan(ff,lane,days[i+1])
                    tr=trigger(p,obs[0] if obs else None)
                    rr=dict(date=day,trigger=tr,market=market,peers=rec["peers"])
                    rr["ALL"]={k:path(p,obs,future,k) for k in HORIZONS}
                    if tr=="TOUCHED":
                        rr["OPEN"]={k:path(p,obs,future,k,obs[0]["open"]) for k in HORIZONS}
                    cache[key]=rr
                row=cache[key]
                for seg in segments:
                    tests[seg,group].append(row)
                if is_test and group in ("V1_PASS_RISK","V1_VETO","A_RANKABLE","B_RANKABLE"):
                    paired_day.append((rec["labels"],row,group))
                if group in ("V1","A_TECH","B_TECH","V1_VETO","HIGH20"):
                    out5=row["ALL"][5]
                    outcome=dict(date=day,code=code,partition=part,group=group,regime=regime,
                                 reference=f["reference"],trigger=row["trigger"],
                                 tags="|".join(k for k,v in {**f["hard"],**f["soft"]}.items() if v),
                                 **{"obs"+str(k):pct(row["ALL"][k]["gross"]) for k in HORIZONS},
                                 mae5=pct(out5.get("mae")),mfe5=pct(out5.get("mfe")),order5=out5["first"])
                    records.append(outcome)
        # Rank comparisons only when both arms exist on the same day, no replacement after a miss.
        if is_test:
            for pool,chosen in (("V1","V1_PASS_RISK"),("A_RANKABLE","A_RANK1"),("B_RANKABLE","B_RANK1")):
                # One observation per security even where V1 and a technical signal coincide.
                if pool=="V1":
                    both=[r for r in paired_day if r[2].startswith("V1_")]
                else:
                    both=[r for r in paired_day if r[2]==pool]
                for kind in ("ALL","OPEN"):
                    sets=[[r[1] for r in both if ((chosen in r[0])==use) and
                           (kind=="ALL" or r[1]["trigger"]=="TOUCHED")] for use in (True,False)]
                    if not all(sets):
                        continue
                    for k in HORIZONS:
                        arms=[[r[kind][k]["gross"] for r in arm] for arm in sets]
                        good=all(None not in arm for arm in arms)
                        a,b=(average(arm) if good else None for arm in arms)
                        paired.append(dict(day=day,group=chosen,ledger=kind,h=k,selected=len(arms[0]),
                            others=len(arms[1]),mean=pct(a),other_mean=pct(b),spread_pp=pct(a-b if good else None)))
    summaries=[summarize(seg,g,k,ledger,n,tests[seg,g]) for seg,n in universe.items()
               for g in namesets for k in HORIZONS for ledger in ("ALL","OPEN")]
    if not any(len(x)>=3 for x in groups.values()):
        for row in summaries+diary:
            if "day" in row:
                row.update(A_RANK1="UNKNOWN",B_RANK1="UNKNOWN",A_RANKABLE="UNKNOWN",B_RANKABLE="UNKNOWN")
            elif row["group"].endswith(("_RANK1","_RANKABLE")):
                row.update({k:"UNKNOWN" for k in row if k not in ("part","group","ledger","horizon")})
                row.update(paper_reason="NO_PEER_SET")
    save(out/"metrics.csv",summaries)
    save(out/"coverage.csv",diary)
    save(out/"paired.csv",paired)
    save(out/"signals.csv",records)
    summary=dict(eligible=universe,omissions=checks,scope=len(names),loaded=sum(bool(x) for x in data.values()),
        peer_groups=sum(len(x)>=3 for x in groups.values()),protocol=digest(protocol),
        methodology="Reconstructed OHLCV only. No complete PIT action eligibility or historical execution.",
        phases=Counter(x["regime"] for x in diary if x["partition"] not in ("TRAIN","SELECT")))
    summary.update(files_hash=digest({f.stem:hashlib.sha256(f.read_bytes()).hexdigest() for f in (root/"daily").glob("*.json") if f.stem in names or f.stem=="sh000300"}))
    (out/"summary.json").write_text(json.dumps(summary,indent=2),"utf8")
    print(summary)


if __name__=="__main__":
    run(Path(sys.argv[1]),Path(sys.argv[2]))
