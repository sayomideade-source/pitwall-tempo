"""FastAPI backend for PitWall Tempo: catalog, race pace/degradation analysis, and telemetry."""

from __future__ import annotations

from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import gzip
import json
import math
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Path as PathParam, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
import pandas as pd
import requests

from src.analysis import (
    apply_fuel_correction,
    build_driver_laps,
    clean_laps,
    compute_ideal_laps,
    compute_race_trace,
    compute_session_total_laps,
    estimate_pit_crossover,
    extract_neutralized_spans,
    fit_degradation,
    get_corroborated_pit_transitions,
    get_deleted_laps_by_driver,
    get_neutralized_laps,
    get_race_control_lap_flags,
    parse_deleted_lap_event,
    resolve_lap_totals,
    sanitize_records,
)
from src.openf1_client import OpenF1Client
from src.telemetry import align_lap_replay_samples, align_lap_telemetry, compare_telemetry_laps

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WEB_DIR = REPO_ROOT / "web"
DEFAULT_CACHE_DIR = REPO_ROOT / "data" / "cache"
DEFAULT_PRECOMPUTED_DIR = REPO_ROOT / "data" / "precomputed"
FALLBACK_TEAM_COLOUR = "#64748B"
CACHE_SCHEMA_VERSION = "v1"
REPLAY_SCHEMA_VERSION = "v3"
RESPONSE_CACHE_MAX_ENTRIES = 128
MAX_RATE_BUCKETS = 4096
_CACHE_VERSION_PARAM_RE = re.compile(r"^v[0-9]{1,4}$")


def _extract_client_ip(request: Request) -> str:
    """Extract a best-effort client IP without trusting spoofable leftmost X-Forwarded-For."""
    vercel_xff = (request.headers.get("x-vercel-forwarded-for") or "").strip()
    if vercel_xff:
        parts = [p.strip() for p in vercel_xff.split(",") if p.strip()]
        if parts:
            return parts[-1][:64]
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    if xff:
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        if parts:
            return parts[-1][:64]
    return (request.client.host if request.client and request.client.host else "unknown")[:64]


def _canonical_drivers_key(drivers_param: str | None) -> str:
    """Canonicalise comma-separated driver numbers for order-insensitive cache keys."""
    if not drivers_param or not drivers_param.strip():
        return ""
    tokens = [t.strip() for t in drivers_param.split(",") if t.strip()]
    nums: list[int] = []
    for tok in tokens:
        try:
            nums.append(int(tok))
        except ValueError:
            return drivers_param.strip()
    return ",".join(str(n) for n in sorted(set(nums)))


def _canonical_laps_key(laps_param: str) -> str:
    """Canonicalise comma-separated driver:lap tokens for order-insensitive cache keys."""
    tokens = [t.strip() for t in (laps_param or "").split(",") if t.strip()]
    return ",".join(sorted(set(tokens)))


def _validate_cache_version_param(v: str | None) -> None:
    """Reject arbitrary cache-busting query strings on replay endpoints."""
    if v is None:
        return
    if not _CACHE_VERSION_PARAM_RE.fullmatch(v):
        raise HTTPException(
            status_code=400,
            detail="Invalid 'v' cache version parameter. Expected format like 'v3'.",
        )


class _EndpointFlight:
    """Transient single-flight slot for concurrent identical API misses."""

    __slots__ = ("event", "result", "error")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.result: tuple[dict[str, Any], dict[str, str]] | None = None
        self.error: BaseException | None = None


def _resolve_catalog_match(
    events: list[dict[str, Any]],
    year: int,
    match_event: str | None,
    match_session: str | None,
) -> dict[str, Any]:
    """Resolve optional cross-season event/session matching against normalized catalog events."""
    target_ev_slug = _slugify(match_event or "")
    target_sess_slug = _slugify(match_session or "")

    def _find_matching_session(ev: dict[str, Any]) -> dict[str, Any] | None:
        if not target_sess_slug:
            return None
        return next(
            (
                s
                for s in ev["sessions"]
                if target_sess_slug
                in {s["session_slug"], _slugify(s["session_name"]), _slugify(s["session_type"])}
            ),
            None,
        )

    matched_event = None
    if target_ev_slug:
        candidates = [
            ev
            for ev in events
            if target_ev_slug
            in {
                ev["event_slug"],
                _slugify(ev["country_name"]),
                _slugify(ev["location"]),
                _slugify(ev["circuit_short_name"]),
                _slugify(ev["meeting_name"]),
            }
        ]
        if candidates:
            # Prefer GP/Race events over Testing when multiple meetings share a circuit/country.
            candidates.sort(
                key=lambda ev: (
                    0 if _find_matching_session(ev) is not None else 1,
                    1 if ev.get("is_testing") else 0,
                    0 if ev.get("has_race") else 1,
                )
            )
            matched_event = candidates[0]
    event_preserved = matched_event is not None
    default_event = next((ev for ev in events if not ev.get("is_testing")), events[0] if events else None)
    chosen_event = matched_event if matched_event is not None else default_event

    matched_sess = _find_matching_session(chosen_event) if chosen_event else None
    session_preserved = event_preserved and (matched_sess is not None)
    chosen_sess = (
        matched_sess
        if matched_sess is not None
        else (chosen_event["sessions"][-1] if chosen_event and chosen_event["sessions"] else None)
    )

    fallback_reason: str | None = None
    if not events:
        fallback_reason = f"No events available for season {year}."
    elif not event_preserved and match_event:
        fallback_reason = f"Event '{match_event}' is not on the {year} calendar; defaulted to {chosen_event['country_name']}."
    elif not session_preserved and match_session and chosen_event:
        fallback_reason = f"Session '{match_session}' is not available for {chosen_event['country_name']} {year}; defaulted to {chosen_sess['session_name'] if chosen_sess else 'none'}."

    return {
        "matched_meeting_key": chosen_event["meeting_key"] if chosen_event else None,
        "matched_session_key": chosen_sess["session_key"] if chosen_sess else None,
        "event_preserved": event_preserved,
        "session_preserved": session_preserved,
        "fallback_reason": fallback_reason,
    }


def _load_precomputed_json_gz(path: Path, expected_version: str) -> dict[str, Any] | None:
    """Safely load a schema-versioned gzipped JSON bundle, returning None on miss/mismatch/error."""
    try:
        if not path.is_file():
            return None
        raw = gzip.decompress(path.read_bytes())
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            return None
        if data.get("schema_version") != expected_version:
            return None
        return data
    except (OSError, ValueError, EOFError, json.JSONDecodeError):
        return None

LAP_OUTPUT_COLUMNS = [
    "driver_number",
    "driver_code",
    "driver_name",
    "team_name",
    "team_colour",
    "is_secondary_teammate",
    "lap_number",
    "date_start",
    "stint_number",
    "compound",
    "tyre_age",
    "lap_duration",
    "lap_duration_fuel_corrected",
    "duration_sector_1",
    "duration_sector_2",
    "duration_sector_3",
    "is_pit_in_lap",
    "is_pit_out_lap",
    "is_clean",
    "exclude_reason",
    "cumulative_time_s",
    "race_trace_delta_s",
]


def _normalize_hex_colour(raw_colour: Any) -> tuple[str, bool]:
    """Normalize an OpenF1 team_colour value to `#RRGGBB` and flag if raw colour existed."""
    cleaned = str(raw_colour or "").strip().lstrip("#").upper()
    if not re.fullmatch(r"[0-9A-F]{6}", cleaned):
        return FALLBACK_TEAM_COLOUR, False
    return f"#{cleaned}", True


def _build_session_drivers(client: OpenF1Client, session_key: int) -> list[dict[str, Any]]:
    """Fetch, normalize, sort, and flag secondary teammates for a session's driver roster."""
    raw_drivers = client.get_drivers(session_key) or []
    deduped: dict[int, dict[str, Any]] = {}
    for entry in raw_drivers:
        if entry.get("driver_number") is None:
            continue
        drv_num = int(entry["driver_number"])
        if drv_num not in deduped:
            deduped[drv_num] = entry

    ordered_raw = sorted(
        deduped.values(),
        key=lambda d: ((str(d.get("team_name") or "")).strip().lower(), int(d["driver_number"])),
    )

    seen_teams: set[str] = set()
    seen_colours: set[str] = set()
    normalized: list[dict[str, Any]] = []

    for d in ordered_raw:
        drv_num = int(d["driver_number"])
        raw_code = str(d.get("name_acronym") or d.get("driver_code") or drv_num).strip().upper()
        driver_code = raw_code if re.fullmatch(r"[A-Z0-9]{1,4}", raw_code) else str(drv_num)
        full_name = str(d.get("full_name") or driver_code)
        team_name = str(d.get("team_name") or "Unknown Team").strip() or "Unknown Team"
        team_key = team_name.lower() if d.get("team_name") else ""
        hex_colour, has_raw_colour = _normalize_hex_colour(d.get("team_colour"))

        is_secondary = (bool(team_key) and team_key in seen_teams) or (
            has_raw_colour and hex_colour in seen_colours
        )
        if team_key:
            seen_teams.add(team_key)
        if has_raw_colour:
            seen_colours.add(hex_colour)

        normalized.append(
            {
                "driver_number": drv_num,
                "driver_code": driver_code,
                "full_name": full_name,
                "team_name": team_name,
                "team_colour": hex_colour,
                "is_secondary_teammate": bool(is_secondary),
            }
        )

    return normalized


def _build_driver_laps_from_raw(
    laps: list[dict[str, Any]],
    stints: list[dict[str, Any]],
    driver_number: int,
    driver_meta: dict[str, Any],
) -> pd.DataFrame:
    """Merge pre-fetched laps and stints for one driver into a per-lap DataFrame."""
    if not laps:
        return pd.DataFrame()
    df_laps = pd.DataFrame(laps).sort_values("lap_number").reset_index(drop=True)
    valid_stints = [s for s in (stints or []) if s.get("stint_number") is not None]
    if not valid_stints:
        df = df_laps.copy()
        df["stint_number"] = None
        df["compound"] = "UNKNOWN"
        df["tyre_age"] = None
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
            df_stints = pd.DataFrame(stint_rows).drop_duplicates(subset=["lap_number"], keep="last")
        else:
            df_stints = pd.DataFrame(
                columns=["lap_number", "stint_number", "compound", "tyre_age", "is_pit_in_lap", "is_stint_out_lap"]
            )

        df = df_laps.merge(df_stints, on="lap_number", how="left")
    df["driver_number"] = driver_number
    df["driver_code"] = driver_meta.get("driver_code", str(driver_number))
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


