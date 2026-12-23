"""FastAPI backend serving MetroPT-3 Air Compressor telemetry & analytics."""
import json
import os
import sqlite3
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = BASE_DIR / "data_cache"
STATIC_DIR = BASE_DIR / "static"
DB_PATH = CACHE_DIR / "telemetry_1m.db"

app = FastAPI(title="MetroPT-3 APU Telemetry API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

# Load precomputed caches into memory on startup for sub-5ms responses
META: dict = {}
DAILY: list[dict] = []
PROFILES: dict = {}
DISTRIBUTIONS: dict = {}
EVENTS: list[dict] = []


def load_caches() -> None:
    global META, DAILY, PROFILES, DISTRIBUTIONS, EVENTS
    with open(CACHE_DIR / "meta.json", encoding="utf-8") as f:
        META = json.load(f)
    with open(CACHE_DIR / "daily.json", encoding="utf-8") as f:
        DAILY = json.load(f)
    with open(CACHE_DIR / "profiles.json", encoding="utf-8") as f:
        PROFILES = json.load(f)
    with open(CACHE_DIR / "distributions.json", encoding="utf-8") as f:
        DISTRIBUTIONS = json.load(f)
    with open(CACHE_DIR / "events.json", encoding="utf-8") as f:
        EVENTS = json.load(f)


load_caches()


def compute_health_breakdown(rows: list[dict]) -> dict:
    if not rows:
        return {"score": 0.0, "pressure": 0.0, "leak": 0.0, "thermal": 0.0, "duty": 0.0, "oil_level": 0.0}
    total_n = sum(r["rows"] for r in rows)
    tp3_low_pct = sum(r["tp3_low_cnt"] for r in rows) / total_n * 100.0
    lps_pct = sum(r["lps_cnt"] for r in rows) / total_n * 100.0
    dv_anom_pct = sum(r["dv_anom_cnt"] for r in rows) / total_n * 100.0
    oil_high_pct = sum(r["oil_high_cnt"] for r in rows) / total_n * 100.0
    oil_max = max(r["oil_max"] for r in rows)
    load_pct = sum(r["load_pct"] * r["rows"] for r in rows) / total_n
    oil_lvl_drop_pct = sum(r["oil_lvl_drop_cnt"] for r in rows) / total_n * 100.0

    p_pressure = round(min(30.0, lps_pct * 3.5 + tp3_low_pct * 2.5), 1)
    p_leak = round(min(35.0, dv_anom_pct * 0.45), 1)
    p_thermal = round(min(22.0, oil_high_pct * 0.5 + max(0.0, oil_max - 78.0) * 1.1), 1)
    p_duty = round(min(18.0, max(0.0, load_pct - 35.0) * 0.35), 1)
    p_oil_lvl = round(min(15.0, oil_lvl_drop_pct * 0.14), 1)
    score = round(max(0.0, min(100.0, 100.0 - (p_pressure + p_leak + p_thermal + p_duty + p_oil_lvl))), 1)
    return {
        "score": score,
        "pressure": p_pressure,
        "leak": p_leak,
        "thermal": p_thermal,
        "duty": p_duty,
        "oil_level": p_oil_lvl,
    }


def filter_daily(start: Optional[str], end: Optional[str], month: Optional[str]) -> list[dict]:
    rows = DAILY
    if month and month != "all":
        rows = [r for r in rows if r["month"] == month]
    else:
        if start:
            rows = [r for r in rows if r["date"] >= start]
        if end:
            rows = [r for r in rows if r["date"] <= end]
    return rows


def generate_insights(rows: list[dict], kpis: dict, health: dict) -> list[dict]:
    """Generate concise, factual, data-backed analyst callouts for the active window."""
    if not rows:
        return []
    insights = []

    worst_dv = max(rows, key=lambda r: r["dv_anom_cnt"])
    if worst_dv["dv_anom_cnt"] > 0:
        pct_day = worst_dv["dv_anom_cnt"] / worst_dv["rows"] * 100
        insights.append({
            "tone": "critical" if pct_day > 50 else "warning",
            "tag": "AIR LEAK SIGNATURE",
            "title": f"Peak DV discharge anomaly on {worst_dv['date']}",
            "detail": f"{worst_dv['dv_anom_cnt']:,} samples ({pct_day:.1f}% of day) exceeded 0.5 bar with {worst_dv['load_pct']:.1f}% load duty (max {worst_dv['dv_max']:.2f} bar).",
            "date": worst_dv["date"],
        })

    worst_oil = max(rows, key=lambda r: r["oil_max"])
    if worst_oil["oil_max"] > 74:
        insights.append({
            "tone": "critical" if worst_oil["oil_max"] >= 82 else "warning",
            "tag": "THERMAL PEAK",
            "title": f"Oil temperature reached {worst_oil['oil_max']:.1f}°C on {worst_oil['date']}",
            "detail": f"Daily mean {worst_oil['oil_mean']:.1f}°C with {worst_oil['oil_high_cnt']:,} readings above 75°C and {worst_oil['lps_cnt']:,} LPS triggers.",
            "date": worst_oil["date"],
        })

    worst_lps = max(rows, key=lambda r: r["lps_cnt"])
    if worst_lps["lps_cnt"] > 0:
        insights.append({
            "tone": "critical" if worst_lps["lps_cnt"] >= 150 else "warning",
            "tag": "LOW PRESSURE (LPS)",
            "title": f"{kpis['lps_events']:,} LPS triggers across selected window",
            "detail": f"Highest concentration on {worst_lps['date']} ({worst_lps['lps_cnt']:,} triggers, TP3 fell to {worst_lps['tp3_min']:.2f} bar).",
            "date": worst_lps["date"],
        })

    worst_lvl = min(rows, key=lambda r: r["oil_lvl_pct"])
    if worst_lvl["oil_lvl_pct"] < 50:
        low_days = sum(1 for r in rows if r["oil_lvl_pct"] < 50)
        insights.append({
            "tone": "info",
            "tag": "OIL LEVEL SIGNAL",
            "title": f"Oil_level dropped below 50% on {low_days} day{'s' if low_days != 1 else ''}",
            "detail": f"Lowest active ratio on {worst_lvl['date']} ({worst_lvl['oil_lvl_pct']:.1f}% at 1), contrasting with ~99% baseline in Feb–Jul.",
            "date": worst_lvl["date"],
        })
    elif kpis["caudal_pct"] < 90:
        low_c = min(rows, key=lambda r: r["caudal_pct"])
        insights.append({
            "tone": "info",
            "tag": "AIRFLOW PULSES",
            "title": f"Caudal impulse coverage at {kpis['caudal_pct']:.1f}%",
            "detail": f"Lowest airflow pulse day was {low_c['date']} ({low_c['caudal_pct']:.1f}% active).",
            "date": low_c["date"],
        })
    else:
        insights.append({
            "tone": "nominal",
            "tag": "RESERVOIR SYNC",
            "title": f"TP3 & Reservoirs aligned within {kpis['res_diff_max']:.3f} bar max",
            "detail": f"Composite health index stands at {health['score']:.1f}/100 across {kpis['recording_hours']:,.0f} active recording hours.",
            "date": rows[-1]["date"],
        })

    return insights[:4]


@app.get("/api/meta")
def get_meta():
    return META


@app.get("/api/overview")
def get_overview(
    start: Optional[str] = Query(None),
    end: Optional[str] = Query(None),
    month: Optional[str] = Query(None),
):
    rows = filter_daily(start, end, month)
    if not rows:
        raise HTTPException(status_code=404, detail="No telemetry found for the selected date range.")

    total_n = sum(r["rows"] for r in rows)
    rec_hours = sum(r["rec_hours"] for r in rows)
    n_days = len(rows)

    def wavg(key: str) -> float:
        return sum(r[key] * r["rows"] for r in rows) / total_n

    health = compute_health_breakdown(rows)
    dv_anom_cnt = sum(r["dv_anom_cnt"] for r in rows)
    oil_high_cnt = sum(r["oil_high_cnt"] for r in rows)
    tp3_low_cnt = sum(r["tp3_low_cnt"] for r in rows)
    lps_events = sum(r["lps_cnt"] for r in rows)
    load_starts = sum(r["load_starts"] for r in rows)
    amp_hours = sum(r["amp_hours"] for r in rows)

    # Compare against global average baseline for context deltas
    all_n = sum(r["rows"] for r in DAILY)
    g_tp3 = sum(r["tp3_mean"] * r["rows"] for r in DAILY) / all_n
    g_oil = sum(r["oil_mean"] * r["rows"] for r in DAILY) / all_n
    g_load = sum(r["load_pct"] * r["rows"] for r in DAILY) / all_n
    g_motor = sum(r["motor_mean"] * r["rows"] for r in DAILY) / all_n
    g_health = compute_health_breakdown(DAILY)["score"]
    g_dv_anom_pct = sum(r["dv_anom_cnt"] for r in DAILY) / all_n * 100.0

    kpis = {
        "total_rows": total_n,
        "distinct_days": n_days,
        "recording_hours": round(rec_hours, 1),
        "coverage_pct": round(min(100.0, rec_hours / (n_days * 24.0) * 100.0), 1),
        "health_score": health["score"],
        "health_delta": round(health["score"] - g_health, 1),
        "tp3_mean": round(wavg("tp3_mean"), 3),
        "tp3_delta": round(wavg("tp3_mean") - g_tp3, 3),
        "tp3_min": round(min(r["tp3_min"] for r in rows), 2),
        "tp3_max": round(max(r["tp3_max"] for r in rows), 2),
        "tp2_mean": round(wavg("tp2_mean"), 3),
        "h1_mean": round(wavg("h1_mean"), 3),
        "res_diff_max": round(max(r["res_diff_max"] for r in rows), 3),
        "oil_mean": round(wavg("oil_mean"), 2),
        "oil_delta": round(wavg("oil_mean") - g_oil, 2),
        "oil_max": round(max(r["oil_max"] for r in rows), 1),
        "oil_high_pct": round(oil_high_cnt / total_n * 100.0, 2),
        "oil_high_cnt": oil_high_cnt,
        "motor_mean": round(wavg("motor_mean"), 2),
        "motor_delta": round(wavg("motor_mean") - g_motor, 2),
        "motor_max": round(max(r["motor_max"] for r in rows), 2),
        "amp_hours": round(amp_hours, 1),
        "load_pct": round(wavg("load_pct"), 2),
        "load_delta": round(wavg("load_pct") - g_load, 2),
        "load_starts": load_starts,
        "starts_per_day": round(load_starts / n_days, 1),
        "dv_mean": round(wavg("dv_mean"), 4),
        "dv_max": round(max(r["dv_max"] for r in rows), 2),
        "dv_anom_cnt": dv_anom_cnt,
        "dv_anom_pct": round(dv_anom_cnt / total_n * 100.0, 2),
        "dv_anom_delta": round(dv_anom_cnt / total_n * 100.0 - g_dv_anom_pct, 2),
        "tp3_low_cnt": tp3_low_cnt,
        "lps_events": lps_events,
        "lps_pct": round(lps_events / total_n * 100.0, 3),
        "comp_pct": round(wavg("comp_pct"), 2),
        "towers_pct": round(wavg("towers_pct"), 2),
        "mpg_pct": round(wavg("mpg_pct"), 2),
        "ps_pct": round(wavg("ps_pct"), 2),
        "oil_lvl_pct": round(wavg("oil_lvl_pct"), 2),
        "caudal_pct": round(wavg("caudal_pct"), 2),
        "date_start": rows[0]["date"],
        "date_end": rows[-1]["date"],
        "is_filtered": bool(month and month != "all") or bool(start) or bool(end),
    }

    # Filtered operating regimes
    off_c = sum(r["off_cnt"] for r in rows)
    idle_c = sum(r["idle_cnt"] for r in rows)
    load_c = sum(r["loaded_cnt"] for r in rows)
    start_c = sum(r["start_cnt"] for r in rows)
    regimes = [
        {"name": "Loaded", "count": load_c, "pct": round(load_c / total_n * 100.0, 2), "color": "#0EA5E9"},
        {"name": "Unloaded / Idle", "count": idle_c, "pct": round(idle_c / total_n * 100.0, 2), "color": "#64748B"},
        {"name": "Off / Standby", "count": off_c, "pct": round(off_c / total_n * 100.0, 2), "color": "#CBD5E1"},
        {"name": "Starting / Transition", "count": start_c, "pct": round(start_c / total_n * 100.0, 2), "color": "#F59E0B"},
    ]

    # Monthly rollup (always full dataset for navigation context!)
    by_month: dict[str, list[dict]] = {}
    for r in DAILY:
        by_month.setdefault(r["month"], []).append(r)
    monthly = []
    for m in sorted(by_month.keys()):
        mr = by_month[m]
        mn = sum(x["rows"] for x in mr)
        mh = compute_health_breakdown(mr)["score"]
        monthly.append({
            "month": m,
            "rows": mn,
            "days": len(mr),
            "health": mh,
            "tp3_mean": round(sum(x["tp3_mean"] * x["rows"] for x in mr) / mn, 2),
            "oil_mean": round(sum(x["oil_mean"] * x["rows"] for x in mr) / mn, 1),
            "oil_max": round(max(x["oil_max"] for x in mr), 1),
            "load_pct": round(sum(x["load_pct"] * x["rows"] for x in mr) / mn, 1),
            "motor_mean": round(sum(x["motor_mean"] * x["rows"] for x in mr) / mn, 2),
            "dv_anom_cnt": sum(x["dv_anom_cnt"] for x in mr),
            "lps_cnt": sum(x["lps_cnt"] for x in mr),
            "oil_lvl_pct": round(sum(x["oil_lvl_pct"] * x["rows"] for x in mr) / mn, 1),
            "caudal_pct": round(sum(x["caudal_pct"] * x["rows"] for x in mr) / mn, 1),
            "amp_hours": round(sum(x["amp_hours"] for x in mr), 0),
        })

    digital = [
        {"key": "COMP", "label": "Intake Valve (COMP)", "pct": kpis["comp_pct"]},
        {"key": "DV_eletric", "label": "Loaded Outlet (DV_eletric)", "pct": kpis["load_pct"]},
        {"key": "Towers", "label": "Drying Tower Selector", "pct": kpis["towers_pct"]},
        {"key": "MPG", "label": "Load Trigger (MPG)", "pct": kpis["mpg_pct"]},
        {"key": "Pressure_switch", "label": "Tower Pressure Switch", "pct": kpis["ps_pct"]},
        {"key": "Oil_level", "label": "Oil Level Normal", "pct": kpis["oil_lvl_pct"]},
        {"key": "Caudal_impulses", "label": "Airflow Pulses (Caudal)", "pct": kpis["caudal_pct"]},
        {"key": "LPS", "label": "Low Pressure Alert (LPS)", "pct": round(kpis["lps_pct"], 3)},
    ]

    return {
        "kpis": kpis,
        "health_breakdown": health,
        "regimes": regimes,
        "digital": digital,
        "daily": rows,
        "monthly": monthly,
        "insights": generate_insights(rows, kpis, health),
    }


@app.get("/api/profiles")
def get_profiles():
    return PROFILES


@app.get("/api/distributions")
def get_distributions(month: Optional[str] = Query(None)):
    scatter = DISTRIBUTIONS["scatter"]
    if month and month != "all":
        scatter = [p for p in scatter if p["m"] == month]
    return {
        "histograms": DISTRIBUTIONS["histograms"],
        "scatter": scatter,
    }


@app.get("/api/events")
def get_events(
    category: Optional[str] = Query(None),
    severity: Optional[str] = Query(None),
    month: Optional[str] = Query(None),
):
    items = EVENTS
    if category and category != "all":
        items = [e for e in items if e["category"] == category]
    if severity and severity != "all":
        items = [e for e in items if e["severity"] == severity]
    if month and month != "all":
        items = [e for e in items if e["month"] == month]

    counts = {
        "total": len(items),
        "critical": sum(1 for e in items if e["severity"] == "critical"),
        "warning": sum(1 for e in items if e["severity"] == "warning"),
        "info": sum(1 for e in items if e["severity"] == "info"),
    }
    categories = sorted(list({e["category"] for e in EVENTS}))
    return {"counts": counts, "categories": categories, "events": items}


@app.get("/api/drilldown")
def get_drilldown(
    start: str = Query(..., description="YYYY-MM-DD or YYYY-MM-DD HH:MM"),
    end: str = Query(..., description="YYYY-MM-DD or YYYY-MM-DD HH:MM"),
    max_points: int = Query(480, ge=60, le=2000),
):
    if len(start) == 10:
        start = f"{start} 00:00"
    if len(end) == 10:
        end = f"{end} 23:59"

    if not DB_PATH.exists():
        raise HTTPException(status_code=503, detail="1-minute telemetry cache not built.")

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            """
            SELECT ts, TP2, TP3, H1, DV_pressure, Reservoirs, Oil_temperature,
                   Motor_current, DV_eletric, LPS, COMP, Oil_level, Caudal_impulses
            FROM telemetry_1m
            WHERE ts >= ? AND ts <= ?
            ORDER BY ts ASC
            """,
            (start, end),
        ).fetchall()
    finally:
        conn.close()

    total = len(rows)
    if total == 0:
        return {"start": start, "end": end, "total_minutes": 0, "step": 1, "points": []}

    step = max(1, (total + max_points - 1) // max_points)
    sampled = rows[::step]
    points = [dict(r) for r in sampled]
    return {
        "start": start,
        "end": end,
        "total_minutes": total,
        "step": step,
        "points": points,
    }


# Serve static frontend
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
def serve_index():
    index_path = STATIC_DIR / "index.html"
    if index_path.exists():
        return FileResponse(str(index_path))
    return {"status": "Frontend not built yet."}
