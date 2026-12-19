import json
import math
from pathlib import Path
import sys

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.analysis import (
    apply_fuel_correction,
    clean_laps,
    compute_ideal_laps,
    compute_race_trace,
    estimate_pit_crossover,
    fit_degradation,
    get_neutralized_laps,
    sanitize_records,
)


def _sample_laps() -> pd.DataFrame:
    rows = []
    for lap in range(1, 7):
        rows.append(
            {
                "driver_code": "ALO",
                "driver_name": "Fernando ALONSO",
                "team_name": "Aston Martin",
                "team_colour": "#358C75",
                "lap_number": lap,
                "stint_number": 1,
                "compound": "SOFT",
                "tyre_age": lap,
                "lap_duration": 99.0 + 0.2 * lap,
                "duration_sector_1": 31.0,
                "duration_sector_2": 43.0 + 0.1 * lap,
                "duration_sector_3": 25.0 + 0.1 * lap,
                "is_pit_in_lap": False,
                "is_pit_out_lap": False,
            }
        )
        rows.append(
            {
                "driver_code": "SAI",
                "driver_name": "Carlos SAINZ",
                "team_name": "Ferrari",
                "team_colour": "#F91536",
                "lap_number": lap,
                "stint_number": 1,
                "compound": "SOFT",
                "tyre_age": lap,
                "lap_duration": 98.8 + 0.3 * lap if lap < 6 else np.nan,
                "duration_sector_1": 30.8,
                "duration_sector_2": 43.2,
                "duration_sector_3": 24.8 if lap < 6 else np.nan,
                "is_pit_in_lap": False,
                "is_pit_out_lap": False,
            }
        )
    return pd.DataFrame(rows)


def test_race_trace_and_ideal_laps_handle_missing_durations():
    df = clean_laps(_sample_laps(), neutralized_laps=set())
    df = apply_fuel_correction(df, total_laps=6, fuel_effect_s_per_lap=0.06)
    traced = compute_race_trace(df)
    assert "cumulative_time_s" in traced.columns
    assert "race_trace_delta_s" in traced.columns
    alo_l3 = traced[(traced["driver_code"] == "ALO") & (traced["lap_number"] == 3)][
        "race_trace_delta_s"
    ].iloc[0]
    assert isinstance(alo_l3, float) and not math.isnan(alo_l3)

    ideals = compute_ideal_laps(df)
    alo_ideal = next(x for x in ideals if x["driver_code"] == "ALO")
    assert round(alo_ideal["ideal_lap_s"], 3) == round(31.0 + 43.1 + 25.1, 3)
    assert round(alo_ideal["potential_gain_s"], 3) == 0.0

    safe = sanitize_records(traced.to_dict(orient="records"))
    sai_l6 = next(
        r for r in safe if r["driver_code"] == "SAI" and r["lap_number"] == 6
    )
    assert sai_l6["lap_duration"] is None
    assert sai_l6["race_trace_delta_s"] is None
    # Verify strict JSON serialization succeeds with allow_nan=False
    json.dumps(safe, allow_nan=False)


def _race_with_pit(driver_code: str, offset_s: float = 0.0) -> list[dict]:
    rows = []
    for lap in range(1, 11):
        duration = 95.0 + 0.1 * lap + offset_s
        if lap == 1:
            duration = 104.0 + offset_s  # standing start
        elif lap == 5:
            duration = 118.0 + offset_s  # pit-in lap
        elif lap == 6:
            duration = 112.0 + offset_s  # pit-out lap
        rows.append(
            {
                "driver_code": driver_code,
                "lap_number": lap,
                "stint_number": 1 if lap <= 5 else 2,
                "compound": "SOFT" if lap <= 5 else "HARD",
                "tyre_age": lap if lap <= 5 else lap - 5,
                "lap_duration": duration,
                "is_pit_in_lap": lap == 5,
                "is_pit_out_lap": lap == 6,
            }
        )
    return rows


def test_race_trace_reference_is_full_race_pace_so_identical_drivers_end_at_zero():
    df = pd.DataFrame(_race_with_pit("AAA") + _race_with_pit("BBB"))
    traced = compute_race_trace(df)
    final = traced[traced["lap_number"] == 10].set_index("driver_code")
    assert abs(final.loc["AAA", "race_trace_delta_s"]) < 1e-6
    assert abs(final.loc["BBB", "race_trace_delta_s"]) < 1e-6
    # No drift: pit + lap-1 time must not drag the trace down to large negatives
    assert traced["race_trace_delta_s"].min() > -20.0


