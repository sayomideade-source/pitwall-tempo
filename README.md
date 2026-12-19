# PitWall Tempo — F1 Race Strategy, Tyre Degradation & Telemetry Studio

[![CI](https://github.com/sayomideade-source/pitwall-tempo/actions/workflows/ci.yml/badge.svg)](https://github.com/sayomideade-source/pitwall-tempo/actions/workflows/ci.yml)
[![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-38BDF8.svg)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)](LICENSE)

**Live Production App:** **[https://pitwall-tempo.vercel.app](https://pitwall-tempo.vercel.app)**

**PitWall Tempo** is a reproducible Python analytics engine and zero-build interactive pit-wall web studio (FastAPI + Apache ECharts + HTML5 Canvas) for analyzing Formula 1 race pace, fuel-corrected tyre degradation, cumulative race traces, pit-window crossovers, and 7-channel distance-aligned telemetry across **2023–2026** sessions via the public [OpenF1 API](https://openf1.org/) (no API key or F1TV subscription required).

- **Easy View (Default):** Leads with a plain-language race takeaway, visible model caveats, 3 core metrics (pace difference raw vs. fuel-adjusted, clean laps compared, comparison basis), and an always-open fastest-lap Speed Comparison with official FIA turn numbers (`1`–`15` on Bahrain, 25 F1 circuits) and DRS zone overlays.
- **Advanced View (One Tap Away):** Unlocks interactive fuel-correction & outlier controls, Race Pace & Cumulative Race Trace charts, OLS tyre degradation & $R^2$ fit tables, Best-Sector Composite benchmarks, Pit-Window Crossover teaching-aid estimates, the Sticky Lap Matrix, and full 7-channel synchronized telemetry + 25-minisector track dominance.

---

## Visual Walkthrough

### 1. Race Strategy, Cumulative Race Trace & Tyre Degradation (`2023 Bahrain GP — ALO vs SAI`)
![2023 Bahrain GP Strategy & Degradation](docs/screenshots/pitwall_2023_bahrain_polished.png)

### 2. 7-Channel Distance-Aligned Telemetry & 25-Minisector Track Dominance
![2023 Bahrain GP Telemetry Studio](docs/screenshots/pitwall_bahrain_telemetry_studio.png)

### 3. Multi-Season & Teammate Strategy Comparison (`2026 Season Support`)
![2026 Teammates Strategy View](docs/screenshots/pitwall_2026_teammates_strategy.png)

---

## Engineering & Quantitative Methodology

1. **Transparent 4-Stage Lap Cleaning (`src/analysis.py`)**
   - Rather than silently dropping anomalous laps, every lap is retained and tagged with `is_clean` plus an explicit `exclude_reason`:
     1. `LAP_1` — Standing-start launch and Turn 1 traffic compression.
     2. `PIT_IN` / `PIT_OUT` — Pit-lane speed-limit traversal and out-lap tyre warm-up.
     3. `SC_VSC` — Safety Car, Virtual Safety Car, or Red Flag neutralizations parsed from OpenF1 `race_control` messages.
     4. `IQR_OUTLIER` — Per-driver, per-stint statistical outliers outside $[Q_1 - k \cdot \text{IQR},\ Q_3 + k \cdot \text{IQR}]$ (configurable `iqr_k`, default `1.5`), isolating on-track battles (such as Alonso overtaking Sainz on Lap 45 in Bahrain 2023) so engineers can inspect rather than erase racing incidents.

2. **Fuel-Burn Correction**
   - Formula 1 cars burn ~1.7–1.9 kg of fuel per lap, masking true thermal and mechanical tyre wear behind a ~`0.055–0.065 s/lap` mass reduction benefit.
   - PitWall Tempo computes fuel-adjusted lap times normalized to end-of-race empty-tank mass:
     $$t_{\text{fuel-corrected}}(L) = t_{\text{raw}}(L) - \gamma_{\text{fuel}} \cdot (L_{\text{total}} - L)$$
     where $\gamma_{\text{fuel}}$ defaults to `0.060 s/lap` and is interactively adjustable (`0.000–0.100 s/lap`) in the UI.

3. **Per-Stint OLS Tyre Degradation & Pit-Window Crossover**
   - Fits Ordinary Least Squares (OLS) linear regressions (`scipy.stats.linregress`) of lap time against `tyre_age` for every clean stint (`n >= 3`), reporting both **raw** and **fuel-corrected** slopes ($\text{s/lap}$), intercepts, and $R^2$ goodness-of-fit.
   - Pairs empirical stint fits with an interactive **Pit-Stop Crossover Calculator** (`pit_loss_s`, default `23.0 s`) estimating the payback horizon (`payback_laps`) required for fresh-tyre pace advantage to recoup pit-lane time loss.
   - Computes **Theoretical Ideal Laps** (`best S1 + best S2 + best S3`) vs actual personal bests to quantify execution headroom.

4. **Full-Race Cumulative Pit-Wall Race Trace**
   - Plots cumulative elapsed race time relative to the field comparison reference pace across all laps (`1..N`):
     $$\Delta_{\text{trace}}(d, L) = T_{\text{cum}}(d, L) - L \cdot \bar{p}_{\text{ref}}$$
     where $\bar{p}_{\text{ref}}$ is the full-race mean lap duration across compared finishers. Drivers finishing with identical total elapsed time converge to the exact same final trace delta (`0.000 s` gap), while vertical drops highlight pit stops and slope inflections reveal undercuts and overcuts.

5. **250-Point Distance-Aligned Telemetry & 25-Minisector Track Dominance (`src/telemetry.py`)**
   - Queries OpenF1 `car_data` (~3.7 Hz) and `location` X/Y coordinates over each lap's `[date_start, date_start + lap_duration + 1.5s)` window using literal comparison operators (`date>=`, `date<`).
   - Integrates speed over elapsed time to derive cumulative lap distance (`0%–100%`) and resamples 7 synchronized channels onto a uniform **250-point normalized distance grid**:
     - Continuous linear interpolation: **Speed (`km/h`)**, **Delta to Reference (`s`)**, **Throttle (`%`)**, **RPM (`rpm`)**, and **Track `X/Y`**.
     - Nearest-sample discrete preservation: **Brake (`ON/OFF`)**, **Gear (`1–8`)**, and **DRS (`ON/OFF`)** (preventing unphysical fractional gears).
   - Partitions the circuit into **25 equal-distance minisectors** (`4%` lap distance each) and colors each segment on the HTML5 Canvas track map by the driver spending the least elapsed time through that sector, paired with **official FIA turn labels** (25 circuits), **DRS zone indicators**, and a synchronized `0.5x–4x` playback scrubber.

---

## Quickstart & Local Setup

### Prerequisites
- **Python 3.12+**

### 1. Create Virtual Environment & Install Dependencies

```bash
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

> **Note:** `requirements.txt` contains the lean serverless production runtime (`fastapi`, `uvicorn`, `requests`, `pandas`, `numpy`, `scipy`) for fast Vercel deployments; `requirements-dev.txt` adds `matplotlib`, `httpx`, and `pytest` for local CLI chart generation and automated testing.

### 2. Launch the Interactive Web Studio

```bash
python run_web.py
```

Open **`http://127.0.0.1:8000`** in your browser. By default, PitWall Tempo loads the **2023 Bahrain Grand Prix (`ALO #14` vs `SAI #55`)** with URL deep-linking enabled (`Share Link`).

### 3. Run the CLI Strategy & Matplotlib Pipeline

```bash
# Default worked example: 2023 Bahrain GP (Alonso #14 vs Sainz #55)
python analyze_race.py

# Custom race, drivers, and fuel-burn coefficient
python analyze_race.py --year 2024 --country Silverstone --drivers 44 1 --fuel-effect 0.055
```

Outputs `output/cleaned_laps.csv`, `output/degradation_summary.csv`, and three publication-ready PNG figures in `output/`.

### 4. Run the Automated Test Suite

```bash
pytest -v
```

---

## Repository Structure

```text
pitwall-tempo/
├── app.py                        # Root FastAPI ASGI entrypoint for Vercel serverless deployment
├── run_web.py                    # Local Uvicorn launcher (http://127.0.0.1:8000)
├── analyze_race.py               # CLI pipeline exporting cleaned CSVs & Matplotlib charts
├── requirements.txt              # Slim serverless runtime dependencies (Vercel)
├── requirements-dev.txt          # Full local dev, CLI plotting, and pytest dependencies
├── report.md                     # Worked 2023 Bahrain GP quantitative strategy write-up
├── LICENSE                       # MIT License
├── .github/workflows/ci.yml      # GitHub Actions CI (Python 3.12 + pytest)
├── src/
│   ├── app.py                    # FastAPI REST endpoints (/api/catalog, /drivers, /analysis, /telemetry)
│   ├── openf1_client.py          # Cached OpenF1 REST client (/tmp fallback on serverless runtimes)
│   ├── analysis.py               # Lap cleaning, fuel correction, race trace, OLS degradation, crossovers
│   ├── telemetry.py              # 250-point distance alignment & 25-minisector track dominance
│   └── plotting.py               # Static Matplotlib chart generator for CLI reports
├── web/
│   ├── index.html                # Zero-build responsive pit-wall studio shell
│   ├── css/
│   │   ├── styles.css            # Dark/light theme tokens, control rail & sticky lap matrix
│   │   └── components.css        # Workspace panels, tables, Pirelli pills & telemetry playback bar
│   └── js/
│       ├── api.js                # OpenF1-backed FastAPI JSON client
│       ├── state.js              # Centralized studio state & URL deep-link serializer
│       ├── charts.js             # Strategy ECharts manager (Race Pace, Trace, Degradation)
│       ├── telemetryCharts.js    # 7-channel synchronized ECharts telemetry manager
│       ├── trackMap.js           # 25-minisector HTML5 Canvas track dominance renderer
│       ├── strategyView.js       # KPIs, cleaning breakdown, OLS deg & pit-crossover tables
│       ├── matrixView.js         # Sticky lap matrix, sector tooltip, CSV export & share link
│       ├── telemetryView.js      # Telemetry Studio controller, lap cards & 60fps scrubber
│       └── app.js                # Bootstrap, catalog/session/driver orchestration & events
├── docs/screenshots/             # Verified UI & telemetry studio screenshots
└── tests/                        # Unit & FastAPI contract test suite (22 tests)
```

---

## Limitations & Modeling Caveats

- **Fuel Correction (`0.060 s/lap` default):** A standard F1 rule-of-thumb estimate for mass reduction as fuel burns; real burn rates vary by circuit, lift-and-coast, and power-unit mode.
- **Trend Fit vs. Pure Tyre Wear:** OLS regression slopes and $R^2$ measure linear pace fit across clean laps only—they cannot fully isolate tyre degradation from traffic, track evolution, setup differences, or fuel-assumption error.
- **Pit-Window Crossover Model:** Provided as an illustrative teaching aid assuming constant prior-stint slopes and fresh-tyre deltas; it ignores traffic, Safety Car / VSC neutralizations, and tyre warm-up.
- **Telemetry & Turn Labels:** OpenF1 `car_data` (~3.7 Hz) and `location` coverage varies by session, and `DRS` traces reflect whether the selected drivers activated DRS on those laps. Official turn numbers are mapped for 25 F1 circuits with a curvature-peak fallback for others.

---

## License

Released under the [MIT License](LICENSE). Data courtesy of [OpenF1](https://openf1.org/).
