# MetroPT-3 Air Production Unit (APU) Telemetry Dashboard

Full-stack analytics dashboard built with **FastAPI**, **Pandas/NumPy**, **SQLite**, **HTML/CSS/Vanilla JS**, and **Three.js** for exploring `MetroPT3(AirCompressor).csv` (**1,516,948 readings** across **212 days**, Feb–Sep 2020).

## Quick Start

```powershell
# 1. Preprocess CSV into cached JSON + 1-minute SQLite DB (already built in data_cache/)
.\.venv\Scripts\python.exe prepare_data.py

# 2. Start the FastAPI server
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Open **http://127.0.0.1:8000** in your browser.

## Key Dataset Findings

- **Scale & Quality:** `1,516,948` rows, `0` missing values, `0` duplicate timestamps, `10s` median sampling cadence, `160` recording gaps > 1 hour (largest: `48.03 hrs` on Apr 25–27, 2020).
- **Air Leak Signatures (`DV_pressure > 0.5 bar`):** Sustained high discharge valve drops peaked on **Apr 18** (`8,572` samples / `98.9%` load duty), **May 20** (`7,194` samples / `97.4%` load), and **Jun 5–7, 2020** (`100.0%` continuous load on Jun 6–7 with mean `DV_pressure` = `2.07 bar`).
- **Thermal Peak & Critical LPS:** **July 15, 2020** recorded both the highest oil temperature (`89.05°C`, mean `74.96°C`) and the highest single-day Low Pressure Signal count (`534` hits). Total LPS triggers across the dataset: `5,188` (`0.342%`).
- **Oil Level Signal Drop (August 2020):** `Oil_level` stayed `96%–100%` active Feb–Jul, then dropped to `44.7%` in August with 7 full days at `0.0%` (`Aug 6–8, 10, 19, 22, 24`).
- **Airflow Pulse Drop (March 2020):** `Caudal_impulses` dipped to `65.8%` in March before recovering to `96.4%–100%`.
- **Sensor Physics:** `TP3` & `Reservoirs` track within `0.002 bar` median (`r = 1.000`); `TP2` & `H1` move inversely (`r = -0.961`).

## Architecture

- **`prepare_data.py`** — One-pass ETL producing `data_cache/` (`meta.json`, `daily.json`, `profiles.json`, `distributions.json`, `events.json`, and 1-minute `telemetry_1m.db`).
- **`app.py`** — FastAPI REST API (`/api/meta`, `/api/overview`, `/api/profiles`, `/api/distributions`, `/api/events`, `/api/drilldown`) + static frontend serving.
- **`static/js/twin3d.js`** — Interactive Three.js 3D APU Digital Twin reflecting real sensor state (motor fan speed, TP2 head, twin drying towers, H1 cyclonic separator, oil sight gauge & thermal color, pressurized TP3 reservoir, animated airflow pulses).
- **`static/js/charts.js`** — High-DPI, theme-aware Canvas charts with interactive crosshair hover and click-to-drill-down.
- **`static/css/styles.css`** — Studio Light & Instrument Dark themes using tabular numerals, layered hairline shadows, crisp spacing tokens, and physics-based motion curves.
