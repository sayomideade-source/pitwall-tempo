"""Data preparation, cleaning, fuel correction, tyre degradation, and strategy metrics."""

from __future__ import annotations

from datetime import date, datetime
import math
from typing import Any, Iterable

import numpy as np
import pandas as pd
from scipy.stats import linregress

from src.openf1_client import OpenF1Client

DEGRADATION_COLUMNS = [
    "driver_code",
    "stint_number",
    "compound",
    "n_clean_laps",
    "tyre_age_min",
    "tyre_age_max",
    "deg_s_per_lap",
    "intercept_s",
    "r_squared",
    "p_value",
]


def get_neutralized_laps(race_control: list[dict]) -> set[int]:
    """Extract lap numbers affected by Safety Car, VSC, or Red Flag from race control."""
    neutralized: set[int] = set()
    active_sc = False
    sc_start_lap: int | None = None

    events = sorted(
        [e for e in race_control if e.get("lap_number") is not None],
        key=lambda e: (e.get("lap_number", 0), e.get("date", "")),
    )

    for ev in events:
        cat = (ev.get("category") or "").upper()
        msg = (ev.get("message") or "").upper()
        lap = int(ev["lap_number"])

        if cat == "SAFETYCAR" or "SAFETY CAR" in msg or "VIRTUAL SAFETY CAR" in msg:
            if "DEPLOYED" in msg:
                active_sc = True
                sc_start_lap = lap
                neutralized.add(lap)
            elif "ENDING" in msg or "IN THIS LAP" in msg:
                if active_sc and sc_start_lap is not None:
                    neutralized.update(range(sc_start_lap, lap + 1))
                else:
                    neutralized.add(lap)
                active_sc = False
                sc_start_lap = None
            else:
                neutralized.add(lap)
        elif cat == "FLAG" and (ev.get("flag") or "").upper() == "RED":
            neutralized.add(lap)

    if events and active_sc and sc_start_lap is not None:
        max_event_lap = int(events[-1]["lap_number"])
        neutralized.update(range(sc_start_lap, max_event_lap + 1))

    return neutralized


def get_race_control_lap_flags(
    race_control: list[dict[str, Any]],
    lap_number: int,
    driver_numbers: Iterable[int] | None = None,
) -> dict[str, bool]:
    """Return Safety Car, VSC, and deleted-lap flags for a specific lap number."""
    sc_laps: set[int] = set()
    vsc_laps: set[int] = set()
    active_sc = False
    sc_start: int | None = None
    active_vsc = False
    vsc_start: int | None = None

    events = sorted(
        [e for e in race_control if e.get("lap_number") is not None],
        key=lambda e: (int(e.get("lap_number", 0)), str(e.get("date") or "")),
    )

    for ev in events:
        cat = str(ev.get("category") or "").upper()
        msg = str(ev.get("message") or "").upper()
        lap = int(ev["lap_number"])

        if "VIRTUAL SAFETY CAR" in msg or "VSC" in msg:
            if "DEPLOYED" in msg:
                active_vsc = True
                vsc_start = lap
                vsc_laps.add(lap)
            elif "ENDING" in msg or "IN THIS LAP" in msg:
                if active_vsc and vsc_start is not None:
                    vsc_laps.update(range(vsc_start, lap + 1))
                else:
                    vsc_laps.add(lap)
                active_vsc = False
                vsc_start = None
            else:
                vsc_laps.add(lap)
        elif cat == "SAFETYCAR" or "SAFETY CAR" in msg:
            if "DEPLOYED" in msg:
                active_sc = True
                sc_start = lap
                sc_laps.add(lap)
            elif "ENDING" in msg or "IN THIS LAP" in msg:
                if active_sc and sc_start is not None:
                    sc_laps.update(range(sc_start, lap + 1))
                else:
                    sc_laps.add(lap)
                active_sc = False
                sc_start = None
            else:
                sc_laps.add(lap)

    if events and active_sc and sc_start is not None:
        sc_laps.update(range(sc_start, int(events[-1]["lap_number"]) + 1))
    if events and active_vsc and vsc_start is not None:
        vsc_laps.update(range(vsc_start, int(events[-1]["lap_number"]) + 1))

    drv_set = {int(d) for d in driver_numbers} if driver_numbers is not None else None
    deleted = False
    for ev in race_control:
        msg = str(ev.get("message") or "").upper()
        if "DELETED" not in msg:
            continue
        ev_lap = ev.get("lap_number")
        lap_match = (ev_lap is not None and int(ev_lap) == lap_number) or (
            ev_lap is None and bool(re.search(rf"\bLAP\s+{lap_number}\b", msg))
        )
        if not lap_match:
            continue
        ev_drv = ev.get("driver_number")
        if drv_set is not None:
            if ev_drv is not None and int(ev_drv) in drv_set:
                deleted = True
                break
            if ev_drv is None and any(f"CAR {d} " in msg for d in drv_set):
                deleted = True
                break
        else:
            deleted = True
            break

    return {
        "safety_car": lap_number in sc_laps,
        "vsc": lap_number in vsc_laps,
        "deleted": deleted,
    }


