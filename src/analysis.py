"""Data preparation, cleaning, fuel correction, tyre degradation, and strategy metrics."""

from __future__ import annotations

from datetime import date, datetime
import math
import re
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


def _parse_lap_time_seconds(msg_up: str) -> float | None:
    """Extract lap time in seconds from a race-control DELETED message (e.g. `TIME 1:31.818`)."""
    m_min = re.search(r"\bTIME\s+(\d+):(\d+(?:\.\d+)?)\b", msg_up)
    if m_min:
        return int(m_min.group(1)) * 60.0 + float(m_min.group(2))
    m_sec = re.search(r"\bTIME\s+(\d+(?:\.\d+)?)\b", msg_up)
    if m_sec:
        val = float(m_sec.group(1))
        if val > 0:
            return val
    return None


def parse_deleted_lap_event(
    ev: dict[str, Any],
    laps_by_driver: dict[int, list[dict[str, Any]]] | None = None,
) -> tuple[int | None, int | None]:
    """Return `(driver_number, affected_lap)` from a race-control DELETED event.

    OpenF1 often sets `lap_number` to None or the announcement lap (e.g. L55 / L6)
    while the message names `CAR 4 (NOR)`, `LAP 50`, and/or `TIME 1:31.818`.
    When `laps_by_driver` is provided and `TIME` is present, matches the deleted
    duration against the driver's actual laps so announcement-lap offsets (e.g.
    Bahrain Qualifying 7768 GAS L5 `91.818s` announced as `LAP 6`) exclude the
    correct lap.
    """
    msg = str(ev.get("message") or "").upper()
    if "DELETED" not in msg:
        return None, None

    raw_drv = ev.get("driver_number")
    if raw_drv is not None:
        drv_num: int | None = int(raw_drv)
    else:
        car_match = re.search(r"\bCAR\s+(\d+)\b", msg)
        drv_num = int(car_match.group(1)) if car_match else None

    lap_match = re.search(r"\bLAP\s+(\d+)\b", msg)
    if lap_match:
        announced_lap: int | None = int(lap_match.group(1))
    elif ev.get("lap_number") is not None:
        announced_lap = int(ev["lap_number"])
    else:
        announced_lap = None

    affected_lap = announced_lap
    if drv_num is not None and laps_by_driver and drv_num in laps_by_driver:
        target_s = _parse_lap_time_seconds(msg)
        if target_s is not None:
            best_lap: int | None = None
            best_key: tuple[float, int, int] | None = None
            for row in laps_by_driver[drv_num]:
                r_lap = row.get("lap_number")
                r_dur = row.get("lap_duration")
                if r_lap is None or r_dur is None:
                    continue
                try:
                    lap_i = int(r_lap)
                    dur_f = float(r_dur)
                except (TypeError, ValueError):
                    continue
                diff = abs(dur_f - target_s)
                if diff <= 0.005:
                    # Prefer closest duration; on tie prefer lap <= announced_lap and closest to it.
                    after_announced = 1 if (announced_lap is not None and lap_i > announced_lap) else 0
                    dist_ann = abs(announced_lap - lap_i) if announced_lap is not None else 0
                    key = (round(diff, 6), after_announced, dist_ann)
                    if best_key is None or key < best_key:
                        best_key = key
                        best_lap = lap_i
            if best_lap is not None:
                affected_lap = best_lap

    return drv_num, affected_lap


def get_deleted_laps_by_driver(
    race_control: list[dict[str, Any]],
    laps_by_driver: dict[int, list[dict[str, Any]]] | None = None,
) -> dict[int | None, set[int]]:
    """Map `driver_number -> {deleted_lap_numbers}` from race-control messages."""
    by_drv: dict[int | None, set[int]] = {}
    for ev in race_control or []:
        drv_num, lap_num = parse_deleted_lap_event(ev, laps_by_driver=laps_by_driver)
        if lap_num is not None and lap_num >= 1:
            by_drv.setdefault(drv_num, set()).add(lap_num)
    return by_drv


def _is_sector_scoped_flag(ev: dict[str, Any], msg_up: str) -> bool:
    scope = str(ev.get("scope") or "").strip().upper()
    return scope == "SECTOR" or "IN TRACK SECTOR" in msg_up