def test_race_trace_final_gap_equals_real_time_gap():
    df = pd.DataFrame(_race_with_pit("FST") + _race_with_pit("SLW", offset_s=0.3))
    traced = compute_race_trace(df)
    final = traced[traced["lap_number"] == 10].set_index("driver_code")
    fst = final.loc["FST", "race_trace_delta_s"]
    slw = final.loc["SLW", "race_trace_delta_s"]
    assert fst > 0 > slw
    assert round(fst - slw, 6) == round(10 * 0.3, 6)
    assert abs(fst + slw) < 1e-6  # traces centred on the mean race pace

    # Duplicate index labels (concat without ignore_index) must give the same result
    dup = pd.concat(
        [pd.DataFrame(_race_with_pit("FST")), pd.DataFrame(_race_with_pit("SLW", 0.3))]
    )
    traced_dup = compute_race_trace(dup)
    final_dup = traced_dup[traced_dup["lap_number"] == 10].set_index("driver_code")
    assert round(final_dup.loc["FST", "race_trace_delta_s"], 6) == round(fst, 6)
    assert round(final_dup.loc["SLW", "race_trace_delta_s"], 6) == round(slw, 6)


def test_pit_crossover_payback_laps():
    res = estimate_pit_crossover(
        old_deg_s_per_lap=0.17, fresh_advantage_s=1.5, pit_loss_s=23.0
    )
    assert res["payback_laps"] is not None
    assert 9.0 < res["payback_laps"] < 13.0
    zero_case = estimate_pit_crossover(
        old_deg_s_per_lap=-0.05, fresh_advantage_s=0.0, pit_loss_s=23.0
    )
    assert zero_case["payback_laps"] is None


def test_sparse_qualifying_laps_do_not_crash_degradation_or_sanitize():
    sparse = pd.DataFrame(
        [
            {
                "driver_code": "VER",
                "lap_number": 1,
                "stint_number": 1,
                "compound": "SOFT",
                "tyre_age": 1,
                "lap_duration": np.nan,
                "duration_sector_1": np.nan,
                "duration_sector_2": 40.1,
                "duration_sector_3": 23.5,
                "is_pit_in_lap": False,
                "is_pit_out_lap": True,
            },
            {
                "driver_code": "VER",
                "lap_number": 2,
                "stint_number": 1,
                "compound": "SOFT",
                "tyre_age": 2,
                "lap_duration": 89.4,
                "duration_sector_1": 28.1,
                "duration_sector_2": 38.5,
                "duration_sector_3": 22.8,
                "is_pit_in_lap": False,
                "is_pit_out_lap": False,
            },
        ]
    )
    cleaned = clean_laps(sparse, neutralized_laps=set())
    deg = fit_degradation(cleaned)
    assert deg.empty
    assert "driver_code" in deg.columns

    traced = compute_race_trace(cleaned)
    ideals = compute_ideal_laps(cleaned)
    assert ideals[0]["ideal_lap_s"] == round(28.1 + 38.5 + 22.8, 3)

    payload = sanitize_records(
        {
            "nan_val": float("nan"),
            "inf_val": float("inf"),
            "neg_inf": float("-inf"),
            "np_int": np.int64(42),
            "np_float": np.float64(3.14),
            "np_bool": np.bool_(True),
            "pd_na": pd.NA,
            "rows": traced.to_dict(orient="records"),
        }
    )
    assert payload["nan_val"] is None
    assert payload["inf_val"] is None
    assert payload["neg_inf"] is None
    assert payload["pd_na"] is None
    assert payload["np_int"] == 42 and type(payload["np_int"]) is int
    assert payload["np_bool"] is True and type(payload["np_bool"]) is bool
    json.dumps(payload, allow_nan=False)


def test_get_neutralized_laps_unclosed_and_closed_sc() -> None:
    unclosed = get_neutralized_laps(
        [
            {"lap_number": 5, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
            {"lap_number": 8, "category": "Flag", "flag": "CHEQUERED", "message": "CHEQUERED FLAG"},
        ]
    )
    assert unclosed == {5, 6, 7, 8}

    closed = get_neutralized_laps(
        [
            {"lap_number": 5, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
            {"lap_number": 7, "category": "SafetyCar", "message": "SAFETY CAR ENDING"},
            {"lap_number": 10, "category": "Flag", "flag": "CHEQUERED", "message": "CHEQUERED FLAG"},
        ]
    )
    assert closed == {5, 6, 7}