def build_driver_laps(
    client: OpenF1Client,
    session_key: int,
    driver_number: int,
    driver_meta: dict | None = None,
) -> pd.DataFrame:
    """Merge OpenF1 laps and stints into a single per-lap DataFrame for one driver."""
    laps = client.get_laps(session_key, driver_number)
    stints = client.get_stints(session_key, driver_number)

    if not laps:
        return pd.DataFrame()

    df_laps = pd.DataFrame(laps).sort_values("lap_number").reset_index(drop=True)
    valid_stints = [s for s in (stints or []) if s.get("stint_number") is not None]
    if not valid_stints:
        df = df_laps.copy()
        df["stint_number"] = np.nan
        df["compound"] = "UNKNOWN"
        df["tyre_age"] = np.nan
        df["is_pit_in_lap"] = False
        df["is_stint_out_lap"] = False
    else:
        stints_sorted = sorted(valid_stints, key=lambda s: int(s["stint_number"]))
        max_stint = max(int(s["stint_number"]) for s in stints_sorted)
        max_lap_in_df = int(df_laps["lap_number"].max()) if not df_laps.empty else 0

        stint_rows = []
        for s in stints_sorted:
            if s.get("lap_start") is None:
                continue
            lap_start = int(s["lap_start"])
            lap_end = int(s["lap_end"]) if s.get("lap_end") is not None else max_lap_in_df
            if lap_end < lap_start:
                continue
            stint_num = int(s["stint_number"])
            tyre_age_start = int(s.get("tyre_age_at_start") or 0)
            for lap_num in range(lap_start, lap_end + 1):
                stint_rows.append(
                    {
                        "lap_number": lap_num,
                        "stint_number": stint_num,
                        "compound": s.get("compound") or "UNKNOWN",
                        "tyre_age": tyre_age_start + (lap_num - lap_start),
                        "is_pit_in_lap": (lap_num == lap_end) and (stint_num < max_stint),
                        "is_stint_out_lap": (lap_num == lap_start) and (stint_num > 1),
                    }
                )

        if stint_rows:
            df_stints = pd.DataFrame(stint_rows).drop_duplicates(
                subset=["lap_number"], keep="last"
            )
        else:
            df_stints = pd.DataFrame(
                columns=[
                    "lap_number",
                    "stint_number",
                    "compound",
                    "tyre_age",
                    "is_pit_in_lap",
                    "is_stint_out_lap",
                ]
            )

        df = df_laps.merge(df_stints, on="lap_number", how="left")
    df["driver_number"] = driver_number
    if driver_meta:
        df["driver_code"] = driver_meta.get("name_acronym", str(driver_number))
        df["driver_name"] = driver_meta.get("full_name", str(driver_number))
        df["team_name"] = driver_meta.get("team_name", "")
        colour = driver_meta.get("team_colour", "333333") or "333333"
        df["team_colour"] = colour if colour.startswith("#") else f"#{colour}"
    else:
        df["driver_code"] = str(driver_number)
        df["driver_name"] = str(driver_number)
        df["team_name"] = ""
        df["team_colour"] = "#333333"

    pit_out_raw = (
        df["is_pit_out_lap"]
        if "is_pit_out_lap" in df.columns
        else pd.Series(False, index=df.index)
    )
    df["is_pit_out_lap"] = pit_out_raw.fillna(False).astype(bool) | df[
        "is_stint_out_lap"
    ].fillna(False).astype(bool)
    df["is_pit_in_lap"] = df["is_pit_in_lap"].fillna(False).astype(bool)
    return df


