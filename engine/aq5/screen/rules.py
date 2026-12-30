"""Deterministic, completed-session features. No network, orders or model state."""
from math import isfinite
from statistics import median
from datetime import datetime, timedelta, timezone

CN = timezone(timedelta(hours=8))
U = "UNKNOWN"
RULE = "selection-rc.1"
ROUTES = {"A": "base-retest-v1", "B": "break-hold-v1", "C": "industry-gap-v1"}
HORIZONS = (1, 3, 5, 10)


def number(x):
    return type(x) in (int, float) and isfinite(x)


def stamp(s):
    t = datetime.fromisoformat(s.replace("Z","+00:00"))
    if not t.tzinfo:
        raise ValueError("offset required")
    return t.astimezone(CN)


def status(x):
    return "PASS" if x is True else "FAIL" if x is False else U


def conjunction(values):
    seq = list(values)
    return False if False in seq else None if None in seq else True


def valid(b):
    return (all(number(b.get(k)) and b[k] > 0 for k in ("open","high","low","close","volume"))
            and b["low"] <= min(b["close"], b["open"]) <= max(b["close"], b["open"]) <= b["high"])


def features(rows, volume_gate=1.5):
    """Only the trailing 65 rows. volume_gate affects A/B discovery, never v1 or risk."""
    if len(rows) < 65:
        raise ValueError("65 complete sessions required")
    rows = rows[-65:]
    c, h, l, v, o = ([r[k] for r in rows] for k in ("close","high","low","volume","open"))
    x, prev = c[-1], c[-2]
    ma5, ma20, ma60 = (sum(c[-k:])/k for k in (5,20,60))
    m20p, m60p = sum(c[-25:-5])/20, sum(c[:-5])/60
    top, base = max(h[-21:-1]), min(l[-21:-1])
    v20 = sum(v[-21:-1])/20
    vr, rng, body = v[-1]/v20, h[-1]-l[-1], x-o[-1]
    pos = (x-l[-1])/rng if rng else None
    wick = (h[-1]-max(o[-1],x))/rng if rng else None
    rise5, rise20 = x/c[-6]-1, x/c[-21]-1
    long_body = median(abs(a-b) for a,b in zip(c[-21:-1],o[-21:-1]))
    legacy_e = dict(above_ma20=x>ma20, ma20_rising=ma20>m20p, breakout_prior20=x>top,
                    breakout_volume=vr>=1.5)
    legacy_c = dict(above_ma20=x>ma20, ma20_rising=ma20>m20p, ma_alignment=ma20>ma60,
                    ma60_rising=ma60>m60p, near_prior20_high=x>=top*.95, continuation_volume=vr>=.8)
    phase = "continuation" if all(legacy_c.values()) else "emerging" if all(legacy_e.values()) else None
    hot = x/ma20-1 > .12 or rise5 > .20
    # A distribution day is unresolved until a completed close recovers its high.
    overhead, failures, impulses, breaks = [], [], [], []
    for i in range(45,65):
        m = sum(v[i-20:i])/20
        peak = max(h[i-20:i])
        weaker = c[i] <= (l[i]+h[i])/2
        if h[i]>peak and weaker and c[i]<=peak:
            failures.append(i)
        if (v[i]>=1.5*m and weaker and c[i]<o[i] and
                (o[i]-c[i] >= median(abs(c[j]-o[j]) for j in range(i-20,i)) or h[i]>peak)
                and max(c[i:])<h[i]):
            overhead.append(i)
        if v[i] < volume_gate*m or c[i]<=o[i] or weaker:
            continue
        if c[i] > peak:
            breaks.append(i)
        # Require prior low in the lower half, and the first push through a 5-session high.
        if (min(l[i-5:i]) <= (peak+min(l[i-20:i]))/2 and
                max(h[i-5:i]) < c[i] <= (peak+min(l[i-20:i]))/2):
            impulses.append(i)
    low_turn = next((i for i in impulses if min(c[i:])>=min(l[i-5:i+1])), None)
    breakout = next((i for i in reversed(breaks) if min(c[i:])>=max(h[i-20:i])), None)
    a_floor = min(l[low_turn-5:low_turn+1]) if low_turn else base
    b_floor = max(h[breakout-20:breakout]) if breakout else top
    quiet = second = retest = follow = False
    if low_turn and low_turn<63:
        dips = [k for k in range(low_turn+1,64) if l[k]<l[k-1] and v[k]<v[low_turn]]
        quiet = bool(dips and min(l[low_turn+1:])>=a_floor)
        second = bool(quiet and any(l[k]<=l[low_turn] for k in dips))
    if breakout and breakout<64:
        retest = any(l[j]<=b_floor<=c[j] and v[j]<v[breakout] for j in range(breakout+1,65))
        follow = x>c[breakout] and c[-2]>=b_floor
    upward = body>0 and x>prev and pos is not None and pos>.5
    a = dict(low_impulse=low_turn is not None, below_break=x<=top, support=x>a_floor,
             quiet_retest=quiet, reclaimed=upward and x>h[-2] and v[-1]>v[-2])
    b = dict(expansion_break=breakout is not None, held=x>b_floor, confirmation=retest or follow,
             efficient=upward and x>ma20 and ma20>m20p)
    hard = dict(lost_support=x<base, heavy_red=vr>=1.5 and body<0 and -body>=long_body and
                pos is not None and pos<=.5, failed_at_low=h[-1]>top and x==l[-1] and x<o[-1])
    soft = dict(unrecovered_supply=bool(overhead), repeated_rejection=len(failures)>=2 and x<=top,
                weak_rebound=x<ma20 and ma20<m20p and x<ma60,
                high_open_fade=o[-1]>prev and x<o[-1] and pos is not None and pos<=.5,
                expansion_no_progress=vr>=1.5 and (x<=prev or body<=0 or pos is None or pos<=.5),
                long_wick=wick is not None and wick>=.5, one_price=rng==0, overheat=hot)
    values = dict(ma5=ma5,ma20=ma20,ma60=ma60,ma20_lag5=m20p,ma60_lag5=m60p,volume20=vr,
                  high20=top,low20=base,return5=rise5,return20=rise20,close_location=pos,
                  upper_wick=wick,body_per_volume=(body/prev)/vr,close_gain_per_volume=(x/prev-1)/vr,
                  supply_days=[rows[i]["date"] for i in overhead],failed_highs=len(failures),
                  impulse=rows[low_turn]["date"] if low_turn else None,second_test=second,
                  break_date=rows[breakout]["date"] if breakout else None,
                  retest=retest,continuation=follow,positive_volume_days5=sum(
                      c[j]>c[j-1] and v[j]>v[j-1] for j in range(60,65)))
    return dict(values=values,legacy=dict(phase=phase, emerging=legacy_e, continuation=legacy_c,hot=hot),
                hard=hard,soft=soft,checks={"A":a,"B":b},turn=upward and x>ma5,
                supports={"A":a_floor,"B":b_floor,"C":base},reference=x)


def risk_free(f):
    return not any(f["hard"].values()) and not any(f["soft"].values())


def research(f, route):
    if route=="A":
        return f["checks"]["A"]["low_impulse"] and f["checks"]["A"]["below_break"]
    if route=="B":
        return f["checks"]["B"]["expansion_break"]
    raise ValueError(route)


def plan(f, route, next_day):
    x = f["reference"]
    floor = f["supports"].get(route, f["values"]["low20"])
    return dict(reference=x, stop=floor, target=round(x+x-floor, 8) if floor<x else None,
                trigger="next_open_strictly_between_reference_and_target",
                invalidation="price_at_or_below_stop_or_new_veto", valid_only=next_day,
                horizons=list(HORIZONS), alternative="WAIT", orders=False)
