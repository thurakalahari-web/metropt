@echo off
cd /d "%~dp0"
echo Starting MetroPT-3 APU Telemetry Dashboard...
echo Open http://127.0.0.1:8000 in your browser.
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8000 --reload
