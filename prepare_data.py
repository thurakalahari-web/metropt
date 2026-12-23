"""Preprocess MetroPT3(AirCompressor).csv into fast cached artifacts for the FastAPI dashboard."""
import json
import os
import sqlite3
import time
import numpy as np
import pandas as pd

CSV_PATH = r"d:\laharip\MetroPT3(AirCompressor).csv"
OUT_DIR = r"d:\laharip\data_cache"
os.makedirs(OUT_DIR, exist_ok=True)

ANALOG_COLS = [
    "TP2",
    "TP3",
    "H1",
    "DV_pressure",
    "Reservoirs",
    "Oil_temperature",
    "Motor_current",
]
DIGITAL_COLS = [
    "COMP",
    "DV_eletric",
    "Towers",
    "MPG",
    "LPS",
    "Pressure_switch",
    "Oil_level",
    "Caudal_impulses",
]

SENSOR_META = {
    "TP2": {"label": "TP2 Compressor Pressure", "unit": "bar", "type": "analog", "desc": "Pressure measured on the compressor output stage."},
    "TP3": {"label": "TP3 Pneumatic Panel", "unit": "bar", "type": "analog", "desc": "Main pressure generated at the pneumatic control panel (nominal 8.2–10.0 bar)."},
    "H1": {"label": "H1 Separator Drop", "unit": "bar", "type": "analog", "desc": "Cyclonic separator filter pressure drop; inversely tracks TP2 (r = −0.961)."},
    "DV_pressure": {"label": "DV Air Dryer Drop", "unit": "bar", "type": "analog", "desc": "Pressure drop when air-drying towers discharge. Near 0 bar under healthy load; spikes indicate leakage."},
    "Reservoirs": {"label": "Reservoirs Pressure", "unit": "bar", "type": "analog", "desc": "Downstream reservoir tank pressure; tightly tracks TP3 (r = 1.000)."},
    "Oil_temperature": {"label": "Oil Temperature", "unit": "°C", "type": "analog", "desc": "Compressor lubrication oil temperature. Elevated > 75°C signals sustained thermal stress."},
    "Motor_current": {"label": "Motor Current", "unit": "A", "type": "analog", "desc": "Single-phase current of the 3-phase motor (~0.04 A off, ~4 A idle, ~6 A loaded, ~9 A start)."},
    "COMP": {"label": "COMP Intake Valve", "unit": "bit", "type": "digital", "desc": "Air intake valve signal (1 = no air intake / unloaded or off)."},
    "DV_eletric": {"label": "DV Electric Outlet", "unit": "bit", "type": "digital", "desc": "Outlet valve control signal (1 = compressor operating under load)."},
    "Towers": {"label": "Towers Selector", "unit": "bit", "type": "digital", "desc": "Indicates which twin air-drying tower is active / regenerating."},
    "MPG": {"label": "MPG Load Trigger", "unit": "bit", "desc": "Activates intake valve under load when pressure falls below 8.2 bar.", "type": "digital"},
    "LPS": {"label": "LPS Low Pressure", "unit": "bit", "type": "digital", "desc": "Critical Low Pressure Signal activated when system pressure drops below 7.0 bar."},
    "Pressure_switch": {"label": "Pressure Switch", "unit": "bit", "type": "digital", "desc": "Detects air discharge cycles in the twin drying towers."},
    "Oil_level": {"label": "Oil Level Sensor", "unit": "bit", "type": "digital", "desc": "Oil level status signal (normally 1 across Feb–Jul; sustained drop to 0 in Aug 2020)."},
    "Caudal_impulses": {"label": "Caudal Air Flow", "unit": "bit", "type": "digital", "desc": "Pulse signal counting absolute airflow from APU to reservoirs."},
}


def compute_health_score(
    tp3_low_pct: float,
    lps_pct: float,
    dv_anom_pct: float,
    oil_high_pct: float,
    oil_max: float,
    load_pct: float,
    oil_lvl_drop_pct: float,
) -> float:
    """Transparent 0-100 APU health score based on observed sensor thresholds."""
    p_pressure = min(30.0, lps_pct * 3.5 + tp3_low_pct * 2.5)
    p_leak = min(35.0, dv_anom_pct * 0.45)
    p_thermal = min(22.0, oil_high_pct * 0.5 + max(0.0, oil_max - 78.0) * 1.1)
    p_duty = min(18.0, max(0.0, load_pct - 35.0) * 0.35)
    p_oil_lvl = min(15.0, oil_lvl_drop_pct * 0.14)
    score = 100.0 - (p_pressure + p_leak + p_thermal + p_duty + p_oil_lvl)
    return round(float(max(0.0, min(100.0, score))), 1)


