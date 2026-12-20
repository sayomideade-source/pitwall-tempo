"""Distance-aligned multi-lap telemetry and 25-segment track dominance engine."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import numpy as np


def _parse_iso_timestamp(value: Any) -> float | None:
    """Parse an OpenF1 ISO-8601 timestamp string into POSIX seconds."""
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def align_lap_telemetry(
    car_data: list[dict[str, Any]],
    location_data: list[dict[str, Any]],
    lap_duration_s: float,
    grid_points: int = 250,
    lap_start_iso: str | None = None,
) -> dict[str, Any] | None:
    """Align raw OpenF1 `/car_data` and `/location` samples onto a uniform distance grid (`0..100%`).

    Integrates speed over time (`v(t) dt`) for monotonic track distance progression,
    scales `elapsed_s` so `100%` aligns smoothly to `lap_duration_s`, normalizes
    `brake` (`0`/`1`) and `drs` (`1` when `drs >= 10` else `0`), and interpolates
    `x`/`y` track coordinates when at least 5 valid location samples exist.
    """
    if (
        not car_data
        or lap_duration_s is None
        or float(lap_duration_s) <= 0.0
        or grid_points < 2
    ):
        return None

    lap_dur = float(lap_duration_s)

    parsed_car: list[tuple[float, dict[str, Any]]] = []
    for sample in car_data:
        ts = _parse_iso_timestamp(sample.get("date"))
        if ts is not None:
            parsed_car.append((ts, sample))

    if len(parsed_car) < 2:
        return None

    parsed_car.sort(key=lambda item: item[0])
    anchor_t = _parse_iso_timestamp(lap_start_iso) if lap_start_iso else None
    t0 = anchor_t if anchor_t is not None else parsed_car[0][0]

    if anchor_t is not None:
        in_lap = [item for item in parsed_car if t0 <= item[0] <= t0 + lap_dur]
        before = [item for item in parsed_car if item[0] < t0]
        after = [item for item in parsed_car if item[0] > t0 + lap_dur]

        if not in_lap and not (before and after):
            return None

        window_car: list[tuple[float, dict[str, Any]]] = []
        # Anchor exact lap start (t = t0)
        if not in_lap or in_lap[0][0] > t0:
            if before and in_lap:
                b_t, b_s = before[-1]
                a_t, a_s = in_lap[0]
                frac = (t0 - b_t) / max(1e-9, a_t - b_t)
                start_sample = {
                    "speed": float(b_s.get("speed") or 0.0) + frac * (float(a_s.get("speed") or 0.0) - float(b_s.get("speed") or 0.0)),
                    "throttle": float(b_s.get("throttle") or 0.0) + frac * (float(a_s.get("throttle") or 0.0) - float(b_s.get("throttle") or 0.0)),
                    "brake": b_s.get("brake") if frac < 0.5 else a_s.get("brake"),
                    "rpm": float(b_s.get("rpm") or 0.0) + frac * (float(a_s.get("rpm") or 0.0) - float(b_s.get("rpm") or 0.0)),
                    "n_gear": b_s.get("n_gear", b_s.get("gear")) if frac < 0.5 else a_s.get("n_gear", a_s.get("gear")),
                    "drs": b_s.get("drs") if frac < 0.5 else a_s.get("drs"),
                }
                window_car.append((t0, start_sample))
            elif in_lap:
                window_car.append((t0, in_lap[0][1]))
            else:
                window_car.append((t0, before[-1][1]))

        window_car.extend(in_lap)

        # Anchor exact lap finish (t = t0 + lap_dur)
        t_end = t0 + lap_dur
        if not window_car or window_car[-1][0] < t_end:
            if window_car and after:
                b_t, b_s = window_car[-1]
                a_t, a_s = after[0]
                frac = (t_end - b_t) / max(1e-9, a_t - b_t)
                end_sample = {
                    "speed": float(b_s.get("speed") or 0.0) + frac * (float(a_s.get("speed") or 0.0) - float(b_s.get("speed") or 0.0)),
                    "throttle": float(b_s.get("throttle") or 0.0) + frac * (float(a_s.get("throttle") or 0.0) - float(b_s.get("throttle") or 0.0)),
                    "brake": b_s.get("brake") if frac < 0.5 else a_s.get("brake"),
                    "rpm": float(b_s.get("rpm") or 0.0) + frac * (float(a_s.get("rpm") or 0.0) - float(b_s.get("rpm") or 0.0)),
                    "n_gear": b_s.get("n_gear", b_s.get("gear")) if frac < 0.5 else a_s.get("n_gear", a_s.get("gear")),
                    "drs": b_s.get("drs") if frac < 0.5 else a_s.get("drs"),
                }
                window_car.append((t_end, end_sample))
            elif window_car:
                window_car.append((t_end, window_car[-1][1]))
    else:
        window_car = [item for item in parsed_car if t0 <= item[0] <= t0 + lap_dur + 0.35]

    if len(window_car) < 2:
        return None

    raw_t = np.array([item[0] - t0 for item in window_car], dtype=float)
    if float(raw_t[-1]) <= 0.0:
        return None

    raw_speed = np.array(
        [float(item[1].get("speed") or 0.0) for item in window_car], dtype=float
    )
    raw_throttle = np.array(
        [float(item[1].get("throttle") or 0.0) for item in window_car], dtype=float
    )
    raw_brake = np.array(
        [
            1.0 if float(item[1].get("brake") or 0.0) > 0.0 else 0.0
            for item in window_car
        ],
        dtype=float,
    )
    raw_rpm = np.array(
        [float(item[1].get("rpm") or 0.0) for item in window_car], dtype=float
    )
    raw_gear = np.array(
        [
            int(
                item[1].get("n_gear")
                if item[1].get("n_gear") is not None
                else (item[1].get("gear") or 0)
            )
            for item in window_car
        ],
        dtype=int,
    )
    raw_drs = np.array(
        [1 if int(item[1].get("drs") or 0) >= 10 else 0 for item in window_car],
        dtype=int,
    )

    dt = np.diff(raw_t)
    avg_v_mps = 0.5 * (raw_speed[:-1] + raw_speed[1:]) / 3.6
    cum_dist_m = np.concatenate(([0.0], np.cumsum(np.maximum(0.0, avg_v_mps * dt))))
    total_dist_m = float(cum_dist_m[-1])

    if total_dist_m > 0.0:
        sample_pct = (cum_dist_m / total_dist_m) * 100.0
    else:
        sample_pct = (raw_t / float(raw_t[-1])) * 100.0

    sample_elapsed = raw_t * (lap_dur / float(raw_t[-1]))

    grid_pct = np.linspace(0.0, 100.0, grid_points)
    distance_m = np.interp(grid_pct, sample_pct, cum_dist_m)
    elapsed_s = np.interp(grid_pct, sample_pct, sample_elapsed)
    elapsed_s[0] = 0.0
    elapsed_s[-1] = lap_dur

    speed = np.interp(grid_pct, sample_pct, raw_speed)
    throttle = np.clip(np.interp(grid_pct, sample_pct, raw_throttle), 0.0, 100.0)
    rpm = np.interp(grid_pct, sample_pct, raw_rpm)
    brake = [1 if val >= 0.5 else 0 for val in np.interp(grid_pct, sample_pct, raw_brake)]

    idx_right = np.clip(
        np.searchsorted(sample_pct, grid_pct, side="left"), 0, len(sample_pct) - 1
    )
    idx_left = np.clip(idx_right - 1, 0, len(sample_pct) - 1)
    choose_left = np.abs(grid_pct - sample_pct[idx_left]) <= np.abs(
        sample_pct[idx_right] - grid_pct
    )
    nearest_idx = np.where(choose_left, idx_left, idx_right)
    gear = [int(raw_gear[i]) for i in nearest_idx]
    drs = [int(raw_drs[i]) for i in nearest_idx]

    # Align X/Y track coordinates onto the same normalized distance grid when >= 5 points exist
    x_out: list[float] | None = None
    y_out: list[float] | None = None
    if location_data and len(location_data) >= 5:
        parsed_loc: list[tuple[float, float, float]] = []
        for row in location_data:
            ts = _parse_iso_timestamp(row.get("date"))
            if ts is None or row.get("x") is None or row.get("y") is None:
                continue
            if (t0 - 0.5) <= ts <= (t0 + lap_dur + 0.5):
                parsed_loc.append((ts, float(row["x"]), float(row["y"])))

        parsed_loc.sort(key=lambda item: item[0])
        if len(parsed_loc) >= 5 and parsed_loc[-1][0] > parsed_loc[0][0]:
            loc_rel_t = np.array([item[0] - t0 for item in parsed_loc], dtype=float)
            loc_x = np.array([item[1] for item in parsed_loc], dtype=float)
            loc_y = np.array([item[2] for item in parsed_loc], dtype=float)
            loc_pct = np.interp(loc_rel_t, raw_t, sample_pct)
            if float(loc_pct[-1]) > float(loc_pct[0]):
                x_out = np.interp(grid_pct, loc_pct, loc_x).tolist()
                y_out = np.interp(grid_pct, loc_pct, loc_y).tolist()

    return {
        "distance_pct": grid_pct.tolist(),
        "distance_m": distance_m.tolist(),
        "elapsed_s": elapsed_s.tolist(),
        "speed": speed.tolist(),
        "throttle": throttle.tolist(),
        "brake": brake,
        "rpm": rpm.tolist(),
        "gear": gear,
        "drs": drs,
        "x": x_out,
        "y": y_out,
    }


def _lap_total_duration(lap: dict[str, Any]) -> float:
    if lap.get("lap_duration_s") is not None:
        return float(lap["lap_duration_s"])
    elapsed = lap.get("elapsed_s") or []
    return float(elapsed[-1]) if elapsed else float("inf")


def compare_telemetry_laps(
    laps_aligned: list[dict[str, Any]],
    num_minisectors: int = 25,
) -> dict[str, Any]:
    """Compare aligned laps against the fastest reference lap and compute mini-sector dominance."""
    if not laps_aligned:
        return {
            "reference_lap_id": None,
            "laps": [],
            "track_map": {"has_coordinates": False, "segments": []},
        }

    ref_lap = min(laps_aligned, key=_lap_total_duration)
    ref_id = str(ref_lap.get("lap_id", "ref"))
    ref_elapsed = np.array(ref_lap["elapsed_s"], dtype=float)
    ref_dur = _lap_total_duration(ref_lap)

    enriched_laps: list[dict[str, Any]] = []
    for idx, lap in enumerate(laps_aligned):
        item = dict(lap)
        if "lap_id" not in item or item["lap_id"] is None:
            item["lap_id"] = f"lap_{idx}"
        lap_elapsed = np.array(item["elapsed_s"], dtype=float)
        delta_arr = lap_elapsed - ref_elapsed
        item["delta_s"] = delta_arr.tolist()
        item["gap_to_ref_s"] = float(_lap_total_duration(item) - ref_dur)
        enriched_laps.append(item)

    coord_source = (
        ref_lap
        if (ref_lap.get("x") is not None and ref_lap.get("y") is not None)
        else next(
            (
                lap
                for lap in enriched_laps
                if lap.get("x") is not None and lap.get("y") is not None
            ),
            None,
        )
    )

    if coord_source is None:
        track_map: dict[str, Any] = {"has_coordinates": False, "segments": []}
    else:
        xs = list(coord_source["x"])
        ys = list(coord_source["y"])
        n_pts = len(xs)
        n_seg = max(1, min(int(num_minisectors), n_pts - 1))
        edges = np.linspace(0, n_pts - 1, n_seg + 1, dtype=int)

        segments: list[dict[str, Any]] = []
        for seg_idx in range(n_seg):
            start_i = int(edges[seg_idx])
            end_i = int(edges[seg_idx + 1])
            if end_i <= start_i:
                continue

            best_lap = min(
                enriched_laps,
                key=lambda l: (
                    float(l["elapsed_s"][end_i]) - float(l["elapsed_s"][start_i]),
                    _lap_total_duration(l),
                ),
            )
            segments.append(
                {
                    "index": seg_idx,
                    "winner_id": str(best_lap["lap_id"]),
                    "x": xs[start_i : end_i + 1],
                    "y": ys[start_i : end_i + 1],
                }
            )

        track_map = {
            "has_coordinates": bool(segments),
            "segments": segments,
        }

    return {
        "reference_lap_id": ref_id,
        "laps": enriched_laps,
        "track_map": track_map,
    }
