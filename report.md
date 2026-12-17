# 2023 Bahrain GP — Tyre Degradation & Race Pace Report (Alonso vs Sainz)

## 1. Scope & Data Source
- **Race:** 2023 Bahrain Grand Prix (Sakhir, 57 laps)
- **Drivers Compared:** Fernando Alonso (`ALO`, #14, Aston Martin) vs Carlos Sainz (`SAI`, #55, Ferrari)
- **Strategies:** Both drivers ran **Soft → Hard → Hard** (`ALO` pitted Laps 14 & 34; `SAI` pitted Laps 13 & 31).
- **Data Source:** [OpenF1 API](https://api.openf1.org/v1/) (`session_key = 7953`).

## 2. Data Cleaning Methodology
Out of **114 total race laps** (57 per driver), **98 clean laps** were retained after applying four explicit rules:
1. **Lap 1 (`2` laps):** Standing start and Turn 1 traffic distort representative tyre pace.
2. **Pit In-Laps (`4` laps) & Pit Out-Laps (`4` laps):** Pit lane speed limit and tyre warm-up skew lap times.
3. **Neutralized Laps (`4` laps):** Virtual Safety Car deployed on **Laps 41–42** (from OpenF1 `race_control`).
4. **Per-Stint Statistical Outliers (`2` laps, `1.5 × IQR`):**
   - **Alonso Lap 36 (`96.156 s`, Stint 3 Hard):** First flying lap on fresh Hards after pitting on Lap 34 (out-lap 35).
   - **Sainz Lap 45 (`99.561 s`, Stint 3 Hard):** The exact lap Alonso overtook Sainz into Turn 10/11 — a racing-incident pace spike that should be **explained rather than blindly deleted**.

## 3. Tyre Degradation Results

| Driver | Stint | Compound | Clean Laps | Raw Deg (s/lap) | Raw $R^2$ | Fuel-Corrected Deg (s/lap) | Fuel-Corrected $R^2$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **ALO** | 1 | SOFT | 12 | +0.135 | 0.688 | +0.195 | 0.822 |
| **ALO** | 2 | HARD | 18 | +0.002 | 0.001 | +0.062 | 0.580 |
| **ALO** | 3 | HARD | 19 | +0.006 | 0.009 | +0.066 | 0.547 |
| **SAI** | 1 | SOFT | 11 | +0.170 | 0.946 | +0.230 | 0.970 |
| **SAI** | 2 | HARD | 16 | +0.028 | 0.510 | +0.088 | 0.912 |
| **SAI** | 3 | HARD | 22 | +0.021 | 0.357 | +0.081 | 0.894 |

### Key Takeaways
- **Soft Tyre Cliff:** Both drivers experienced steep degradation on the opening Soft stint, with Sainz losing `+0.170 s/lap` raw (`+0.230 s/lap` fuel-corrected) vs Alonso's `+0.135 s/lap` raw (`+0.195 s/lap` fuel-corrected).
- **Fuel Burn-Off Masks Hard Tyre Wear:** In raw lap times, Alonso's Hard stints look nearly flat (`+0.002` and `+0.006 s/lap`, $R^2 < 0.01$). Applying a `0.060 s/lap` fuel-burn correction reveals true underlying Hard degradation of `+0.062` to `+0.066 s/lap` for Alonso and `+0.081` to `+0.088 s/lap` for Sainz ($R^2 \approx 0.90$).

## 4. Charts
- `output/01_tyre_degradation_by_stint.png`
- `output/02_fuel_correction_comparison.png`
- `output/03_race_pace_trace.png`

## 5. Pit Window & Strategy Discussion (To Extend)
- **Stint 1 Pit Window:** Ferrari pitted Sainz on Lap 13 (`+0.170 s/lap` raw deg on Soft) to protect against undercut; Aston Martin pitted Alonso one lap later (Lap 14).
- **Stint 2 Pit Window:** Sainz pitted on Lap 31, while Alonso extended to Lap 34, building a 3-lap tyre-age offset on the final Hard stint that helped him catch and pass Sainz on Lap 45.
- **Next modelling step:** Parameterize Bahrain's ~23 s pit-loss time and solve for the optimal crossover lap where fresh-Hard pace overtakes degraded-Soft/Hard pace.
