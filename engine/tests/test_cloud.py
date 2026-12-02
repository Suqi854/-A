"""离线测试（5.1.2）：云端交易日值守——电脑在线只待命、连续 3 分钟离线才接手、电脑回来交还并接力、到时接力。"""
import os, sys, tempfile
from datetime import datetime
os.environ["AQ5_MOCK"] = "1"
os.environ["AQ5_DATA"] = tempfile.mkdtemp()
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from aq5 import cloud, hf, market, scheduler  # noqa: E402
from aq5.config import CN_TZ  # noqa: E402

clock = {"t": 0.0}
cloud.time.sleep = lambda s: clock.__setitem__("t", clock["t"] + s)
cloud.time.time = lambda: clock["t"]
cloud.now = lambda: datetime(2026, 10, 28, 10, 0, tzinfo=CN_TZ).replace(minute=int(clock["t"] // 60) % 60)
market.is_trading_day = lambda: True
cloud.remote_meta = lambda: {"owner": "pc", "updated": "2026-10-28 09:58:00"}
cloud.read_remote_state = lambda ref=None: b"x"
cloud.unpack = lambda blob, take_settings: {"tables": 7}
log = []
cloud.upload = lambda active, final=False: log.append(("upload", active, final)) or {"ok": True}
cloud.dispatch_next = lambda reason: log.append(("dispatch", reason)) or True
hf.start = lambda: log.append(("hf",))
scheduler.start = lambda: log.append(("sched",))


def run(alive_seq, max_minutes=340):
    seq = list(alive_seq)
    cloud.pc_alive = lambda: seq.pop(0) if seq else seq_last[0]
    seq_last = [alive_seq[-1]]
    log.clear(); clock["t"] = 0.0
    cloud.run_cloud(max_minutes=max_minutes)
    return list(log)


# 1 电脑一直在线：只待命，到时接力，不交易
r = run([True] * 10, max_minutes=5)
assert ("sched",) not in r and r[-1][0] == "dispatch", r
print("一直在线:", r)

# 2 抖动 2 分钟（不到 3 次）不接手
r = run([True, False, False, True] + [True] * 5, max_minutes=8)
assert ("sched",) not in r, r
print("抖动不接手:", r)

# 3 连续 3 分钟离线 → 接手；之后电脑回来 → 交还并接力
r = run([True, False, False, False, False, False, True], max_minutes=60)
assert ("sched",) in r and ("hf",) in r and ("upload", True, False) in r, r
assert r[-2] == ("upload", False, True) and r[-1] == ("dispatch", "交还后继续值守"), r
print("接手并交还:", r)

# 4 GitHub 把定时触发延迟到深夜：08:00 之前直接退出，不空等到开盘耗尽运行时限
cloud.remote_meta = lambda: (_ for _ in ()).throw(AssertionError("夜间触发不应读取远端状态"))
night = datetime(2026, 10, 28, 3, 16, tzinfo=CN_TZ)
cloud.now = lambda: night
assert cloud.run_cloud() == 0
cloud.now = lambda: night.replace(hour=8, minute=15)
assert cloud._guard_hours(), "08:15 的提前触发仍应等到 08:30"
print("夜间触发直接退出: OK")

# 5 云端运行被杀，锁（active=true）没释放：心跳超过 15 分钟 → 按最后心跳状态接手；心跳新鲜 → 仍拒绝
from aq5 import sim  # noqa: E402
cloud.now = lambda: datetime(2026, 10, 28, 10, 0, tzinfo=CN_TZ)
cloud.db.event = lambda *a: log.append(("event", a[1]))  # 用例 3 结束时账本已冻结，只记录事件
cloud.vault.set_many = lambda sec: log.append(("vault",))
sim.ensure_accounts = lambda: None
lock = {"owner": "cloud", "active": True, "updated": "2026-10-28 09:40:00", "_state_commit": "c"}
cloud.remote_meta = lambda: {**lock, "heartbeat": "2026-10-28 09:58:00"}
log.clear()
try:
    cloud._take_over(sim, hf, scheduler)
    raise AssertionError("心跳新鲜的锁不应接手")
except RuntimeError as e:
    assert "未完成交接" in str(e), e
assert ("sched",) not in log, log
cloud.remote_meta = lambda: {**lock, "heartbeat": "2026-10-28 09:40:00"}
log.clear()
cloud._take_over(sim, hf, scheduler)
assert ("sched",) in log and ("upload", True, False) in log, log
print("陈旧锁自愈接手:", log)

# 6 电脑端 reconcile：同样对陈旧锁自愈（导入前已有快照），新鲜锁仍报错
cloud._cfg = lambda: {"enabled": True, "repo": "a/b", "last_sync": "2026-10-28 09:00:00", "remote": "", "relay": ""}
cloud._key = lambda: "k"
cloud.remote_meta = lambda: {**lock, "heartbeat": "2026-10-28 09:58:00"}
fresh = cloud.reconcile()
assert fresh.get("waiting") and "尚未确认" in fresh["error"], fresh
cloud.remote_meta = lambda: {**lock, "heartbeat": "2026-10-28 09:40:00"}
log.clear()
healed = cloud.reconcile()
assert healed.get("pulled") and not healed.get("error"), healed
print("电脑端陈旧锁自愈:", healed)
print("ALL OK")