def _compute_top_drivers(
    client: OpenF1Client, session_key: int, limit: int = 2
) -> list[dict[str, Any]]:
    """Rank session drivers by fastest clean lap duration (ascending)."""
    roster = _build_session_drivers(client, session_key)
    if not roster:
        return []

    race_control = client.get_race_control(session_key) or []
    neutralized = get_neutralized_laps(race_control)

    laps_by_drv: dict[int, list[dict[str, Any]]] = {}
    stints_by_drv: dict[int, list[dict[str, Any]]] = {}

    if hasattr(client, "get_session_laps") and hasattr(client, "get_session_stints"):
        for lap in client.get_session_laps(session_key) or []:
            dn = lap.get("driver_number")
            if dn is not None:
                laps_by_drv.setdefault(int(dn), []).append(lap)
        for stint in client.get_session_stints(session_key) or []:
            dn = stint.get("driver_number")
            if dn is not None:
                stints_by_drv.setdefault(int(dn), []).append(stint)
    else:
        for d in roster:
            dn = int(d["driver_number"])
            laps_by_drv[dn] = client.get_laps(session_key, dn) or []
            stints_by_drv[dn] = client.get_stints(session_key, dn) or []

    ranked: list[tuple[int, float, int, int | None, dict[str, Any]]] = []
    for d in roster:
        dn = int(d["driver_number"])
        df_drv = _build_driver_laps_from_raw(
            laps_by_drv.get(dn, []), stints_by_drv.get(dn, []), dn, d
        )
        if df_drv.empty:
            ranked.append((2, float("inf"), dn, None, d))
            continue
        cleaned = clean_laps(
            df_drv,
            neutralized,
            deleted_laps_by_driver=get_deleted_laps_by_driver(race_control, laps_by_driver=laps_by_drv),
        )
        clean_valid = cleaned[cleaned["is_clean"] & cleaned["lap_duration"].notna()]
        if not clean_valid.empty:
            best = clean_valid.sort_values("lap_duration", ascending=True).iloc[0]
            ranked.append((0, float(best["lap_duration"]), dn, int(best["lap_number"]), d))
            continue
        any_valid = cleaned[cleaned["lap_duration"].notna()]
        if not any_valid.empty:
            best = any_valid.sort_values("lap_duration", ascending=True).iloc[0]
            ranked.append((1, float(best["lap_duration"]), dn, int(best["lap_number"]), d))
        else:
            ranked.append((2, float("inf"), dn, None, d))

    ranked.sort(key=lambda item: (item[0], item[1], item[2]))
    results: list[dict[str, Any]] = []
    for tier, best_s, dn, lap_num, d in ranked[: max(1, limit)]:
        results.append(
            {
                **d,
                "fastest_clean_lap_s": round(best_s, 3) if tier == 0 and math.isfinite(best_s) else None,
                "fastest_lap_number": lap_num,
            }
        )
    return results


def _parse_driver_numbers(drivers_param: str) -> list[int]:
    """Parse comma-separated driver numbers, raising HTTP 400 on malformed values."""
    if not drivers_param or not drivers_param.strip():
        raise HTTPException(status_code=400, detail="Query parameter 'drivers' must not be empty.")

    result: list[int] = []
    seen: set[int] = set()
    for raw_token in drivers_param.split(","):
        token = raw_token.strip()
        if not token:
            raise HTTPException(status_code=400, detail="Empty driver token in 'drivers' parameter.")
        try:
            drv_num = int(token)
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid driver number '{token}' in 'drivers' parameter.",
            ) from exc
        if drv_num < 1 or drv_num > 99:
            raise HTTPException(
                status_code=400,
                detail=f"Driver number must be between 1 and 99, got '{drv_num}'.",
            )
        if drv_num not in seen:
            seen.add(drv_num)
            result.append(drv_num)
            if len(result) > 2:
                raise HTTPException(
                    status_code=400,
                    detail="Maximum 2 drivers can be compared at once.",
                )

    return result


def _resolve_session_driver_numbers(
    api_client: OpenF1Client,
    session_key: int,
    drivers_param: str | None,
    roster: list[dict[str, Any]],
) -> list[int]:
    """Parse explicit driver numbers or fall back to roster-valid defaults when omitted."""
    roster_by_num = {int(d["driver_number"]): d for d in roster}
    if drivers_param is not None:
        driver_numbers = _parse_driver_numbers(drivers_param)
        unknown_drivers = [d for d in driver_numbers if d not in roster_by_num]
        if unknown_drivers:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown driver number(s) for session {session_key}: {', '.join(map(str, unknown_drivers))}",
            )
        return driver_numbers

    if not roster:
        raise HTTPException(
            status_code=400,
            detail=f"No drivers available for session {session_key}.",
        )

    try:
        top_drivers = _compute_top_drivers(api_client, session_key, limit=2)
    except requests.RequestException:
        top_drivers = []
    default_nums = [int(d["driver_number"]) for d in top_drivers if int(d["driver_number"]) in roster_by_num]
    if not default_nums:
        default_nums = [int(d["driver_number"]) for d in roster[:2]]
    return default_nums[:2]


def _parse_lap_pairs(laps_param: str) -> list[tuple[int, int]]:
    """Parse comma-separated `driver:lap` pairs, raising HTTP 400 if any token is malformed."""
    if not laps_param or not laps_param.strip():
        raise HTTPException(status_code=400, detail="Query parameter 'laps' must not be empty.")

    pairs: list[tuple[int, int]] = []
    seen: set[tuple[int, int]] = set()
    for raw_token in laps_param.split(","):
        token = raw_token.strip()
        parts = token.split(":")
        if len(parts) != 2 or not parts[0].strip() or not parts[1].strip():
            raise HTTPException(
                status_code=400,
                detail=f"Malformed lap token '{token}'. Expected 'driver:lap' (e.g. '14:36').",
            )
        try:
            drv_num = int(parts[0].strip())
            lap_num = int(parts[1].strip())
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Non-integer driver:lap token '{token}'. Expected 'driver:lap' (e.g. '14:36').",
            ) from exc

        if drv_num < 1 or drv_num > 99 or lap_num < 1 or lap_num > 500:
            raise HTTPException(
                status_code=400,
                detail=f"Out-of-range driver:lap token '{token}'. Driver must be 1-99 and lap 1-500.",
            )
        pair = (drv_num, lap_num)
        if pair not in seen:
            seen.add(pair)
            pairs.append(pair)
            if len(pairs) > 6:
                raise HTTPException(
                    status_code=400,
                    detail="Too many lap pairs requested (maximum 6).",
                )

    return pairs


def _compute_pit_crossovers(
    df_all: pd.DataFrame,
    degradation_records: list[dict[str, Any]],
    pit_loss_s: float,
) -> list[dict[str, Any]]:
    """Compute pit-stop crossover metrics for each driver's consecutive stints k -> k+1."""
    if df_all.empty or "stint_number" not in df_all.columns:
        return []

    deg_lookup: dict[tuple[str, int], dict[str, Any]] = {
        (str(item["driver_code"]), int(item["stint_number"])): item
        for item in degradation_records
    }

    crossovers: list[dict[str, Any]] = []
    valid_stint_df = df_all[df_all["stint_number"].notna()].copy()
    if valid_stint_df.empty:
        return []

    valid_stint_df["stint_number_int"] = valid_stint_df["stint_number"].astype(int)

    for drv_code, drv_grp in valid_stint_df.groupby("driver_code", sort=False):
        stint_nums = sorted(int(s) for s in drv_grp["stint_number_int"].unique())
        if len(stint_nums) < 2:
            continue

        for idx in range(len(stint_nums) - 1):
            from_stint = stint_nums[idx]
            to_stint = stint_nums[idx + 1]
            prev_rows = drv_grp[drv_grp["stint_number_int"] == from_stint]
            next_rows = drv_grp[drv_grp["stint_number_int"] == to_stint]
            if prev_rows.empty or next_rows.empty:
                continue

            prev_compounds = prev_rows["compound"].dropna()
            next_compounds = next_rows["compound"].dropna()
            from_compound = str(prev_compounds.iloc[0]) if not prev_compounds.empty else "UNKNOWN"
            to_compound = str(next_compounds.iloc[0]) if not next_compounds.empty else "UNKNOWN"
            pit_lap = int(prev_rows["lap_number"].max())

            end_age = (
                float(prev_rows["tyre_age"].max())
                if prev_rows["tyre_age"].notna().any()
                else 0.0
            )
            start_age = (
                float(next_rows["tyre_age"].min())
                if next_rows["tyre_age"].notna().any()
                else 0.0
            )

            prev_deg = deg_lookup.get((str(drv_code), from_stint))
            next_deg = deg_lookup.get((str(drv_code), to_stint))

            if prev_deg is not None:
                old_deg_slope: float | None = float(prev_deg["deg_s_per_lap_fuel"])
                old_end_pace: float | None = (
                    float(prev_deg["intercept_s_fuel"]) + float(old_deg_slope) * end_age
                )
            else:
                prev_clean = prev_rows[prev_rows["is_clean"]][
                    "lap_duration_fuel_corrected"
                ].dropna()
                if prev_clean.empty:
                    prev_clean = prev_rows["lap_duration_fuel_corrected"].dropna()
                old_end_pace = (
                    float(prev_clean.tail(3).mean()) if not prev_clean.empty else None
                )
                old_deg_slope = 0.0 if old_end_pace is not None else None

            if next_deg is not None:
                new_start_pace: float | None = (
                    float(next_deg["intercept_s_fuel"])
                    + float(next_deg["deg_s_per_lap_fuel"]) * start_age
                )
            else:
                next_clean = next_rows[next_rows["is_clean"]][
                    "lap_duration_fuel_corrected"
                ].dropna()
                if next_clean.empty:
                    next_clean = next_rows["lap_duration_fuel_corrected"].dropna()
                new_start_pace = (
                    float(next_clean.head(3).mean()) if not next_clean.empty else None
                )

            fresh_advantage: float | None = (
                float(old_end_pace - new_start_pace)
                if (old_end_pace is not None and new_start_pace is not None)
                else None
            )

            cross = estimate_pit_crossover(
                old_deg_s_per_lap=old_deg_slope,  # type: ignore[arg-type]
                fresh_advantage_s=fresh_advantage,  # type: ignore[arg-type]
                pit_loss_s=pit_loss_s,
            )
            crossovers.append(
                {
                    "driver_code": str(drv_code),
                    "from_stint": int(from_stint),
                    "to_stint": int(to_stint),
                    "from_compound": from_compound,
                    "to_compound": to_compound,
                    "pit_lap": pit_lap,
                    "pit_loss_s": cross["pit_loss_s"],
                    "fresh_advantage_s": cross["fresh_advantage_s"],
                    "old_deg_s_per_lap": cross["old_deg_s_per_lap"],
                    "payback_laps": cross["payback_laps"],
                }
            )

    return crossovers


def _resolve_compound_for_lap(stints: list[dict[str, Any]], lap_number: int) -> str:
    """Look up the tyre compound active on `lap_number` from OpenF1 stint records."""
    valid_stints = [s for s in stints if s.get("stint_number") is not None]
    for stint in sorted(valid_stints, key=lambda s: int(s["stint_number"])):
        lap_start = stint.get("lap_start")
        lap_end = stint.get("lap_end")
        if lap_start is None:
            continue
        if int(lap_start) <= lap_number and (lap_end is None or lap_number <= int(lap_end)):
            return str(stint.get("compound") or "UNKNOWN")
    return "UNKNOWN"


def _resolve_stint_for_lap(stints: list[dict[str, Any]], lap_number: int) -> dict[str, Any]:
    """Return compound, tyre_age, and stint-boundary pit flags for `lap_number`."""
    valid_stints = [s for s in (stints or []) if s.get("stint_number") is not None]
    if not valid_stints:
        return {"compound": None, "tyre_age": None, "is_pit_in": False, "is_pit_out": False}
    stints_sorted = sorted(valid_stints, key=lambda s: int(s["stint_number"]))
    max_stint = max(int(s["stint_number"]) for s in stints_sorted)
    for stint in stints_sorted:
        lap_start = stint.get("lap_start")
        lap_end = stint.get("lap_end")
        if lap_start is None:
            continue
        start_i = int(lap_start)
        end_i = int(lap_end) if lap_end is not None else None
        if start_i <= lap_number and (end_i is None or lap_number <= end_i):
            stint_num = int(stint["stint_number"])
            tyre_age_start = int(stint.get("tyre_age_at_start") or 0)
            raw_compound = stint.get("compound")
            return {
                "compound": str(raw_compound) if raw_compound else None,
                "tyre_age": tyre_age_start + (lap_number - start_i),
                "is_pit_in": (end_i is not None and lap_number == end_i and stint_num < max_stint),
                "is_pit_out": (lap_number == start_i and stint_num > 1),
            }
    return {"compound": None, "tyre_age": None, "is_pit_in": False, "is_pit_out": False}