def clean_laps(
    df: pd.DataFrame,
    neutralized_laps: Iterable[int],
    iqr_k: float = 1.5,
    is_race: bool = True,
) -> pd.DataFrame:
    """Tag every lap with keep/exclude status and explicit exclusion reasons."""
    df = df.copy()
    if df.empty:
        df["exclude_reason"] = pd.Series(dtype=str)
        df["is_clean"] = pd.Series(dtype=bool)
        return df

    neutral_set = set(neutralized_laps) if is_race else set()

    reasons = []
    for _, row in df.iterrows():
        if pd.isna(row["lap_duration"]):
            reasons.append("missing_time")
        elif is_race and int(row["lap_number"]) == 1:
            reasons.append("lap_1")
        elif bool(row["is_pit_in_lap"]):
            reasons.append("pit_in_lap")
        elif bool(row["is_pit_out_lap"]):
            reasons.append("pit_out_lap")
        elif int(row["lap_number"]) in neutral_set:
            reasons.append("safety_car_vsc")
        else:
            reasons.append("keep")

    df["exclude_reason"] = reasons

    # Second pass: flag statistical outliers within each (driver, stint) on remaining clean laps
    keep_df = df[df["exclude_reason"] == "keep"]
    if not keep_df.empty and "stint_number" in keep_df.columns:
        for _, idx in keep_df.groupby(
            ["driver_code", "stint_number"], dropna=True
        ).groups.items():
            stint_times = df.loc[idx, "lap_duration"]
            if len(stint_times) < 4:
                continue
            q1 = stint_times.quantile(0.25)
            q3 = stint_times.quantile(0.75)
            iqr = q3 - q1
            upper = q3 + iqr_k * iqr
            lower = q1 - iqr_k * iqr
            outlier_idx = stint_times[
                (stint_times > upper) | (stint_times < lower)
            ].index
            df.loc[outlier_idx, "exclude_reason"] = "outlier_iqr"

    df["is_clean"] = df["exclude_reason"] == "keep"
    return df


def apply_fuel_correction(
    df: pd.DataFrame,
    total_laps: int | None = None,
    fuel_effect_s_per_lap: float = 0.06,
) -> pd.DataFrame:
    """
    Normalize lap times to zero-fuel load at race end.

    Early laps carry heavier fuel (slower by ~0.06 s/lap of remaining fuel).
    Subtracting `(total_laps - lap_number) * fuel_effect_s_per_lap` removes
    the artificial pace gain from fuel burn-off so true tyre wear is visible.
    """
    df = df.copy()
    if df.empty:
        df["fuel_penalty_s"] = pd.Series(dtype=float)
        df["lap_duration_fuel_corrected"] = pd.Series(dtype=float)
        return df

    if total_laps is None:
        valid_lap_nums = df["lap_number"].dropna()
        total_laps = int(valid_lap_nums.max()) if not valid_lap_nums.empty else 0
    remaining_laps = (total_laps - df["lap_number"]).clip(lower=0)
    df["fuel_penalty_s"] = remaining_laps * fuel_effect_s_per_lap
    df["lap_duration_fuel_corrected"] = df["lap_duration"] - df["fuel_penalty_s"]
    return df


def fit_degradation(df: pd.DataFrame, y_col: str = "lap_duration") -> pd.DataFrame:
    """Fit linear tyre degradation (s/lap) per driver, stint, and compound on clean laps."""
    if df.empty or "is_clean" not in df.columns or y_col not in df.columns:
        return pd.DataFrame(columns=DEGRADATION_COLUMNS)

    clean = df[
        df["is_clean"]
        & df[y_col].notna()
        & df["tyre_age"].notna()
        & df["stint_number"].notna()
    ].copy()
    if clean.empty:
        return pd.DataFrame(columns=DEGRADATION_COLUMNS)

    rows = []
    for (drv, stint, compound), grp in clean.groupby(
        ["driver_code", "stint_number", "compound"]
    ):
        if len(grp) < 3 or grp["tyre_age"].nunique() < 2:
            continue
        res = linregress(grp["tyre_age"].astype(float), grp[y_col].astype(float))
        rows.append(
            {
                "driver_code": drv,
                "stint_number": int(stint),
                "compound": compound,
                "n_clean_laps": len(grp),
                "tyre_age_min": int(grp["tyre_age"].min()),
                "tyre_age_max": int(grp["tyre_age"].max()),
                "deg_s_per_lap": float(res.slope),
                "intercept_s": float(res.intercept),
                "r_squared": float(res.rvalue**2),
                "p_value": float(res.pvalue),
            }
        )

    if not rows:
        return pd.DataFrame(columns=DEGRADATION_COLUMNS)

    return (
        pd.DataFrame(rows)
        .sort_values(["driver_code", "stint_number"])
        .reset_index(drop=True)
    )


