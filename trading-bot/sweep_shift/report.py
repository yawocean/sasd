"""Performance stats (spec section 12)."""
from __future__ import annotations

import math
from collections import Counter, defaultdict
from datetime import date, datetime

WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _months_spanned(days: list[date]) -> float:
    if not days:
        return 0.0
    a, b = min(days), max(days)
    return max(1.0, (b - a).days / 30.4375)


def max_drawdown_r(rs: list[float]) -> float:
    peak = cum = mdd = 0.0
    for r in rs:
        cum += r
        peak = max(peak, cum)
        mdd = max(mdd, peak - cum)
    return mdd


def summarize(trades: list[dict], days_tested: list[date]) -> dict:
    rs = [float(t["result_R"]) for t in trades]
    n = len(rs)
    wins = [r for r in rs if r > 0]
    losses = [r for r in rs if r <= 0]
    gl = -sum(losses)
    months = _months_spanned(days_tested)
    return {
        "trades": n,
        "win_rate": len(wins) / n if n else 0.0,
        "avg_win_R": sum(wins) / len(wins) if wins else 0.0,
        "avg_loss_R": sum(losses) / len(losses) if losses else 0.0,
        "expectancy_R": sum(rs) / n if n else 0.0,
        "total_R": float(sum(rs)),
        "profit_factor": (sum(wins) / gl) if gl > 0 else (math.inf if wins else 0.0),
        "max_dd_R": max_drawdown_r(rs),
        "trades_per_month": n / months if months else 0.0,
        "pnl": sum(float(t["pnl"]) for t in trades),
        "days": len(days_tested),
    }


def breakdown(trades: list[dict], by: str) -> list[tuple[str, int, float, float]]:
    """Rows of (key, trades, avg_R, total_R) grouped by 'weekday' or 'month'."""
    groups: dict[str, list[float]] = defaultdict(list)
    for t in trades:
        ts = datetime.fromisoformat(t["entry_time"])
        key = WEEKDAYS[ts.weekday()] if by == "weekday" else ts.strftime("%Y-%m")
        groups[key].append(float(t["result_R"]))
    order = WEEKDAYS if by == "weekday" else sorted(groups)
    return [(k, len(groups[k]), sum(groups[k]) / len(groups[k]), sum(groups[k]))
            for k in order if k in groups]


def table(headers: list[str], rows: list[list]) -> str:
    def fmt(v):
        if isinstance(v, float):
            return "inf" if math.isinf(v) else f"{v:.2f}"
        return str(v)
    cells = [[fmt(v) for v in r] for r in rows]
    w = [max(len(h), *(len(r[i]) for r in cells)) if cells else len(h) for i, h in enumerate(headers)]
    line = "  ".join(h.ljust(w[i]) for i, h in enumerate(headers))
    sep = "  ".join("-" * x for x in w)
    body = ["  ".join(c.ljust(w[i]) for i, c in enumerate(r)) for r in cells]
    return "\n".join([line, sep, *body])


def format_summary(title: str, s: dict) -> str:
    rows = [
        ["days tested", s["days"]], ["trades", s["trades"]],
        ["win rate", f"{100 * s['win_rate']:.1f}%"], ["avg win (R)", s["avg_win_R"]],
        ["avg loss (R)", s["avg_loss_R"]], ["expectancy (R/trade)", s["expectancy_R"]],
        ["total R", s["total_R"]], ["profit factor", s["profit_factor"]],
        ["max drawdown (R)", s["max_dd_R"]], ["trades / month", s["trades_per_month"]],
        ["net P&L ($)", s["pnl"]],
    ]
    return f"== {title} ==\n" + table(["metric", "value"], rows)


def format_full(title: str, res) -> str:
    s = summarize(res.trades, res.days_tested)
    parts = [format_summary(title, s)]
    if res.trades:
        parts.append("by weekday\n" + table(["day", "n", "avg R", "total R"],
                                            [list(r) for r in breakdown(res.trades, "weekday")]))
        parts.append("by month\n" + table(["month", "n", "avg R", "total R"],
                                          [list(r) for r in breakdown(res.trades, "month")]))
    skips = Counter(r["skip_reason"] for r in res.records if r["skip_reason"])
    skips.update(reason.split(":")[0] for _, reason in res.skipped_days)
    if skips:
        parts.append("setups / days not traded\n" + table(["reason", "count"],
                                                         [[k, v] for k, v in skips.most_common()]))
    exits = Counter(t["exit_reason"] for t in res.trades)
    if exits:
        parts.append("exit reasons\n" + table(["reason", "count"], [[k, v] for k, v in exits.most_common()]))
    return "\n\n".join(parts)