def _sanitize_replay_samples(samples: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    """Null out corrupted (0, 0) sentinel coordinates and frozen-GPS teleport prefixes.

    Returns ``(sanitized_samples, had_missing_coords)``. Never fabricates coordinates.
    """
    if not samples:
        return samples, True

    out = [dict(s) for s in samples]
    n = len(out)
    has_real = any(
        s.get("x") is not None
        and s.get("y") is not None
        and math.hypot(float(s["x"]), float(s["y"])) > 500.0
        for s in out
    )
    if not has_real:
        return out, True

    masked = [False] * n
    # 1. Mask (0, 0) sentinel points and adjacent interpolation bridges (> 600 raw units jump).
    for i, s in enumerate(out):
        if s.get("x") == 0.0 and s.get("y") == 0.0:
            masked[i] = True
    if any(masked):
        changed = True
        while changed:
            changed = False
            for i in range(n):
                if masked[i] or out[i].get("x") is None or out[i].get("y") is None:
                    continue
                x, y = float(out[i]["x"]), float(out[i]["y"])
                if i > 0 and masked[i - 1]:
                    for j in range(i + 1, n):
                        if out[j].get("x") is not None and out[j].get("y") is not None and not masked[j]:
                            if math.hypot(float(out[j]["x"]) - x, float(out[j]["y"]) - y) > 600.0:
                                masked[i] = True
                                changed = True
                            break
                elif i + 1 < n and masked[i + 1]:
                    for j in range(i - 1, -1, -1):
                        if out[j].get("x") is not None and out[j].get("y") is not None and not masked[j]:
                            if math.hypot(x - float(out[j]["x"]), y - float(out[j]["y"])) > 600.0:
                                masked[i] = True
                                changed = True
                            break

    # 2. Mask leading frozen-GPS-while-moving prefix followed by a teleport jump (> 1500 raw units).
    first_valid = next(
        (i for i in range(n) if not masked[i] and out[i].get("x") is not None and out[i].get("y") is not None),
        None,
    )
    if first_valid is not None:
        fx, fy = float(out[first_valid]["x"]), float(out[first_valid]["y"])
        run_end = first_valid
        max_spd = float(out[first_valid].get("speed") or 0.0)
        while run_end + 1 < n:
            nxt = out[run_end + 1]
            if masked[run_end + 1] or nxt.get("x") is None or nxt.get("y") is None:
                break
            if math.hypot(float(nxt["x"]) - fx, float(nxt["y"]) - fy) <= 5.0:
                run_end += 1
                max_spd = max(max_spd, float(nxt.get("speed") or 0.0))
            else:
                break
        if run_end > first_valid and max_spd >= 50.0:
            # Look ahead up to 5 samples for a giant teleport (> 1500 raw units) onto the real circuit.
            jump_target = None
            for k in range(run_end + 1, min(n, run_end + 6)):
                if masked[k] or out[k].get("x") is None or out[k].get("y") is None:
                    continue
                if math.hypot(float(out[k]["x"]) - fx, float(out[k]["y"]) - fy) > 1500.0:
                    jump_target = k
                else:
                    continue
                # Check if next valid sample after k is close to k (real track), not another bridge hop.
                if k + 1 < n and not masked[k + 1] and out[k + 1].get("x") is not None and out[k + 1].get("y") is not None:
                    step_after = math.hypot(
                        float(out[k + 1]["x"]) - float(out[k]["x"]),
                        float(out[k + 1]["y"]) - float(out[k]["y"]),
                    )
                    if step_after <= 1500.0:
                        break
            if jump_target is not None:
                # Also drop a single interpolated entry-kink sample right at the teleport boundary
                # when its outgoing step bends > ~32° (dot < 0.85) relative to the following track step.
                while jump_target + 2 < n:
                    a, b, c_pt = out[jump_target], out[jump_target + 1], out[jump_target + 2]
                    if (
                        masked[jump_target + 1]
                        or masked[jump_target + 2]
                        or None in (a.get("x"), a.get("y"), b.get("x"), b.get("y"), c_pt.get("x"), c_pt.get("y"))
                    ):
                        break
                    dx1, dy1 = float(b["x"]) - float(a["x"]), float(b["y"]) - float(a["y"])
                    dx2, dy2 = float(c_pt["x"]) - float(b["x"]), float(c_pt["y"]) - float(b["y"])
                    d1, d2 = math.hypot(dx1, dy1), math.hypot(dx2, dy2)
                    if d1 >= 30.0 and d2 >= 30.0 and ((dx1 * dx2 + dy1 * dy2) / (d1 * d2)) < 0.85:
                        jump_target += 1
                    else:
                        break
                for i in range(first_valid, jump_target):
                    masked[i] = True

    had_missing = False
    valid_count = 0
    for i, s in enumerate(out):
        if masked[i]:
            s["x"] = None
            s["y"] = None
            had_missing = True
        elif s.get("x") is not None and s.get("y") is not None:
            valid_count += 1
        else:
            had_missing = True

    if valid_count < 2:
        had_missing = True
    return out, had_missing


def _build_replay_events(
    driver_numbers: list[int],
    roster_by_num: dict[int, dict[str, Any]],
    stints_by_drv: dict[int, list[dict[str, Any]]],
    race_control: list[dict[str, Any]],
    total_laps: int,
    laps_by_drv: dict[int, dict[int, dict[str, Any]]] | None = None,
    pit_by_drv: dict[int, list[dict[str, Any]]] | None = None,
) -> list[dict[str, Any]]:
    """Build sorted replay-synced events (pit stops, SC/VSC spans, flags/deletions)."""
    events: list[dict[str, Any]] = []
    drv_set = {int(d) for d in driver_numbers}

    # 1. Corroborated pit stops for selected drivers (never invent from stint artifacts alone)
    for drv_num in driver_numbers:
        drv_code = str(roster_by_num.get(drv_num, {}).get("driver_code") or drv_num)
        drv_laps_list = list((laps_by_drv or {}).get(drv_num, {}).values())
        drv_pits = (pit_by_drv or {}).get(drv_num) or []
        transitions = get_corroborated_pit_transitions(
            stints=stints_by_drv.get(drv_num) or [],
            laps=drv_laps_list,
            pit_records=drv_pits,
        )
        for tr in transitions:
            pit_lap = int(tr["pit_lap"])
            if pit_lap < 1 or (total_laps > 0 and pit_lap > total_laps):
                continue
            end_lap = int(tr["out_lap"])
            if total_laps > 0:
                end_lap = min(total_laps, max(pit_lap, end_lap))
            from_comp = tr["from_compound"]
            to_comp = tr["to_compound"]
            if from_comp and to_comp:
                detail = f"Pit Stop: {from_comp} \u2192 {to_comp}"
            elif to_comp:
                detail = f"Pit Stop: \u2192 {to_comp}"
            else:
                detail = "Pit Stop"
            events.append(
                {
                    "lap": pit_lap,
                    "end_lap": end_lap,
                    "type": "pit",
                    "driver_code": drv_code,
                    "driver_number": int(drv_num),
                    "detail": detail,
                }
            )

    # 2. Safety Car / VSC spans via shared state machine
    def _emit_neutralized(kind: str, start_l: int, end_l: int) -> None:
        if start_l < 1 or (total_laps > 0 and start_l > total_laps):
            return
        clamped_end = min(total_laps, end_l) if total_laps > 0 else end_l
        clamped_end = max(start_l, clamped_end)
        label = "Safety Car" if kind == "sc" else "Virtual Safety Car"
        span_txt = f"L{start_l}\u2013L{clamped_end}" if clamped_end > start_l else f"L{start_l}"
        events.append(
            {
                "lap": start_l,
                "end_lap": clamped_end,
                "type": kind,
                "driver_code": None,
                "driver_number": None,
                "detail": f"{label} ({span_txt})",
            }
        )

    for sp in extract_neutralized_spans(race_control):
        if sp["type"] in ("sc", "vsc"):
            _emit_neutralized(str(sp["type"]), int(sp["start_lap"]), int(sp["end_lap"]))

    # 3. Deleted laps and notable flags
    for ev in race_control or []:
        cat = str(ev.get("category") or "").upper()
        flag_val = str(ev.get("flag") or "").upper()
        raw_msg = str(ev.get("message") or "").strip()
        msg_up = raw_msg.upper()
        if "VIRTUAL SAFETY CAR" in msg_up or "VSC" in msg_up or cat == "SAFETYCAR" or "SAFETY CAR" in msg_up:
            continue

        is_deleted = "DELETED" in msg_up
        is_notable_flag = cat == "FLAG" and flag_val in ("RED", "YELLOW", "DOUBLE YELLOW", "CHEQUERED")
        if not is_deleted and not is_notable_flag:
            continue

        if is_deleted:
            laps_lookup = {
                int(dn): list(lmap.values())
                for dn, lmap in (laps_by_drv or {}).items()
            }
            ev_drv, ev_lap = parse_deleted_lap_event(ev, laps_by_driver=laps_lookup)
            if ev_lap is None or ev_lap < 1 or (total_laps > 0 and ev_lap > total_laps):
                continue
            if ev_drv is None or ev_drv not in drv_set:
                continue
        else:
            ev_lap_raw = ev.get("lap_number")
            ev_lap = int(ev_lap_raw) if ev_lap_raw is not None else None
            if ev_lap is None or ev_lap < 1 or (total_laps > 0 and ev_lap > total_laps):
                continue
            raw_drv = ev.get("driver_number")
            ev_drv = int(raw_drv) if raw_drv is not None else None
            if ev_drv is not None and ev_drv not in drv_set:
                continue

        drv_code = (
            str(roster_by_num.get(ev_drv, {}).get("driver_code") or ev_drv)
            if ev_drv is not None
            else None
        )
        detail = raw_msg or (f"{flag_val.title()} Flag" if is_notable_flag else "Lap Time Deleted")
        events.append(
            {
                "lap": ev_lap,
                "end_lap": ev_lap,
                "type": "flag",
                "driver_code": drv_code,
                "driver_number": ev_drv,
                "detail": detail,
            }
        )

    type_order = {"sc": 0, "vsc": 1, "pit": 2, "flag": 3}
    events.sort(key=lambda e: (int(e["lap"]), type_order.get(e["type"], 9), e.get("driver_number") or 0))

    deduped: list[dict[str, Any]] = []
    seen_point_keys: set[tuple[Any, ...]] = set()
    for ev in events:
        ev_type = ev["type"]
        if ev_type in ("sc", "vsc"):
            merged = False
            for prev in reversed(deduped):
                if prev["type"] == ev_type and int(ev["lap"]) <= int(prev["end_lap"]):
                    prev["end_lap"] = max(int(prev["end_lap"]), int(ev["end_lap"]))
                    label = "Safety Car" if ev_type == "sc" else "Virtual Safety Car"
                    span_txt = (
                        f"L{prev['lap']}\u2013L{prev['end_lap']}"
                        if prev["end_lap"] > prev["lap"]
                        else f"L{prev['lap']}"
                    )
                    prev["detail"] = f"{label} ({span_txt})"
                    merged = True
                    break
            if not merged:
                deduped.append(ev)
        else:
            key = (int(ev["lap"]), ev_type, ev.get("driver_number"), str(ev.get("detail") or "").strip().upper())
            if key not in seen_point_keys:
                seen_point_keys.add(key)
                deduped.append(ev)

    return deduped


def _slugify(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (value or "").strip().lower()).strip("-")


def _get_session_meta(client: OpenF1Client, session_key: int) -> dict[str, Any]:
    """Fetch session metadata when supported by the OpenF1 client or stub."""
    if hasattr(client, "get_session_by_key"):
        meta = client.get_session_by_key(session_key)
        if isinstance(meta, dict):
            return meta
    elif hasattr(client, "get"):
        sessions = client.get("sessions", {"session_key": session_key}) or []
        if sessions and isinstance(sessions[0], dict):
            return sessions[0]
    return {}


def _is_race_session(session_type: str, session_name: str) -> bool:
    """Return True for Race/Sprint sessions, False for Qualifying/Practice/Shootout."""
    combined = f"{session_type} {session_name}".lower()
    if any(tok in combined for tok in ("qualifying", "practice", "shootout")):
        return False
    return True


def _resolve_session_distance(client: Any, session_key: int, is_race: bool) -> int | None:
    """Fetch actual Race/Sprint distance from one bulk session laps call, or None."""
    if not is_race:
        return None
    try:
        if hasattr(client, "get_session_total_laps"):
            return client.get_session_total_laps(session_key)
        if hasattr(client, "get_session_laps"):
            return compute_session_total_laps(client.get_session_laps(session_key) or [])
    except requests.RequestException:
        return None
    return None


def _classify_session(session_type: str, session_name: str) -> tuple[str, bool]:
    """Return `(session_category, is_testing)` for a catalog session."""
    s_type = (session_type or "").strip().lower()
    s_name = (session_name or "").strip().lower()
    is_testing = bool(re.match(r"^day\s*\d+$", s_name)) or "test" in s_name or "test" in s_type
    if is_testing:
        return "testing", True
    if "qualifying" in s_name or "qualifying" in s_type or "shootout" in s_name:
        return "qualifying", False
    if "race" in s_type or "sprint" in s_type or s_name in {"race", "sprint"}:
        return "race", False
    if "practice" in s_type or "practice" in s_name:
        return "practice", False
    return s_type or "other", False


def _compute_fastest_clean_summary(
    df_all: pd.DataFrame,
    selected_drivers_meta: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Compute per-driver fastest clean lap entries and head-to-head headline gap."""
    entries: list[dict[str, Any]] = []
    for meta in selected_drivers_meta:
        drv_num = int(meta["driver_number"])
        drv_code = str(meta["driver_code"])
        drv_df = df_all[df_all["driver_number"] == drv_num] if not df_all.empty else pd.DataFrame()
        clean_valid = (
            drv_df[drv_df["is_clean"] & drv_df["lap_duration"].notna()]
            if not drv_df.empty
            else pd.DataFrame()
        )
        if not clean_valid.empty:
            best = clean_valid.sort_values("lap_duration", ascending=True).iloc[0]
            best_s = round(float(best["lap_duration"]), 3)
            best_lap = int(best["lap_number"])
            compound = str(best["compound"]) if pd.notna(best.get("compound")) and best.get("compound") != "UNKNOWN" else None
            tyre_age = int(best["tyre_age"]) if pd.notna(best.get("tyre_age")) else None
        else:
            best_s = None
            best_lap = None
            compound = None
            tyre_age = None

        entries.append(
            {
                "driver_number": drv_num,
                "driver_code": drv_code,
                "lap_number": best_lap,
                "lap_duration_s": best_s,
                "compound": compound,
                "tyre_age": tyre_age,
            }
        )

    valid_entries = sorted(
        [e for e in entries if e["lap_duration_s"] is not None],
        key=lambda e: (e["lap_duration_s"], e["driver_number"]),
    )
    if len(valid_entries) >= 2:
        leader, trailer = valid_entries[0], valid_entries[1]
        headline = {
            "leader_code": leader["driver_code"],
            "leader_lap_s": leader["lap_duration_s"],
            "trailer_code": trailer["driver_code"],
            "trailer_lap_s": trailer["lap_duration_s"],
            "gap_s": round(float(trailer["lap_duration_s"]) - float(leader["lap_duration_s"]), 3),
        }
    elif len(valid_entries) == 1:
        leader = valid_entries[0]
        headline = {
            "leader_code": leader["driver_code"],
            "leader_lap_s": leader["lap_duration_s"],
            "trailer_code": None,
            "trailer_lap_s": None,
            "gap_s": None,
        }
    else:
        headline = {
            "leader_code": None,
            "leader_lap_s": None,
            "trailer_code": None,
            "trailer_lap_s": None,
            "gap_s": None,
        }

    entries.sort(
        key=lambda e: (
            0 if e["lap_duration_s"] is not None else 1,
            e["lap_duration_s"] if e["lap_duration_s"] is not None else float("inf"),
            e["driver_number"],
        )
    )
    return entries, headline


_ALLOWED_DEPLOY_ENVS = frozenset({"production", "preview", "development"})
_COMMIT_SHA_RE = re.compile(r"^[0-9a-fA-F]{7,40}$")
_MAX_SESSION_KEY = 999_999_999


def _resolve_deployment_identity() -> dict[str, str]:
    """Return sanitized deployment identity metadata with no secrets, paths, or hostnames."""
    commit = "unknown"
    for env_var in ("VERCEL_GIT_COMMIT_SHA", "GIT_COMMIT_SHA", "RENDER_GIT_COMMIT"):
        raw = (os.environ.get(env_var) or "").strip()
        if raw and _COMMIT_SHA_RE.fullmatch(raw):
            commit = raw.lower()
            break

    raw_env = (os.environ.get("VERCEL_ENV") or "").strip().lower()
    deploy_env = raw_env if raw_env in _ALLOWED_DEPLOY_ENVS else "local"

    return {
        "service": "pitwall-tempo",
        "commit": commit,
        "env": deploy_env,
    }


def create_app(
    client: OpenF1Client | None = None,
    web_dir: Path | str | None = None,
    precomputed_dir: Path | str | None = None,
) -> FastAPI:
    """Create and configure the PitWall Tempo FastAPI application."""
    api_client = client if client is not None else OpenF1Client(cache_dir=DEFAULT_CACHE_DIR)
    resolved_web_dir = Path(web_dir) if web_dir is not None else DEFAULT_WEB_DIR
    # Use precomputed bundles by default only for production (no injected test stub).
    if precomputed_dir is not None:
        resolved_precomputed_dir: Path | None = Path(precomputed_dir)
    elif client is None:
        resolved_precomputed_dir = DEFAULT_PRECOMPUTED_DIR
    else:
        resolved_precomputed_dir = None

    precomputed_lock = threading.Lock()
    precomputed_catalogs_loaded = False
    precomputed_catalogs: dict[str, dict[str, Any]] = {}
    precomputed_session_years: dict[int, int] = {}
    precomputed_drivers_loaded = False
    precomputed_drivers: dict[str, list[dict[str, Any]]] = {}

    def _get_precomputed_catalog(year: int) -> dict[str, Any] | None:
        nonlocal precomputed_catalogs_loaded, precomputed_catalogs, precomputed_session_years
        if resolved_precomputed_dir is None:
            return None
        with precomputed_lock:
            if not precomputed_catalogs_loaded:
                bundle = _load_precomputed_json_gz(
                    resolved_precomputed_dir / "catalogs.json.gz",
                    CACHE_SCHEMA_VERSION,
                )
                years_map = bundle.get("years") if isinstance(bundle, dict) else None
                if isinstance(years_map, dict):
                    precomputed_catalogs = years_map
                    for yr_str, yr_payload in years_map.items():
                        if not isinstance(yr_payload, dict):
                            continue
                        try:
                            yr_int = int(yr_str)
                        except (TypeError, ValueError):
                            continue
                        for ev in yr_payload.get("events", []):
                            if not isinstance(ev, dict):
                                continue
                            for sess in ev.get("sessions", []):
                                if isinstance(sess, dict) and sess.get("session_key") is not None:
                                    precomputed_session_years[int(sess["session_key"])] = yr_int
                precomputed_catalogs_loaded = True
            payload = precomputed_catalogs.get(str(int(year)))
            return payload if isinstance(payload, dict) else None

    def _get_precomputed_session_year(session_key: int) -> int | None:
        if resolved_precomputed_dir is None:
            return None
        if not precomputed_catalogs_loaded:
            # Trigger lazy catalog bundle load to populate session_key -> year index.
            _get_precomputed_catalog(2023)
        with precomputed_lock:
            return precomputed_session_years.get(int(session_key))

    def _get_precomputed_drivers(session_key: int) -> list[dict[str, Any]] | None:
        nonlocal precomputed_drivers_loaded, precomputed_drivers
        if resolved_precomputed_dir is None:
            return None
        with precomputed_lock:
            if not precomputed_drivers_loaded:
                bundle = _load_precomputed_json_gz(
                    resolved_precomputed_dir / "drivers.json.gz",
                    CACHE_SCHEMA_VERSION,
                )
                sessions_map = bundle.get("sessions") if isinstance(bundle, dict) else None
                if isinstance(sessions_map, dict):
                    precomputed_drivers = sessions_map
                precomputed_drivers_loaded = True
            roster = precomputed_drivers.get(str(int(session_key)))
            return roster if isinstance(roster, list) else None

    is_vercel = bool(os.environ.get("VERCEL"))
    application = FastAPI(
        title="PitWall Tempo API",
        description="F1 Race Pace, Tyre Degradation & Distance-Aligned Telemetry API (OpenF1)",
        version="1.0.0",
        docs_url=None if is_vercel else "/docs",
        redoc_url=None if is_vercel else "/redoc",
        openapi_url=None if is_vercel else "/openapi.json",
    )

    # NOTE: In-memory rate limiter is per-instance (no shared Redis/WAF backend).
    rate_limit_max = 120
    rate_limit_window_s = 60.0
    rate_buckets: OrderedDict[str, list[float]] = OrderedDict()

    csp_header = (
        "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
        "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    )

    def _apply_security_headers(resp: Any) -> None:
        resp.headers["Content-Security-Policy"] = csp_header
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"

    @application.middleware("http")
    async def add_security_headers(request: Request, call_next):
        if request.url.path.startswith("/api/"):
            client_ip = _extract_client_ip(request)
            now = time.monotonic()
            cutoff = now - rate_limit_window_s
            if len(rate_buckets) > MAX_RATE_BUCKETS:
                stale_ips = [ip for ip, ts_list in rate_buckets.items() if not any(t > cutoff for t in ts_list)]
                for ip in stale_ips:
                    rate_buckets.pop(ip, None)
                while len(rate_buckets) > MAX_RATE_BUCKETS:
                    rate_buckets.popitem(last=False)
            hits = [t for t in rate_buckets.get(client_ip, []) if t > cutoff]
            if len(hits) >= rate_limit_max:
                rate_buckets[client_ip] = hits
                rate_buckets.move_to_end(client_ip)
                retry_after = max(1, int(rate_limit_window_s - (now - hits[0])))
                resp_429 = JSONResponse(
                    status_code=429,
                    content={"detail": "Rate limit exceeded. Please wait before retrying."},
                    headers={
                        "Retry-After": str(retry_after),
                        "Cache-Control": "no-store",
                        "CDN-Cache-Control": "no-store",
                        "Vercel-CDN-Cache-Control": "no-store",
                    },
                )
                _apply_security_headers(resp_429)
                return resp_429
            hits.append(now)
            rate_buckets[client_ip] = hits
            rate_buckets.move_to_end(client_ip)

        response = await call_next(request)
        _apply_security_headers(response)
        req_path = request.url.path
        if req_path == "/" or req_path.endswith(".html") or req_path.endswith(".js") or req_path.endswith(".css"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    @application.exception_handler(requests.Timeout)
    async def upstream_timeout_handler(request: Request, exc: requests.Timeout) -> JSONResponse:
        return JSONResponse(
            status_code=504,
            content={"detail": "Upstream data source timed out — please retry"},
            headers={
                "Cache-Control": "no-store",
                "CDN-Cache-Control": "no-store",
                "Vercel-CDN-Cache-Control": "no-store",
            },
        )

    @application.exception_handler(requests.RequestException)
    async def upstream_http_error_handler(request: Request, exc: requests.RequestException) -> JSONResponse:
        resp = getattr(exc, "response", None)
        if resp is not None and getattr(resp, "status_code", None) == 429:
            headers: dict[str, str] = {
                "Cache-Control": "no-store",
                "CDN-Cache-Control": "no-store",
                "Vercel-CDN-Cache-Control": "no-store",
            }
            retry_after = resp.headers.get("Retry-After") if getattr(resp, "headers", None) else None
            if retry_after:
                headers["Retry-After"] = str(retry_after)
            return JSONResponse(
                status_code=429,
                content={"detail": "Upstream data source rate-limited — please retry"},
                headers=headers,
            )
        return JSONResponse(
            status_code=502,
            content={"detail": "Upstream data source unavailable"},
            headers={
                "Cache-Control": "no-store",
                "CDN-Cache-Control": "no-store",
                "Vercel-CDN-Cache-Control": "no-store",
            },
        )

    api_cache_headers = {
        "Cache-Control": "public, max-age=300, s-maxage=3600",
        "CDN-Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
        "Vercel-CDN-Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    }

    historical_api_cache_headers = {
        "Cache-Control": "public, max-age=300, s-maxage=3600",
        "CDN-Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800",
        "Vercel-CDN-Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800",
    }

    def _cache_headers_for_year(year: int | None) -> dict[str, str]:
        if year is not None and int(year) < datetime.now(timezone.utc).year:
            return historical_api_cache_headers
        return api_cache_headers

    def _cache_headers_for_session(session_meta: dict[str, Any] | None) -> dict[str, str]:
        if isinstance(session_meta, dict):
            for key in ("date_end", "date_start"):
                raw_dt = session_meta.get(key)
                if raw_dt:
                    try:
                        parsed = datetime.fromisoformat(str(raw_dt).replace("Z", "+00:00"))
                        return _cache_headers_for_year(parsed.year)
                    except ValueError:
                        continue
            raw_year = session_meta.get("year")
            if raw_year is not None:
                try:
                    return _cache_headers_for_year(int(raw_year))
                except (TypeError, ValueError):
                    pass
        return api_cache_headers

    response_cache_lock = threading.Lock()
    response_cache: OrderedDict[tuple[Any, ...], tuple[float, dict[str, Any], dict[str, str]]] = OrderedDict()
    endpoint_flights_lock = threading.Lock()
    endpoint_flights: dict[tuple[Any, ...], _EndpointFlight] = {}

    def _run_endpoint_single_flight(
        key: tuple[Any, ...],
        builder,
    ) -> tuple[dict[str, Any], dict[str, str]]:
        """Deduplicate concurrent identical endpoint misses so only one build hits upstream."""
        cached = _response_cache_get(key)
        if cached is not None:
            return cached
        is_leader = False
        with endpoint_flights_lock:
            cached = _response_cache_get(key)
            if cached is not None:
                return cached
            flight = endpoint_flights.get(key)
            if flight is None:
                flight = _EndpointFlight()
                endpoint_flights[key] = flight
                is_leader = True
        if not is_leader:
            flight.event.wait()
            if flight.error is not None:
                raise flight.error
            assert flight.result is not None
            return flight.result
        try:
            content, headers = builder()
            _response_cache_put(key, content, headers)
            flight.result = (content, headers)
            return content, headers
        except BaseException as exc:
            flight.error = exc
            raise
        finally:
            with endpoint_flights_lock:
                endpoint_flights.pop(key, None)
            flight.event.set()

    def _response_cache_get(key: tuple[Any, ...]) -> tuple[dict[str, Any], dict[str, str]] | None:
        with response_cache_lock:
            entry = response_cache.get(key)
            if entry is None:
                return None
            expires_at, content, headers = entry
            if time.monotonic() >= expires_at:
                response_cache.pop(key, None)
                return None
            response_cache.move_to_end(key)
            return (content, headers)

    def _response_cache_put(
        key: tuple[Any, ...],
        content: dict[str, Any],
        headers: dict[str, str],
        ttl_s: float = 300.0,
    ) -> None:
        if headers.get("Cache-Control") == "no-store" or headers.get("CDN-Cache-Control") == "no-store":
            return
        expires_at = time.monotonic() + max(1.0, float(ttl_s))
        with response_cache_lock:
            response_cache[key] = (expires_at, content, headers)
            response_cache.move_to_end(key)
            while len(response_cache) > RESPONSE_CACHE_MAX_ENTRIES:
                response_cache.popitem(last=False)

    no_store_headers = {
        "Cache-Control": "no-store",
        "CDN-Cache-Control": "no-store",
        "Vercel-CDN-Cache-Control": "no-store",
    }

    @application.get("/api/version")
    def get_version() -> JSONResponse:
        return JSONResponse(
            content=_resolve_deployment_identity(),
            headers=no_store_headers,
        )

    @application.get("/api/catalog")
    def get_catalog(
        year: int = Query(2023, ge=2023, le=2030),
        match_event: str | None = Query(None, max_length=120, description="Optional event_slug/country/circuit to preserve across seasons"),
        match_session: str | None = Query(None, max_length=120, description="Optional session_slug/name/type to preserve across seasons"),
    ) -> JSONResponse:
        cache_key = (CACHE_SCHEMA_VERSION, "catalog", int(year), match_event or "", match_session or "")
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        precomp = _get_precomputed_catalog(year)
        if precomp is not None:
            payload = dict(precomp)
            if match_event is not None or match_session is not None:
                payload["resolution"] = _resolve_catalog_match(
                    payload.get("events", []), year, match_event, match_session
                )
            sanitized = sanitize_records(payload)
            headers = _cache_headers_for_year(year)
            _response_cache_put(cache_key, sanitized, headers)
            return JSONResponse(content=sanitized, headers=headers)
        sessions = api_client.get_sessions_for_year(year) or []
        meetings: dict[int, dict[str, Any]] = {}
        seen_session_keys: dict[int, set[int]] = {}

        for sess in sessions:
            if sess.get("is_cancelled"):
                continue
            if sess.get("meeting_key") is None or sess.get("session_key") is None:
                continue
            m_key = int(sess["meeting_key"])
            s_key = int(sess["session_key"])
            country_name = str(sess.get("country_name") or "")
            location = str(sess.get("location") or "")
            circuit_short = str(sess.get("circuit_short_name") or "")
            # Filter out broken OpenF1 placeholder entries (e.g. 2026 Bahrain -> Kuala Lumpur)
            if country_name.strip().lower() == "bahrain" and "kuala lumpur" in f"{location} {circuit_short}".lower():
                continue

            if m_key not in meetings:
                raw_meeting_name = str(sess.get("meeting_name") or "").strip()
                meeting_name = raw_meeting_name or country_name
                event_slug = _slugify(circuit_short or country_name or location)
                meetings[m_key] = {
                    "meeting_key": m_key,
                    "meeting_name": meeting_name,
                    "_has_explicit_meeting_name": bool(raw_meeting_name),
                    "country_name": country_name,
                    "location": location,
                    "circuit_short_name": circuit_short,
                    "circuit_key": int(sess["circuit_key"]) if sess.get("circuit_key") is not None else None,
                    "event_slug": event_slug,
                    "sessions": [],
                }
                seen_session_keys[m_key] = set()
            if s_key in seen_session_keys[m_key]:
                continue
            seen_session_keys[m_key].add(s_key)
            sess_name = str(sess.get("session_name") or "")
            sess_type = str(sess.get("session_type") or sess_name)
            sess_category, sess_is_testing = _classify_session(sess_type, sess_name)
            meetings[m_key]["sessions"].append(
                {
                    "session_key": s_key,
                    "session_name": sess_name,
                    "session_type": sess_type,
                    "session_category": sess_category,
                    "is_testing": sess_is_testing,
                    "session_slug": _slugify(sess_name or sess_type),
                    "date_start": str(sess.get("date_start") or ""),
                }
            )

        events: list[dict[str, Any]] = []
        for event in meetings.values():
            event["sessions"].sort(key=lambda s: (s["date_start"], s["session_key"]))
            has_explicit_name = bool(event.pop("_has_explicit_meeting_name", False))
            ev_sessions = event["sessions"]
            ev_is_testing = bool(ev_sessions) and all(s["is_testing"] for s in ev_sessions)
            ev_has_race = any(s["session_category"] == "race" for s in ev_sessions)
            event["is_testing"] = ev_is_testing
            event["has_race"] = ev_has_race
            event["date_start"] = ev_sessions[0]["date_start"] if ev_sessions else ""
            if ev_is_testing:
                if not has_explicit_name and event["meeting_name"]:
                    event["meeting_name"] = f"{event['meeting_name']} Testing"
                if event["event_slug"] and not event["event_slug"].endswith("-testing"):
                    event["event_slug"] = f"{event['event_slug']}-testing"
            events.append(event)

        events.sort(
            key=lambda ev: (
                ev["sessions"][0]["date_start"] if ev["sessions"] else "",
                ev["meeting_key"],
            )
        )

        payload: dict[str, Any] = {
            "year": int(year),
            "has_events": bool(events),
            "gp_count": sum(1 for ev in events if not ev["is_testing"]),
            "events": events,
        }

        if match_event is not None or match_session is not None:
            payload["resolution"] = _resolve_catalog_match(events, year, match_event, match_session)

        sanitized = sanitize_records(payload)
        if events:
            headers = _cache_headers_for_year(year)
            _response_cache_put(cache_key, sanitized, headers)
        else:
            headers = no_store_headers
        return JSONResponse(
            content=sanitized,
            headers=headers,
        )

    @application.get("/api/sessions/{session_key}/drivers")
    def get_session_drivers(session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY)) -> JSONResponse:
        cache_key = (CACHE_SCHEMA_VERSION, "drivers", int(session_key))
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        precomp_drivers = _get_precomputed_drivers(session_key)
        if precomp_drivers is not None:
            sess_year = _get_precomputed_session_year(session_key)
            headers = _cache_headers_for_year(sess_year) if precomp_drivers else no_store_headers
            sanitized = sanitize_records({"session_key": int(session_key), "drivers": precomp_drivers})
            if precomp_drivers:
                _response_cache_put(cache_key, sanitized, headers)
            return JSONResponse(content=sanitized, headers=headers)
        drivers = _build_session_drivers(api_client, session_key)
        sanitized = sanitize_records({"session_key": int(session_key), "drivers": drivers})
        headers = api_cache_headers if drivers else no_store_headers
        if drivers:
            _response_cache_put(cache_key, sanitized, headers)
        return JSONResponse(
            content=sanitized,
            headers=headers,
        )

    @application.get("/api/sessions/{session_key}/top-drivers")
    def get_session_top_drivers(
        session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY),
        limit: int = Query(2, ge=1, le=6),
    ) -> JSONResponse:
        cache_key = (CACHE_SCHEMA_VERSION, "top-drivers", int(session_key), int(limit))
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        top_drivers = _compute_top_drivers(api_client, session_key, limit=limit)
        sanitized = sanitize_records(
            {
                "session_key": int(session_key),
                "driver_numbers": [int(d["driver_number"]) for d in top_drivers],
                "drivers": top_drivers,
            }
        )
        headers = api_cache_headers if top_drivers else no_store_headers
        if top_drivers:
            _response_cache_put(cache_key, sanitized, headers)
        return JSONResponse(
            content=sanitized,
            headers=headers,
        )

    @application.get("/api/sessions/{session_key}/analysis")
    def get_session_analysis(
        session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY),
        drivers: str | None = Query(None, max_length=128, description="Comma-separated driver numbers, e.g. 14,55"),
        fuel_effect: float = Query(0.06, ge=0.0, le=0.5),
        iqr_k: float = Query(1.5, gt=0.0, le=10.0),
        pit_loss: float = Query(23.0, ge=0.0, le=120.0),
    ) -> JSONResponse:
        cache_key = (
            CACHE_SCHEMA_VERSION,
            "analysis",
            int(session_key),
            _canonical_drivers_key(drivers),
            round(float(fuel_effect), 6),
            round(float(iqr_k), 6),
            round(float(pit_loss), 6),
        )
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        roster = _build_session_drivers(api_client, session_key)
        roster_by_num = {int(d["driver_number"]): d for d in roster}
        driver_numbers = _resolve_session_driver_numbers(api_client, session_key, drivers, roster)

        session_meta = _get_session_meta(api_client, session_key)
        session_type = str(session_meta.get("session_type") or session_meta.get("session_name") or "Race")
        session_name = str(session_meta.get("session_name") or session_type)
        is_race = _is_race_session(session_type, session_name)

        analysis_degraded = False
        try:
            race_control = api_client.get_race_control(session_key) or []
        except requests.RequestException:
            race_control = []
            analysis_degraded = True
        neutralized_set = get_neutralized_laps(race_control) if is_race else set()
        neutralized_list = sorted(int(lap) for lap in neutralized_set)
        effective_fuel_effect = float(fuel_effect) if is_race else 0.0

        selected_drivers_meta: list[dict[str, Any]] = []
        frames: list[pd.DataFrame] = []

        for drv_num in driver_numbers:
            meta = roster_by_num.get(
                drv_num,
                {
                    "driver_number": drv_num,
                    "driver_code": str(drv_num),
                    "full_name": str(drv_num),
                    "team_name": "Unknown Team",
                    "team_colour": FALLBACK_TEAM_COLOUR,
                    "is_secondary_teammate": False,
                },
            )
            selected_drivers_meta.append(meta)

            df_drv = build_driver_laps(
                api_client,
                session_key,
                drv_num,
                {
                    "name_acronym": meta["driver_code"],
                    "full_name": meta["full_name"],
                    "team_name": meta["team_name"],
                    "team_colour": meta["team_colour"],
                },
            )
            if df_drv.empty:
                continue
            df_drv["is_secondary_teammate"] = bool(meta["is_secondary_teammate"])
            frames.append(df_drv)

        if not frames:
            session_distance = _resolve_session_distance(api_client, session_key, is_race)
            lap_totals = resolve_lap_totals(
                is_race=is_race,
                comparison_total_laps=0,
                session_distance=session_distance,
            )
            empty_payload = {
                "session_key": int(session_key),
                "session_type": session_type,
                "session_name": session_name,
                "is_race_session": is_race,
                **lap_totals,
                "fuel_effect": effective_fuel_effect,
                "pit_loss": float(pit_loss) if is_race else 0.0,
                "neutralized_laps": neutralized_list,
                "cleaning_summary": {"total": 0, "clean": 0, "excluded": 0},
                "drivers": selected_drivers_meta,
                "fastest_clean_laps": [],
                "headline": {
                    "leader_code": None,
                    "leader_lap_s": None,
                    "trailer_code": None,
                    "trailer_lap_s": None,
                    "gap_s": None,
                },
                "laps": [],
                "degradation": [],
                "ideal_laps": [],
                "pit_crossovers": [],
            }
            return JSONResponse(content=sanitize_records(empty_payload), headers=no_store_headers)

        df_all = pd.concat(frames, ignore_index=True)
        for sec_col in ("duration_sector_1", "duration_sector_2", "duration_sector_3"):
            if sec_col not in df_all.columns:
                df_all[sec_col] = None

        laps_by_drv_for_del: dict[int, list[dict[str, Any]]] = {}
        for drv_num, grp in df_all.groupby("driver_number", sort=False):
            laps_by_drv_for_del[int(drv_num)] = grp[["lap_number", "lap_duration"]].to_dict(orient="records")
        deleted_by_drv = get_deleted_laps_by_driver(race_control, laps_by_driver=laps_by_drv_for_del)
        df_all = clean_laps(
            df_all,
            neutralized_laps=neutralized_set,
            iqr_k=iqr_k,
            is_race=is_race,
            deleted_laps_by_driver=deleted_by_drv,
        )
        timed_mask = df_all["lap_duration"].notna() & (pd.to_numeric(df_all["lap_duration"], errors="coerce") > 0)
        timed_lap_nums = df_all.loc[timed_mask, "lap_number"].dropna()
        comparison_total_laps = int(timed_lap_nums.max()) if not timed_lap_nums.empty else 0
        session_distance = _resolve_session_distance(api_client, session_key, is_race)
        lap_totals = resolve_lap_totals(
            is_race=is_race,
            comparison_total_laps=comparison_total_laps,
            session_distance=session_distance,
        )
        total_laps = int(lap_totals["total_laps"])
        df_all = apply_fuel_correction(
            df_all,
            total_laps=total_laps,
            fuel_effect_s_per_lap=effective_fuel_effect,
        )
        if is_race:
            df_all = compute_race_trace(df_all)
        else:
            df_all["cumulative_time_s"] = None
            df_all["race_trace_delta_s"] = None

        reason_counts = {
            str(reason): int(count)
            for reason, count in df_all["exclude_reason"].value_counts().to_dict().items()
        }
        cleaning_summary: dict[str, int] = {
            "total": int(len(df_all)),
            "clean": int(df_all["is_clean"].sum()),
            "excluded": int((~df_all["is_clean"]).sum()),
            **reason_counts,
        }

        if is_race:
            deg_raw = fit_degradation(df_all, y_col="lap_duration")
            deg_fuel = fit_degradation(df_all, y_col="lap_duration_fuel_corrected")
            if not deg_raw.empty and not deg_fuel.empty:
                merged_deg = deg_raw[
                    [
                        "driver_code",
                        "stint_number",
                        "compound",
                        "n_clean_laps",
                        "tyre_age_min",
                        "tyre_age_max",
                        "deg_s_per_lap",
                        "intercept_s",
                        "r_squared",
                    ]
                ].merge(
                    deg_fuel[
                        [
                            "driver_code",
                            "stint_number",
                            "compound",
                            "deg_s_per_lap",
                            "intercept_s",
                            "r_squared",
                        ]
                    ],
                    on=["driver_code", "stint_number", "compound"],
                    suffixes=("_raw", "_fuel"),
                )
                degradation_records = sanitize_records(merged_deg.to_dict(orient="records"))
            else:
                degradation_records = []
        else:
            degradation_records = []

        ideal_laps = compute_ideal_laps(df_all)
        pit_crossovers = (
            _compute_pit_crossovers(df_all, degradation_records, pit_loss_s=pit_loss)
            if is_race
            else []
        )
        fastest_clean_laps, headline = _compute_fastest_clean_summary(df_all, selected_drivers_meta)

        available_cols = [col for col in LAP_OUTPUT_COLUMNS if col in df_all.columns]
        raw_lap_records = sanitize_records(df_all[available_cols].to_dict(orient="records"))
        for rec in raw_lap_records:
            for int_field in ("driver_number", "lap_number", "stint_number", "tyre_age"):
                if rec.get(int_field) is not None:
                    rec[int_field] = int(round(rec[int_field]))

        payload = {
            "session_key": int(session_key),
            "session_type": session_type,
            "session_name": session_name,
            "is_race_session": is_race,
            **lap_totals,
            "fuel_effect": effective_fuel_effect,
            "pit_loss": float(pit_loss) if is_race else 0.0,
            "neutralized_laps": neutralized_list,
            "cleaning_summary": cleaning_summary,
            "drivers": selected_drivers_meta,
            "fastest_clean_laps": fastest_clean_laps,
            "headline": headline,
            "laps": raw_lap_records,
            "degradation": degradation_records,
            "ideal_laps": ideal_laps,
            "pit_crossovers": pit_crossovers,
        }
        sanitized = sanitize_records(payload)
        if analysis_degraded or not raw_lap_records:
            headers = {**no_store_headers, "X-Cache-Degraded": "1"}
        else:
            headers = _cache_headers_for_session(session_meta)
            _response_cache_put(cache_key, sanitized, headers)
        return JSONResponse(content=sanitized, headers=headers)

    @application.get("/api/sessions/{session_key}/telemetry")
    def get_session_telemetry(
        session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY),
        laps: str = Query(..., max_length=128, description="Comma-separated driver:lap pairs, e.g. 14:36,55:37"),
    ) -> JSONResponse:
        cache_key = (CACHE_SCHEMA_VERSION, "telemetry", int(session_key), _canonical_laps_key(laps))
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        lap_pairs = _parse_lap_pairs(laps)
        unique_drivers = {drv_num for drv_num, _ in lap_pairs}
        if len(unique_drivers) > 2:
            raise HTTPException(
                status_code=400,
                detail="Maximum 2 drivers can be compared at once.",
            )
        roster = _build_session_drivers(api_client, session_key)
        roster_by_num = {int(d["driver_number"]): d for d in roster}
        unknown_drivers = sorted({drv_num for drv_num, _ in lap_pairs if drv_num not in roster_by_num})
        if unknown_drivers:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown driver number(s) for session {session_key}: {', '.join(map(str, unknown_drivers))}",
            )

        laps_cache: dict[int, list[dict[str, Any]]] = {}
        stints_cache: dict[int, list[dict[str, Any]]] = {}
        aligned_laps: list[dict[str, Any]] = []

        for drv_num, lap_num in lap_pairs:
            if drv_num not in laps_cache:
                laps_cache[drv_num] = api_client.get_laps(session_key, drv_num) or []
            if drv_num not in stints_cache:
                stints_cache[drv_num] = api_client.get_stints(session_key, drv_num) or []

            drv_lap_nums = [
                int(row["lap_number"])
                for row in laps_cache[drv_num]
                if row.get("lap_number") is not None
            ]
            max_drv_lap = max(drv_lap_nums) if drv_lap_nums else 0
            if max_drv_lap > 0 and lap_num > max_drv_lap:
                raise HTTPException(
                    status_code=400,
                    detail=f"Lap {lap_num} exceeds available session laps ({max_drv_lap}) for driver {drv_num}.",
                )

            lap_entry = next(
                (
                    row
                    for row in laps_cache[drv_num]
                    if row.get("lap_number") is not None and int(row["lap_number"]) == lap_num
                ),
                None,
            )
            if lap_entry is None:
                continue

            date_start_raw = lap_entry.get("date_start")
            lap_duration_raw = lap_entry.get("lap_duration")
            if not date_start_raw or lap_duration_raw is None:
                continue

            try:
                lap_duration_s = float(lap_duration_raw)
            except (TypeError, ValueError):
                continue
            if math.isnan(lap_duration_s) or math.isinf(lap_duration_s) or lap_duration_s <= 0.0:
                continue

            date_start_str = str(date_start_raw)
            try:
                dt_start = datetime.fromisoformat(date_start_str.replace("Z", "+00:00"))
            except ValueError:
                continue

            date_end_str = (dt_start + timedelta(seconds=lap_duration_s + 1.5)).isoformat()
            car_data = api_client.get_car_data_window(
                session_key, drv_num, date_start_str, date_end_str
            )
            location_data = api_client.get_location_window(
                session_key, drv_num, date_start_str, date_end_str
            )

            aligned = align_lap_telemetry(
                car_data=car_data,
                location_data=location_data,
                lap_duration_s=lap_duration_s,
                lap_start_iso=date_start_str,
            )
            if aligned is None:
                continue

            drv_meta = roster_by_num.get(
                drv_num,
                {
                    "driver_number": drv_num,
                    "driver_code": str(drv_num),
                    "full_name": str(drv_num),
                    "team_name": "Unknown Team",
                    "team_colour": FALLBACK_TEAM_COLOUR,
                    "is_secondary_teammate": False,
                },
            )
            compound = _resolve_compound_for_lap(stints_cache[drv_num], lap_num)

            sector_boundaries_pct: list[float] | None = None
            s1_raw = lap_entry.get("duration_sector_1")
            s2_raw = lap_entry.get("duration_sector_2")
            s3_raw = lap_entry.get("duration_sector_3")
            if s1_raw is not None and s2_raw is not None and s3_raw is not None:
                try:
                    s1_f, s2_f, s3_f = float(s1_raw), float(s2_raw), float(s3_raw)
                    if s1_f > 0 and s2_f > 0 and s3_f > 0:
                        el_list = aligned.get("elapsed_s") or []
                        dp_list = aligned.get("distance_pct") or []
                        if len(el_list) >= 2 and len(el_list) == len(dp_list):
                            def _interp_pct(target_t: float) -> float:
                                if target_t <= el_list[0]:
                                    return float(dp_list[0])
                                if target_t >= el_list[-1]:
                                    return float(dp_list[-1])
                                for k in range(len(el_list) - 1):
                                    t0, t1 = float(el_list[k]), float(el_list[k + 1])
                                    if t0 <= target_t <= t1 and t1 > t0:
                                        frac = (target_t - t0) / (t1 - t0)
                                        return float(dp_list[k]) + frac * (float(dp_list[k + 1]) - float(dp_list[k]))
                                return 100.0 * (target_t / (s1_f + s2_f + s3_f))
                            b1 = round(_interp_pct(s1_f), 2)
                            b2 = round(_interp_pct(s1_f + s2_f), 2)
                        else:
                            tot_s = s1_f + s2_f + s3_f
                            b1 = round(100.0 * s1_f / tot_s, 2)
                            b2 = round(100.0 * (s1_f + s2_f) / tot_s, 2)
                        if 0.0 < b1 < b2 < 100.0:
                            sector_boundaries_pct = [b1, b2]
                except (TypeError, ValueError):
                    sector_boundaries_pct = None

            aligned_laps.append(
                {
                    "lap_id": f"{drv_num}:{lap_num}",
                    "driver_number": int(drv_num),
                    "driver_code": drv_meta["driver_code"],
                    "team_colour": drv_meta["team_colour"],
                    "is_secondary_teammate": bool(drv_meta["is_secondary_teammate"]),
                    "lap_number": int(lap_num),
                    "compound": compound,
                    "lap_duration_s": lap_duration_s,
                    "sector_boundaries_pct": sector_boundaries_pct,
                    **aligned,
                }
            )

        compared = compare_telemetry_laps(aligned_laps)
        ref_id = compared.get("reference_lap_id")
        ref_aligned = next((l for l in aligned_laps if str(l.get("lap_id")) == str(ref_id)), aligned_laps[0] if aligned_laps else None)
        if ref_aligned and ref_aligned.get("sector_boundaries_pct"):
            compared["sector_boundaries_pct"] = ref_aligned["sector_boundaries_pct"]
        sanitized = sanitize_records({"session_key": int(session_key), **compared})
        _response_cache_put(cache_key, sanitized, api_cache_headers)
        return JSONResponse(
            content=sanitized,
            headers=api_cache_headers,
        )

    @application.get("/api/sessions/{session_key}/lap-index")
    def get_session_lap_index(
        session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY),
        drivers: str | None = Query(None, max_length=128, description="Comma-separated driver numbers (max 2), e.g. 14,55"),
        v: str | None = Query(None, max_length=16, description="Optional replay schema version for CDN cache keying"),
    ) -> JSONResponse:
        _validate_cache_version_param(v)
        cache_key = (REPLAY_SCHEMA_VERSION, "lap-index", int(session_key), _canonical_drivers_key(drivers))
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])

        def _build_lap_index() -> tuple[dict[str, Any], dict[str, str]]:
            roster = _build_session_drivers(api_client, session_key)
            roster_by_num = {int(d["driver_number"]): d for d in roster}
            driver_numbers = _resolve_session_driver_numbers(api_client, session_key, drivers, roster)

            session_meta = _get_session_meta(api_client, session_key)
            session_type = str(session_meta.get("session_type") or session_meta.get("session_name") or "Race")
            session_name = str(session_meta.get("session_name") or session_type)
            is_race = _is_race_session(session_type, session_name)
            index_degraded = False
            try:
                race_control = api_client.get_race_control(session_key) or []
            except requests.RequestException:
                race_control = []
                index_degraded = True

            comparison_total_laps = 0
            laps_by_drv: dict[int, dict[int, dict[str, Any]]] = {}
            stints_by_drv: dict[int, list[dict[str, Any]]] = {}
            pit_by_drv: dict[int, list[dict[str, Any]]] = {}
            corroborated_pit_laps_by_drv: dict[int, set[int]] = {}
            successful_laps_fetches = 0
            last_laps_exc: requests.RequestException | None = None

            for drv_num in driver_numbers:
                try:
                    drv_laps = api_client.get_laps(session_key, drv_num) or []
                    successful_laps_fetches += 1
                except requests.RequestException as exc:
                    last_laps_exc = exc
                    drv_laps = []
                    index_degraded = True
                try:
                    stints_by_drv[drv_num] = api_client.get_stints(session_key, drv_num) or []
                except requests.RequestException:
                    stints_by_drv[drv_num] = []
                    index_degraded = True
                if hasattr(api_client, "get_pit"):
                    try:
                        pit_by_drv[drv_num] = api_client.get_pit(session_key, drv_num) or []
                    except requests.RequestException:
                        pit_by_drv[drv_num] = []
                        index_degraded = True
                else:
                    pit_by_drv[drv_num] = []
                drv_map: dict[int, dict[str, Any]] = {}
                for row in drv_laps:
                    raw_lap_num = row.get("lap_number")
                    if raw_lap_num is None:
                        continue
                    lap_num = int(raw_lap_num)
                    if lap_num >= 1:
                        drv_map[lap_num] = row
                        comparison_total_laps = max(comparison_total_laps, lap_num)
                laps_by_drv[drv_num] = drv_map
                transitions = get_corroborated_pit_transitions(
                    stints=stints_by_drv[drv_num],
                    laps=drv_laps,
                    pit_records=pit_by_drv[drv_num],
                )
                pit_set = {int(t["pit_lap"]) for t in transitions} | {int(t["out_lap"]) for t in transitions}
                corroborated_pit_laps_by_drv[drv_num] = pit_set

            if driver_numbers and successful_laps_fetches == 0 and last_laps_exc is not None:
                raise last_laps_exc

            laps_lookup_idx = {int(dn): list(m.values()) for dn, m in laps_by_drv.items()}
            laps_out: list[dict[str, Any]] = []
            for lap_num in range(1, comparison_total_laps + 1):
                rc_flags = get_race_control_lap_flags(
                    race_control,
                    lap_num,
                    driver_numbers,
                    laps_by_driver=laps_lookup_idx,
                )
                any_pit = False
                any_missing_telemetry = False
                any_deleted = bool(rc_flags["deleted"])
                driver_entries: list[dict[str, Any]] = []
                valid_times: list[float] = []

                for drv_num in driver_numbers:
                    lap_entry = laps_by_drv[drv_num].get(lap_num)

                    if (
                        (lap_entry is not None and (bool(lap_entry.get("is_pit_out_lap")) or bool(lap_entry.get("is_pit_in_lap"))))
                        or lap_num in corroborated_pit_laps_by_drv.get(drv_num, set())
                    ):
                        any_pit = True

                    if lap_entry is not None and bool(lap_entry.get("is_deleted")):
                        any_deleted = True

                    lap_time: float | None = None
                    if lap_entry is not None:
                        lap_duration_raw = lap_entry.get("lap_duration")
                        if lap_duration_raw is not None:
                            try:
                                parsed_dur = float(lap_duration_raw)
                                if not math.isnan(parsed_dur) and not math.isinf(parsed_dur) and parsed_dur > 0.0:
                                    lap_time = round(parsed_dur, 3)
                            except (TypeError, ValueError):
                                lap_time = None

                    drv_missing = lap_entry is None or lap_time is None
                    if drv_missing or not lap_entry.get("date_start"):
                        any_missing_telemetry = True
                    if lap_time is not None:
                        valid_times.append(lap_time)

                    driver_entries.append(
                        {
                            "number": int(drv_num),
                            "lap_time": lap_time,
                            "missing": drv_missing,
                        }
                    )

                duration_s = round(max(valid_times), 3) if valid_times else 0.0
                laps_out.append(
                    {
                        "lap": lap_num,
                        "duration_s": duration_s,
                        "flags": {
                            "pit": any_pit,
                            "safety_car": bool(rc_flags["safety_car"]),
                            "vsc": bool(rc_flags["vsc"]),
                            "deleted": any_deleted,
                            "missing_telemetry": any_missing_telemetry,
                        },
                        "drivers": driver_entries,
                    }
                )

            while laps_out and laps_out[-1]["duration_s"] <= 0.0:
                laps_out.pop()
            comparison_total_laps = int(laps_out[-1]["lap"]) if laps_out else 0
            session_distance = _resolve_session_distance(api_client, session_key, is_race)
            lap_totals = resolve_lap_totals(
                is_race=is_race,
                comparison_total_laps=comparison_total_laps,
                session_distance=session_distance,
            )

            events = _build_replay_events(
                driver_numbers=driver_numbers,
                roster_by_num=roster_by_num,
                stints_by_drv=stints_by_drv,
                race_control=race_control,
                total_laps=int(lap_totals["total_laps"]),
                laps_by_drv=laps_by_drv,
                pit_by_drv=pit_by_drv,
            )

            payload = {
                **lap_totals,
                "session_type": session_type,
                "laps": laps_out,
                "events": events,
            }
            sanitized = sanitize_records(payload)
            if not laps_out or any(len(laps_by_drv.get(dn, {})) == 0 for dn in driver_numbers):
                index_degraded = True
            if index_degraded:
                headers = {
                    **no_store_headers,
                    "X-Cache-Schema": REPLAY_SCHEMA_VERSION,
                    "X-Cache-Degraded": "1",
                }
            else:
                headers = {**_cache_headers_for_session(session_meta), "X-Cache-Schema": REPLAY_SCHEMA_VERSION}
            return sanitized, headers

        sanitized, headers = _run_endpoint_single_flight(cache_key, _build_lap_index)
        return JSONResponse(content=sanitized, headers=headers)

    @application.get("/api/sessions/{session_key}/lap-replay")
    def get_session_lap_replay(
        session_key: int = PathParam(..., ge=1, le=_MAX_SESSION_KEY),
        drivers: str | None = Query(None, max_length=128, description="Comma-separated driver numbers (max 2), e.g. 14,55"),
        lap: int = Query(..., ge=1, le=500, description="Lap number to replay"),
        v: str | None = Query(None, max_length=16, description="Optional replay schema version for CDN cache keying"),
    ) -> JSONResponse:
        _validate_cache_version_param(v)
        cache_key = (REPLAY_SCHEMA_VERSION, "lap-replay", int(session_key), _canonical_drivers_key(drivers), int(lap))
        cached = _response_cache_get(cache_key)
        if cached is not None:
            return JSONResponse(content=cached[0], headers=cached[1])
        roster = _build_session_drivers(api_client, session_key)
        roster_by_num = {int(d["driver_number"]): d for d in roster}
        driver_numbers = _resolve_session_driver_numbers(api_client, session_key, drivers, roster)

        session_meta = _get_session_meta(api_client, session_key)
        session_type = str(session_meta.get("session_type") or session_meta.get("session_name") or "Race")
        session_name = str(session_meta.get("session_name") or session_type)
        is_race = _is_race_session(session_type, session_name)
        replay_laps_by_drv: dict[int, list[dict[str, Any]]] = {
            int(dn): (api_client.get_laps(session_key, dn) or [])
            for dn in driver_numbers
        }
        # Validate lap bounds BEFORE expensive race_control/position/stints/pit/car_data/location calls.
        comparison_total_laps = 0
        for drv_laps in replay_laps_by_drv.values():
            for row in drv_laps:
                raw_ln = row.get("lap_number")
                raw_dur = row.get("lap_duration")
                if raw_ln is None or raw_dur is None:
                    continue
                try:
                    if float(raw_dur) > 0:
                        comparison_total_laps = max(comparison_total_laps, int(raw_ln))
                except (TypeError, ValueError):
                    continue
        session_distance = _resolve_session_distance(api_client, session_key, is_race)
        lap_totals = resolve_lap_totals(
            is_race=is_race,
            comparison_total_laps=comparison_total_laps,
            session_distance=session_distance,
        )
        max_allowed_lap = max(
            int(lap_totals.get("total_laps") or 0),
            int(comparison_total_laps or 0),
        )
        if max_allowed_lap > 0 and lap > max_allowed_lap:
            raise HTTPException(
                status_code=422,
                detail=f"Lap {lap} exceeds available session laps ({max_allowed_lap}).",
            )

        race_control = api_client.get_race_control(session_key) or []
        rc_flags = get_race_control_lap_flags(
            race_control,
            lap,
            driver_numbers,
            laps_by_driver=replay_laps_by_drv,
        )

        any_pit = False
        any_missing_telemetry = False
        any_deleted = bool(rc_flags["deleted"])
        driver_payloads: list[dict[str, Any]] = []

        # Resolve true pre-lights starting grid order from OpenF1 /v1/position for Race/Sprint Lap 1.
        # Prefer latest row <= Lap 1 date_start (so Turn 1 overtakes never overwrite the standing grid);
        # fall back to earliest row <= date_start + 15s only for drivers with no pre-lights timestamp.
        # Never fabricate grid positions: if unavailable or upstream errors, leave grid_pos=None.
        grid_pos_by_drv: dict[int, int] = {}
        grid_source = "unavailable"
        if is_race and lap == 1 and hasattr(api_client, "get_positions"):
            lap1_starts: list[datetime] = []
            for dn in driver_numbers:
                l1_row = next(
                    (r for r in replay_laps_by_drv[int(dn)] if r.get("lap_number") is not None and int(r["lap_number"]) == 1),
                    None,
                )
                ds_raw = l1_row.get("date_start") if l1_row else None
                if ds_raw:
                    try:
                        lap1_starts.append(datetime.fromisoformat(str(ds_raw).replace("Z", "+00:00")))
                    except ValueError:
                        pass
            if lap1_starts:
                t_lights = min(lap1_starts)
                date_lte_str = (t_lights + timedelta(seconds=15.0)).isoformat()
                try:
                    pos_rows = api_client.get_positions(session_key, date_lte=date_lte_str) or []
                except Exception:
                    pos_rows = []
                pre_lights: dict[int, tuple[datetime, int]] = {}
                earliest_any: dict[int, tuple[datetime, int]] = {}
                for row in pos_rows:
                    raw_dn = row.get("driver_number")
                    raw_pos = row.get("position")
                    raw_dt = row.get("date")
                    if raw_dn is None or raw_pos is None or not raw_dt:
                        continue
                    try:
                        dn_int = int(raw_dn)
                        pos_int = int(raw_pos)
                        row_dt = datetime.fromisoformat(str(raw_dt).replace("Z", "+00:00"))
                    except (TypeError, ValueError):
                        continue
                    if pos_int < 1:
                        continue
                    if row_dt <= t_lights:
                        prev_pre = pre_lights.get(dn_int)
                        if prev_pre is None or row_dt > prev_pre[0]:
                            pre_lights[dn_int] = (row_dt, pos_int)
                    prev_any = earliest_any.get(dn_int)
                    if prev_any is None or row_dt < prev_any[0]:
                        earliest_any[dn_int] = (row_dt, pos_int)
                for dn_int, (_, pos_int) in earliest_any.items():
                    grid_pos_by_drv[dn_int] = pos_int
                for dn_int, (_, pos_int) in pre_lights.items():
                    grid_pos_by_drv[dn_int] = pos_int
                if all(int(dn) in grid_pos_by_drv for dn in driver_numbers):
                    grid_source = "openf1_position"

        for drv_num in driver_numbers:
            drv_meta = roster_by_num[drv_num]
            drv_laps = replay_laps_by_drv[int(drv_num)]
            drv_stints = api_client.get_stints(session_key, drv_num) or []
            drv_pits = api_client.get_pit(session_key, drv_num) or [] if hasattr(api_client, "get_pit") else []
            transitions = get_corroborated_pit_transitions(drv_stints, drv_laps, drv_pits)
            corroborated_pit_laps = {int(t["pit_lap"]) for t in transitions} | {int(t["out_lap"]) for t in transitions}

            timed_laps = [
                int(row["lap_number"])
                for row in drv_laps
                if row.get("lap_number") is not None
                and row.get("lap_duration") is not None
                and float(row["lap_duration"]) > 0
            ]
            if timed_laps:
                comparison_total_laps = max(comparison_total_laps, max(timed_laps))

            lap_entry = next(
                (
                    row
                    for row in drv_laps
                    if row.get("lap_number") is not None and int(row["lap_number"]) == lap
                ),
                None,
            )
            stint_info = _resolve_stint_for_lap(drv_stints, lap)

            if (
                (lap_entry is not None and (bool(lap_entry.get("is_pit_out_lap")) or bool(lap_entry.get("is_pit_in_lap"))))
                or lap in corroborated_pit_laps
            ):
                any_pit = True

            if lap_entry is not None and bool(lap_entry.get("is_deleted")):
                any_deleted = True

            lap_time: float | None = None
            samples: list[dict[str, Any]] = []
            drv_missing = True

            if lap_entry is not None:
                date_start_raw = lap_entry.get("date_start")
                lap_duration_raw = lap_entry.get("lap_duration")
                if lap_duration_raw is not None:
                    try:
                        parsed_dur = float(lap_duration_raw)
                        if not math.isnan(parsed_dur) and not math.isinf(parsed_dur) and parsed_dur > 0.0:
                            lap_time = round(parsed_dur, 3)
                    except (TypeError, ValueError):
                        lap_time = None

                if date_start_raw and lap_time is not None:
                    date_start_str = str(date_start_raw)
                    try:
                        dt_start = datetime.fromisoformat(date_start_str.replace("Z", "+00:00"))
                        date_end_str = (dt_start + timedelta(seconds=lap_time + 1.5)).isoformat()
                        car_data = api_client.get_car_data_window(
                            session_key, drv_num, date_start_str, date_end_str
                        )
                        location_data = api_client.get_location_window(
                            session_key, drv_num, date_start_str, date_end_str
                        )
                        samples, drv_missing = align_lap_replay_samples(
                            car_data=car_data or [],
                            location_data=location_data or [],
                            lap_duration_s=lap_time,
                            lap_start_iso=date_start_str,
                        )
                        samples, had_sanitized_missing = _sanitize_replay_samples(samples)
                        if had_sanitized_missing and sum(
                            1 for pt in samples if pt.get("x") is not None and pt.get("y") is not None
                        ) < 2:
                            drv_missing = True
                    except ValueError:
                        samples = []
                        drv_missing = True

            if drv_missing or not samples:
                any_missing_telemetry = True

            is_pit_out_lap_flag = bool(lap_entry.get("is_pit_out_lap")) if lap_entry is not None else False
            driver_payloads.append(
                {
                    "code": drv_meta["driver_code"],
                    "number": int(drv_num),
                    "team_colour": drv_meta["team_colour"],
                    "lap_time": lap_time,
                    "compound": stint_info["compound"],
                    "tyre_age": stint_info["tyre_age"],
                    "grid_pos": grid_pos_by_drv.get(int(drv_num)) if (is_race and lap == 1) else None,
                    "pit_lane_start": is_pit_out_lap_flag if (is_race and lap == 1) else False,
                    "samples": samples,
                }
            )

        # Generic Lap 1 pit-lane start detection (e.g. Brazil 2025 Sprint 9864 SAI):
        # if one driver is already moving at >= 20 km/h while the other is stationary (<= 5 km/h)
        # and separated by > 100 raw units, flag the moving car as pit_lane_start without modifying
        # coordinates, order, lap_time, or Laps 2+.
        if is_race and lap == 1 and len(driver_payloads) >= 2:
            for idx, drv in enumerate(driver_payloads):
                if drv["pit_lane_start"]:
                    continue
                s_drv = drv["samples"]
                if not s_drv:
                    continue
                spd_raw = s_drv[0].get("speed")
                x_raw = s_drv[0].get("x")
                y_raw = s_drv[0].get("y")
                if spd_raw is None or x_raw is None or y_raw is None:
                    continue
                try:
                    spd_drv = float(spd_raw)
                    x_drv = float(x_raw)
                    y_drv = float(y_raw)
                except (TypeError, ValueError):
                    continue
                if spd_drv < 20.0:
                    continue
                for jdx, other in enumerate(driver_payloads):
                    if jdx == idx:
                        continue
                    s_oth = other["samples"]
                    if not s_oth:
                        continue
                    o_spd_raw = s_oth[0].get("speed")
                    o_x_raw = s_oth[0].get("x")
                    o_y_raw = s_oth[0].get("y")
                    if o_spd_raw is None or o_x_raw is None or o_y_raw is None:
                        continue
                    try:
                        o_spd = float(o_spd_raw)
                        o_x = float(o_x_raw)
                        o_y = float(o_y_raw)
                    except (TypeError, ValueError):
                        continue
                    if o_spd <= 5.0 and math.hypot(x_drv - o_x, y_drv - o_y) > 100.0:
                        drv["pit_lane_start"] = True
                        break

        payload = {
            "lap": int(lap),
            **lap_totals,
            "session_type": session_type,
            "grid_source": grid_source if (is_race and lap == 1) else "not_applicable",
            "flags": {
                "pit": any_pit,
                "safety_car": bool(rc_flags["safety_car"]),
                "vsc": bool(rc_flags["vsc"]),
                "deleted": any_deleted,
                "missing_telemetry": any_missing_telemetry,
            },
            "drivers": driver_payloads,
        }
        sanitized = sanitize_records(payload)
        if any_missing_telemetry or not driver_payloads:
            headers = {
                **no_store_headers,
                "X-Cache-Schema": REPLAY_SCHEMA_VERSION,
                "X-Cache-Degraded": "1",
            }
        else:
            headers = {**_cache_headers_for_session(session_meta), "X-Cache-Schema": REPLAY_SCHEMA_VERSION}
            _response_cache_put(cache_key, sanitized, headers)
        return JSONResponse(content=sanitized, headers=headers)

    @application.get("/favicon.ico", response_model=None)
    def get_favicon():
        fav_path = resolved_web_dir / "favicon.svg"
        if fav_path.exists():
            return FileResponse(str(fav_path), media_type="image/svg+xml")
        return JSONResponse({"detail": "Favicon not found"}, status_code=404)

    @application.get("/robots.txt", response_model=None)
    def get_robots():
        body = "User-agent: *\nAllow: /\nSitemap: https://pitwall-tempo.vercel.app/sitemap.xml\n"
        return Response(content=body, media_type="text/plain")

    @application.get("/sitemap.xml", response_model=None)
    def get_sitemap():
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            '  <url><loc>https://pitwall-tempo.vercel.app/</loc></url>\n'
            '</urlset>\n'
        )
        return Response(content=xml, media_type="application/xml")

    @application.get("/", response_model=None)
    def serve_index():
        index_path = resolved_web_dir / "index.html"
        if index_path.is_file():
            return FileResponse(index_path)
        return JSONResponse(
            status_code=404,
            content={"detail": "PitWall Tempo web UI (web/index.html) is not available yet."},
        )

    if resolved_web_dir.is_dir():
        application.mount(
            "/static",
            StaticFiles(directory=str(resolved_web_dir)),
            name="static",
        )

    return application


app = create_app()
