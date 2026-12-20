from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.telemetry import align_lap_telemetry, compare_telemetry_laps


def _synthetic_stream(duration_s: float, base_speed: float, include_xy: bool = True):
    t0 = datetime(2026, 12, 6, 13, 0, 0, tzinfo=timezone.utc)
    car, loc = [], []
    steps = 40
    for i in range(steps + 1):
        dt = (duration_s * i) / steps
        iso = (t0 + timedelta(seconds=dt)).isoformat()
        car.append(
            {
                "date": iso,
                "speed": base_speed + (i % 5) * 4,
                "throttle": 100 if i % 4 else 20,
                "brake": 0 if i % 4 else 100,
                "rpm": 11000 + i * 10,
                "n_gear": 7,
                "drs": 12 if i > 20 else 0,
            }
        )
        if include_xy:
            loc.append({"date": iso, "x": float(i * 100), "y": float((i % 10) * 30)})
    return car, loc


def test_align_and_compare_two_laps_with_track_dominance():
    car_fast, loc_fast = _synthetic_stream(87.0, base_speed=245.0, include_xy=True)
    car_slow, loc_slow = _synthetic_stream(88.2, base_speed=238.0, include_xy=True)

    a_fast = align_lap_telemetry(
        car_fast, loc_fast, lap_duration_s=87.0, grid_points=100
    )
    a_slow = align_lap_telemetry(
        car_slow, loc_slow, lap_duration_s=88.2, grid_points=100
    )
    assert a_fast is not None and a_slow is not None
    assert len(a_fast["speed"]) == 100
    assert len(a_fast["distance_pct"]) == 100
    assert len(a_fast["distance_m"]) == 100
    assert len(a_fast["elapsed_s"]) == 100
    assert a_fast["drs"][-1] == 1 and a_fast["drs"][0] == 0
    assert set(a_fast["brake"]).issubset({0, 1})

    a_fast["lap_id"] = "1:36"
    a_fast["lap_duration_s"] = 87.0
    a_slow["lap_id"] = "4:33"
    a_slow["lap_duration_s"] = 88.2

    comp = compare_telemetry_laps([a_slow, a_fast], num_minisectors=10)
    assert comp["reference_lap_id"] == "1:36"
    slow_out = next(l for l in comp["laps"] if l["lap_id"] == "4:33")
    fast_out = next(l for l in comp["laps"] if l["lap_id"] == "1:36")
    assert round(slow_out["delta_s"][-1], 1) == 1.2
    assert round(slow_out["gap_to_ref_s"], 1) == 1.2
    assert fast_out["gap_to_ref_s"] == 0.0
    assert comp["track_map"]["has_coordinates"] is True
    segments = comp["track_map"]["segments"]
    assert len(segments) == 10
    assert all(seg["winner_id"] == "1:36" for seg in segments)
    # Verify overlapping boundary points so segments join seamlessly
    for idx in range(len(segments) - 1):
        assert segments[idx]["x"][-1] == segments[idx + 1]["x"][0]
        assert segments[idx]["y"][-1] == segments[idx + 1]["y"][0]


def test_align_falls_back_when_location_missing_and_returns_none_when_empty():
    car, _ = _synthetic_stream(90.0, base_speed=220.0, include_xy=False)
    aligned = align_lap_telemetry(car, [], lap_duration_s=90.0, grid_points=50)
    assert aligned is not None
    assert aligned["x"] is None and aligned["y"] is None
    assert len(aligned["speed"]) == 50

    sparse_loc = [{"date": car[0]["date"], "x": 1.0, "y": 2.0}] * 3
    aligned_sparse = align_lap_telemetry(
        car, sparse_loc, lap_duration_s=90.0, grid_points=50
    )
    assert aligned_sparse is not None
    assert aligned_sparse["x"] is None and aligned_sparse["y"] is None

    assert align_lap_telemetry([], [], lap_duration_s=90.0) is None


def test_align_lap_telemetry_anchors_to_lap_start_iso():
    # Two identical-speed laps (300 km/h) with different first-sample offsets from date_start
    # (+0.55s vs +0.10s). Anchoring to lap_start_iso must keep them aligned (zero delta spike).
    base_car, base_loc = _synthetic_stream(90.0, base_speed=300.0, include_xy=False)
    slower_car, _ = _synthetic_stream(90.5, base_speed=298.0, include_xy=False)
    lap_start_iso = base_car[0]["date"]
    delayed_car = slower_car[1:]  # starts after lap_start_iso

    a1 = align_lap_telemetry(base_car, base_loc, lap_duration_s=90.0, grid_points=100, lap_start_iso=lap_start_iso)
    a2 = align_lap_telemetry(delayed_car, base_loc, lap_duration_s=90.5, grid_points=100, lap_start_iso=lap_start_iso)
    assert a1 is not None and a2 is not None
    a1["lap_id"] = "14:50"
    a1["lap_duration_s"] = 90.0
    a2["lap_id"] = "55:37"
    a2["lap_duration_s"] = 90.5

    comp = compare_telemetry_laps([a1, a2], num_minisectors=10)
    slower = next(l for l in comp["laps"] if l["lap_id"] == "55:37")
    assert max(abs(d) for d in slower["delta_s"][:10]) < 0.08
    assert round(slower["delta_s"][-1], 3) == 0.500
