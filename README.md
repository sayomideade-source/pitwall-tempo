<div align="center">

# PitWall Tempo

**F1 Race Strategy, Tyre Degradation, 7-Channel Telemetry & 3D Lap-by-Lap Sim Replay**

[![Live Demo](https://img.shields.io/badge/Live_Demo-pitwall--tempo.vercel.app-da291c?style=for-the-badge&logo=vercel&logoColor=white)](https://pitwall-tempo.vercel.app/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Three.js](https://img.shields.io/badge/Three.js-r149-181818?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Apache ECharts](https://img.shields.io/badge/ECharts-5.6-AA344D?style=for-the-badge&logo=apacheecharts&logoColor=white)](https://echarts.apache.org/)
[![OpenF1](https://img.shields.io/badge/Data-OpenF1_API-38BDF8?style=for-the-badge)](https://openf1.org/)

[![CI](https://github.com/sayomideade-source/pitwall-tempo/actions/workflows/ci.yml/badge.svg)](https://github.com/sayomideade-source/pitwall-tempo/actions/workflows/ci.yml)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-3776AB.svg)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)](LICENSE)

Zero-build interactive Formula 1 pit-wall studio powered by **OpenF1**, **FastAPI**, **Apache ECharts**, and **Three.js** across **2023–2026** sessions — no API key or F1TV subscription required.

[**Launch Live Studio**](https://pitwall-tempo.vercel.app/) · [Features](#product-showcase) · [Architecture](#architecture) · [Methodology & Caveats](#data-methodology--honest-caveats) · [Local Setup](#local-setup--testing)

</div>

---

![PitWall Tempo — 3D Theatre Mode & Event Timeline](docs/screenshots/pitwall_sim_theatre.png)

---

## Product Showcase

PitWall Tempo pairs a clean, plain-language entry view for quick race takeaways with a full engineering workbench and a synchronized 3D track replay.

| Workspace Mode | What It Delivers | Key Capabilities |
| :--- | :--- | :--- |
| **Easy View** | Instant race takeaway in one glance | Plain-language pace verdict, raw vs. fuel-adjusted gap, clean-lap count, and an always-open fastest-lap **Speed Comparison** with official FIA turn numbers and DRS zones. |
| **Advanced Strategy** | Full stint & undercut/overcut analysis | Interactive fuel-burn slider (`0.000–0.100 s/lap`), **Cumulative Race Trace**, **Per-Stint OLS Degradation** (`s/lap` & $R^2$), **Theoretical Ideal Lap**, **Pit-Window Crossover** calculator, and **Sticky Lap Matrix**. |
| **7-Channel Telemetry** | Distance-aligned lap & sector forensics | **250-point** normalized lap grid (`Speed`, `Delta`, `Throttle`, `Brake`, `Gear`, `RPM`, `DRS`), **25-minisector track dominance** map, and synchronized `0.5x–4x` playback. |
| **3D Sim Replay** | Lap-by-lap & continuous race replay | **Three.js** 3D circuit visualization with **Continuous Race Clock** mode, **Ghost Start** lap comparison, interactive scrubber, multi-camera framing, and **Theatre Mode**. |

---

## Visual Walkthrough

### 1. Race Strategy, Cumulative Race Trace & Tyre Degradation (`2023 Bahrain GP — ALO vs SAI`)
Fuel-corrected lap times, Safety Car / VSC neutralization bands, cumulative pit-wall race trace, and per-stint OLS tyre degradation slopes (`s/lap` and $R^2$).

![2023 Bahrain GP Strategy & Degradation](docs/screenshots/pitwall_2023_bahrain_polished.png)

### 2. 7-Channel Distance-Aligned Telemetry & 25-Minisector Track Dominance
Synchronized 7-channel telemetry (`Speed`, `Delta`, `Throttle`, `Brake`, `Gear`, `RPM`, `DRS`) paired with a 25-minisector circuit dominance map and official FIA turn overlays.

![2023 Bahrain GP Telemetry Studio](docs/screenshots/pitwall_bahrain_telemetry_studio.png)

### 3. Multi-Season Support & Teammate Strategy Comparison (`2023–2026`)
Full support across 2023–2026 calendars with dynamic driver rosters, teammate presets, CSV export, and shareable URL deep-links.

![2026 Teammates Strategy View](docs/screenshots/pitwall_2026_teammates_strategy.png)

---

## Architecture

PitWall Tempo separates upstream OpenF1 ingestion, quantitative race/telemetry processing, and a zero-build Vanilla ES6 frontend behind a cached FastAPI backend.

```mermaid
flowchart LR
  OpenF1["OpenF1 REST API (2023-2026 Sessions)"] --> Client["OpenF1 Client (TTL Cache and Rate-Limit Retry)"]
  Client --> Catalog["Catalog and Roster (/api/catalog, /drivers, /top-drivers)"]
  Client --> Analysis["Strategy Engine (src/analysis.py - /api/analysis)"]
  Client --> Telemetry["Telemetry Engine (src/telemetry.py - /api/telemetry)"]
  Client --> SimAPI["3D Sim API (src/app.py - /api/lap-index, /api/lap-replay)"]
  Catalog --> Frontend["Zero-Build Web Studio (Vanilla ES6 + ECharts 5.6 + Three.js r149)"]
  Analysis --> Frontend
  Telemetry --> Frontend
  SimAPI --> Frontend
```

---

## Data Methodology & Honest Caveats

Every metric in PitWall Tempo is designed to be inspectable rather than opaque:

- **Fuel-Burn Estimate (`0.060 s/lap` default):** Formula 1 cars lose mass as fuel burns (~1.7–1.9 kg/lap), masking tyre wear behind a ~`0.055–0.065 s/lap` pace gain. PitWall Tempo normalizes lap times to end-of-race empty-tank mass using `t_corr(L) = t_raw(L) - gamma * (L_total - L)`, where `gamma` is interactively adjustable (`0.000–0.100 s/lap`). Real fuel burn varies by circuit, lift-and-coast, and power-unit mode.
- **OLS Trend Fit vs. Pure Tyre Wear:** Per-stint regressions (`scipy.stats.linregress`) are fit on clean laps (`n >= 3`) to report raw and fuel-corrected slopes (`s/lap`) alongside $R^2$. A linear slope measures observed pace trend over a stint—it cannot fully separate thermal/mechanical tyre degradation from track evolution, traffic, setup differences, or fuel-model assumptions.
- **Lap 1, SC/VSC, Pit & Outlier Exclusions:** Instead of silently dropping laps, `src/analysis.py` retains all laps and tags anomalies with explicit `exclude_reason` flags:
  1. `LAP_1` — Standing start and Turn 1 traffic compression.
  2. `PIT_IN` / `PIT_OUT` — Pit-lane traversal and out-lap warm-up.
  3. `SC_VSC` — Safety Car, Virtual Safety Car, and Red Flag neutralizations parsed from OpenF1 `race_control` messages.
  4. `IQR_OUTLIER` — Per-driver, per-stint statistical outliers outside `[Q1 - k * IQR, Q3 + k * IQR]` (configurable `iqr_k`, default `1.5`), isolating on-track battles without erasing them.
- **OpenF1 Upstream Availability & Telemetry Resolution:** Data is sourced live from the public [OpenF1 API](https://openf1.org/). Telemetry (`car_data` at ~3.7 Hz and `location` X/Y) coverage varies by session and is subject to upstream availability and rate limits. Official FIA turn numbers are mapped for 25 F1 circuits, with curvature-peak fallback for unmapped layouts.

---

## Local Setup & Testing

### Prerequisites
- **Python 3.12+**

### 1. Create Virtual Environment & Install Dependencies

```powershell
# Windows (PowerShell)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
```

```bash
# macOS / Linux
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
```

> `requirements.txt` contains the slim serverless runtime (`fastapi`, `uvicorn`, `requests`, `pandas`, `numpy`, `scipy`) for Vercel deployment; `requirements-dev.txt` adds `matplotlib`, `httpx`, and `pytest` for local CLI plotting and testing.

### 2. Run the Web Studio Locally

```powershell
.\.venv\Scripts\python.exe run_web.py
```

Open **`http://127.0.0.1:8000`** in your browser. By default, the studio loads the **2023 Bahrain Grand Prix (`ALO #14` vs `SAI #55`)**.

### 3. Run the Automated Test Suite

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

### 4. Run the CLI Strategy & Chart Pipeline (Optional)

```powershell
.\.venv\Scripts\python.exe analyze_race.py
.\.venv\Scripts\python.exe analyze_race.py --year 2024 --country Silverstone --drivers 44 1 --fuel-effect 0.055
```

---

## Repository Structure

```text
pitwall-tempo/
├── app.py                    # Root FastAPI ASGI entrypoint (Vercel serverless)
├── run_web.py                # Local Uvicorn server launcher (http://127.0.0.1:8000)
├── analyze_race.py           # CLI strategy pipeline & Matplotlib chart exporter
├── requirements.txt          # Slim serverless runtime dependencies
├── requirements-dev.txt      # Full local dev, plotting, and pytest dependencies
├── src/
│   ├── app.py                # FastAPI REST endpoints (/api/catalog, /analysis, /telemetry, /lap-index, /lap-replay)
│   ├── openf1_client.py      # Cached OpenF1 REST client with rate-limit retry
│   ├── analysis.py           # Lap cleaning, fuel correction, race trace, OLS deg & crossovers
│   ├── telemetry.py          # 250-point distance alignment & 25-minisector dominance
│   └── plotting.py           # Static Matplotlib report generator
├── web/
│   ├── index.html            # Zero-build responsive studio shell
│   ├── css/                  # Theme tokens, layout, components & telemetry bar styles
│   └── js/                   # Modular ES6 views, ECharts managers, Canvas track map & Three.js sim replay
├── docs/screenshots/         # Product showcase screenshots
└── tests/                    # Automated unit & FastAPI contract tests
```

---

## License

Released under the [MIT License](LICENSE). Telemetry and timing data courtesy of [OpenF1](https://openf1.org/).
