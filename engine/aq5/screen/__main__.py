"""python -B -m aq5.screen [--ledger E:/.../journal.sqlite] < request.json"""
import argparse
import json
import sys
from pathlib import Path
from .gate import screen
from .ledger import freeze, status, transition, invalidate
from .outcomes import path, trigger, paper, fills
from .rules import HORIZONS, stamp
import sqlite3


def unique(pairs):
    out={}
    for k,v in pairs:
        if k in out:
            raise ValueError("duplicate JSON key "+k)
        out[k]=v
    return out


def execute(req, journal=None):
    op=req.get("operation","screen")
    if op=="screen":
        return freeze(journal,req) if journal else screen(req)
    if op=="fill_review":
        return fills(req["receipt"])
    if op=="review":
        from .ledger import database, read
        from contextlib import closing
        if not journal:
            raise ValueError("frozen run required")
        with closing(database(journal)) as con:
            out=read(con,req["result_id"])
        s=req["symbol"]
        rec=next(x for x in out["records"] if x["symbol"]==s)
        lane=rec["lanes"][req["route"]]
        plan=lane["plan"]
        current=status(journal,req["result_id"],plan["valid_only"]+"T09:29:59.999999+08:00")
        days=req["sessions"]
        rows=req["rows"]
        if (not days or days!=sorted(set(days)) or days[0]!=plan["valid_only"]
            or req.get("source")!=rec["source"] or req.get("adjustment")!=rec["basis"]):
            raise ValueError("frozen series mismatch")
        if (not req.get("session_proof") or days!=out["evaluation_sessions"][:len(days)] or len(rows)>len(days)
                or req.get("calendar_hash")!=out["calendar_hash"]):
            raise ValueError("calendar evidence required")
        if any(r is not None and (r.get("symbol")!=s or r.get("date")!=d or
                r.get("complete") is not True or type(r.get("action")) is not bool or
                stamp(r["date"]+"T15:30:03+08:00")>=stamp(req["observed_at"]) or
                r.get("source")!=rec["source"] or r.get("adjustment")!=rec["basis"])
                for r,d in zip(rows,days)):
            raise ValueError("unverified observation")
        active=lane["state"]=="CANDIDATE" and s in current["active"]
        hit=trigger(plan,rows[0] if rows else None) if active else "INELIGIBLE"
        return dict(result_id=req["result_id"],route=req["route"],symbol=s,trigger=hit,
            reference={k:path(plan,rows,days,k) for k in HORIZONS},
            triggered={k:path(plan,rows,days,k,rows[0]["open"]) for k in HORIZONS} if hit=="TOUCHED" else {},
            paper={k:paper(plan,rows,days,k,req.get("costs")) for k in HORIZONS} if active else {},
            real="UNKNOWN")
    if not journal:
        raise ValueError("operation requires --ledger")
    if op=="status":
        return status(journal,req["result_id"],req["at"])
    if op=="invalidate":
        invalidate(journal,req["result_id"],req["symbol"],req["at"],req["reason"])
        return status(journal,req["result_id"],req["at"])
    if op=="transition":
        return transition(journal,req["version"],req["after"],req["at"],req["evidence"])
    raise ValueError("unsupported operation")


def main(argv=None):
    ap=argparse.ArgumentParser(description="Shadow research. No broker, scheduler or external writes.")
    ap.add_argument("input",nargs="?",default="-")
    ap.add_argument("--ledger",type=Path)
    args=ap.parse_args(argv)
    try:
        raw=sys.stdin.buffer.read() if args.input=="-" else Path(args.input).read_bytes()
        req=json.loads(raw.decode("utf-8-sig"),object_pairs_hook=unique)
        result=execute(req,args.ledger)
        print(json.dumps(result,ensure_ascii=False,allow_nan=False))
        return 0
    except (sqlite3.Error,OverflowError,KeyError,ValueError,StopIteration,OSError,TypeError,AttributeError,IndexError) as e:
        print(json.dumps(dict(verdict="暂无合适标的",error=type(e).__name__,reason=str(e)[:140]),ensure_ascii=False))
        return 2


if __name__=="__main__":
    sys.exit(main())
