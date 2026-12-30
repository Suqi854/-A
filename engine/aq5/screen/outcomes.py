"""Reference paths, opening conditions, paper executions and confirmed fills are separate."""
from .rules import U, number, valid, HORIZONS


def sequence(rows, stop, target):
    """A gap resolves the order. Same-day high and low alone cannot resolve two hits."""
    if target is None or stop is None or target<=stop:
        return U
    for r in rows:
        if r["open"]<=stop:
            return "STOP"
        if r["open"]>=target:
            return "TARGET"
        a,b=r["low"]<=stop,r["high"]>=target
        if a and b:
            return U
        if a or b:
            return "STOP" if a else "TARGET"
    return "NEITHER"


def continuous(rows, days):
    return bool(days and len(rows)==len(days) and all(r and r["date"]==d and valid(r)
        and not r.get("action") and r.get("suspended") is not True for r,d in zip(rows,days)))


def trigger(p, r):
    if not r or r.get("date")!=p["valid_only"] or r.get("action") or not p.get("target"):
        return U
    if r.get("suspended") is True or r.get('locked_open') is True or r.get("new_veto") is True:
        return "BLOCKED"
    # This is an observable price condition, not a fill, independent of future high/low/close.
    if not number(r.get("open")) or r["open"]<=0:
        return U
    return "TOUCHED" if p["reference"]<r["open"]<p["target"] else "MISSED"


def path(p, rows, days, k, entry=None):
    if k not in HORIZONS:
        raise ValueError("horizon")
    future=rows[:k]
    if (len(future)!=k or len(days)<k or days[0]!=p["valid_only"]
            or not continuous(future,days[:k])):
        return {"gross":None,"first":U}
    start=p["reference"] if entry is None else entry
    return dict(gross=future[-1]["close"]/start-1,
                mae=min(0,min(d["low"] for d in future)/start-1),
                mfe=max(0,max(d["high"] for d in future)/start-1),
                first=sequence(future,p["stop"],p["target"]))


def paper(p, rows, days, k, costs=None):
    """Time exit at kth close, subject to T+1. A separate barrier path is diagnostic only."""
    def result(why):
        return dict(ledger="PAPER",reason=why,net=U)
    if k not in HORIZONS:
        raise ValueError("horizon")
    hit=trigger(p,rows[0] if rows else None)
    if hit!="TOUCHED":
        return result(hit)
    if k<2:
        return result("T_PLUS_ONE")
    if len(days)<k or not continuous(rows[:k],days[:k]):
        return result("GAP_OR_ACTION")
    entry,exit_bar=rows[0],rows[k-1]
    if entry.get("new_veto") is not False or any(
        r.get("suspended") is not False or r.get("action") is not False or
        r.get("trade_verified") is not True for r in rows[:k]):
        return result("MARKET_STATUS_UNKNOWN")
    for bar,key,field in ((entry,"open","locked_open"),(exit_bar,"close","locked_close")):
        lo,hi=bar.get("limit_down"),bar.get("limit_up")
        if not number(lo) or not number(hi) or not 0<lo<hi or type(bar.get(field)) is not bool:
            return result("LIMIT_UNKNOWN")
        if bar[field] or not lo<bar[key]<hi:
            return result("LIMIT_OR_QUEUE")
    if not costs or not all(number(costs.get(k)) and costs[k]>=0 for k in
        ("buy_bps","sell_bps","slip_bps","minimum_cny","shares")) or not costs.get("source"):
        return result("COST_UNKNOWN")
    qty=costs["shares"]
    if type(qty) is not int or qty<=0 or qty%100:
        return result("LOT_UNKNOWN")
    slip=costs["slip_bps"]/10000
    buy=entry["open"]*(1+slip)
    sell=exit_bar["close"]*(1-slip)
    if buy>=entry["limit_up"] or sell<=exit_bar["limit_down"] or buy>=p["target"]:
        return result("SLIPPAGE_OUTSIDE_PLAN")
    def fee(price,side):
        return max(price*qty*costs[side+"_bps"]/10000,costs["minimum_cny"])
    net=(qty*sell-fee(sell,"sell"))/(qty*buy+fee(buy,"buy"))-1
    return dict(ledger="PAPER",reason="CONDITIONAL_TIME_EXIT",net=net,
                buy=buy,sell=sell,source=costs["source"])


def fills(readback):
    """Only closed, externally confirmed records. Never infer a trade from a signal."""
    if readback.get("ledger")!="REAL" or readback.get("status")!="COMMITTED" or not readback.get("receipt"):
        raise ValueError("no confirmed real fill")
    buy,sell,cost=(readback.get(k) for k in ("paid_cny","sold_cny","fees_cny"))
    if not all(number(x) for x in (buy,sell,cost)) or min(buy,sell)<=0 or cost<0 or readback.get('closed') is not True:
        return {"ledger":"REAL","net":U}
    return {"ledger":"REAL","net":(sell-buy-cost)/buy}
