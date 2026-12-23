"""FastAPI backend for PitWall Tempo: catalog, race pace/degradation analysis, and telemetry."""

from __future__ import annotations

from datetime import datetime, timedelta
import math
import os
from pathlib import Path
import re
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Path as PathParam, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import pandas as pd
import requests

from src.analysis import (
    apply_fuel_correction,
    build_driver_laps,
    clean_laps,
    compute_ideal_laps,
    compute_race_trace,
    estimate_pit_crossover,
    fit_degradation,
    get_neutralized_laps,
    sanitize_records,
)
from src.openf1_client import OpenF1Client
from src.telemetry import align_lap_telemetry, compare_telemetry_laps

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WEB_DIR = REPO_ROOT / "web"
DEFAULT_CACHE_DIR = REPO_ROOT / "data" / "cache"
FALLBACK_TEAM_COLOUR = "#64748B"

LAP_OUTPUT_COLUMNS = [
    "driver_number",
    "driver_code",
    "driver_name",
    "team_name",
    "team_colour",
    "is_secondary_teammate",
    "lap_number",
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
    if not laps or not stints:
        return pd.DataFrame()
    df_laps = pd.DataFrame(laps).sort_values("lap_number").reset_index(drop=True)
    valid_stints = [s for s in stints if s.get("stint_number") is not None]
    if not valid_stints:
        return pd.DataFrame()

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
        cleaned = clean_laps(df_drv, neutralized)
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
            if len(result) > 20:
                raise HTTPException(
                    status_code=400,
                    detail="Too many drivers requested (maximum 20).",
                )

    return result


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

        if drv_num < 1 or drv_num > 99 or lap_num < 1 or lap_num > 120:
            raise HTTPException(
                status_code=400,
                detail=f"Out-of-range driver:lap token '{token}'. Driver must be 1-99 and lap 1-120.",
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


def create_app(
    client: OpenF1Client | None = None,
    web_dir: Path | str | None = None,
) -> FastAPI:
    """Create and configure the PitWall Tempo FastAPI application."""
    api_client = client if client is not None else OpenF1Client(cache_dir=DEFAULT_CACHE_DIR)
    resolved_web_dir = Path(web_dir) if web_dir is not None else DEFAULT_WEB_DIR

    is_vercel = bool(os.environ.get("VERCEL"))
    application = FastAPI(
        title="PitWall Tempo API",
        description="F1 Race Pace, Tyre Degradation & Distance-Aligned Telemetry API (OpenF1)",
        version="1.0.0",
        docs_url=None if is_vercel else "/docs",
        redoc_url=None if is_vercel else "/redoc",
        openapi_url=None if is_vercel else "/openapi.json",
    )

    rate_limit_max = 120
    rate_limit_window_s = 60.0
    rate_buckets: dict[str, list[float]] = {}

    @application.middleware("http")
    async def add_security_headers(request: Request, call_next):
        if request.url.path.startswith("/api/"):
            fwd = request.headers.get("x-forwarded-for", "")
            client_ip = (fwd.split(",")[0].strip() if fwd else "") or (
                request.client.host if request.client else "unknown"
            )
            now = time.monotonic()
            cutoff = now - rate_limit_window_s
            hits = [t for t in rate_buckets.get(client_ip, []) if t > cutoff]
            if len(hits) >= rate_limit_max:
                rate_buckets[client_ip] = hits
                retry_after = max(1, int(rate_limit_window_s - (now - hits[0])))
                resp_429 = JSONResponse(
                    status_code=429,
                    content={"detail": "Rate limit exceeded. Please wait before retrying."},
                    headers={"Retry-After": str(retry_after)},
                )
                resp_429.headers["X-Content-Type-Options"] = "nosniff"
                return resp_429
            hits.append(now)
            rate_buckets[client_ip] = hits

        response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        return response

    @application.exception_handler(requests.HTTPError)
    async def upstream_http_error_handler(request: Request, exc: requests.HTTPError) -> JSONResponse:
        return JSONResponse(status_code=502, content={"detail": "Upstream data source unavailable"})

    api_cache_headers = {"Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400"}

    @application.get("/api/catalog")
    def get_catalog(year: int = Query(2023, ge=2023, le=2030)) -> JSONResponse:
        sessions = api_client.get_sessions_for_year(year) or []
        meetings: dict[int, dict[str, Any]] = {}

        for sess in sessions:
            if sess.get("is_cancelled"):
                continue
            if sess.get("meeting_key") is None or sess.get("session_key") is None:
                continue
            m_key = int(sess["meeting_key"])
            if m_key not in meetings:
                meetings[m_key] = {
                    "meeting_key": m_key,
                    "country_name": str(sess.get("country_name") or ""),
                    "location": str(sess.get("location") or ""),
                    "circuit_short_name": str(sess.get("circuit_short_name") or ""),
                    "sessions": [],
                }
            meetings[m_key]["sessions"].append(
                {
                    "session_key": int(sess["session_key"]),
                    "session_name": str(sess.get("session_name") or ""),
                    "session_type": str(sess.get("session_type") or sess.get("session_name") or ""),
                    "date_start": str(sess.get("date_start") or ""),
                }
            )

        events: list[dict[str, Any]] = []
        for event in meetings.values():
            event["sessions"].sort(key=lambda s: (s["date_start"], s["session_key"]))
            events.append(event)

        events.sort(
            key=lambda ev: (
                ev["sessions"][0]["date_start"] if ev["sessions"] else "",
                ev["meeting_key"],
            )
        )

        return JSONResponse(
            content=sanitize_records({"year": int(year), "events": events}),
            headers=api_cache_headers,
        )

    @application.get("/api/sessions/{session_key}/drivers")
    def get_session_drivers(session_key: int = PathParam(..., ge=1)) -> JSONResponse:
        drivers = _build_session_drivers(api_client, session_key)
        return JSONResponse(
            content=sanitize_records({"session_key": int(session_key), "drivers": drivers}),
            headers=api_cache_headers,
        )

    @application.get("/api/sessions/{session_key}/top-drivers")
    def get_session_top_drivers(
        session_key: int = PathParam(..., ge=1),
        limit: int = Query(2, ge=1, le=6),
    ) -> JSONResponse:
        top_drivers = _compute_top_drivers(api_client, session_key, limit=limit)
        return JSONResponse(
            content=sanitize_records(
                {
                    "session_key": int(session_key),
                    "driver_numbers": [int(d["driver_number"]) for d in top_drivers],
                    "drivers": top_drivers,
                }
            ),
            headers=api_cache_headers,
        )

    @application.get("/api/sessions/{session_key}/analysis")
    def get_session_analysis(
        session_key: int = PathParam(..., ge=1),
        drivers: str = Query(..., description="Comma-separated driver numbers, e.g. 14,55"),
        fuel_effect: float = Query(0.06, ge=0.0, le=0.5),
        iqr_k: float = Query(1.5, gt=0.0, le=10.0),
        pit_loss: float = Query(23.0, ge=0.0, le=120.0),
    ) -> JSONResponse:
        driver_numbers = _parse_driver_numbers(drivers)
        roster = _build_session_drivers(api_client, session_key)
        roster_by_num = {int(d["driver_number"]): d for d in roster}
        unknown_drivers = [d for d in driver_numbers if d not in roster_by_num]
        if unknown_drivers:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown driver number(s) for session {session_key}: {', '.join(map(str, unknown_drivers))}",
            )

        race_control = api_client.get_race_control(session_key) or []
        neutralized_set = get_neutralized_laps(race_control)
        neutralized_list = sorted(int(lap) for lap in neutralized_set)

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
            empty_payload = {
                "session_key": int(session_key),
                "total_laps": 0,
                "fuel_effect": float(fuel_effect),
                "pit_loss": float(pit_loss),
                "neutralized_laps": neutralized_list,
                "cleaning_summary": {"total": 0, "clean": 0, "excluded": 0},
                "drivers": selected_drivers_meta,
                "laps": [],
                "degradation": [],
                "ideal_laps": [],
                "pit_crossovers": [],
            }
            return JSONResponse(content=sanitize_records(empty_payload))

        df_all = pd.concat(frames, ignore_index=True)
        for sec_col in ("duration_sector_1", "duration_sector_2", "duration_sector_3"):
            if sec_col not in df_all.columns:
                df_all[sec_col] = None

        df_all = clean_laps(df_all, neutralized_laps=neutralized_set, iqr_k=iqr_k)
        valid_lap_nums = df_all["lap_number"].dropna()
        total_laps = int(valid_lap_nums.max()) if not valid_lap_nums.empty else 0
        df_all = apply_fuel_correction(
            df_all,
            total_laps=total_laps,
            fuel_effect_s_per_lap=fuel_effect,
        )
        df_all = compute_race_trace(df_all)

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

        ideal_laps = compute_ideal_laps(df_all)
        pit_crossovers = _compute_pit_crossovers(df_all, degradation_records, pit_loss_s=pit_loss)

        available_cols = [col for col in LAP_OUTPUT_COLUMNS if col in df_all.columns]
        raw_lap_records = sanitize_records(df_all[available_cols].to_dict(orient="records"))
        for rec in raw_lap_records:
            for int_field in ("driver_number", "lap_number", "stint_number", "tyre_age"):
                if rec.get(int_field) is not None:
                    rec[int_field] = int(round(rec[int_field]))

        payload = {
            "session_key": int(session_key),
            "total_laps": total_laps,
            "fuel_effect": float(fuel_effect),
            "pit_loss": float(pit_loss),
            "neutralized_laps": neutralized_list,
            "cleaning_summary": cleaning_summary,
            "drivers": selected_drivers_meta,
            "laps": raw_lap_records,
            "degradation": degradation_records,
            "ideal_laps": ideal_laps,
            "pit_crossovers": pit_crossovers,
        }
        return JSONResponse(content=sanitize_records(payload), headers=api_cache_headers)

    @application.get("/api/sessions/{session_key}/telemetry")
    def get_session_telemetry(
        session_key: int = PathParam(..., ge=1),
        laps: str = Query(..., description="Comma-separated driver:lap pairs, e.g. 14:36,55:37"),
    ) -> JSONResponse:
        lap_pairs = _parse_lap_pairs(laps)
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
                    **aligned,
                }
            )

        compared = compare_telemetry_laps(aligned_laps)
        return JSONResponse(
            content=sanitize_records({"session_key": int(session_key), **compared}),
            headers=api_cache_headers,
        )

    @application.get("/favicon.ico", response_model=None)
    def get_favicon():
        fav_path = resolved_web_dir / "favicon.svg"
        if fav_path.exists():
            return FileResponse(str(fav_path), media_type="image/svg+xml")
        return JSONResponse({"detail": "Favicon not found"}, status_code=404)

    @application.get("/robots.txt", response_model=None)
    def get_robots():
        body = "User-agent: *\nAllow: /\nSitemap: https://pitwall-tempo.vercel.app/sitemap.xml\n"
        return JSONResponse(content=None, status_code=200) if False else __import__("fastapi").Response(
            content=body, media_type="text/plain"
        )

    @application.get("/sitemap.xml", response_model=None)
    def get_sitemap():
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            '  <url><loc>https://pitwall-tempo.vercel.app/</loc></url>\n'
            '</urlset>\n'
        )
        return __import__("fastapi").Response(content=xml, media_type="application/xml")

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