def extract_neutralized_spans(
    race_control: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Extract sorted Safety Car, VSC, and Red Flag spans from race-control events.

    Handles rolling Safety Car starts (e.g. 'RACE WILL START BEHIND THE SAFETY CAR'
    through 'ROLLING START') and ensures local sector CLEAR flags never terminate
    global SC/VSC neutralization.
    """
    spans: list[dict[str, Any]] = []
    active_sc = False
    sc_start: int | None = None
    active_vsc = False
    vsc_start: int | None = None

    events = sorted(
        [e for e in (race_control or []) if e.get("lap_number") is not None],
        key=lambda e: (int(e.get("lap_number", 0)), str(e.get("date") or "")),
    )
    max_event_lap = int(events[-1]["lap_number"]) if events else 0

    for ev in events:
        cat = str(ev.get("category") or "").upper()
        flag_val = str(ev.get("flag") or "").upper()
        msg = str(ev.get("message") or "").upper()
        lap = int(ev["lap_number"])

        if "ROLLING START" in msg:
            if active_sc and sc_start is not None:
                spans.append({"type": "sc", "start_lap": sc_start, "end_lap": max(sc_start, lap)})
                active_sc = False
                sc_start = None
            continue

        is_sc_start_msg = (
            "RACE WILL START BEHIND THE SAFETY CAR" in msg
            or "FORMATION LAP WILL BE STARTED BEHIND THE SAFETY CAR" in msg
        )
        # Never let steward/incident/infringement/line-reference notices create SC/VSC spans.
        is_steward_or_notice = any(
            tok in msg
            for tok in (
                "INFRINGEMENT",
                "INVESTIGATION",
                "INVESTIGATED",
                "NOTED",
                "NO FURTHER ACTION",
                "TIME PENALTY",
                "FIA STEWARDS",
                "SAFETY CAR LINE",
                "MAY NOW OVERTAKE",
                "PIT EXIT INCIDENT",
            )
        )
        if is_steward_or_notice and not is_sc_start_msg:
            continue

        if "VIRTUAL SAFETY CAR" in msg or "VSC" in msg:
            if "DEPLOYED" in msg:
                if not active_vsc:
                    active_vsc = True
                    vsc_start = lap
            elif "ENDING" in msg or "IN THIS LAP" in msg:
                start_l = vsc_start if (active_vsc and vsc_start is not None) else lap
                spans.append({"type": "vsc", "start_lap": start_l, "end_lap": max(start_l, lap)})
                active_vsc = False
                vsc_start = None
            continue

        if cat == "SAFETYCAR" or "SAFETY CAR" in msg:
            if "DEPLOYED" in msg or is_sc_start_msg:
                if not active_sc:
                    active_sc = True
                    sc_start = lap
            elif "ENDING" in msg or "IN THIS LAP" in msg:
                start_l = sc_start if (active_sc and sc_start is not None) else lap
                spans.append({"type": "sc", "start_lap": start_l, "end_lap": max(start_l, lap)})
                active_sc = False
                sc_start = None
            continue

        # Local sector flags (e.g. CLEAR IN TRACK SECTOR 11) must NEVER terminate global SC/VSC.
        if _is_sector_scoped_flag(ev, msg):
            continue

        is_red = (cat == "FLAG" and flag_val == "RED") or bool(re.search(r"\bRED\s+FLAG\b", msg))
        is_track_green_or_clear = (
            cat == "FLAG"
            and flag_val in ("GREEN", "CLEAR")
            and "PIT EXIT" not in msg
        )
        if is_red or is_track_green_or_clear:
            if active_sc and sc_start is not None:
                spans.append({"type": "sc", "start_lap": sc_start, "end_lap": max(sc_start, lap)})
                active_sc = False
                sc_start = None
            if active_vsc and vsc_start is not None:
                spans.append({"type": "vsc", "start_lap": vsc_start, "end_lap": max(vsc_start, lap)})
                active_vsc = False
                vsc_start = None
            if is_red:
                spans.append({"type": "red", "start_lap": lap, "end_lap": lap})

    if events and active_sc and sc_start is not None:
        spans.append({"type": "sc", "start_lap": sc_start, "end_lap": max(sc_start, max_event_lap)})
    if events and active_vsc and vsc_start is not None:
        spans.append({"type": "vsc", "start_lap": vsc_start, "end_lap": max(vsc_start, max_event_lap)})

    return spans


def get_neutralized_laps(race_control: list[dict]) -> set[int]:
    """Extract lap numbers affected by Safety Car, VSC, or Red Flag from race control."""
    neutralized: set[int] = set()
    for sp in extract_neutralized_spans(race_control):
        neutralized.update(range(int(sp["start_lap"]), int(sp["end_lap"]) + 1))
    return neutralized


def get_race_control_lap_flags(
    race_control: list[dict[str, Any]],
    lap_number: int,
    driver_numbers: Iterable[int] | None = None,
    laps_by_driver: dict[int, list[dict[str, Any]]] | None = None,
) -> dict[str, bool]:
    """Return Safety Car, VSC, and deleted-lap flags for a specific lap number."""
    sc_laps: set[int] = set()
    vsc_laps: set[int] = set()
    for sp in extract_neutralized_spans(race_control):
        if sp["type"] == "sc":
            sc_laps.update(range(int(sp["start_lap"]), int(sp["end_lap"]) + 1))
        elif sp["type"] == "vsc":
            vsc_laps.update(range(int(sp["start_lap"]), int(sp["end_lap"]) + 1))

    deleted_by_drv = get_deleted_laps_by_driver(race_control, laps_by_driver=laps_by_driver)
    drv_set = {int(d) for d in driver_numbers} if driver_numbers is not None else None
    deleted = False
    if drv_set is not None:
        for d in drv_set:
            if lap_number in deleted_by_drv.get(d, set()):
                deleted = True
                break
    else:
        deleted = any(lap_number in laps for laps in deleted_by_drv.values())

    return {
        "safety_car": lap_number in sc_laps,
        "vsc": lap_number in vsc_laps,
        "deleted": deleted,
    }


def get_corroborated_pit_transitions(
    stints: list[dict[str, Any]] | None,
    laps: list[dict[str, Any]] | None,
    pit_records: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Return stint transitions corroborated by `/v1/pit` or lap pit-in/pit-out flags.

    Prevents phantom pit markers from OpenF1 pre-start stint artifacts (e.g. 9939 VER L1->L2).
    """
    valid_stints = sorted(
        [s for s in (stints or []) if s.get("stint_number") is not None],
        key=lambda s: int(s["stint_number"]),
    )
    if len(valid_stints) < 2:
        return []

    lap_map: dict[int, dict[str, Any]] = {}
    has_pit_out_field = False
    for row in laps or []:
        raw_lap = row.get("lap_number")
        if raw_lap is None:
            continue
        lap_map[int(raw_lap)] = row
        if "is_pit_out_lap" in row or "is_pit_in_lap" in row:
            has_pit_out_field = True

    pit_laps = {
        int(p["lap_number"])
        for p in (pit_records or [])
        if p.get("lap_number") is not None
    }
    has_pit_signal = bool(pit_laps) or has_pit_out_field

    transitions: list[dict[str, Any]] = []
    for idx in range(len(valid_stints) - 1):
        prev_stint = valid_stints[idx]
        next_stint = valid_stints[idx + 1]
        raw_end = prev_stint.get("lap_end")
        raw_next_start = next_stint.get("lap_start")
        pit_lap = int(raw_end) if raw_end is not None else (
            int(raw_next_start) - 1 if raw_next_start is not None else None
        )
        if pit_lap is None or pit_lap < 1:
            continue
        out_lap = int(raw_next_start) if raw_next_start is not None else pit_lap + 1

        in_row = lap_map.get(pit_lap) or {}
        out_row = lap_map.get(out_lap) or {}
        corroborated = (
            pit_lap in pit_laps
            or out_lap in pit_laps
            or bool(in_row.get("is_pit_in_lap"))
            or bool(out_row.get("is_pit_out_lap"))
        )
        # If neither /v1/pit nor lap pit flags exist at all (e.g. minimal unit-test stub),
        # keep transitions after Lap 1; never invent a L1 phantom pit stop without corroboration.
        if not corroborated and (has_pit_signal or pit_lap <= 1):
            continue

        transitions.append(
            {
                "pit_lap": pit_lap,
                "out_lap": out_lap,
                "from_stint": int(prev_stint["stint_number"]),
                "to_stint": int(next_stint["stint_number"]),
                "from_compound": str(prev_stint.get("compound") or "").strip().upper(),
                "to_compound": str(next_stint.get("compound") or "").strip().upper(),
            }
        )
    return transitions


def build_driver_laps(
    client: OpenF1Client,
    session_key: int,
    driver_number: int,
    driver_meta: dict | None = None,
) -> pd.DataFrame:
    """Merge OpenF1 laps and stints into a single per-lap DataFrame for one driver."""
    laps = client.get_laps(session_key, driver_number)
    stints = client.get_stints(session_key, driver_number)
    pit_records: list[dict[str, Any]] = []
    if hasattr(client, "get_pit"):
        try:
            pit_records = client.get_pit(session_key, driver_number) or []
        except Exception:
            pit_records = []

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
        max_lap_in_df = int(df_laps["lap_number"].max()) if not df_laps.empty else 0
        corroborated = get_corroborated_pit_transitions(stints_sorted, laps, pit_records)
        pit_in_laps = {t["pit_lap"] for t in corroborated}
        pit_out_laps = {t["out_lap"] for t in corroborated}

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
                        "is_pit_in_lap": lap_num in pit_in_laps,
                        "is_stint_out_lap": lap_num in pit_out_laps,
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
    deleted_laps_by_driver: dict[int | None, set[int]] | None = None,
) -> pd.DataFrame:
    """Tag every lap with keep/exclude status and explicit exclusion reasons."""
    df = df.copy()
    if df.empty:
        df["exclude_reason"] = pd.Series(dtype=str)
        df["is_clean"] = pd.Series(dtype=bool)
        return df

    neutral_set = set(neutralized_laps) if is_race else set()
    del_map = deleted_laps_by_driver or {}

    reasons = []
    for _, row in df.iterrows():
        lap_num = int(row["lap_number"])
        drv_raw = row.get("driver_number")
        drv_num = int(drv_raw) if pd.notna(drv_raw) else None
        row_deleted = bool(row.get("is_deleted")) if pd.notna(row.get("is_deleted")) else False
        rc_deleted = (drv_num is not None and lap_num in del_map.get(drv_num, set()))
        if pd.isna(row["lap_duration"]):
            reasons.append("missing_time")
        elif row_deleted or rc_deleted:
            reasons.append("deleted_lap")
        elif is_race and lap_num == 1:
            reasons.append("lap_1")
        elif bool(row["is_pit_in_lap"]):
            reasons.append("pit_in_lap")
        elif bool(row["is_pit_out_lap"]):
            reasons.append("pit_out_lap")
        elif lap_num in neutral_set:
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
    post_hole_segments: list[list[tuple[Any, int, float]]] = []
    post_hole_durs: list[float] = []

    for _, grp in out.groupby("driver_code", sort=False):
        ordered = grp.sort_values("lap_number")
        lap_nums = pd.to_numeric(ordered["lap_number"], errors="coerce")
        durations = pd.to_numeric(ordered["lap_duration"], errors="coerce").copy()

        # In 2024+ OpenF1 races, standing-start Lap 1 often has lap_duration=None while
        # Laps 2..N are populated. Seed Lap 1 internally for Laps 2..N cumulative sums
        # while keeping Lap 1's own cumulative_time_s as NaN when its lap_duration is NaN.
        was_missing_mask = durations.isna().to_numpy(dtype=bool)
        first_lap_num = int(lap_nums.iloc[0]) if (not ordered.empty and pd.notna(lap_nums.iloc[0])) else 0
        lap1_was_missing = (
            not ordered.empty
            and first_lap_num == 1
            and bool(was_missing_mask[0])
        )
        if lap1_was_missing:
            durations.iloc[0] = _infer_lap1_duration(ordered, lap1_fallback_s)

        # Detect any non-contiguous lap-number hole (completely missing lap rows, e.g.
        # Miami 2025 Sprint 10033 L2-L5 absent). Never sum across missing lap rows because
        # `ref_pace_s * lap_number - cumulative_time_s` fabricates a huge +N*90s spike.
        gap_break_pos: int | None = None
        if not ordered.empty and first_lap_num > 1:
            gap_break_pos = 0
        else:
            prev_lap_num: int | None = first_lap_num if first_lap_num >= 1 else None
            for pos in range(1, len(ordered)):
                raw_ln = lap_nums.iloc[pos]
                if pd.isna(raw_ln):
                    gap_break_pos = pos
                    break
                cur_ln = int(raw_ln)
                if prev_lap_num is not None and cur_ln != prev_lap_num + 1:
                    gap_break_pos = pos
                    break
                prev_lap_num = cur_ln

        # Bridge interior missing lap durations on contiguous present rows so a single
        # missing duration does not silently turn all subsequent cumulative_time_s values into NaN.
        for pos in range(len(ordered)):
            if gap_break_pos is not None and pos >= gap_break_pos:
                break
            if not pd.isna(durations.iloc[pos]):
                continue
            row_cur = ordered.iloc[pos]
            inferred: float | None = None
            if (
                pos + 1 < len(ordered)
                and "date_start" in ordered.columns
                and pd.notna(row_cur.get("date_start"))
                and pd.notna(ordered.iloc[pos + 1].get("date_start"))
            ):
                try:
                    t_cur = datetime.fromisoformat(str(row_cur["date_start"]).replace("Z", "+00:00"))
                    t_nxt = datetime.fromisoformat(str(ordered.iloc[pos + 1]["date_start"]).replace("Z", "+00:00"))
                    dt = (t_nxt - t_cur).total_seconds()
                    if 40.0 <= dt <= 600.0:
                        inferred = float(dt)
                except ValueError:
                    inferred = None
            if inferred is None:
                s1 = pd.to_numeric(row_cur.get("duration_sector_1"), errors="coerce")
                s2 = pd.to_numeric(row_cur.get("duration_sector_2"), errors="coerce")
                s3 = pd.to_numeric(row_cur.get("duration_sector_3"), errors="coerce")
                if pd.notna(s1) and pd.notna(s2) and pd.notna(s3) and (s1 + s2 + s3) > 0:
                    inferred = float(s1 + s2 + s3)
            if inferred is None:
                inferred = lap1_fallback_s
            durations.iloc[pos] = inferred

        cum_time = durations.cumsum(skipna=False)
        if gap_break_pos is not None:
            cum_time.iloc[gap_break_pos:] = np.nan
            seg: list[tuple[Any, int, float]] = []
            prev_seg_ln: int | None = None
            for pos in range(gap_break_pos, len(ordered)):
                raw_ln = lap_nums.iloc[pos]
                raw_dur = durations.iloc[pos]
                if (
                    pd.isna(raw_ln)
                    or pd.isna(raw_dur)
                    or not np.isfinite(float(raw_dur))
                    or float(raw_dur) <= 0.0
                ):
                    if len(seg) >= 2:
                        post_hole_segments.append(seg)
                        post_hole_durs.extend(d for _, _, d in seg)
                    seg = []
                    prev_seg_ln = None
                    continue
                cur_ln = int(raw_ln)
                cur_dur = float(raw_dur)
                if prev_seg_ln is not None and cur_ln != prev_seg_ln + 1:
                    if len(seg) >= 2:
                        post_hole_segments.append(seg)
                        post_hole_durs.extend(d for _, _, d in seg)
                    seg = []
                seg.append((ordered.index[pos], cur_ln, cur_dur))
                prev_seg_ln = cur_ln
            if len(seg) >= 2:
                post_hole_segments.append(seg)
                post_hole_durs.extend(d for _, _, d in seg)

        # Full-race pace for this driver: only include contiguous complete sequences
        # so an incomplete driver with missing-lap holes never poisons ref_pace_s.
        if gap_break_pos is None:
            valid_cum = cum_time.dropna()
            if not valid_cum.empty:
                last_idx = valid_cum.index[-1]
                laps_done = float(ordered.loc[last_idx, "lap_number"])
                if laps_done > 0:
                    driver_paces.append(float(valid_cum.iloc[-1]) / laps_done)

        # Keep cumulative_time_s as NaN on laps whose own lap_duration was missing.
        for pos, missing in enumerate(was_missing_mask):
            if missing:
                cum_time.iloc[pos] = np.nan

        out.loc[ordered.index, "cumulative_time_s"] = cum_time

    ref_pace_s = float(np.mean(driver_paces)) if driver_paces else lap1_fallback_s

    out["race_trace_delta_s"] = (
        ref_pace_s * pd.to_numeric(out["lap_number"], errors="coerce")
        - out["cumulative_time_s"]
    )
    if post_hole_segments:
        seg_ref_pace_s = float(np.mean(post_hole_durs)) if post_hole_durs else lap1_fallback_s
        for seg in post_hole_segments:
            seg_start_ln = seg[0][1]
            seg_first_dur = seg[0][2]
            seg_cum = 0.0
            for row_idx, cur_ln, cur_dur in seg:
                seg_cum += cur_dur
                out.loc[row_idx, "race_trace_delta_s"] = (
                    seg_ref_pace_s * (cur_ln - seg_start_ln) - (seg_cum - seg_first_dur)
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


def _normalize_track_points(
    xs: list[float],
    ys: list[float],
    max_points: int = 90,
) -> tuple[list[float], list[float], list[int]]:
    """Normalize track X/Y coordinates into [0, 1] and return downsampled indices."""
    n = min(len(xs), len(ys))
    if n < 2:
        return [], [], []
    valid_x = [float(xs[i]) for i in range(n)]
    valid_y = [float(ys[i]) for i in range(n)]
    min_x, max_x = min(valid_x), max(valid_x)
    min_y, max_y = min(valid_y), max(valid_y)
    span = max(max_x - min_x, max_y - min_y, 1e-6)
    pad_x = (span - (max_x - min_x)) * 0.5
    pad_y = (span - (max_y - min_y)) * 0.5

    norm_x = [round((x - min_x + pad_x) / span, 4) for x in valid_x]
    # Flip Y for SVG screen coordinates (top-left origin)
    norm_y = [round(1.0 - ((y - min_y + pad_y) / span), 4) for y in valid_y]

    if n <= max_points:
        indices = list(range(n))
    else:
        indices = sorted({int(round(i * (n - 1) / (max_points - 1))) for i in range(max_points)})

    return [norm_x[i] for i in indices], [norm_y[i] for i in indices], indices


def compute_corner_minisector_insights(
    telemetry: dict[str, Any] | None,
    num_minisectors: int = 25,
    top_n: int = 5,
    sector_boundaries_pct: tuple[float, float] | None = None,
) -> dict[str, Any]:
    """Compute ranked corner/minisector gain/loss insights from aligned telemetry laps.

    Uses honest sector + minisector percentage labels (e.g.
    ``Sector 1 · Minisector 4 (12%–16%)``) without inventing corner names.
    """
    empty: dict[str, Any] = {
        "has_insights": False,
        "reference_lap_id": None,
        "comparison_lap_id": None,
        "total_lap_delta_s": None,
        "max_abs_delta_s": None,
        "track_outline": {"has_coordinates": False, "x": [], "y": []},
        "segments": [],
    }
    if not isinstance(telemetry, dict):
        return empty

    laps = telemetry.get("laps") or []
    if len(laps) < 2:
        return empty

    ref_id = telemetry.get("reference_lap_id")
    ref_lap = next((l for l in laps if str(l.get("lap_id")) == str(ref_id)), laps[0])
    cmp_lap = next((l for l in laps if l is not ref_lap), None)
    if cmp_lap is None:
        return empty

    ref_elapsed = ref_lap.get("elapsed_s") or []
    cmp_elapsed = cmp_lap.get("elapsed_s") or []
    n_pts = min(len(ref_elapsed), len(cmp_elapsed))
    if n_pts < 4:
        return empty

    ref_speed = ref_lap.get("speed") or []
    cmp_speed = cmp_lap.get("speed") or []
    dist_pct = ref_lap.get("distance_pct") or [
        (i * 100.0) / max(1, n_pts - 1) for i in range(n_pts)
    ]

    coord_source = (
        ref_lap
        if (ref_lap.get("x") is not None and ref_lap.get("y") is not None)
        else (
            cmp_lap
            if (cmp_lap.get("x") is not None and cmp_lap.get("y") is not None)
            else None
        )
    )
    has_coords = (
        coord_source is not None
        and len(coord_source.get("x") or []) >= n_pts
        and len(coord_source.get("y") or []) >= n_pts
    )

    if has_coords:
        raw_x = [float(coord_source["x"][i]) for i in range(n_pts)]
        raw_y = [float(coord_source["y"][i]) for i in range(n_pts)]
        min_x, max_x = min(raw_x), max(raw_x)
        min_y, max_y = min(raw_y), max(raw_y)
        span = max(max_x - min_x, max_y - min_y, 1e-6)
        pad_x = (span - (max_x - min_x)) * 0.5
        pad_y = (span - (max_y - min_y)) * 0.5
        full_norm_x = [round((x - min_x + pad_x) / span, 4) for x in raw_x]
        full_norm_y = [round(1.0 - ((y - min_y + pad_y) / span), 4) for y in raw_y]
        out_x, out_y, _ = _normalize_track_points(raw_x, raw_y, max_points=90)
        track_outline = {"has_coordinates": True, "x": out_x, "y": out_y}
    else:
        full_norm_x = []
        full_norm_y = []
        track_outline = {"has_coordinates": False, "x": [], "y": []}

    n_seg = max(1, min(int(num_minisectors), n_pts - 1))
    edges = np.linspace(0, n_pts - 1, n_seg + 1, dtype=int)

    b1, b2 = None, None
    sector_boundaries_estimated = False
    if (
        sector_boundaries_pct is None
        and isinstance(ref_lap.get("sector_boundaries_pct"), (list, tuple))
        and len(ref_lap["sector_boundaries_pct"]) == 2
    ):
        sector_boundaries_pct = (
            float(ref_lap["sector_boundaries_pct"][0]),
            float(ref_lap["sector_boundaries_pct"][1]),
        )
    if (
        sector_boundaries_pct is not None
        and len(sector_boundaries_pct) == 2
        and 0.0 < float(sector_boundaries_pct[0]) < float(sector_boundaries_pct[1]) < 100.0
    ):
        b1 = float(sector_boundaries_pct[0])
        b2 = float(sector_boundaries_pct[1])
    else:
        sector_boundaries_estimated = True

    ref_code = str(ref_lap.get("driver_code") or ref_lap.get("driver_number") or "REF")
    cmp_code = str(cmp_lap.get("driver_code") or cmp_lap.get("driver_number") or "CMP")
    ref_color = str(ref_lap.get("team_colour") or "#da291c")
    cmp_color = str(cmp_lap.get("team_colour") or "#06b6d4")

    segments: list[dict[str, Any]] = []
    for seg_idx in range(n_seg):
        start_i = int(edges[seg_idx])
        end_i = int(edges[seg_idx + 1])
        if end_i <= start_i:
            continue

        ref_seg_s = float(ref_elapsed[end_i]) - float(ref_elapsed[start_i])
        cmp_seg_s = float(cmp_elapsed[end_i]) - float(cmp_elapsed[start_i])
        # Positive delta_s => ref_lap was faster (gained time) in this minisector
        delta_s = cmp_seg_s - ref_seg_s
        abs_delta_s = abs(delta_s)

        ref_ahead = delta_s >= 0.0
        winner_code = ref_code if ref_ahead else cmp_code
        loser_code = cmp_code if ref_ahead else ref_code
        winner_color = ref_color if ref_ahead else cmp_color
        winner_lap_id = str(ref_lap.get("lap_id")) if ref_ahead else str(cmp_lap.get("lap_id"))

        pct_start = float(dist_pct[start_i]) if start_i < len(dist_pct) else (seg_idx * 100.0 / n_seg)
        pct_end = float(dist_pct[end_i]) if end_i < len(dist_pct) else ((seg_idx + 1) * 100.0 / n_seg)
        pct_mid = 0.5 * (pct_start + pct_end)
        minisector = seg_idx + 1
        if b1 is not None and b2 is not None:
            sector: int | None = 1 if pct_mid < b1 else (2 if pct_mid < b2 else 3)
            label = f"Sector {sector} · Minisector {minisector} ({int(round(pct_start))}%–{int(round(pct_end))}%)"
        else:
            sector = None
            label = f"Minisector {minisector} ({int(round(pct_start))}%–{int(round(pct_end))}%) · Sector N/A"

        r_spd = [float(ref_speed[i]) for i in range(start_i, end_i + 1) if i < len(ref_speed) and ref_speed[i] is not None]
        c_spd = [float(cmp_speed[i]) for i in range(start_i, end_i + 1) if i < len(cmp_speed) and cmp_speed[i] is not None]

        ref_avg_spd = round(sum(r_spd) / len(r_spd), 1) if r_spd else None
        cmp_avg_spd = round(sum(c_spd) / len(c_spd), 1) if c_spd else None
        ref_max_spd = round(max(r_spd), 1) if r_spd else None
        cmp_max_spd = round(max(c_spd), 1) if c_spd else None
        ref_min_spd = round(min(r_spd), 1) if r_spd else None
        cmp_min_spd = round(min(c_spd), 1) if c_spd else None

        seg_entry: dict[str, Any] = {
            "index": seg_idx,
            "sector": sector,
            "minisector": minisector,
            "label": label,
            "pct_start": round(pct_start, 1),
            "pct_end": round(pct_end, 1),
            "start_index": start_i,
            "end_index": end_i,
            "delta_s": round(delta_s, 4),
            "abs_delta_s": round(abs_delta_s, 4),
            "ref_segment_s": round(ref_seg_s, 4),
            "cmp_segment_s": round(cmp_seg_s, 4),
            "winner_lap_id": winner_lap_id,
            "winner_driver_code": winner_code,
            "loser_driver_code": loser_code,
            "winner_team_colour": winner_color,
            "ref_driver_code": ref_code,
            "cmp_driver_code": cmp_code,
            "ref_avg_speed_kmh": ref_avg_spd,
            "cmp_avg_speed_kmh": cmp_avg_spd,
            "ref_max_speed_kmh": ref_max_spd,
            "cmp_max_speed_kmh": cmp_max_spd,
            "ref_min_speed_kmh": ref_min_spd,
            "cmp_min_speed_kmh": cmp_min_spd,
            "speed_trace": {
                "ref_speed_kmh": [round(v, 1) for v in r_spd],
                "cmp_speed_kmh": [round(v, 1) for v in c_spd],
            },
            "track_segment": {
                "x": full_norm_x[start_i : end_i + 1] if has_coords else [],
                "y": full_norm_y[start_i : end_i + 1] if has_coords else [],
            },
        }
        segments.append(seg_entry)

    segments.sort(key=lambda s: (-s["abs_delta_s"], s["minisector"]))
    for rank_idx, seg in enumerate(segments, start=1):
        seg["rank"] = rank_idx

    max_abs = max((s["abs_delta_s"] for s in segments), default=0.0)
    total_delta = float(cmp_elapsed[n_pts - 1]) - float(ref_elapsed[n_pts - 1])

    return {
        "has_insights": bool(segments),
        "reference_lap_id": str(ref_lap.get("lap_id")),
        "comparison_lap_id": str(cmp_lap.get("lap_id")),
        "ref_driver_code": ref_code,
        "cmp_driver_code": cmp_code,
        "ref_team_colour": ref_color,
        "cmp_team_colour": cmp_color,
        "total_lap_delta_s": round(total_delta, 4),
        "max_abs_delta_s": round(max_abs, 4),
        "sector_boundaries_estimated": sector_boundaries_estimated,
        "track_outline": track_outline,
        "segments": segments[: max(1, int(top_n))],
    }


def compute_session_total_laps(laps: list[dict[str, Any]] | None) -> int | None:
    """Return highest lap_number with positive finite lap_duration across session laps, or None."""
    max_lap = 0
    for row in laps or []:
        raw_lap = row.get("lap_number")
        raw_dur = row.get("lap_duration")
        if raw_lap is None or raw_dur is None:
            continue
        try:
            lap_num = int(raw_lap)
            dur = float(raw_dur)
        except (TypeError, ValueError):
            continue
        if lap_num >= 1 and math.isfinite(dur) and dur > 0.0 and lap_num > max_lap:
            max_lap = lap_num
    return max_lap if max_lap > 0 else None


def resolve_lap_totals(
    is_race: bool,
    comparison_total_laps: int,
    session_distance: int | None,
) -> dict[str, Any]:
    """Resolve explicit session_total_laps, comparison_total_laps, total_laps, and total_laps_source."""
    comp = max(0, int(comparison_total_laps))
    if not is_race:
        return {
            "session_total_laps": None,
            "comparison_total_laps": comp,
            "total_laps": comp,
            "total_laps_source": "comparison",
        }
    if session_distance is not None and int(session_distance) > 0:
        sess = max(int(session_distance), comp)
        return {
            "session_total_laps": sess,
            "comparison_total_laps": comp,
            "total_laps": sess,
            "total_laps_source": "session",
        }
    return {
        "session_total_laps": None,
        "comparison_total_laps": comp,
        "total_laps": comp,
        "total_laps_source": "comparison_fallback",
    }