def classify_regime(df: pd.DataFrame) -> pd.Series:
    """Classify rows into operating regimes from Motor_current & DV_eletric."""
    mc = df["Motor_current"]
    dve = df["DV_eletric"]
    conds = [
        mc < 0.5,
        (dve == 1) & (mc >= 4.8),
        (dve == 1) & (mc < 4.8),
        (dve == 0) & (mc >= 0.5),
    ]
    choices = ["Off / Standby", "Loaded", "Starting / Transition", "Unloaded / Idle"]
    return pd.Series(np.select(conds, choices, default="Unloaded / Idle"), index=df.index)


def main():
    t0 = time.time()
    print("Reading CSV...")
    df = pd.read_csv(CSV_PATH)
    if df.columns[0].startswith("Unnamed") or df.columns[0] == "":
        df = df.drop(columns=[df.columns[0]])

    df["timestamp"] = pd.to_datetime(df["timestamp"])
    df = df.sort_values("timestamp").reset_index(drop=True)
    n_rows = len(df)
    print(f"Loaded {n_rows:,} rows in {time.time() - t0:.1f}s")

    # Derived flags
    df["date"] = df["timestamp"].dt.strftime("%Y-%m-%d")
    df["month"] = df["timestamp"].dt.strftime("%Y-%m")
    df["hour_of_day"] = df["timestamp"].dt.hour
    df["dow"] = df["timestamp"].dt.dayofweek  # 0=Mon..6=Sun
    df["res_diff"] = (df["TP3"] - df["Reservoirs"]).abs()
    df["dv_anom"] = (df["DV_pressure"] > 0.5).astype(np.int8)
    df["oil_high"] = (df["Oil_temperature"] > 75.0).astype(np.int8)
    df["tp3_low"] = (df["TP3"] < 7.0).astype(np.int8)
    df["oil_lvl_drop"] = (df["Oil_level"] == 0).astype(np.int8)
    df["caudal_drop"] = (df["Caudal_impulses"] == 0).astype(np.int8)
    df["load_start"] = ((df["DV_eletric"] == 1) & (df["DV_eletric"].shift(1, fill_value=0) == 0)).astype(np.int8)
    df["dt_sec"] = df["timestamp"].diff().dt.total_seconds().fillna(10.0)
    # Estimate active recording seconds (cap individual gap at 60s so downtime isn't counted as uptime)
    df["rec_sec"] = np.minimum(df["dt_sec"], 60.0)

    # 1. METADATA & DATA QUALITY
    corr = df[ANALOG_COLS].corr().round(4)
    dt_raw = df["timestamp"].diff().dt.total_seconds().dropna()
    gap_idx = dt_raw[dt_raw > 3600].nlargest(12).index
    gaps = []
    for idx in gap_idx:
        gaps.append({
            "start": df.loc[idx - 1, "timestamp"].strftime("%Y-%m-%d %H:%M:%S"),
            "end": df.loc[idx, "timestamp"].strftime("%Y-%m-%d %H:%M:%S"),
            "hours": round(float(dt_raw.loc[idx] / 3600.0), 2),
        })

    analog_stats = {}
    for col in ANALOG_COLS:
        s = df[col]
        q = s.quantile([0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99])
        analog_stats[col] = {
            "mean": round(float(s.mean()), 4),
            "std": round(float(s.std()), 4),
            "min": round(float(s.min()), 4),
            "max": round(float(s.max()), 4),
            "p01": round(float(q.loc[0.01]), 4),
            "p05": round(float(q.loc[0.05]), 4),
            "p25": round(float(q.loc[0.25]), 4),
            "p50": round(float(q.loc[0.5]), 4),
            "p75": round(float(q.loc[0.75]), 4),
            "p95": round(float(q.loc[0.95]), 4),
            "p99": round(float(q.loc[0.99]), 4),
        }

    digital_stats = {}
    for col in DIGITAL_COLS:
        digital_stats[col] = {
            "active_pct": round(float((df[col] == 1).mean() * 100), 3),
            "active_count": int((df[col] == 1).sum()),
            "inactive_count": int((df[col] == 0).sum()),
        }

    # Operating regimes
    regimes_s = classify_regime(df)
    df["regime"] = regimes_s
    regime_summary = []
    for name, grp in df.groupby("regime"):
        regime_summary.append({
            "name": name,
            "count": int(len(grp)),
            "pct": round(float(len(grp) / n_rows * 100), 2),
            "motor_mean": round(float(grp["Motor_current"].mean()), 2),
            "tp2_mean": round(float(grp["TP2"].mean()), 2),
            "tp3_mean": round(float(grp["TP3"].mean()), 2),
            "h1_mean": round(float(grp["H1"].mean()), 2),
            "oil_mean": round(float(grp["Oil_temperature"].mean()), 2),
            "dv_mean": round(float(grp["DV_pressure"].mean()), 3),
            "power_share_pct": 0.0,
        })
    # Compute energy proxy share (sum of Motor_current * rec_sec)
    total_amp_sec = float((df["Motor_current"] * df["rec_sec"]).sum())
    reg_amp = df.groupby("regime").apply(lambda g: float((g["Motor_current"] * g["rec_sec"]).sum()), include_groups=False)
    for r in regime_summary:
        r["power_share_pct"] = round(reg_amp[r["name"]] / total_amp_sec * 100, 2)
    regime_order = {"Loaded": 0, "Unloaded / Idle": 1, "Off / Standby": 2, "Starting / Transition": 3}
    regime_summary.sort(key=lambda r: regime_order.get(r["name"], 99))

    meta = {
        "dataset": "MetroPT3(AirCompressor).csv",
        "title": "MetroPT-3 Air Production Unit",
        "rows": n_rows,
        "columns": len(ANALOG_COLS) + len(DIGITAL_COLS) + 1,
        "date_start": df["timestamp"].min().strftime("%Y-%m-%d"),
        "date_end": df["timestamp"].max().strftime("%Y-%m-%d"),
        "ts_start": df["timestamp"].min().strftime("%Y-%m-%d %H:%M:%S"),
        "ts_end": df["timestamp"].max().strftime("%Y-%m-%d %H:%M:%S"),
        "distinct_days": int(df["date"].nunique()),
        "missing_values": int(df[ANALOG_COLS + DIGITAL_COLS].isna().sum().sum()),
        "duplicate_timestamps": int(df["timestamp"].duplicated().sum()),
        "median_cadence_sec": float(dt_raw.median()),
        "gaps_over_1h": int((dt_raw > 3600).sum()),
        "largest_gaps": gaps,
        "total_recording_hours": round(float(df["rec_sec"].sum() / 3600.0), 1),
        "total_load_starts": int(df["load_start"].sum()),
        "analog_cols": ANALOG_COLS,
        "digital_cols": DIGITAL_COLS,
        "sensor_meta": SENSOR_META,
        "analog_stats": analog_stats,
        "digital_stats": digital_stats,
        "correlation": {
            "columns": ANALOG_COLS,
            "matrix": corr.values.tolist(),
        },
        "regimes": regime_summary,
        "months": sorted(df["month"].unique().tolist()),
    }
    with open(os.path.join(OUT_DIR, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f)

    # 2. DAILY AGGREGATIONS (212 days)
    daily_grp = df.groupby("date", sort=True).agg(
        rows=("TP3", "size"),
        rec_hours=("rec_sec", lambda s: s.sum() / 3600.0),
        tp2_mean=("TP2", "mean"),
        tp2_max=("TP2", "max"),
        tp3_mean=("TP3", "mean"),
        tp3_min=("TP3", "min"),
        tp3_max=("TP3", "max"),
        h1_mean=("H1", "mean"),
        dv_mean=("DV_pressure", "mean"),
        dv_max=("DV_pressure", "max"),
        res_mean=("Reservoirs", "mean"),
        res_diff_max=("res_diff", "max"),
        oil_mean=("Oil_temperature", "mean"),
        oil_min=("Oil_temperature", "min"),
        oil_max=("Oil_temperature", "max"),
        motor_mean=("Motor_current", "mean"),
        motor_max=("Motor_current", "max"),
        amp_hours=("Motor_current", lambda s: 0.0),  # replaced below
        comp_pct=("COMP", lambda s: s.mean() * 100.0),
        load_pct=("DV_eletric", lambda s: s.mean() * 100.0),
        towers_pct=("Towers", lambda s: s.mean() * 100.0),
        mpg_pct=("MPG", lambda s: s.mean() * 100.0),
        lps_cnt=("LPS", lambda s: (s == 1).sum()),
        ps_pct=("Pressure_switch", lambda s: s.mean() * 100.0),
        oil_lvl_pct=("Oil_level", lambda s: s.mean() * 100.0),
        caudal_pct=("Caudal_impulses", lambda s: s.mean() * 100.0),
        dv_anom_cnt=("dv_anom", "sum"),
        oil_high_cnt=("oil_high", "sum"),
        tp3_low_cnt=("tp3_low", "sum"),
        oil_lvl_drop_cnt=("oil_lvl_drop", "sum"),
        caudal_drop_cnt=("caudal_drop", "sum"),
        load_starts=("load_start", "sum"),
        off_cnt=("regime", lambda s: (s == "Off / Standby").sum()),
        idle_cnt=("regime", lambda s: (s == "Unloaded / Idle").sum()),
        loaded_cnt=("regime", lambda s: (s == "Loaded").sum()),
        start_cnt=("regime", lambda s: (s == "Starting / Transition").sum()),
    )
    # Exact amp-hours per day (integral of Motor_current over rec_sec / 3600)
    daily_grp["amp_hours"] = (df["Motor_current"] * df["rec_sec"]).groupby(df["date"]).sum() / 3600.0
    daily_grp["month"] = daily_grp.index.str[:7]

    daily_records = []
    for date_str, r in daily_grp.iterrows():
        n = int(r["rows"])
        dv_anom_pct = r["dv_anom_cnt"] / n * 100.0
        oil_high_pct = r["oil_high_cnt"] / n * 100.0
        tp3_low_pct = r["tp3_low_cnt"] / n * 100.0
        lps_pct = r["lps_cnt"] / n * 100.0
        oil_lvl_drop_pct = r["oil_lvl_drop_cnt"] / n * 100.0
        health = compute_health_score(
            tp3_low_pct, lps_pct, dv_anom_pct, oil_high_pct, float(r["oil_max"]), float(r["load_pct"]), oil_lvl_drop_pct
        )
        daily_records.append({
            "date": date_str,
            "month": r["month"],
            "rows": n,
            "rec_hours": round(float(r["rec_hours"]), 2),
            "tp2_mean": round(float(r["tp2_mean"]), 3),
            "tp2_max": round(float(r["tp2_max"]), 3),
            "tp3_mean": round(float(r["tp3_mean"]), 3),
            "tp3_min": round(float(r["tp3_min"]), 3),
            "tp3_max": round(float(r["tp3_max"]), 3),
            "h1_mean": round(float(r["h1_mean"]), 3),
            "dv_mean": round(float(r["dv_mean"]), 4),
            "dv_max": round(float(r["dv_max"]), 3),
            "res_mean": round(float(r["res_mean"]), 3),
            "res_diff_max": round(float(r["res_diff_max"]), 4),
            "oil_mean": round(float(r["oil_mean"]), 2),
            "oil_min": round(float(r["oil_min"]), 2),
            "oil_max": round(float(r["oil_max"]), 2),
            "motor_mean": round(float(r["motor_mean"]), 3),
            "motor_max": round(float(r["motor_max"]), 3),
            "amp_hours": round(float(r["amp_hours"]), 2),
            "comp_pct": round(float(r["comp_pct"]), 2),
            "load_pct": round(float(r["load_pct"]), 2),
            "towers_pct": round(float(r["towers_pct"]), 2),
            "mpg_pct": round(float(r["mpg_pct"]), 2),
            "lps_cnt": int(r["lps_cnt"]),
            "ps_pct": round(float(r["ps_pct"]), 2),
            "oil_lvl_pct": round(float(r["oil_lvl_pct"]), 2),
            "caudal_pct": round(float(r["caudal_pct"]), 2),
            "dv_anom_cnt": int(r["dv_anom_cnt"]),
            "oil_high_cnt": int(r["oil_high_cnt"]),
            "tp3_low_cnt": int(r["tp3_low_cnt"]),
            "oil_lvl_drop_cnt": int(r["oil_lvl_drop_cnt"]),
            "caudal_drop_cnt": int(r["caudal_drop_cnt"]),
            "load_starts": int(r["load_starts"]),
            "off_cnt": int(r["off_cnt"]),
            "idle_cnt": int(r["idle_cnt"]),
            "loaded_cnt": int(r["loaded_cnt"]),
            "start_cnt": int(r["start_cnt"]),
            "health": health,
        })
    with open(os.path.join(OUT_DIR, "daily.json"), "w", encoding="utf-8") as f:
        json.dump(daily_records, f)
    print(f"Saved daily.json ({len(daily_records)} days)")

    # 3. HOURLY & DOW×HOUR DIURNAL PROFILES
    dow_hour = df.groupby(["dow", "hour_of_day"]).agg(
        load_pct=("DV_eletric", lambda s: s.mean() * 100.0),
        oil_mean=("Oil_temperature", "mean"),
        tp3_mean=("TP3", "mean"),
        motor_mean=("Motor_current", "mean"),
        dv_mean=("DV_pressure", "mean"),
        lps_cnt=("LPS", lambda s: (s == 1).sum()),
        rows=("TP3", "size"),
    ).reset_index()
    dow_records = []
    for _, r in dow_hour.iterrows():
        dow_records.append({
            "dow": int(r["dow"]),
            "hour": int(r["hour_of_day"]),
            "load_pct": round(float(r["load_pct"]), 2),
            "oil_mean": round(float(r["oil_mean"]), 2),
            "tp3_mean": round(float(r["tp3_mean"]), 3),
            "motor_mean": round(float(r["motor_mean"]), 3),
            "dv_mean": round(float(r["dv_mean"]), 4),
            "lps_cnt": int(r["lps_cnt"]),
            "rows": int(r["rows"]),
        })

    hourly_prof = df.groupby("hour_of_day").agg(
        load_pct=("DV_eletric", lambda s: s.mean() * 100.0),
        oil_mean=("Oil_temperature", "mean"),
        tp3_mean=("TP3", "mean"),
        motor_mean=("Motor_current", "mean"),
        dv_mean=("DV_pressure", "mean"),
        lps_cnt=("LPS", lambda s: (s == 1).sum()),
    ).reset_index()
    hourly_prof_records = [
        {
            "hour": int(r["hour_of_day"]),
            "load_pct": round(float(r["load_pct"]), 2),
            "oil_mean": round(float(r["oil_mean"]), 2),
            "tp3_mean": round(float(r["tp3_mean"]), 3),
            "motor_mean": round(float(r["motor_mean"]), 3),
            "dv_mean": round(float(r["dv_mean"]), 4),
            "lps_cnt": int(r["lps_cnt"]),
        }
        for _, r in hourly_prof.iterrows()
    ]
    with open(os.path.join(OUT_DIR, "profiles.json"), "w", encoding="utf-8") as f:
        json.dump({"hourly": hourly_prof_records, "dow_hour": dow_records}, f)

    # 4. DISTRIBUTIONS & STRATIFIED SCATTER CLOUD
    histograms = {}
    for col in ANALOG_COLS:
        s = df[col].values
        lo, hi = np.percentile(s, [0.1, 99.9])
        counts, edges = np.histogram(np.clip(s, lo, hi), bins=40, range=(float(lo), float(hi)))
        histograms[col] = {
            "counts": counts.tolist(),
            "edges": [round(float(x), 4) for x in edges.tolist()],
            "min": round(float(s.min()), 4),
            "max": round(float(s.max()), 4),
        }

    # Stratified sample of ~1,800 points capturing both normal operation and anomalies
    rng = np.random.default_rng(42)
    normal_idx = df.index[(df["dv_anom"] == 0) & (df["LPS"] == 0) & (df["oil_high"] == 0)]
    anom_idx = df.index[(df["dv_anom"] == 1) | (df["LPS"] == 1) | (df["oil_high"] == 1)]
    pick_n = rng.choice(normal_idx, size=min(1100, len(normal_idx)), replace=False)
    pick_a = rng.choice(anom_idx, size=min(700, len(anom_idx)), replace=False)
    sample = df.loc[np.concatenate([pick_n, pick_a])].sort_values("timestamp")
    scatter = []
    for _, r in sample.iterrows():
        status = "nominal"
        if r["LPS"] == 1 or r["TP3"] < 7.0:
            status = "lps"
        elif r["DV_pressure"] > 0.5:
            status = "leak"
        elif r["Oil_temperature"] > 75.0:
            status = "thermal"
        scatter.append({
            "t": r["timestamp"].strftime("%Y-%m-%d %H:%M"),
            "m": r["month"],
            "tp2": round(float(r["TP2"]), 2),
            "tp3": round(float(r["TP3"]), 2),
            "h1": round(float(r["H1"]), 2),
            "dv": round(float(r["DV_pressure"]), 2),
            "oil": round(float(r["Oil_temperature"]), 1),
            "mc": round(float(r["Motor_current"]), 2),
            "st": status,
        })
    with open(os.path.join(OUT_DIR, "distributions.json"), "w", encoding="utf-8") as f:
        json.dump({"histograms": histograms, "scatter": scatter}, f)
    print("Saved distributions.json")

    # 5. DETECTED ANOMALY EPISODES (daily-clustered contiguous high-severity episodes)
    episodes = []
    ep_id = 1

    # Helper: cluster rows where mask is True, splitting gaps > gap_minutes
    def extract_episodes(mask: pd.Series, category: str, severity_fn, min_rows: int, gap_min: int, summary_fn):
        nonlocal ep_id
        sub = df.loc[mask].copy()
        if sub.empty:
            return
        t_diff = sub["timestamp"].diff().dt.total_seconds().fillna(0)
        grp_id = (t_diff > gap_min * 60).cumsum()
        for _, g in sub.groupby(grp_id):
            if len(g) < min_rows:
                continue
            start_ts = g["timestamp"].min()
            end_ts = g["timestamp"].max()
            dur_min = max(1.0, (end_ts - start_ts).total_seconds() / 60.0)
            sev = severity_fn(g)
            episodes.append({
                "id": f"EP-{ep_id:03d}",
                "category": category,
                "severity": sev,
                "start": start_ts.strftime("%Y-%m-%d %H:%M:%S"),
                "end": end_ts.strftime("%Y-%m-%d %H:%M:%S"),
                "date": start_ts.strftime("%Y-%m-%d"),
                "month": start_ts.strftime("%Y-%m"),
                "duration_min": round(float(dur_min), 1),
                "rows": int(len(g)),
                "tp3_min": round(float(g["TP3"].min()), 2),
                "tp3_mean": round(float(g["TP3"].mean()), 2),
                "dv_max": round(float(g["DV_pressure"].max()), 2),
                "dv_mean": round(float(g["DV_pressure"].mean()), 2),
                "oil_max": round(float(g["Oil_temperature"].max()), 1),
                "motor_mean": round(float(g["Motor_current"].mean()), 2),
                "load_pct": round(float(g["DV_eletric"].mean() * 100), 1),
                "lps_cnt": int((g["LPS"] == 1).sum()),
                "summary": summary_fn(g, dur_min),
            })
            ep_id += 1

    # Air Leak signature: DV_pressure > 1.0 bar sustained (gap 30 min, min 180 rows = ~30 min)
    extract_episodes(
        df["DV_pressure"] > 1.0,
        "Air Leak Signature",
        lambda g: "critical" if len(g) > 2000 or g["TP3"].min() < 5.0 else "warning",
        min_rows=180,
        gap_min=30,
        summary_fn=lambda g, d: f"Sustained DV pressure drop avg {g['DV_pressure'].mean():.2f} bar (max {g['DV_pressure'].max():.2f}) with {g['DV_eletric'].mean()*100:.0f}% load duty.",
    )
    # Critical Low Pressure (LPS == 1, gap 20 min, min 60 rows = ~10 min)
    extract_episodes(
        df["LPS"] == 1,
        "Low Pressure (LPS)",
        lambda g: "critical" if g["TP3"].min() < 4.0 or len(g) > 150 else "warning",
        min_rows=60,
        gap_min=20,
        summary_fn=lambda g, d: f"Low Pressure Signal triggered {len(g)} samples; TP3 dropped to {g['TP3'].min():.2f} bar (oil peak {g['Oil_temperature'].max():.1f}°C).",
    )
    # Thermal Stress (Oil_temperature > 77°C, gap 30 min, min 30 rows = ~5 min)
    extract_episodes(
        df["Oil_temperature"] > 77.0,
        "Thermal Stress",
        lambda g: "critical" if g["Oil_temperature"].max() >= 82.0 else "warning",
        min_rows=30,
        gap_min=30,
        summary_fn=lambda g, d: f"Oil temperature surged to {g['Oil_temperature'].max():.1f}°C (avg {g['Oil_temperature'].mean():.1f}°C) under {g['DV_eletric'].mean()*100:.0f}% load.",
    )
    # Oil Level Signal Drop (Oil_level == 0, gap 120 min, min 1000 rows)
    extract_episodes(
        df["Oil_level"] == 0,
        "Oil Level Signal Drop",
        lambda g: "warning" if len(g) > 5000 else "info",
        min_rows=1000,
        gap_min=120,
        summary_fn=lambda g, d: f"Oil_level signal remained at 0 for {len(g):,} readings ({d/60:.1f} hrs) with avg oil temp {g['Oil_temperature'].mean():.1f}°C.",
    )
    # Caudal Flow Drop (Caudal_impulses == 0, gap 120 min, min 2000 rows)
    extract_episodes(
        df["Caudal_impulses"] == 0,
        "Airflow Pulse Drop",
        lambda g: "info",
        min_rows=2000,
        gap_min=120,
        summary_fn=lambda g, d: f"Caudal_impulses signal held at 0 for {len(g):,} samples ({d/60:.1f} hrs).",
    )

    sev_rank = {"critical": 0, "warning": 1, "info": 2}
    episodes.sort(key=lambda e: (sev_rank.get(e["severity"], 9), -e["rows"]))
    with open(os.path.join(OUT_DIR, "events.json"), "w", encoding="utf-8") as f:
        json.dump(episodes, f)
    print(f"Saved events.json ({len(episodes)} episodes)")

    # 6. 1-MINUTE RESOLUTION SQLITE DB FOR FAST WINDOW DRILL-DOWNS
    db_path = os.path.join(OUT_DIR, "telemetry_1m.db")
    if os.path.exists(db_path):
        os.remove(db_path)
    print("Building 1-minute SQLite cache...")
    df_1m = (
        df.set_index("timestamp")[
            ["TP2", "TP3", "H1", "DV_pressure", "Reservoirs", "Oil_temperature", "Motor_current", "DV_eletric", "LPS", "COMP", "Oil_level", "Caudal_impulses"]
        ]
        .resample("1min")
        .agg({
            "TP2": "mean",
            "TP3": "mean",
            "H1": "mean",
            "DV_pressure": "mean",
            "Reservoirs": "mean",
            "Oil_temperature": "mean",
            "Motor_current": "mean",
            "DV_eletric": "mean",
            "LPS": "max",
            "COMP": "mean",
            "Oil_level": "mean",
            "Caudal_impulses": "mean",
        })
        .dropna(subset=["TP3"])
        .reset_index()
    )
    df_1m["ts"] = df_1m["timestamp"].dt.strftime("%Y-%m-%d %H:%M")
    df_1m["date"] = df_1m["timestamp"].dt.strftime("%Y-%m-%d")
    cols_round = ["TP2", "TP3", "H1", "DV_pressure", "Reservoirs", "Oil_temperature", "Motor_current", "DV_eletric", "COMP", "Oil_level", "Caudal_impulses"]
    for c in cols_round:
        df_1m[c] = df_1m[c].round(3)
    df_1m["LPS"] = df_1m["LPS"].astype(int)

    conn = sqlite3.connect(db_path)
    df_1m[
        ["ts", "date", "TP2", "TP3", "H1", "DV_pressure", "Reservoirs", "Oil_temperature", "Motor_current", "DV_eletric", "LPS", "COMP", "Oil_level", "Caudal_impulses"]
    ].to_sql("telemetry_1m", conn, index=False, if_exists="replace")
    conn.execute("CREATE INDEX idx_ts ON telemetry_1m (ts)")
    conn.execute("CREATE INDEX idx_date ON telemetry_1m (date)")
    conn.commit()
    conn.close()
    print(f"Saved telemetry_1m.db ({len(df_1m):,} rows) in {time.time() - t0:.1f}s total!")


if __name__ == "__main__":
    main()
