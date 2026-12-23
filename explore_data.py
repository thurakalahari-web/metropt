"""Deep exploratory data analysis for MetroPT3(AirCompressor).csv."""
import json
import numpy as np
import pandas as pd

CSV_PATH = r"d:\laharip\MetroPT3(AirCompressor).csv"

print("Loading CSV...")
df = pd.read_csv(CSV_PATH)
print(f"Shape: {df.shape}")
print(f"Columns: {list(df.columns)}")
print("\nDtypes:")
print(df.dtypes)

print("\nMissing values:")
print(df.isna().sum())

# Drop unnamed index column if present
if df.columns[0].startswith("Unnamed") or df.columns[0] == "":
    df = df.drop(columns=[df.columns[0]])

df["timestamp"] = pd.to_datetime(df["timestamp"])
df = df.sort_values("timestamp").reset_index(drop=True)

print(f"\nDate range: {df['timestamp'].min()} -> {df['timestamp'].max()}")
print(f"Duplicate timestamps: {df['timestamp'].duplicated().sum()}")
print(f"Duplicate full rows: {df.duplicated().sum()}")

# Sampling intervals
dt = df["timestamp"].diff().dt.total_seconds().dropna()
print("\nSampling interval (seconds) summary:")
print(dt.describe(percentiles=[0.01, 0.05, 0.5, 0.95, 0.99]))
print(f"Gaps > 60s: {(dt > 60).sum()}")
print(f"Gaps > 3600s: {(dt > 3600).sum()}")
big_gaps = df.loc[dt[dt > 3600].index, "timestamp"]
print("\nTop 10 largest gaps:")
top_gap_idx = dt.nlargest(10).index
for idx in top_gap_idx:
    print(f"  {df.loc[idx - 1, 'timestamp']} -> {df.loc[idx, 'timestamp']} ({dt.loc[idx]/3600:.2f} hrs)")

analog_cols = ["TP2", "TP3", "H1", "DV_pressure", "Reservoirs", "Oil_temperature", "Motor_current"]
digital_cols = ["COMP", "DV_eletric", "Towers", "MPG", "LPS", "Pressure_switch", "Oil_level", "Caudal_impulses"]

print("\nAnalog columns summary:")
print(df[analog_cols].describe(percentiles=[0.001, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 0.999]).T.to_string())

print("\nDigital columns value counts & % active (1.0):")
for col in digital_cols:
    vc = df[col].value_counts(dropna=False).to_dict()
    pct_1 = (df[col] == 1).mean() * 100
    print(f"  {col}: %1={pct_1:.3f}%  counts={vc}")

# Check operating regimes based on Motor_current / COMP / DV_eletric
print("\nOperating regime crosstab (COMP, DV_eletric):")
reg = df.groupby(["COMP", "DV_eletric"]).agg(
    count=("timestamp", "count"),
    avg_motor=("Motor_current", "mean"),
    avg_tp2=("TP2", "mean"),
    avg_tp3=("TP3", "mean"),
    avg_oil=("Oil_temperature", "mean"),
    avg_dvp=("DV_pressure", "mean"),
)
reg["pct"] = reg["count"] / len(df) * 100
print(reg.to_string())

# Pressure differential TP3 - Reservoirs
diff_res = (df["TP3"] - df["Reservoirs"]).abs()
print("\n|TP3 - Reservoirs| summary:")
print(diff_res.describe(percentiles=[0.5, 0.9, 0.99, 0.999]))

# Low Pressure Signal (LPS) events
lps_df = df[df["LPS"] == 1]
print(f"\nLPS == 1 rows: {len(lps_df)} ({len(lps_df)/len(df)*100:.4f}%)")
if len(lps_df) > 0:
    print("LPS == 1 by date (top 20 days):")
    print(lps_df["timestamp"].dt.date.value_counts().head(20).to_string())

# High Oil Temperature (>75C, >80C, >85C)
for thr in [70, 75, 80, 85]:
    c = (df["Oil_temperature"] > thr).sum()
    print(f"Oil_temperature > {thr}°C: {c} ({c/len(df)*100:.3f}%)")

# DV_pressure anomaly (e.g., > 0.5 bar or > 1.0 bar while loaded DV_eletric == 1)
for thr in [0.2, 0.5, 1.0, 2.0]:
    c = (df["DV_pressure"] > thr).sum()
    print(f"DV_pressure > {thr} bar: {c} ({c/len(df)*100:.3f}%)")
    if thr == 0.5:
        dv_anom = df[df["DV_pressure"] > thr]
        print("  DV_pressure > 0.5 top 15 days:")
        print(dv_anom["timestamp"].dt.date.value_counts().head(15).to_string())