def _infer_lap1_duration(ordered: pd.DataFrame, ref_pace_s: float) -> float:
    """Estimate Lap 1 duration when OpenF1 leaves standing-start Lap 1 duration null."""
    if "date_start" in ordered.columns and len(ordered) >= 2:
        row1 = ordered.iloc[0]
        row2 = ordered.iloc[1]
        if (
            int(row1["lap_number"]) == 1
            and int(row2["lap_number"]) == 2
            and pd.notna(row1.get("date_start"))
            and pd.notna(row2.get("date_start"))
        ):
            try:
                t1 = datetime.fromisoformat(
                    str(row1["date_start"]).replace("Z", "+00:00")
                )
                t2 = datetime.fromisoformat(
                    str(row2["date_start"]).replace("Z", "+00:00")
                )
                dt = (t2 - t1).total_seconds()
                if 40.0 <= dt <= 240.0:
                    return float(dt)
            except ValueError:
                pass
    return ref_pace_s


def compute_race_trace(df: pd.DataFrame) -> pd.DataFrame:
    """Compute cumulative time and pit-wall race trace delta (positive = ahead on track).

    Uses `race_trace_delta_s = ref_pace_s * lap_number - cumulative_time_s`, where
    `ref_pace_s` is the average full-race pace across the selected drivers: for each
    driver, total cumulative time (pit, SC and lap-1 time included) divided by laps
    completed, then the mean of those values. Traces therefore end close to 0 and the
    vertical gap between two drivers on a given lap is their real time gap.
    """
    out = df.copy()
    if out.empty:
        out["cumulative_time_s"] = pd.Series(dtype=float)
        out["race_trace_delta_s"] = pd.Series(dtype=float)
        return out

    # Positional index so duplicate labels (e.g. pd.concat without ignore_index)
    # never cross-write cumulative times between drivers.
    original_index = out.index
    out = out.reset_index(drop=True)

    valid_durations = pd.to_numeric(out["lap_duration"], errors="coerce").dropna()
    if valid_durations.empty:
        out["cumulative_time_s"] = np.nan
        out["race_trace_delta_s"] = np.nan
        out.index = original_index
        return out

    # Median lap is only used as a fallback to seed a missing standing-start Lap 1.
    lap1_fallback_s = float(valid_durations.median())
    out["cumulative_time_s"] = np.nan
    driver_paces: list[float] = []

    for _, grp in out.groupby("driver_code", sort=False):
        ordered = grp.sort_values("lap_number")
        durations = pd.to_numeric(ordered["lap_duration"], errors="coerce").copy()

        # In 2024+ OpenF1 races, standing-start Lap 1 often has lap_duration=None while
        # Laps 2..N are populated. Seed Lap 1 internally for Laps 2..N cumulative sums
        # while keeping Lap 1's own cumulative_time_s as NaN when its lap_duration is NaN.
        lap1_was_missing = (
            not ordered.empty
            and int(ordered.iloc[0]["lap_number"]) == 1
            and pd.isna(durations.iloc[0])
        )
        if lap1_was_missing:
            durations.iloc[0] = _infer_lap1_duration(ordered, lap1_fallback_s)

        cum_time = durations.cumsum(skipna=False)

        # Full-race pace for this driver: last valid cumulative time / laps completed.
        valid_cum = cum_time.dropna()
        if not valid_cum.empty:
            last_idx = valid_cum.index[-1]
            laps_done = float(ordered.loc[last_idx, "lap_number"])
            if laps_done > 0:
                driver_paces.append(float(valid_cum.iloc[-1]) / laps_done)

        if lap1_was_missing:
            cum_time.iloc[0] = np.nan

        out.loc[ordered.index, "cumulative_time_s"] = cum_time

    ref_pace_s = float(np.mean(driver_paces)) if driver_paces else lap1_fallback_s

    out["race_trace_delta_s"] = (
        ref_pace_s * pd.to_numeric(out["lap_number"], errors="coerce")
        - out["cumulative_time_s"]
    )
    out.index = original_index
    return out


