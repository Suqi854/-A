"""Audit one published AQ5 run, not a CLI response. No I/O beyond stdin/stdout."""
import argparse
import json
import re
import sys
from datetime import date, datetime, timedelta, timezone


CN = timezone(timedelta(hours=8))
PROTOCOL = "strict-a-v1"


def codes(values):
    return (isinstance(values, list)
            and all(isinstance(v, str) and re.fullmatch(r"(sh|sz)[0-9]{6}", v) for v in values)
            and len(set(values)) == len(values))


def cn_stamp(value):
    stamp = datetime.fromisoformat(value)
    if stamp.tzinfo is None or stamp.utcoffset() is None:
        raise ValueError("timestamp needs a UTC offset")
    return stamp.astimezone(CN)


def count(value):
    return type(value) is int and value >= 0


def audit(run, day, session):
    # Only classification and structural checks, never recalculation or trading.
    if not isinstance(run, dict):
        return "invalid_record"
    if run.get("mock") is True:
        return "simulation"
    if run.get("date") != day or run.get("session") != session:
        return "different_batch"
    if run.get("status") != "done" or not run.get("finished"):
        return "unfinished"
    if not count(run.get("id")) or not run["id"]:
        return "missing_identity"
    n, pool, size = (run.get(k) for k in ("picks", "candidates", "scanned"))
    rows = run.get("items")
    if not all(count(v) for v in (n, pool, size)) or not isinstance(rows, list):
        return "missing_coverage"
    if not size or not pool:
        return "no_coverage"
    if n != len(rows) or n > pool or pool > size or not all(isinstance(r, dict) for r in rows):
        return "coverage_conflict"
    research = run.get("research")
    sel = research.get("selection") if isinstance(research, dict) else None
    if not isinstance(sel, dict) or sel.get("protocol") != PROTOCOL:
        return "unknown_protocol"
    try:
        start, end = (datetime.strptime(day + " " + run[k], "%Y-%m-%d %H:%M:%S")
                      .replace(tzinfo=CN) for k in ("started", "finished"))
        decision = cn_stamp(sel["decision_at"])
        if not start <= cn_stamp(research["asof"]) <= decision <= end:
            return "time_conflict"
    except (TypeError, KeyError, ValueError, OverflowError):
        return "invalid_time"
    blocked, missing = sel.get("quality_blocked"), sel.get("missing_quotes")
    base, selected = sel.get("baseline_codes"), [r.get("code") for r in rows]
    checked, total = sel.get("verified_quotes"), sel.get("evaluated_quotes")
    if not (codes(missing) and codes(base) and codes(selected) and type(blocked) is bool
            and count(checked) and count(total)):
        return "missing_evidence"
    if (total != pool or checked > total or len(base) > pool
            or not set(missing).issubset(base) or blocked != (bool(missing) or checked == 0)):
        return "evidence_conflict"
    mode, status = sel.get("mode"), sel.get("status")
    if mode == "observe":
        if n or status not in ("insufficient", "rejected", "unavailable"):
            return "eligibility_conflict"
        return "quality_blocked" if blocked else "observe_" + status
    if blocked or mode not in ("top1", "all_a") or status != "passed" or session == "manual":
        return "eligibility_conflict"
    if not all(isinstance(sel.get(k), str) and sel[k].strip() for k in ("scope", "evidence_id")):
        return "missing_evidence"
    try:
        if cn_stamp(sel["checked_at"]) > decision:
            return "time_conflict"
    except (TypeError, KeyError, ValueError, OverflowError):
        return "invalid_time"
    expected = base[:1] if mode == "top1" else base
    if (set(selected) != set(expected) or checked < len(base)
            or any(r.get("tier") != "A" or r.get("eligible") is not True
                   or r.get("selection_protocol") != PROTOCOL for r in rows)):
        return "eligibility_conflict"
    return "consistent_items" if selected else "consistent_empty"


def distinct(pairs):
    result = {}
    for k, v in pairs:
        if k in result:
            raise ValueError("duplicate key")
        result[k] = v
    return result


def invalid_number(_):
    raise ValueError("invalid number")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, type=date.fromisoformat)
    parser.add_argument("--session", choices=("auction", "close", "manual"), required=True)
    a = parser.parse_args()
    try:
        data = json.load(sys.stdin, object_pairs_hook=distinct, parse_constant=invalid_number)
        label = audit(data, a.date.isoformat(), a.session)
    except (ValueError, RecursionError, OverflowError):
        label = "invalid_json"
    print(json.dumps({"scope": "published_run_structure_only", "state": label,
                      "source_freshness": "not_checked", "performance": "not_checked"}))
    return 0 if label.startswith(("observe_", "consistent_")) or label == "quality_blocked" else 2


if __name__ == "__main__":
    sys.exit(main())