# Low pressure TP3 < 7 bar
print(f"\nTP3 < 7.0 bar: {(df['TP3'] < 7.0).sum()} ({(df['TP3'] < 7.0).mean()*100:.3f}%)")
print(f"TP3 < 6.0 bar: {(df['TP3'] < 6.0).sum()} ({(df['TP3'] < 6.0).mean()*100:.3f}%)")
low_tp3 = df[df["TP3"] < 7.0]
if len(low_tp3) > 0:
    print("  TP3 < 7.0 top 15 days:")
    print(low_tp3["timestamp"].dt.date.value_counts().head(15).to_string())

# Correlation matrix (analog)
print("\nAnalog Correlation Matrix:")
print(df[analog_cols].corr().round(3).to_string())

# Monthly summary
df["month"] = df["timestamp"].dt.to_period("M").astype(str)
monthly = df.groupby("month").agg(
    rows=("timestamp", "count"),
    tp2_mean=("TP2", "mean"),
    tp3_mean=("TP3", "mean"),
    tp3_min=("TP3", "min"),
    h1_mean=("H1", "mean"),
    dv_mean=("DV_pressure", "mean"),
    dv_max=("DV_pressure", "max"),
    res_mean=("Reservoirs", "mean"),
    oil_mean=("Oil_temperature", "mean"),
    oil_max=("Oil_temperature", "max"),
    motor_mean=("Motor_current", "mean"),
    load_pct=("DV_eletric", lambda s: s.mean() * 100),
    lps_count=("LPS", lambda s: (s == 1).sum()),
    oil_low_pct=("Oil_level", lambda s: (s == 1).mean() * 100),
    caudal_pct=("Caudal_impulses", lambda s: (s == 1).mean() * 100),
)
print("\nMonthly Summary:")
print(monthly.round(3).to_string())

# Check daily anomalies (air leak pattern: high DV_pressure + loaded + TP3 drop, or oil temp spikes)
df["date"] = df["timestamp"].dt.date
daily = df.groupby("date").agg(
    rows=("timestamp", "count"),
    tp3_mean=("TP3", "mean"),
    tp3_min=("TP3", "min"),
    dv_mean=("DV_pressure", "mean"),
    dv_max=("DV_pressure", "max"),
    dv_anom=("DV_pressure", lambda s: (s > 1.0).sum()),
    oil_mean=("Oil_temperature", "mean"),
    oil_max=("Oil_temperature", "max"),
    oil_high=("Oil_temperature", lambda s: (s > 75.0).sum()),
    motor_mean=("Motor_current", "mean"),
    load_pct=("DV_eletric", lambda s: s.mean() * 100),
    lps_cnt=("LPS", lambda s: (s == 1).sum()),
    oil_lvl_1=("Oil_level", lambda s: (s == 1).mean() * 100),
)
print(f"\nTotal distinct dates: {len(daily)}")
print("\nDays with LPS > 0:")
print(daily[daily["lps_cnt"] > 0][["rows", "tp3_min", "dv_max", "oil_max", "load_pct", "lps_cnt"]].to_string())
print("\nTop 15 days by oil_high (>75C) count:")
print(daily.nlargest(15, "oil_high")[["rows", "tp3_mean", "oil_mean", "oil_max", "oil_high", "load_pct"]].to_string())
print("\nTop 15 days by dv_anom (>1.0 bar) count:")
print(daily.nlargest(15, "dv_anom")[["rows", "tp3_mean", "tp3_min", "dv_mean", "dv_max", "dv_anom", "load_pct"]].to_string())
print("\nBottom 15 days by Oil_level==1 % (i.e. Oil_level==0 occurrences):")
print(daily.nsmallest(15, "oil_lvl_1")[["rows", "oil_mean", "oil_max", "oil_lvl_1", "load_pct"]].to_string())

# Check hourly profile
df["hour"] = df["timestamp"].dt.hour
hourly = df.groupby("hour").agg(
    load_pct=("DV_eletric", lambda s: s.mean() * 100),
    motor_mean=("Motor_current", "mean"),
    oil_mean=("Oil_temperature", "mean"),
    tp3_mean=("TP3", "mean"),
    dv_mean=("DV_pressure", "mean"),
    lps_cnt=("LPS", lambda s: (s == 1).sum()),
)
print("\nHourly Profile:")
print(hourly.round(3).to_string())

# Check duty cycle transitions / starts per day
transitions = (df["DV_eletric"].diff() == 1).sum()
print(f"\nTotal compressor load starts (DV_eletric 0->1): {transitions}")
print(f"Average load starts per day: {transitions / len(daily):.1f}")

print("\nDONE!")
