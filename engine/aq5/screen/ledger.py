"""Append-only local shadow runs. Reject drift, overwrite, stale revival and promotion by the scorer."""
import json
import sqlite3
from contextlib import closing
from .gate import digest, screen
from .rules import stamp, RULE

FLOW={"CANDIDATE":{"VALIDATING","DISABLED"}, "VALIDATING":{"FORWARD","DISABLED"},
      "FORWARD":{"REVIEW","DISABLED"},"REVIEW":{"DISABLED","ROLLED_BACK"},
      "DISABLED":{"ROLLED_BACK"},"ROLLED_BACK":set()}


def database(path):
    con=sqlite3.connect(path,timeout=5,isolation_level=None)
    con.executescript("""
        PRAGMA temp_store=memory;
        CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY, stamp TEXT NOT NULL, raw TEXT NOT NULL, output TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY, id TEXT NOT NULL, symbol TEXT, kind TEXT, at TEXT, reason TEXT);
        CREATE TRIGGER IF NOT EXISTS seal_update BEFORE UPDATE ON evidence BEGIN SELECT RAISE(ABORT,'immutable'); END;
        CREATE TRIGGER IF NOT EXISTS seal_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT,'immutable'); END;
        CREATE TRIGGER IF NOT EXISTS append_only BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
        CREATE TRIGGER IF NOT EXISTS retain_event BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
    """)
    return con


def freeze(path, req):
    result=screen(req)
    key=result["result_id"]
    with closing(database(path)) as c, c:
        c.execute("BEGIN IMMEDIATE")
        phase=c.execute("SELECT kind FROM events WHERE id=? ORDER BY n DESC LIMIT 1",(RULE,)).fetchone()
        if phase and phase[0] in ("DISABLED","ROLLED_BACK"):
            raise ValueError("edition disabled")
        if c.execute("SELECT 1 FROM evidence WHERE id=?",(key,)).fetchone():
            if any(c.execute("SELECT id,kind FROM events WHERE symbol=? ORDER BY n DESC LIMIT 1",
                     (s["symbol"],)).fetchone()!=(key,"FROZEN") for s in req["stocks"]):
                raise ValueError("invalid or superseded, use status for history")
            return read(c,key)
        for s in req["stocks"]:
            latest=c.execute("SELECT e.id,e.stamp FROM events v JOIN evidence e ON e.id=v.id "
                "WHERE v.symbol=? AND v.kind='FROZEN' ORDER BY v.n DESC LIMIT 1",(s["symbol"],)).fetchone()
            if latest:
                prev,when=latest
                if stamp(req["as_of"])<=stamp(when):
                    raise ValueError("new decision timestamp required")
                if s.get("supersedes")!=prev:
                    raise ValueError("link prior assessment")
                prior=read(c,prev)
                if prior["session"]>=result["session"] and not s.get("new_evidence"):
                    raise ValueError("document changes on same-session reassessment")
                ended=c.execute("SELECT at FROM events WHERE id=? AND symbol=? AND kind IN ('INVALID','EXPIRED')",
                                (prev,s["symbol"])).fetchone()
                if ended and not s.get("context",{}).get("received_at"):
                    raise ValueError("missing reassessment context")
                if ended and (not s.get("new_evidence") or not isinstance(s["new_evidence"],str)
                    or not s["new_evidence"].strip() or stamp(s["context"]["received_at"])<=stamp(ended[0]) or stamp(ended[0])>=stamp(req["as_of"])
                    or stamp(s["series"]["fetched_at"])<=stamp(ended[0])):
                    raise ValueError("invalidated idea needs subsequent independent evidence")
        c.execute("INSERT INTO evidence VALUES(?,?,?,?)",(key,req["as_of"],json.dumps(req),json.dumps(result)))
        for s in req["stocks"]:
            c.execute("INSERT INTO events(id,symbol,kind,at,reason) VALUES(?,?,?,?,?)",
                      (key,s["symbol"],"FROZEN",req["as_of"],s.get("new_evidence","initial")))
        return result


def read(c,key):
    r=c.execute("SELECT raw,output FROM evidence WHERE id=?",(key,)).fetchone()
    if not r:
        raise ValueError("unknown run")
    req,out=map(json.loads,r)
    if (out["input_hash"]!=digest(req) or key!=out["result_id"] or
        key!=digest({k:v for k,v in out.items() if k!="result_id"})):
        raise ValueError("receipt mismatch")
    return out


def invalidate(path,key,symbol,at,reason):
    with closing(database(path)) as c, c:
        c.execute("BEGIN IMMEDIATE")
        run=read(c,key)
        if not reason.strip() or stamp(at)<stamp(run["as_of"]):
            raise ValueError("invalidation evidence")
        last=c.execute("SELECT id,kind FROM events WHERE symbol=? ORDER BY n DESC LIMIT 1",(symbol,)).fetchone()
        if last!=(key,"FROZEN"):
            raise ValueError("already invalid or superseded")
        c.execute("INSERT INTO events(id,symbol,kind,at,reason) VALUES(?,?,?,?,?)",(key,symbol,"INVALID",at,reason))


def status(path,key,at):
    with closing(database(path)) as c:
        run=read(c,key)
        t=stamp(at)
        if t<stamp(run["as_of"]):
            raise ValueError("future run")
        state={}
        for rec in run["records"]:
            symbol=rec["symbol"]
            if rec.get("state")=="PENDING":
                state[symbol]="PENDING"
                continue
            events=c.execute("SELECT id,kind,at FROM events WHERE symbol=? ORDER BY n DESC",(symbol,))
            latest=next(row for row in events if stamp(row[2])<=t)
            state[symbol]="SUPERSEDED" if latest[0]!=key else latest[1] if latest[1]!="FROZEN" else (
                "EXPIRED" if t>=stamp(run["next_session"]+"T09:30:00+08:00") else "FROZEN")
        phase=next((k for k,dt in c.execute("SELECT kind,at FROM events WHERE id=? ORDER BY n DESC",
                   (run["rule"],)) if stamp(dt)<=t),"CANDIDATE")
        return dict(result_id=key,as_of=at,status=state,phase=phase,
                    active=[s for s in run["unique"] if state[s]=="FROZEN" and phase not in ("DISABLED","ROLLED_BACK")])


def transition(path, version, after, at, evidence):
    # Promotion and publishing are deliberately not accessible to the research engine.
    if version!=RULE or not evidence.strip():
        raise ValueError("missing version or review evidence")
    with closing(database(path)) as c,c:
        c.execute("BEGIN IMMEDIATE")
        row=c.execute("SELECT kind,at FROM events WHERE id=? ORDER BY n DESC LIMIT 1",(version,)).fetchone()
        before=row[0] if row else "CANDIDATE"
        if after not in FLOW[before] or (row and stamp(at)<=stamp(row[1])):
            raise ValueError("out of order or requires separate release review")
        stamp(at)
        c.execute("INSERT INTO events(id,kind,at,reason) VALUES(?,?,?,?)",(version,after,at,evidence))
        return dict(rule=version,state=after,live=False)