def compute_ideal_laps(df: pd.DataFrame) -> list[dict[str, Any]]:
    """Compute best actual lap, best sectors S1/S2/S3, theoretical ideal lap, and potential gain."""
    if df.empty or "driver_code" not in df.columns:
        return []

    results: list[dict[str, Any]] = []
    for drv, grp in df.groupby("driver_code", sort=False):
        laps_s = (
            pd.to_numeric(grp["lap_duration"], errors="coerce").dropna()
            if "lap_duration" in grp.columns
            else pd.Series(dtype=float)
        )
        s1 = (
            pd.to_numeric(grp["duration_sector_1"], errors="coerce").dropna()
            if "duration_sector_1" in grp.columns
            else pd.Series(dtype=float)
        )
        s2 = (
            pd.to_numeric(grp["duration_sector_2"], errors="coerce").dropna()
            if "duration_sector_2" in grp.columns
            else pd.Series(dtype=float)
        )
        s3 = (
            pd.to_numeric(grp["duration_sector_3"], errors="coerce").dropna()
            if "duration_sector_3" in grp.columns
            else pd.Series(dtype=float)
        )

        best_lap_s = float(laps_s.min()) if not laps_s.empty else None
        best_s1_s = float(s1.min()) if not s1.empty else None
        best_s2_s = float(s2.min()) if not s2.empty else None
        best_s3_s = float(s3.min()) if not s3.empty else None

        if best_s1_s is not None and best_s2_s is not None and best_s3_s is not None:
            ideal_lap_s: float | None = round(
                float(best_s1_s + best_s2_s + best_s3_s), 6
            )
        else:
            ideal_lap_s = None

        if best_lap_s is not None and ideal_lap_s is not None:
            potential_gain_s: float | None = round(
                float(best_lap_s - ideal_lap_s), 6
            )
        else:
            potential_gain_s = None

        results.append(
            {
                "driver_code": str(drv),
                "best_lap_s": best_lap_s,
                "best_s1_s": best_s1_s,
                "best_s2_s": best_s2_s,
                "best_s3_s": best_s3_s,
                "ideal_lap_s": ideal_lap_s,
                "potential_gain_s": potential_gain_s,
            }
        )

    return results


def estimate_pit_crossover(
    old_deg_s_per_lap: float,
    fresh_advantage_s: float,
    pit_loss_s: float = 23.0,
) -> dict[str, float | None]:
    """Estimate fractional payback laps to recover `pit_loss_s` on fresh tyres.

    Solves cumulative gain:
      sum_{k=1..L} (fresh_advantage_s + k * max(0, old_deg_s_per_lap)) >= pit_loss_s
    """
    if (
        old_deg_s_per_lap is None
        or fresh_advantage_s is None
        or pit_loss_s is None
        or math.isnan(float(old_deg_s_per_lap))
        or math.isnan(float(fresh_advantage_s))
        or math.isnan(float(pit_loss_s))
    ):
        return {
            "pit_loss_s": None if pit_loss_s is None else float(pit_loss_s),
            "fresh_advantage_s": (
                None if fresh_advantage_s is None else float(fresh_advantage_s)
            ),
            "old_deg_s_per_lap": (
                None if old_deg_s_per_lap is None else float(old_deg_s_per_lap)
            ),
            "payback_laps": None,
        }

    old_deg = float(old_deg_s_per_lap)
    fresh_adv = float(fresh_advantage_s)
    pit_loss = float(pit_loss_s)

    eff_deg = max(0.0, old_deg)
    payback_laps: float | None

    if pit_loss <= 0.0:
        payback_laps = 0.0
    elif eff_deg <= 0.0 and fresh_adv <= 0.0:
        payback_laps = None
    elif eff_deg <= 1e-12:
        payback_laps = float(pit_loss / fresh_adv)
    else:
        # Cumulative gain after L laps: (eff_deg / 2) * L^2 + (fresh_adv + eff_deg / 2) * L = pit_loss
        a_coef = 0.5 * eff_deg
        b_coef = fresh_adv + 0.5 * eff_deg
        discriminant = b_coef * b_coef + 4.0 * a_coef * pit_loss
        if discriminant < 0.0:
            payback_laps = None
        else:
            root = (-b_coef + math.sqrt(discriminant)) / (2.0 * a_coef)
            payback_laps = float(root) if root > 0.0 and math.isfinite(root) else None

    return {
        "pit_loss_s": pit_loss,
        "fresh_advantage_s": fresh_adv,
        "old_deg_s_per_lap": old_deg,
        "payback_laps": payback_laps,
    }


def sanitize_records(obj: Any) -> Any:
    """Recursively convert NaN/Inf/pd.NA to None and NumPy scalars to Python primitives."""
    if obj is None or obj is pd.NA:
        return None
    if isinstance(obj, (bool, np.bool_)):
        return bool(obj)
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        val = float(obj)
        return None if (math.isnan(val) or math.isinf(val)) else val
    if isinstance(obj, str):
        return obj
    if isinstance(obj, (pd.Timestamp, datetime, date)):
        return None if pd.isna(obj) else obj.isoformat()
    if isinstance(obj, dict):
        return {
            (sanitize_records(k) if isinstance(k, np.generic) else k): sanitize_records(
                v
            )
            for k, v in obj.items()
        }
    if isinstance(obj, (list, tuple, set, np.ndarray, pd.Index, pd.Series)):
        return [sanitize_records(item) for item in obj]
    try:
        if pd.isna(obj):
            return None
    except (TypeError, ValueError):
        pass
    return obj
