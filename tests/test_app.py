"""FastAPI endpoint and static asset contract tests for PitWall Tempo."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient

from src.app import create_app


class StubOpenF1Client:
    """Deterministic stub matching the OpenF1Client interface without network I/O."""

    def __init__(self) -> None:
        self.car_windows: list[tuple[int, int, str, str]] = []
        self.loc_windows: list[tuple[int, int, str, str]] = []

    def get_sessions_for_year(self, year: int):
        return [
            {
                "session_key": 7953,
                "meeting_key": 1141,
                "country_name": "Bahrain",
                "location": "Sakhir",
                "circuit_short_name": "Sakhir",
                "session_name": "Race",
                "session_type": "Race",
                "date_start": f"{year}-03-05T15:00:00+00:00",
            },
            {
                "session_key": 7949,
                "meeting_key": 1141,
                "country_name": "Bahrain",
                "location": "Sakhir",
                "circuit_short_name": "Sakhir",
                "session_name": "Qualifying",
                "session_type": "Qualifying",
                "date_start": f"{year}-03-04T15:00:00+00:00",
            },
            {
                "session_key": 7960,
                "meeting_key": 1142,
                "country_name": "Saudi Arabia",
                "location": "Jeddah",
                "circuit_short_name": "Jeddah",
                "session_name": "Race",
                "session_type": "Race",
                "date_start": f"{year}-03-19T17:00:00+00:00",
            },
        ]

    def get_drivers(self, session_key: int):
        return [
            {
                "driver_number": 81,
                "name_acronym": "PIA",
                "full_name": "Oscar PIASTRI",
                "team_name": "McLaren",
                "team_colour": "FF8000",
            },
            {
                "driver_number": 4,
                "name_acronym": "NOR",
                "full_name": "Lando NORRIS",
                "team_name": "McLaren",
                "team_colour": "#ff8000",
            },
            {
                "driver_number": 14,
                "name_acronym": "ALO",
                "full_name": "Fernando ALONSO",
                "team_name": "Aston Martin",
                "team_colour": "358C75",
            },
        ]

    def get_race_control(self, session_key: int):
        return [
            {
                "lap_number": 5,
                "category": "SafetyCar",
                "message": "VIRTUAL SAFETY CAR DEPLOYED",
            }
        ]

    def get_stints(self, session_key: int, driver_number: int):
        return [
            {
                "stint_number": 1,
                "lap_start": 1,
                "lap_end": 6,
                "compound": "SOFT",
                "tyre_age_at_start": 0,
            },
            {
                "stint_number": 2,
                "lap_start": 7,
                "lap_end": 11,
                "compound": "HARD",
                "tyre_age_at_start": 0,
            },
        ]

    def get_laps(self, session_key: int, driver_number: int):
        base_offset = 0.25 if driver_number == 81 else 0.0
        t0 = datetime(2023, 3, 5, 15, 0, 0, tzinfo=timezone.utc)
        laps = []
        for i in range(1, 12):
            stint_base = 96.2 if i <= 6 else 94.8
            age_in_stint = (i - 1) if i <= 6 else (i - 7)
            deg_rate = 0.22 if i <= 6 else 0.09
            dur = stint_base + deg_rate * age_in_stint + base_offset
            # Make lap 11 have None duration for driver 81 to verify NaN/None sanitization
            if driver_number == 81 and i == 11:
                laps.append(
                    {
                        "lap_number": i,
                        "date_start": (t0 + timedelta(seconds=i * 96)).isoformat(),
                        "lap_duration": None,
                        "duration_sector_1": 30.5,
                        "duration_sector_2": 41.2,
                        "duration_sector_3": None,
                        "is_pit_out_lap": False,
                    }
                )
            else:
                laps.append(
                    {
                        "lap_number": i,
                        "date_start": (t0 + timedelta(seconds=i * 96)).isoformat(),
                        "lap_duration": round(dur, 3),
                        "duration_sector_1": 30.0 + 0.05 * age_in_stint,
                        "duration_sector_2": 41.0 + 0.10 * age_in_stint,
                        "duration_sector_3": round(dur - (30.0 + 0.05 * age_in_stint) - (41.0 + 0.10 * age_in_stint), 3),
                        "is_pit_out_lap": (i == 7),
                    }
                )
        return laps

    def get_car_data_window(self, session_key: int, driver_number: int, date_start: str, date_end: str):
        self.car_windows.append((session_key, driver_number, date_start, date_end))
        dt0 = datetime.fromisoformat(date_start.replace("Z", "+00:00"))
        base_speed = 245.0 if driver_number == 4 else 238.0
        samples = []
        for step in range(0, 100, 4):
            ts = (dt0 + timedelta(seconds=step)).isoformat()
            samples.append(
                {
                    "date": ts,
                    "speed": base_speed + (step % 12),
                    "throttle": 100 if step % 8 else 25,
                    "brake": 0 if step % 8 else 100,
                    "rpm": 11100 + step * 5,
                    "n_gear": 7 if step % 8 else 4,
                    "drs": 12 if step >= 48 else 0,
                }
            )
        return samples

    def get_location_window(self, session_key: int, driver_number: int, date_start: str, date_end: str):
        self.loc_windows.append((session_key, driver_number, date_start, date_end))
        dt0 = datetime.fromisoformat(date_start.replace("Z", "+00:00"))
        return [
            {
                "date": (dt0 + timedelta(seconds=step)).isoformat(),
                "x": float(step * 45.0),
                "y": float((step % 20) * 30.0),
            }
            for step in range(0, 100, 4)
        ]


def test_catalog_groups_and_orders_events_and_sessions():
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/catalog?year=2023")
    assert res.status_code == 200
    payload = res.json()
    assert payload["year"] == 2023
    assert len(payload["events"]) == 2

    bahrain = payload["events"][0]
    assert bahrain["meeting_key"] == 1141
    assert bahrain["country_name"] == "Bahrain"
    assert bahrain["location"] == "Sakhir"
    assert bahrain["circuit_short_name"] == "Sakhir"
    assert [s["session_key"] for s in bahrain["sessions"]] == [7949, 7953]
    assert bahrain["sessions"][1]["session_type"] == "Race"


def test_catalog_excludes_cancelled_sessions():
    class CancelledStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            base = super().get_sessions_for_year(year)
            base.append(
                {
                    "meeting_key": 1209,
                    "country_name": "Italy",
                    "location": "Imola",
                    "circuit_short_name": "Imola",
                    "session_key": 9086,
                    "session_name": "Race",
                    "session_type": "Race",
                    "date_start": "2023-05-21T13:00:00Z",
                    "is_cancelled": True,
                }
            )
            return base

    client = TestClient(create_app(CancelledStub()))
    res = client.get("/api/catalog?year=2023")
    assert res.status_code == 200
    events = res.json()["events"]
    assert all(ev["meeting_key"] != 1209 for ev in events)
    assert len(events) == 2


def test_drivers_normalizes_hex_and_flags_secondary_teammate():
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/sessions/7953/drivers")
    assert res.status_code == 200
    payload = res.json()
    assert payload["session_key"] == 7953

    drivers = payload["drivers"]
    by_code = {d["driver_code"]: d for d in drivers}
    assert by_code["ALO"]["team_colour"] == "#358C75"
    assert by_code["ALO"]["is_secondary_teammate"] is False

    # Sorted by (team_name, driver_number): NOR (#4) is primary, PIA (#81) is secondary
    assert by_code["NOR"]["team_colour"] == "#FF8000"
    assert by_code["NOR"]["is_secondary_teammate"] is False
    assert by_code["PIA"]["team_colour"] == "#FF8000"
    assert by_code["PIA"]["is_secondary_teammate"] is True


def test_analysis_contract_degradation_pit_crossovers_and_nan_sanitization():
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/sessions/7953/analysis?drivers=4,81&fuel_effect=0.06&iqr_k=1.5&pit_loss=23.0")
    assert res.status_code == 200
    body = res.json()

    assert body["session_key"] == 7953
    assert body["total_laps"] == 11
    assert body["fuel_effect"] == 0.06
    assert body["pit_loss"] == 23.0
    assert 5 in body["neutralized_laps"]
    assert isinstance(body["cleaning_summary"], dict)
    assert body["cleaning_summary"]["total"] == 22

    # Verify NaN/None sanitization on PIA Lap 11
    pia_l11 = next(r for r in body["laps"] if r["driver_code"] == "PIA" and r["lap_number"] == 11)
    assert pia_l11["lap_duration"] is None
    assert pia_l11["exclude_reason"] == "missing_time"

    # Verify exact degradation contract keys
    assert len(body["degradation"]) >= 3
    required_deg_keys = {
        "driver_code",
        "stint_number",
        "compound",
        "n_clean_laps",
        "tyre_age_min",
        "tyre_age_max",
        "deg_s_per_lap_raw",
        "intercept_s_raw",
        "r_squared_raw",
        "deg_s_per_lap_fuel",
        "intercept_s_fuel",
        "r_squared_fuel",
    }
    for item in body["degradation"]:
        assert required_deg_keys.issubset(item.keys())

    # Verify ideal laps and pit crossovers
    assert len(body["ideal_laps"]) == 2
    assert len(body["pit_crossovers"]) == 2
    required_crossover_keys = {
        "driver_code",
        "from_stint",
        "to_stint",
        "from_compound",
        "to_compound",
        "pit_lap",
        "pit_loss_s",
        "fresh_advantage_s",
        "old_deg_s_per_lap",
        "payback_laps",
    }
    for pc in body["pit_crossovers"]:
        assert required_crossover_keys.issubset(pc.keys())
        assert pc["from_stint"] == 1 and pc["to_stint"] == 2
        assert pc["from_compound"] == "SOFT" and pc["to_compound"] == "HARD"
        assert pc["pit_lap"] == 6

    bad_drv = client.get("/api/sessions/7953/analysis?drivers=not_a_number")
    assert bad_drv.status_code == 400


def test_telemetry_endpoint_validation_window_and_comparison():
    stub = StubOpenF1Client()
    client = TestClient(create_app(stub))

    for bad_query in ["invalid_token", "4:", ":2", "4:abc", "4:0", ""]:
        bad = client.get(f"/api/sessions/7953/telemetry?laps={bad_query}")
        assert bad.status_code == 400

    # Include 81:11 (missing lap_duration) to ensure it skips gracefully without 500
    tel = client.get("/api/sessions/7953/telemetry?laps=4:2,81:2,81:11")
    assert tel.status_code == 200
    payload = tel.json()

    assert payload["session_key"] == 7953
    assert payload["reference_lap_id"] == "4:2"
    assert len(payload["laps"]) == 2

    # Check date_end = date_start + lap_duration + 1.5s
    _, drv_num, ds, de = stub.car_windows[0]
    assert drv_num == 4
    dt_diff = (datetime.fromisoformat(de) - datetime.fromisoformat(ds)).total_seconds()
    # Driver 4 lap 2 duration = 96.2 + 0.22 * 1 = 96.42 -> + 1.5 = 97.92s
    assert abs(dt_diff - (96.42 + 1.5)) < 1e-3

    nor_lap = next(l for l in payload["laps"] if l["lap_id"] == "4:2")
    pia_lap = next(l for l in payload["laps"] if l["lap_id"] == "81:2")
    assert nor_lap["driver_code"] == "NOR"
    assert nor_lap["is_secondary_teammate"] is False
    assert nor_lap["compound"] == "SOFT"
    assert pia_lap["driver_code"] == "PIA"
    assert pia_lap["is_secondary_teammate"] is True
    assert len(nor_lap["speed"]) == 250
    assert payload["track_map"]["has_coordinates"] is True
    assert len(payload["track_map"]["segments"]) == 25


def test_static_mounting_and_root_fallback(tmp_path: Path):
    # 1. Missing web directory -> friendly 404 JSON on GET /
    missing_client = TestClient(create_app(StubOpenF1Client(), web_dir=tmp_path / "nonexistent"))
    r404 = missing_client.get("/")
    assert r404.status_code == 404
    assert "detail" in r404.json()

    # 2. Populated web directory -> serves index.html at / and assets at /static
    web_dir = tmp_path / "web"
    (web_dir / "css").mkdir(parents=True)
    (web_dir / "index.html").write_text("<html><body>PitWall Tempo</body></html>", encoding="utf-8")
    (web_dir / "css" / "styles.css").write_text(".sticky { position: sticky; }", encoding="utf-8")

    ok_client = TestClient(create_app(StubOpenF1Client(), web_dir=web_dir))
    r200 = ok_client.get("/")
    assert r200.status_code == 200
    assert "PitWall Tempo" in r200.text

    rcss = ok_client.get("/static/css/styles.css")
    assert rcss.status_code == 200
    assert "position: sticky" in rcss.text


def test_root_serves_pitwall_tempo_ui_with_sticky_matrix_and_7_telemetry_channels():
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/")
    assert res.status_code == 200
    html = res.text
    assert "PitWall Tempo" in html
    assert "fuel-slider" in html
    assert "pit-loss-input" in html

    css = client.get("/static/css/styles.css")
    assert css.status_code == 200
    assert "position: sticky" in css.text

    charts_js = client.get("/static/js/charts.js")
    assert charts_js.status_code == 200
    assert "RPM (rpm)" in charts_js.text
    assert "RPM (%)" not in charts_js.text
    assert "DRS" in charts_js.text


def test_endpoint_bounds_and_unknown_driver_400():
    client = TestClient(create_app(StubOpenF1Client()))

    # >20 drivers rejected
    too_many = ",".join(str(i) for i in range(1, 22))
    assert client.get(f"/api/sessions/7953/analysis?drivers={too_many}").status_code == 400
    # driver > 99 rejected
    assert client.get("/api/sessions/7953/analysis?drivers=100").status_code == 400
    # >6 lap pairs rejected
    too_many_laps = ",".join(f"14:{i}" for i in range(1, 8))
    assert client.get(f"/api/sessions/7953/telemetry?laps={too_many_laps}").status_code == 400
    # lap > 120 rejected
    assert client.get("/api/sessions/7953/telemetry?laps=14:121").status_code == 400
    # session_key < 1 rejected
    assert client.get("/api/sessions/0/drivers").status_code == 422

    # Unknown driver returns 400 listing it
    r_unk = client.get("/api/sessions/7953/analysis?drivers=14,99")
    assert r_unk.status_code == 400
    assert "99" in r_unk.json()["detail"]

    r_tel_unk = client.get("/api/sessions/7953/telemetry?laps=99:10")
    assert r_tel_unk.status_code == 400
    assert "99" in r_tel_unk.json()["detail"]


def test_security_headers_and_cache_control():
    from datetime import datetime, timezone

    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/catalog?year=2023")
    assert res.status_code == 200
    assert "default-src 'self'" in res.headers.get("Content-Security-Policy", "")
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert res.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"
    # Browser Cache-Control stays unchanged to avoid Chromium SWR duplicate reloads.
    assert res.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
    assert res.headers.get("CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"
    assert res.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"

    cur_year = datetime.now(timezone.utc).year
    res_cur = client.get(f"/api/catalog?year={cur_year}")
    assert res_cur.status_code == 200
    assert res_cur.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
    assert res_cur.headers.get("CDN-Cache-Control") == "public, s-maxage=3600, stale-while-revalidate=86400"
    assert res_cur.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=3600, stale-while-revalidate=86400"


def test_docs_disabled_when_vercel_set(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    client = TestClient(create_app(StubOpenF1Client()))
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_colour_and_driver_code_validation():
    class BadMetaClient(StubOpenF1Client):
        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 14, "name_acronym": "<script>", "team_colour": "zzzzzz", "team_name": "Test"},
                {"driver_number": 55, "name_acronym": "SAI", "team_colour": "da291c", "team_name": "Test2"},
            ]

    client = TestClient(create_app(BadMetaClient()))
    res = client.get("/api/sessions/7953/drivers")
    assert res.status_code == 200
    drivers = {d["driver_number"]: d for d in res.json()["drivers"]}
    assert drivers[14]["driver_code"] == "14"
    assert drivers[14]["team_colour"] == "#64748B"
    assert drivers[55]["driver_code"] == "SAI"
    assert drivers[55]["team_colour"] == "#DA291C"


def test_top_drivers_ranks_by_fastest_clean_lap():
    class RankingClient(StubOpenF1Client):
        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 24, "name_acronym": "ZHO", "full_name": "Guanyu Zhou", "team_name": "Alfa Romeo", "team_colour": "C92D4B"},
                {"driver_number": 14, "name_acronym": "ALO", "full_name": "Fernando Alonso", "team_name": "Aston Martin", "team_colour": "358C75"},
                {"driver_number": 55, "name_acronym": "SAI", "full_name": "Carlos Sainz", "team_name": "Ferrari", "team_colour": "F91536"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 5, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            # Driver 24 has a faster Lap 1 (excluded) and SC Lap 3 (excluded), slower clean laps
            if driver_number == 24:
                return [
                    {"lap_number": 1, "lap_duration": 90.0, "is_pit_out_lap": False},
                    {"lap_number": 2, "lap_duration": 98.5, "is_pit_out_lap": False},
                    {"lap_number": 3, "lap_duration": 91.0, "is_pit_out_lap": False},
                    {"lap_number": 4, "lap_duration": 98.2, "is_pit_out_lap": False},
                ]
            if driver_number == 14:
                return [
                    {"lap_number": 1, "lap_duration": 100.0, "is_pit_out_lap": False},
                    {"lap_number": 2, "lap_duration": 95.4, "is_pit_out_lap": False},
                    {"lap_number": 4, "lap_duration": 95.8, "is_pit_out_lap": False},
                ]
            return [
                {"lap_number": 1, "lap_duration": 101.0, "is_pit_out_lap": False},
                {"lap_number": 2, "lap_duration": 96.1, "is_pit_out_lap": False},
                {"lap_number": 4, "lap_duration": 96.3, "is_pit_out_lap": False},
            ]

        def get_race_control(self, session_key: int):
            return [{"lap_number": 3, "category": "SafetyCar", "flag": "YELLOW", "message": "SAFETY CAR DEPLOYED"}]

    client = TestClient(create_app(RankingClient()))
    res = client.get("/api/sessions/7953/top-drivers")
    assert res.status_code == 200
    body = res.json()
    assert body["driver_numbers"] == [14, 55]
    assert body["drivers"][0]["fastest_clean_lap_s"] == 95.4
    assert body["drivers"][1]["fastest_clean_lap_s"] == 96.1


def test_seo_favicon_robots_sitemap_and_catalog_cache():
    client = TestClient(create_app(StubOpenF1Client()))

    fav = client.get("/favicon.ico")
    assert fav.status_code == 200
    assert "image/svg+xml" in fav.headers["content-type"]

    robots = client.get("/robots.txt")
    assert robots.status_code == 200
    assert "text/plain" in robots.headers["content-type"]
    assert "Sitemap: https://pitwall-tempo.vercel.app/sitemap.xml" in robots.text

    sitemap = client.get("/sitemap.xml")
    assert sitemap.status_code == 200
    assert "application/xml" in sitemap.headers["content-type"]
    assert "https://pitwall-tempo.vercel.app/" in sitemap.text

    home = client.get("/")
    assert home.status_code == 200
    assert 'name="description"' in home.text
    assert 'property="og:title"' in home.text
    assert 'property="og:image"' in home.text
    assert 'name="twitter:card"' in home.text

    cat = client.get("/api/catalog?year=2023")
    assert cat.status_code == 200
    assert cat.headers.get("cache-control") == "public, max-age=300, s-maxage=3600"


def test_api_rate_limit_returns_429():
    client = TestClient(create_app(StubOpenF1Client()))
    for _ in range(120):
        res = client.get("/api/catalog?year=2023")
        assert res.status_code == 200
    blocked = client.get("/api/catalog?year=2023")
    assert blocked.status_code == 429
    assert "Rate limit exceeded" in blocked.json()["detail"]
    assert "retry-after" in blocked.headers


def test_race_control_deleted_flag_is_driver_specific():
    from src.analysis import get_race_control_lap_flags

    rc = [
        {"lap_number": 50, "driver_number": None, "message": "CAR 1 (VER) TIME 1:35.000 DELETED - TRACK LIMITS"},
        {"lap_number": 41, "driver_number": 14, "message": "CAR 14 (ALO) TIME 2:06.713 DELETED"},
    ]
    flags_50 = get_race_control_lap_flags(rc, 50, driver_numbers=[14, 55])
    assert flags_50["deleted"] is False
    flags_41 = get_race_control_lap_flags(rc, 41, driver_numbers=[14, 55])
    assert flags_41["deleted"] is True


def test_cross_view_lap_time_and_gap_arithmetic_consistency():
    client = TestClient(create_app(StubOpenF1Client()))
    analysis = client.get("/api/sessions/7953/analysis?drivers=4,81").json()
    fcl = analysis.get("fastest_clean_laps", [])
    assert len(fcl) == 2
    tokens = ",".join(f"{e['driver_number']}:{e['lap_number']}" for e in fcl)
    tel = client.get(f"/api/sessions/7953/telemetry?laps={tokens}").json()
    assert len(tel["laps"]) == 2
    by_code = {e["driver_code"]: e["lap_duration_s"] for e in fcl}
    for lap in tel["laps"]:
        assert abs(lap["lap_duration_s"] - by_code[lap["driver_code"]]) <= 0.001
    sorted_laps = sorted(tel["laps"], key=lambda x: x["lap_duration_s"])
    expected_gap = round(sorted_laps[1]["lap_duration_s"] - sorted_laps[0]["lap_duration_s"], 3)
    assert round(sorted_laps[1]["gap_to_ref_s"], 3) == expected_gap


def test_lap_index_includes_replay_events():
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/sessions/7953/lap-index?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert "events" in body
    assert isinstance(body["events"], list)
    for ev in body["events"]:
        assert {"lap", "end_lap", "type", "driver_code", "driver_number", "detail"} <= set(ev.keys())
        assert ev["type"] in {"pit", "sc", "vsc", "flag"}


def test_compute_corner_minisector_insights():
    from src.analysis import compute_corner_minisector_insights

    tel = {
        "reference_lap_id": "14:50",
        "laps": [
            {
                "lap_id": "14:50",
                "driver_code": "ALO",
                "team_colour": "#358C75",
                "distance_pct": [i * 4.0 for i in range(26)],
                "elapsed_s": [i * 3.8 for i in range(26)],
                "speed": [200 + (i % 5) * 15 for i in range(26)],
                "x": [float(i * 10) for i in range(26)],
                "y": [float((i % 4) * 5) for i in range(26)],
            },
            {
                "lap_id": "55:37",
                "driver_code": "SAI",
                "team_colour": "#F91536",
                "distance_pct": [i * 4.0 for i in range(26)],
                "elapsed_s": [i * 3.85 for i in range(26)],
                "speed": [195 + (i % 5) * 14 for i in range(26)],
                "x": [float(i * 10) for i in range(26)],
                "y": [float((i % 4) * 5) for i in range(26)],
            },
        ],
    }
    res = compute_corner_minisector_insights(tel, top_n=6)
    assert res["has_insights"] is True
    assert len(res["segments"]) == 6
    assert res["segments"][0]["abs_delta_s"] >= res["segments"][1]["abs_delta_s"]
    assert res["sector_boundaries_estimated"] is True
    assert "Sector N/A" in res["segments"][0]["label"]
    res_with_bounds = compute_corner_minisector_insights(tel, top_n=6, sector_boundaries_pct=(33.3, 66.7))
    assert res_with_bounds["sector_boundaries_estimated"] is False
    assert res_with_bounds["segments"][0]["label"].startswith("Sector ")
    assert compute_corner_minisector_insights({"laps": [tel["laps"][0]]})["has_insights"] is False


def test_more_than_two_drivers_rejected_with_400():
    client = TestClient(create_app(StubOpenF1Client()))

    r_ana = client.get("/api/sessions/7953/analysis?drivers=4,81,14")
    assert r_ana.status_code == 400
    assert "2 drivers" in r_ana.json()["detail"]

    r_tel = client.get("/api/sessions/7953/telemetry?laps=4:2,81:2,14:2")
    assert r_tel.status_code == 400
    assert "2 drivers" in r_tel.json()["detail"]

    r_rep = client.get("/api/sessions/7953/lap-replay?drivers=4,81,14&lap=2")
    assert r_rep.status_code == 400
    assert "2 drivers" in r_rep.json()["detail"]

    # Multiple laps of <=2 distinct drivers remain allowed on /telemetry
    r_tel_ok = client.get("/api/sessions/7953/telemetry?laps=4:2,4:3,81:2")
    assert r_tel_ok.status_code == 200


def test_qualifying_and_practice_analysis_suppress_race_semantics():
    class QualiStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            if session_key == 9901:
                return {
                    "session_key": 9901,
                    "session_type": "Qualifying",
                    "session_name": "Qualifying",
                }
            return {
                "session_key": 9902,
                "session_type": "Practice",
                "session_name": "Practice 1",
            }

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 14, "name_acronym": "ALO", "full_name": "Fernando ALONSO", "team_name": "Aston Martin", "team_colour": "358C75"},
                {"driver_number": 55, "name_acronym": "SAI", "full_name": "Carlos SAINZ", "team_name": "Williams", "team_colour": "64C4FF"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 4, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            if driver_number == 14:
                return [
                    {"lap_number": 1, "lap_duration": 95.0, "is_pit_out_lap": True},
                    {"lap_number": 2, "lap_duration": 83.210, "is_pit_out_lap": False},
                    {"lap_number": 3, "lap_duration": 82.861, "is_pit_out_lap": False},
                ]
            return [
                {"lap_number": 1, "lap_duration": 96.0, "is_pit_out_lap": True},
                {"lap_number": 2, "lap_duration": 83.400, "is_pit_out_lap": False},
                {"lap_number": 3, "lap_duration": 83.042, "is_pit_out_lap": False},
            ]

    client = TestClient(create_app(QualiStub()))
    for sess_key, expected_type in [(9901, "Qualifying"), (9902, "Practice")]:
        res = client.get(f"/api/sessions/{sess_key}/analysis?drivers=14,55&fuel_effect=0.06&pit_loss=23")
        assert res.status_code == 200
        body = res.json()
        assert body["session_type"] == expected_type
        assert body["is_race_session"] is False
        assert body["fuel_effect"] == 0.0
        assert body["pit_loss"] == 0.0
        assert body["neutralized_laps"] == []
        assert body["degradation"] == []
        assert body["pit_crossovers"] == []
        assert all(lap["cumulative_time_s"] is None for lap in body["laps"])
        assert all(lap["race_trace_delta_s"] is None for lap in body["laps"])
        assert body["headline"] == {
            "leader_code": "ALO",
            "leader_lap_s": 82.861,
            "trailer_code": "SAI",
            "trailer_lap_s": 83.042,
            "gap_s": 0.181,
        }


def test_catalog_season_preservation_and_invalid_params():
    client = TestClient(create_app(StubOpenF1Client()))

    # Preserved GP and session across seasons
    res_match = client.get("/api/catalog?year=2024&match_event=sakhir&match_session=qualifying")
    assert res_match.status_code == 200
    body = res_match.json()
    assert body["has_events"] is True
    assert body["resolution"]["event_preserved"] is True
    assert body["resolution"]["session_preserved"] is True
    assert body["resolution"]["matched_session_key"] == 7949
    assert body["resolution"]["fallback_reason"] is None

    # Missing GP/session reports explicit fallback reason
    res_miss = client.get("/api/catalog?year=2024&match_event=imola&match_session=sprint")
    assert res_miss.status_code == 200
    miss_res = res_miss.json()["resolution"]
    assert miss_res["event_preserved"] is False
    assert miss_res["session_preserved"] is False
    assert "imola" in miss_res["fallback_reason"].lower()

    # Invalid year / session / drivers return clean 400/422 JSON
    assert client.get("/api/catalog?year=2020").status_code == 422
    assert client.get("/api/catalog?year=abc").status_code == 422
    assert client.get("/api/sessions/abc/drivers").status_code == 422
    assert client.get("/api/sessions/7953/analysis?drivers=").status_code == 400
    assert client.get("/api/sessions/7953/analysis?drivers=14,").status_code == 400
    assert client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=0").status_code == 422
    assert client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=121").status_code == 422


def test_lap_replay_contract_flags_and_missing_telemetry():
    class ReplayStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_race_control(self, session_key: int):
            return [
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
                {"lap_number": 8, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
                {"lap_number": 9, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
                {"lap_number": 10, "category": "Other", "driver_number": 4, "message": "CAR 4 (NOR) TIME 1:35.000 DELETED - TRACK LIMITS"},
            ]

    client = TestClient(create_app(ReplayStub()))

    # Normal flying lap (lap 2): both drivers have aligned samples and no flags
    r_ok = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=2")
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["lap"] == 2
    assert body["total_laps"] == 11
    assert body["session_type"] == "Race"
    assert body["flags"] == {
        "pit": False,
        "safety_car": False,
        "vsc": False,
        "deleted": False,
        "missing_telemetry": False,
    }
    assert len(body["drivers"]) == 2
    nor, pia = body["drivers"]
    assert nor["code"] == "NOR" and nor["number"] == 4
    assert nor["compound"] == "SOFT" and nor["tyre_age"] == 1
    assert nor["lap_time"] == 96.42
    assert nor["samples"][0]["t"] == 0.0
    assert abs(nor["samples"][-1]["t"] - 96.42) < 1e-3
    assert {"t", "x", "y", "speed", "throttle", "brake", "gear", "drs"}.issubset(nor["samples"][0].keys())
    assert pia["code"] == "PIA" and pia["number"] == 81

    # VSC lap (lap 5)
    r_vsc = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=5")
    assert r_vsc.status_code == 200
    assert r_vsc.json()["flags"]["vsc"] is True
    assert r_vsc.json()["flags"]["safety_car"] is False

    # Pit-in lap (lap 6)
    r_pit = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=6")
    assert r_pit.status_code == 200
    assert r_pit.json()["flags"]["pit"] is True

    # Safety car lap (lap 8)
    r_sc = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=8")
    assert r_sc.status_code == 200
    assert r_sc.json()["flags"]["safety_car"] is True

    # Deleted lap (lap 10)
    r_del = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=10")
    assert r_del.status_code == 200
    assert r_del.json()["flags"]["deleted"] is True

    # Missing telemetry / missing lap_duration (lap 11 for driver 81)
    r_miss = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=11")
    assert r_miss.status_code == 200
    miss_body = r_miss.json()
    assert miss_body["flags"]["missing_telemetry"] is True
    pia_l11 = next(d for d in miss_body["drivers"] if d["number"] == 81)
    assert pia_l11["lap_time"] is None
    assert pia_l11["samples"] == []


def test_lap_index_contract_durations_flags_missing_and_guards():
    class IndexStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_race_control(self, session_key: int):
            return [
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
                {"lap_number": 8, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
                {"lap_number": 9, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
                {"lap_number": 10, "category": "Other", "driver_number": 4, "message": "CAR 4 (NOR) TIME 1:35.000 DELETED - TRACK LIMITS"},
            ]

    client = TestClient(create_app(IndexStub()))
    res = client.get("/api/sessions/7953/lap-index?drivers=4,81")
    assert res.status_code == 200
    assert res.headers.get("cache-control") == "public, max-age=300, s-maxage=3600"
    body = res.json()
    assert body["total_laps"] == 11
    assert body["session_type"] == "Race"
    assert len(body["laps"]) == 11

    # Lap 2: duration_s = max(96.42, 96.67) = 96.67
    lap2 = body["laps"][1]
    assert lap2["lap"] == 2
    assert lap2["duration_s"] == 96.67
    assert lap2["flags"] == {
        "pit": False,
        "safety_car": False,
        "vsc": False,
        "deleted": False,
        "missing_telemetry": False,
    }
    assert lap2["drivers"] == [
        {"number": 4, "lap_time": 96.42, "missing": False},
        {"number": 81, "lap_time": 96.67, "missing": False},
    ]

    # VSC (lap 5), Pit (lap 6 & 7), SC (lap 8 & 9), Deleted (lap 10)
    assert body["laps"][4]["flags"]["vsc"] is True
    assert body["laps"][5]["flags"]["pit"] is True
    assert body["laps"][7]["flags"]["safety_car"] is True
    assert body["laps"][9]["flags"]["deleted"] is True

    # Lap 11: driver 81 has missing lap_duration -> missing=True, missing_telemetry=True, duration_s uses driver 4
    lap11 = body["laps"][10]
    assert lap11["lap"] == 11
    assert lap11["flags"]["missing_telemetry"] is True
    assert lap11["duration_s"] == 95.16
    assert lap11["drivers"] == [
        {"number": 4, "lap_time": 95.16, "missing": False},
        {"number": 81, "lap_time": None, "missing": True},
    ]

    # >2 drivers rejected with 400 JSON
    r_3drv = client.get("/api/sessions/7953/lap-index?drivers=4,81,14")
    assert r_3drv.status_code == 400
    assert "2 drivers" in r_3drv.json()["detail"]

    # Invalid driver / session guards
    assert client.get("/api/sessions/7953/lap-index?drivers=").status_code == 400
    assert client.get("/api/sessions/7953/lap-index?drivers=abc").status_code == 400
    assert client.get("/api/sessions/7953/lap-index?drivers=4,99").status_code == 400
    assert client.get("/api/sessions/0/lap-index?drivers=4,81").status_code == 422
    assert client.get("/api/sessions/abc/lap-index?drivers=4,81").status_code == 422

    class EmptySessionStub(StubOpenF1Client):
        def get_drivers(self, session_key: int):
            return []

    empty_client = TestClient(create_app(EmptySessionStub()))
    assert empty_client.get("/api/sessions/999999/lap-index?drivers=4,81").status_code == 400


def test_catalog_distinguishes_testing_and_picks_2025_bahrain_race():
    class Bahrain2025Stub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            return [
                {
                    "meeting_key": 1253,
                    "meeting_name": None,
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_key": 9683,
                    "session_name": "Day 1",
                    "session_type": "Practice",
                    "date_start": "2025-02-26T07:00:00+00:00",
                },
                {
                    "meeting_key": 1253,
                    "meeting_name": None,
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_key": 9685,
                    "session_name": "Day 3",
                    "session_type": "Practice",
                    "date_start": "2025-02-28T07:00:00+00:00",
                },
                {
                    "meeting_key": 1257,
                    "meeting_name": None,
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_key": 10007,
                    "session_name": "Practice 1",
                    "session_type": "Practice",
                    "date_start": "2025-04-11T11:30:00+00:00",
                },
                {
                    "meeting_key": 1257,
                    "meeting_name": None,
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_key": 10010,
                    "session_name": "Qualifying",
                    "session_type": "Qualifying",
                    "date_start": "2025-04-12T16:00:00+00:00",
                },
                {
                    "meeting_key": 1257,
                    "meeting_name": None,
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_key": 10014,
                    "session_name": "Race",
                    "session_type": "Race",
                    "date_start": "2025-04-13T15:00:00+00:00",
                },
            ]

    client = TestClient(create_app(Bahrain2025Stub()))

    # Catalog distinguishes Testing vs Race weekend
    r_cat = client.get("/api/catalog?year=2025&match_event=sakhir&match_session=race")
    assert r_cat.status_code == 200
    body = r_cat.json()
    ev_by_key = {ev["meeting_key"]: ev for ev in body["events"]}
    assert ev_by_key[1253]["is_testing"] is True
    assert ev_by_key[1253]["has_race"] is False
    assert ev_by_key[1253]["meeting_name"] == "Bahrain Testing"
    assert ev_by_key[1253]["event_slug"] == "sakhir-testing"
    assert ev_by_key[1253]["sessions"][0]["session_category"] == "testing"

    assert ev_by_key[1257]["is_testing"] is False
    assert ev_by_key[1257]["has_race"] is True
    assert ev_by_key[1257]["meeting_name"] == "Bahrain"
    assert ev_by_key[1257]["event_slug"] == "sakhir"
    assert [s["session_category"] for s in ev_by_key[1257]["sessions"]] == ["practice", "qualifying", "race"]

    # Resolution picks real 2025 Bahrain Race (10014), never Testing (9685)
    assert body["resolution"]["matched_meeting_key"] == 1257
    assert body["resolution"]["matched_session_key"] == 10014
    assert body["resolution"]["event_preserved"] is True
    assert body["resolution"]["session_preserved"] is True
    assert body["resolution"]["fallback_reason"] is None

    # Country-name match ("bahrain") also picks real Race (10014), never Testing
    r_country = client.get("/api/catalog?year=2025&match_event=bahrain&match_session=race")
    assert r_country.status_code == 200
    assert r_country.json()["resolution"]["matched_meeting_key"] == 1257
    assert r_country.json()["resolution"]["matched_session_key"] == 10014


def test_race_control_deleted_lap_none_no_500_and_strict_driver_lap_filter():
    from src.analysis import get_race_control_lap_flags

    rc = [
        {
            "lap_number": None,
            "category": "Other",
            "driver_number": 4,
            "message": "CAR 4 (NOR) TIME 1:35.000 DELETED - TRACK LIMITS AT TURN 4 (LAP 3)",
        },
        {
            "lap_number": None,
            "category": "Other",
            "driver_number": None,
            "message": "CAR 14 (ALO) TIME 1:36.100 DELETED - TRACK LIMITS (LAP 3)",
        },
    ]

    # Must not raise NameError (import re) when lap_number is None
    flags_l3_nor = get_race_control_lap_flags(rc, 3, driver_numbers=[4, 81])
    assert flags_l3_nor["deleted"] is True

    # Must not match wrong lap or unselected driver
    flags_l4_nor = get_race_control_lap_flags(rc, 4, driver_numbers=[4, 81])
    assert flags_l4_nor["deleted"] is False

    flags_l3_other = get_race_control_lap_flags(rc, 3, driver_numbers=[81])
    assert flags_l3_other["deleted"] is False

    class DeletedQualiStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Qualifying", "session_name": "Qualifying"}

        def get_race_control(self, session_key: int):
            return rc

    client = TestClient(create_app(DeletedQualiStub()))
    res = client.get("/api/sessions/7768/lap-index?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["laps"][2]["flags"]["deleted"] is True
    assert body["laps"][3]["flags"]["deleted"] is False


def test_runaway_sc_closed_by_red_flag():
    from src.analysis import get_race_control_lap_flags

    rc = [
        {"lap_number": 7, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
        {"lap_number": 8, "category": "Flag", "flag": "RED", "message": "RED FLAG"},
        {"lap_number": 57, "category": "Flag", "flag": "CHEQUERED", "message": "CHEQUERED FLAG"},
    ]

    # SC active on L7-L8, closed at Red Flag (L8), must NOT span to L57
    assert get_race_control_lap_flags(rc, 7, [4, 81])["safety_car"] is True
    assert get_race_control_lap_flags(rc, 8, [4, 81])["safety_car"] is True
    assert get_race_control_lap_flags(rc, 12, [4, 81])["safety_car"] is False
    assert get_race_control_lap_flags(rc, 57, [4, 81])["safety_car"] is False

    class RedFlagSCStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_race_control(self, session_key: int):
            return rc

    client = TestClient(create_app(RedFlagSCStub()))
    res = client.get("/api/sessions/7787/lap-index?drivers=4,81")
    assert res.status_code == 200
    sc_events = [ev for ev in res.json()["events"] if ev["type"] == "sc"]
    assert sc_events
    assert all(ev["end_lap"] <= 8 for ev in sc_events)


def test_trailing_zero_or_none_duration_laps_do_not_inflate_total_laps():
    class PostChequeredStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_laps(self, session_key: int, driver_number: int):
            laps = super().get_laps(session_key, driver_number)
            # Ensure lap 11 has valid duration for both, then add a trailing post-chequered lap 12 with None/0.0
            laps[-1]["lap_duration"] = 95.5
            laps.append(
                {
                    "lap_number": 12,
                    "date_start": "2023-03-05T15:20:00+00:00",
                    "lap_duration": None if driver_number == 4 else 0.0,
                    "duration_sector_1": None,
                    "duration_sector_2": None,
                    "duration_sector_3": None,
                    "is_pit_out_lap": False,
                }
            )
            return laps

    client = TestClient(create_app(PostChequeredStub()))
    res = client.get("/api/sessions/7953/lap-index?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["total_laps"] == 11
    assert len(body["laps"]) == 11


def test_roster_valid_defaults_and_explicit_more_than_two_drivers_400():
    class Saudi2024Stub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_drivers(self, session_key: int):
            return [
                {
                    "driver_number": 1,
                    "name_acronym": "VER",
                    "full_name": "Max VERSTAPPEN",
                    "team_name": "Red Bull Racing",
                    "team_colour": "3671C6",
                },
                {
                    "driver_number": 16,
                    "name_acronym": "LEC",
                    "full_name": "Charles LECLERC",
                    "team_name": "Ferrari",
                    "team_colour": "E80020",
                },
            ]

    client = TestClient(create_app(Saudi2024Stub()))
    # Roster-valid pair succeeds
    r_ok = client.get("/api/sessions/9480/lap-index?drivers=1,16")
    assert r_ok.status_code == 200
    # >2 drivers must still be rejected with 400
    r_3drv = client.get("/api/sessions/9480/lap-index?drivers=1,16,55")
    assert r_3drv.status_code == 400


def test_replay_events_deduplicates_markers():
    class DuplicateRCStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_race_control(self, session_key: int):
            return [
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
                {"lap_number": 8, "category": "Flag", "flag": "RED", "message": "RED FLAG"},
                {"lap_number": 8, "category": "Flag", "flag": "RED", "message": "RED FLAG"},
            ]

    client = TestClient(create_app(DuplicateRCStub()))
    res = client.get("/api/sessions/7953/lap-index?drivers=4,81")
    assert res.status_code == 200
    events = res.json()["events"]
    vsc_events = [ev for ev in events if ev["type"] == "vsc" and ev["lap"] == 5]
    assert len(vsc_events) == 1
    red_events = [ev for ev in events if ev["type"] in ("red_flag", "flag") and ev["lap"] == 8]
    assert len(red_events) <= 1


def test_catalog_2026_deduplicates_duplicate_meetings():
    class Catalog2026Stub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            return [
                {
                    "session_key": 11301,
                    "meeting_key": 1301,
                    "meeting_name": "Bahrain Grand Prix",
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_name": "Race",
                    "session_type": "Race",
                    "date_start": "2026-03-08T15:00:00+00:00",
                },
                {
                    "session_key": 11301,
                    "meeting_key": 1301,
                    "meeting_name": "Bahrain Grand Prix",
                    "country_name": "Bahrain",
                    "location": "Sakhir",
                    "circuit_short_name": "Sakhir",
                    "session_name": "Race",
                    "session_type": "Race",
                    "date_start": "2026-03-08T15:00:00+00:00",
                },
            ]

    client = TestClient(create_app(Catalog2026Stub()))
    res = client.get("/api/catalog?year=2026")
    assert res.status_code == 200
    events = res.json()["events"]
    assert len(events) == 1
    assert len(events[0]["sessions"]) == 1


def test_lap_index_partial_degrade_on_auxiliary_failure():
    import requests

    class PartialDegradeStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_race_control(self, session_key: int):
            raise requests.HTTPError("429 Too Many Requests")

        def get_stints(self, session_key: int, driver_number: int):
            if driver_number == 81:
                raise requests.HTTPError("502 Bad Gateway")
            return super().get_stints(session_key, driver_number)

    client = TestClient(create_app(PartialDegradeStub()))
    res = client.get("/api/sessions/7953/lap-index?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["total_laps"] == 11
    assert len(body["laps"]) == 11


class _SessionDistanceStub(StubOpenF1Client):
    """Stub with configurable session metadata, per-driver max lap, and bulk session laps."""

    def __init__(
        self,
        *,
        session_type: str = "Race",
        session_name: str = "Race",
        pair_max_lap: int = 57,
        session_max_lap: int = 57,
        fail_session_laps: bool = False,
    ) -> None:
        super().__init__()
        self._session_type = session_type
        self._session_name = session_name
        self._pair_max_lap = pair_max_lap
        self._session_max_lap = session_max_lap
        self._fail_session_laps = fail_session_laps
        self.session_laps_calls = 0

    def get_session_by_key(self, session_key: int):
        return {
            "session_key": session_key,
            "session_type": self._session_type,
            "session_name": self._session_name,
        }

    def get_stints(self, session_key: int, driver_number: int):
        return [
            {
                "stint_number": 1,
                "lap_start": 1,
                "lap_end": self._pair_max_lap,
                "compound": "MEDIUM",
                "tyre_age_at_start": 0,
            }
        ]

    def get_laps(self, session_key: int, driver_number: int):
        t0 = datetime(2025, 3, 2, 15, 0, 0, tzinfo=timezone.utc)
        offset = 0.2 if driver_number == 81 else 0.0
        return [
            {
                "lap_number": i,
                "date_start": (t0 + timedelta(seconds=i * 92)).isoformat(),
                "lap_duration": round(91.5 + offset + 0.04 * i, 3),
                "duration_sector_1": 29.5,
                "duration_sector_2": 39.0,
                "duration_sector_3": round(23.0 + offset + 0.04 * i, 3),
                "is_pit_out_lap": False,
            }
            for i in range(1, self._pair_max_lap + 1)
        ]

    def get_session_laps(self, session_key: int):
        import requests

        self.session_laps_calls += 1
        if self._fail_session_laps:
            raise requests.HTTPError("429 Too Many Requests")
        rows = [
            {"driver_number": 1, "lap_number": self._session_max_lap, "lap_duration": 91.2},
            # Trailing zero-duration/null lap should not inflate session distance
            {"driver_number": 1, "lap_number": self._session_max_lap + 1, "lap_duration": None},
            {"driver_number": 4, "lap_number": self._pair_max_lap, "lap_duration": 92.1},
        ]
        return rows


def test_retired_pair_race_distance_explicit_semantics():
    stub = _SessionDistanceStub(session_type="Race", session_name="Race", pair_max_lap=32, session_max_lap=57)
    client = TestClient(create_app(stub))

    for path in (
        "/api/sessions/9693/analysis?drivers=4,81",
        "/api/sessions/9693/lap-index?drivers=4,81",
        "/api/sessions/9693/lap-replay?drivers=4,81&lap=1",
    ):
        res = client.get(path)
        assert res.status_code == 200
        body = res.json()
        assert body["session_total_laps"] == 57
        assert body["comparison_total_laps"] == 32
        assert body["total_laps"] == 57
        assert body["total_laps_source"] == "session"
        if path.endswith("lap-index?drivers=4,81"):
            assert len(body["laps"]) == 32


def test_finisher_pair_race_distance_equality():
    stub = _SessionDistanceStub(session_type="Race", session_name="Race", pair_max_lap=57, session_max_lap=57)
    client = TestClient(create_app(stub))
    res = client.get("/api/sessions/7953/analysis?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["session_total_laps"] == 57
    assert body["comparison_total_laps"] == 57
    assert body["total_laps"] == 57
    assert body["total_laps_source"] == "session"


def test_qualifying_semantics_use_comparison_only():
    stub = _SessionDistanceStub(
        session_type="Qualifying",
        session_name="Qualifying",
        pair_max_lap=17,
        session_max_lap=24,
    )
    client = TestClient(create_app(stub))
    res = client.get("/api/sessions/7768/analysis?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["session_total_laps"] is None
    assert body["comparison_total_laps"] == 17
    assert body["total_laps"] == 17
    assert body["total_laps_source"] == "comparison"
    assert stub.session_laps_calls == 0


def test_sprint_semantics_use_session_distance():
    stub = _SessionDistanceStub(
        session_type="Race",
        session_name="Sprint",
        pair_max_lap=15,
        session_max_lap=19,
    )
    client = TestClient(create_app(stub))
    res = client.get("/api/sessions/9901/lap-index?drivers=4,81")
    assert res.status_code == 200
    body = res.json()
    assert body["session_total_laps"] == 19
    assert body["comparison_total_laps"] == 15
    assert body["total_laps"] == 19
    assert body["total_laps_source"] == "session"


def test_race_distance_comparison_fallback_when_bulk_fetch_fails():
    stub = _SessionDistanceStub(
        session_type="Race",
        session_name="Race",
        pair_max_lap=32,
        session_max_lap=57,
        fail_session_laps=True,
    )
    client = TestClient(create_app(stub))
    for path in (
        "/api/sessions/9693/analysis?drivers=4,81",
        "/api/sessions/9693/lap-index?drivers=4,81",
        "/api/sessions/9693/lap-replay?drivers=4,81&lap=1",
    ):
        res = client.get(path)
        assert res.status_code == 200
        body = res.json()
        assert body["session_total_laps"] is None
        assert body["comparison_total_laps"] == 32
        assert body["total_laps"] == 32
        assert body["total_laps_source"] == "comparison_fallback"


def test_openf1_client_get_session_total_laps_caches_bulk_fetch(tmp_path):
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    api = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = [
        {"driver_number": 1, "lap_number": 57, "lap_duration": 90.4},
        {"driver_number": 14, "lap_number": 32, "lap_duration": 91.1},
        {"driver_number": 14, "lap_number": 33, "lap_duration": None},
    ]
    api.session.get = MagicMock(return_value=mock_resp)

    assert api.get_session_total_laps(9693) == 57
    assert api.get_session_total_laps(9693) == 57
    assert api.session.get.call_count == 1
    called_url = api.session.get.call_args[0][0]
    assert "/v1/laps?session_key=9693" in called_url

    # Fresh client instance reading from the same disk cache makes 0 HTTP requests
    api2 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    api2.session.get = MagicMock(side_effect=AssertionError("Should read from disk cache"))
    assert api2.get_session_total_laps(9693) == 57


def test_deleted_lap_parses_affected_driver_and_lap_from_message():
    from src.analysis import get_race_control_lap_flags

    class DeletedLapStub(StubOpenF1Client):
        def get_race_control(self, session_key: int):
            return [
                {
                    "lap_number": 55,
                    "category": "Other",
                    "flag": None,
                    "driver_number": None,
                    "message": "CAR 4 (NOR) TIME 1:35.257 DELETED - TRACK LIMITS AT TURN 7 LAP 50 19:28:08",
                }
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 57, "compound": "HARD", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": n,
                    "lap_duration": 95.257 if n == 50 else 95.5,
                    "duration_sector_1": 30.5,
                    "duration_sector_2": 41.2,
                    "duration_sector_3": 23.8,
                    "is_pit_out_lap": False,
                    "date_start": f"2023-03-05T16:{n // 60:02d}:{n % 60:02d}+00:00",
                }
                for n in range(48, 57)
            ]

    rc = DeletedLapStub().get_race_control(7953)
    assert get_race_control_lap_flags(rc, 50, [4])["deleted"] is True
    assert get_race_control_lap_flags(rc, 55, [4])["deleted"] is False
    assert get_race_control_lap_flags(rc, 50, [81])["deleted"] is False

    client = TestClient(create_app(DeletedLapStub()))
    res = client.get("/api/sessions/7953/analysis?drivers=4,81")
    assert res.status_code == 200
    nor_laps = {l["lap_number"]: l for l in res.json()["laps"] if l["driver_number"] == 4}
    assert nor_laps[50]["is_clean"] is False
    assert nor_laps[50]["exclude_reason"] == "deleted_lap"
    assert nor_laps[55]["is_clean"] is True


def test_rolling_safety_car_start_and_local_clear_flags():
    from src.analysis import extract_neutralized_spans, get_neutralized_laps, get_race_control_lap_flags

    rc = [
        {"lap_number": 1, "category": "Other", "flag": None, "scope": None, "message": "RACE WILL START BEHIND THE SAFETY CAR"},
        {"lap_number": 1, "category": "Flag", "flag": "GREEN", "scope": "Track", "message": "GREEN LIGHT - PIT EXIT OPEN"},
        {"lap_number": 2, "category": "Flag", "flag": "CLEAR", "scope": "Sector", "message": "CLEAR IN TRACK SECTOR 11"},
        {"lap_number": 4, "category": "Other", "flag": None, "scope": None, "message": "ROLLING START"},
        {"lap_number": 10, "category": "SafetyCar", "flag": None, "scope": "Track", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
        {"lap_number": 11, "category": "Flag", "flag": "CLEAR", "scope": "Sector", "message": "CLEAR IN TRACK SECTOR 4"},
        {"lap_number": 12, "category": "SafetyCar", "flag": None, "scope": "Track", "message": "VIRTUAL SAFETY CAR ENDING"},
    ]
    spans = extract_neutralized_spans(rc)
    assert {"type": "sc", "start_lap": 1, "end_lap": 4} in spans
    assert {"type": "vsc", "start_lap": 10, "end_lap": 12} in spans
    assert {1, 2, 3, 4, 10, 11, 12} <= get_neutralized_laps(rc)
    assert get_race_control_lap_flags(rc, 3)["safety_car"] is True
    assert get_race_control_lap_flags(rc, 11)["vsc"] is True


def test_pit_corroboration_removes_phantom_l1_pit_keeps_verified_l12():
    class SpaVerStub(StubOpenF1Client):
        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"},
                {"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris", "team_name": "McLaren", "team_colour": "FF8000"},
            ]

        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_stints(self, session_key: int, driver_number: int):
            if driver_number == 1:
                return [
                    {"stint_number": 1, "lap_start": 1, "lap_end": 1, "compound": "INTERMEDIATE", "tyre_age_at_start": 0},
                    {"stint_number": 2, "lap_start": 2, "lap_end": 12, "compound": "MEDIUM", "tyre_age_at_start": 0},
                    {"stint_number": 3, "lap_start": 13, "lap_end": 15, "compound": "MEDIUM", "tyre_age_at_start": 0},
                ]
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 15, "compound": "MEDIUM", "tyre_age_at_start": 0}]

        def get_pit(self, session_key: int, driver_number: int | None = None):
            if driver_number in (None, 1):
                return [{"session_key": session_key, "driver_number": 1, "lap_number": 12, "pit_duration": 25.9}]
            return []

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": n,
                    "lap_duration": 110.0,
                    "is_pit_out_lap": (driver_number == 1 and n == 13),
                    "date_start": f"2025-07-27T14:{n:02d}:00+00:00",
                }
                for n in range(1, 16)
            ]

    client = TestClient(create_app(SpaVerStub()))
    res = client.get("/api/sessions/9939/lap-index?drivers=1,4")
    assert res.status_code == 200
    pit_events = [ev for ev in res.json()["events"] if ev["type"] == "pit" and ev["driver_number"] == 1]
    assert [ev["lap"] for ev in pit_events] == [12]


def test_testing_lap_above_120_loads_and_session_bound_enforced():
    class Testing141Stub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Practice", "session_name": "Day 3"}

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 141, "compound": "MEDIUM", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": n,
                    "lap_duration": 94.342 if n == 124 else 95.0,
                    "date_start": "2026-02-20T12:00:00+00:00",
                }
                for n in range(1, 142)
            ]

    client = TestClient(create_app(Testing141Stub()))
    ok = client.get("/api/sessions/11468/lap-replay?drivers=4,81&lap=124")
    assert ok.status_code == 200
    assert ok.json()["lap"] == 124
    too_high = client.get("/api/sessions/11468/lap-replay?drivers=4,81&lap=142")
    assert too_high.status_code == 422


def test_corner_insights_use_actual_sector_boundaries():
    from src.analysis import compute_corner_minisector_insights

    n = 100
    tel = {
        "reference_lap_id": "14:50",
        "laps": [
            {
                "lap_id": "14:50",
                "driver_code": "ALO",
                "team_colour": "#229971",
                "distance_pct": [float(i) for i in range(n)],
                "elapsed_s": [float(i) * 0.9 for i in range(n)],
                "speed": [250.0] * n,
            },
            {
                "lap_id": "55:50",
                "driver_code": "SAI",
                "team_colour": "#da291c",
                "distance_pct": [float(i) for i in range(n)],
                "elapsed_s": [float(i) * 0.91 for i in range(n)],
                "speed": [248.0] * n,
            },
        ],
    }
    res = compute_corner_minisector_insights(tel, num_minisectors=25, top_n=25, sector_boundaries_pct=(25.0, 75.0))
    by_mini = {s["minisector"]: s for s in res["segments"]}
    # Minisector 8 spans ~28%-32%, which is Sector 2 under (25, 75) instead of Sector 1 under equal thirds
    assert by_mini[8]["sector"] == 2
    # Minisector 18 spans ~68%-72%, which is Sector 2 under (25, 75) instead of Sector 3 under equal thirds
    assert by_mini[18]["sector"] == 2


def test_interior_missing_lap_duration_preserves_later_cumulative_timing():
    import pandas as pd
    from src.analysis import compute_race_trace

    df = pd.DataFrame(
        [
            {"driver_code": "VER", "lap_number": 1, "lap_duration": 95.0, "date_start": "2025-01-01T14:00:00+00:00"},
            {"driver_code": "VER", "lap_number": 2, "lap_duration": 92.0, "date_start": "2025-01-01T14:01:35+00:00"},
            {"driver_code": "VER", "lap_number": 3, "lap_duration": None, "date_start": "2025-01-01T14:03:07+00:00"},
            {"driver_code": "VER", "lap_number": 4, "lap_duration": 91.0, "date_start": "2025-01-01T14:04:39+00:00"},
        ]
    )
    out = compute_race_trace(df).set_index("lap_number")
    assert pd.isna(out.loc[3, "cumulative_time_s"])
    assert pd.notna(out.loc[4, "cumulative_time_s"])
    assert round(float(out.loc[4, "cumulative_time_s"]), 3) == 370.0


def test_catalog_separates_2026_testing_meetings_and_excludes_from_gp_count():
    class TestingCatalogStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            return [
                {
                    "meeting_key": 1304,
                    "meeting_name": "Pre-Season Testing",
                    "session_key": 11460,
                    "session_name": "Day 1",
                    "session_type": "Practice",
                    "country_name": "Bahrain",
                    "location": "Bahrain",
                    "circuit_short_name": "Sakhir",
                    "circuit_key": 63,
                    "date_start": "2026-02-11T07:00:00+00:00",
                    "is_cancelled": False,
                },
                {
                    "meeting_key": 1305,
                    "meeting_name": "Pre-Season Testing",
                    "session_key": 11468,
                    "session_name": "Day 3",
                    "session_type": "Practice",
                    "country_name": "Bahrain",
                    "location": "Bahrain",
                    "circuit_short_name": "Sakhir",
                    "circuit_key": 63,
                    "date_start": "2026-02-20T07:00:00+00:00",
                    "is_cancelled": False,
                },
                {
                    "meeting_key": 1306,
                    "meeting_name": "Australian Grand Prix",
                    "session_key": 11500,
                    "session_name": "Race",
                    "session_type": "Race",
                    "country_name": "Australia",
                    "location": "Melbourne",
                    "circuit_short_name": "Melbourne",
                    "circuit_key": 10,
                    "date_start": "2026-03-08T04:00:00+00:00",
                    "is_cancelled": False,
                },
            ]

    client = TestClient(create_app(TestingCatalogStub()))
    res = client.get("/api/catalog?year=2026")
    assert res.status_code == 200
    body = res.json()
    assert [e["meeting_key"] for e in body["events"]] == [1304, 1305, 1306]
    assert body["gp_count"] == 1
    assert body["events"][0]["is_testing"] is True
    assert body["events"][1]["is_testing"] is True
    assert body["events"][2]["is_testing"] is False


def test_empty_laps_session_returns_zero_totals_across_analysis_index_and_replay():
    class EmptyLapsStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            return [
                {
                    "meeting_key": 1269,
                    "meeting_name": "Azerbaijan Grand Prix",
                    "session_key": 9900,
                    "session_name": "Qualifying",
                    "session_type": "Qualifying",
                    "country_name": "Azerbaijan",
                    "location": "Baku",
                    "circuit_short_name": "Baku",
                    "circuit_key": 144,
                    "date_start": "2025-09-20T12:00:00+00:00",
                    "is_cancelled": False,
                }
            ]

        def get_laps(self, session_key: int, driver_number=None):
            return []

        def get_stints(self, session_key: int, driver_number=None):
            return []

        def get_pit(self, session_key: int, driver_number=None):
            return []

        def get_race_control(self, session_key: int):
            return []

    client = TestClient(create_app(EmptyLapsStub()))
    for path, expect_laps_key in [
        ("/api/sessions/9900/analysis?drivers=4,81", True),
        ("/api/sessions/9900/lap-index?drivers=4,81", True),
        ("/api/sessions/9900/lap-replay?drivers=4,81&lap=1", False),
    ]:
        res = client.get(path)
        assert res.status_code == 200, f"{path} failed: {res.status_code} {res.text}"
        body = res.json()
        assert body["total_laps"] == 0
        assert body["comparison_total_laps"] == 0
        assert body["session_total_laps"] is None
        if expect_laps_key:
            assert body["laps"] == []


def test_p1_1_analysis_exposes_date_start_and_missing_row_safety():
    """P1-1: /analysis must expose date_start so replay GAP uses lap-start separation."""

    class QatarMissingRowStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 5, "name_acronym": "BOR", "full_name": "Gabriel Bortoleto", "team_name": "Kick Sauber", "team_colour": "52E252"},
                {"driver_number": 23, "name_acronym": "ALB", "full_name": "Alexander Albon", "team_name": "Williams", "team_colour": "64C4FF"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 41, "compound": "MEDIUM", "tyre_age_at_start": 0}]

        def get_race_control(self, session_key: int):
            return []

        def get_laps(self, session_key: int, driver_number: int):
            t0 = datetime(2025, 11, 30, 16, 0, 0, tzinfo=timezone.utc)
            laps = []
            # BOR (5) is missing row 20 (duration ~89.845s); ALB (23) has all 40 rows.
            # At L40, real date_start separation is 66.376s (BOR behind ALB).
            for n in range(1, 41):
                if driver_number == 5 and n == 20:
                    continue
                if driver_number == 23:
                    dt = t0 + timedelta(seconds=(n - 1) * 89.845)
                else:
                    # BOR starts L40 66.376s after ALB
                    dt = t0 + timedelta(seconds=(n - 1) * 89.845 + (66.376 if n >= 21 else 0.0))
                laps.append(
                    {
                        "lap_number": n,
                        "date_start": dt.isoformat(),
                        "lap_duration": 89.845,
                        "duration_sector_1": 30.0,
                        "duration_sector_2": 30.0,
                        "duration_sector_3": 29.845,
                        "is_pit_out_lap": False,
                    }
                )
            return laps

    client = TestClient(create_app(QatarMissingRowStub()))
    res = client.get("/api/sessions/11428/analysis?drivers=5,23")
    assert res.status_code == 200
    body = res.json()
    bor_l40 = next(r for r in body["laps"] if r["driver_number"] == 5 and r["lap_number"] == 40)
    alb_l40 = next(r for r in body["laps"] if r["driver_number"] == 23 and r["lap_number"] == 40)
    assert bor_l40.get("date_start") is not None
    assert alb_l40.get("date_start") is not None


def test_p1_2_deleted_qualifying_lap_excluded_by_time_match():
    """P1-2: Bahrain Qualifying 7768 GAS L5 (91.818s, announced as LAP 6) must be excluded."""

    class BahrainQuali7768Stub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Qualifying", "session_name": "Qualifying"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 10, "name_acronym": "GAS", "full_name": "Pierre Gasly", "team_name": "Alpine", "team_colour": "0093CC"},
                {"driver_number": 31, "name_acronym": "OCO", "full_name": "Esteban Ocon", "team_name": "Alpine", "team_colour": "0093CC"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 6, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_race_control(self, session_key: int):
            return [
                {
                    "lap_number": None,
                    "category": "Other",
                    "flag": None,
                    "driver_number": None,
                    "message": "CAR 10 (GAS) TIME 1:31.818 DELETED - TRACK LIMITS AT TURN 15 LAP 6 18:25:44",
                }
            ]

        def get_laps(self, session_key: int, driver_number: int):
            if driver_number == 10:
                return [
                    {"lap_number": 1, "lap_duration": 132.06, "is_pit_out_lap": True, "date_start": "2023-03-04T15:13:30.625000+00:00"},
                    {"lap_number": 2, "lap_duration": 92.181, "is_pit_out_lap": False, "date_start": "2023-03-04T15:15:42.685000+00:00"},
                    {"lap_number": 3, "lap_duration": 112.506, "is_pit_out_lap": False, "date_start": "2023-03-04T15:17:14.902000+00:00"},
                    {"lap_number": 4, "lap_duration": 309.12, "is_pit_out_lap": True, "date_start": "2023-03-04T15:21:55.772000+00:00"},
                    {"lap_number": 5, "lap_duration": 91.818, "is_pit_out_lap": False, "date_start": "2023-03-04T15:24:16.520000+00:00"},
                    {"lap_number": 6, "lap_duration": 114.566, "is_pit_out_lap": False, "date_start": "2023-03-04T15:25:48.377000+00:00"},
                ]
            return [
                {"lap_number": 1, "lap_duration": 130.0, "is_pit_out_lap": True, "date_start": "2023-03-04T15:13:30+00:00"},
                {"lap_number": 2, "lap_duration": 92.500, "is_pit_out_lap": False, "date_start": "2023-03-04T15:15:40+00:00"},
            ]

    client = TestClient(create_app(BahrainQuali7768Stub()))
    res = client.get("/api/sessions/7768/analysis?drivers=10,31")
    assert res.status_code == 200
    body = res.json()
    gas_laps = {r["lap_number"]: r for r in body["laps"] if r["driver_number"] == 10}
    assert gas_laps[5]["is_clean"] is False
    assert gas_laps[5]["exclude_reason"] == "deleted_lap"
    assert gas_laps[6]["is_clean"] is True
    gas_best = next(e for e in body["fastest_clean_laps"] if e["driver_number"] == 10)
    assert gas_best["lap_number"] == 2
    assert gas_best["lap_duration_s"] == 92.181

    # Also verify Sprint Qualifying deletion handling
    class SprintQualiStub(BahrainQuali7768Stub):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Qualifying", "session_name": "Sprint Qualifying"}

    sq_client = TestClient(create_app(SprintQualiStub()))
    sq_res = sq_client.get("/api/sessions/7769/analysis?drivers=10,31")
    assert sq_res.status_code == 200
    sq_gas_best = next(e for e in sq_res.json()["fastest_clean_laps"] if e["driver_number"] == 10)
    assert sq_gas_best["lap_duration_s"] == 92.181

    # Deletion marker in lap-index must sit on L5, not L6
    idx_res = client.get("/api/sessions/7768/lap-index?drivers=10,31")
    assert idx_res.status_code == 200
    idx_laps = {l["lap"]: l for l in idx_res.json()["laps"]}
    assert idx_laps[5]["flags"]["deleted"] is True
    assert idx_laps[6]["flags"]["deleted"] is False


def test_p1_3_telemetry_accepts_in_session_lap_above_120_with_session_bounds():
    """P1-3: /telemetry must accept in-session laps >120 (e.g. 11468 SAI L124) and reject beyond session."""

    class TestingTelemetry11468Stub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Practice", "session_name": "Day 3"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 55, "name_acronym": "SAI", "full_name": "Carlos Sainz", "team_name": "Williams", "team_colour": "64C4FF"},
                {"driver_number": 23, "name_acronym": "ALB", "full_name": "Alexander Albon", "team_name": "Williams", "team_colour": "64C4FF"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 141, "compound": "MEDIUM", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": n,
                    "lap_duration": 94.342 if n == 124 else 95.0,
                    "duration_sector_1": 30.0,
                    "duration_sector_2": 40.0,
                    "duration_sector_3": 24.342 if n == 124 else 25.0,
                    "date_start": "2026-02-20T12:00:00+00:00",
                }
                for n in range(1, 142)
            ]

    client = TestClient(create_app(TestingTelemetry11468Stub()))
    ok = client.get("/api/sessions/11468/telemetry?laps=55:124")
    assert ok.status_code == 200, ok.text
    assert ok.json()["laps"][0]["lap_number"] == 124

    # Combined telemetry request >120 also works
    ok_both = client.get("/api/sessions/11468/telemetry?laps=55:124,23:124")
    assert ok_both.status_code == 200, ok_both.text
    assert len(ok_both.json()["laps"]) == 2

    # Beyond session laps rejected cleanly
    beyond = client.get("/api/sessions/11468/telemetry?laps=55:142")
    assert beyond.status_code == 400


def test_p1_4_infringement_notices_never_create_neutralized_spans():
    """P1-4: Infringement/investigation messages mentioning SC/VSC must NOT create spans."""
    from src.analysis import extract_neutralized_spans, get_neutralized_laps

    # Real cached messages from Australia 9693
    rc_9693 = [
        {"lap_number": 1, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
        {"lap_number": 2, "category": "SafetyCar", "message": "SAFETY CAR THROUGH THE PIT LANE"},
        {"lap_number": 5, "category": "Other", "message": "SAFETY CAR WILL USE START/FINISH STRAIGHT"},
        {"lap_number": 7, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
        {"lap_number": 8, "category": "Other", "message": "INCIDENT INVOLVING CAR 14 (ALO) NOTED - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 9, "category": "Other", "message": "INCIDENT INVOLVING CAR 22 (TSU) NOTED - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 9, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CAR 14 (ALO) UNDER INVESTIGATION - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 10, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CAR 22 (TSU) UNDER INVESTIGATION - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 18, "category": "Other", "message": "INCIDENT INVOLVING CAR 23 (ALB) NOTED - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 19, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CAR 23 (ALB) UNDER INVESTIGATION - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 20, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CAR 14 (ALO) NO FURTHER ACTION - SAFETY CAR INFRINGEMENT"},
        {"lap_number": 34, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
        {"lap_number": 40, "category": "Other", "message": "LAPPED CARS MAY NOW OVERTAKE THE SAFETY CAR: 5, 31, 87, 30"},
        {"lap_number": 41, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
        {"lap_number": 47, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
        {"lap_number": 51, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
    ]
    n_9693 = get_neutralized_laps(rc_9693)
    for false_lap in (8, 9, 10, 18, 19, 20):
        assert false_lap not in n_9693, f"9693 false SC on L{false_lap}: {extract_neutralized_spans(rc_9693)}"
    assert {1, 7, 34, 41, 47, 51} <= n_9693

    # Real cached messages from Singapore 9165
    rc_9165 = [
        {"lap_number": 20, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
        {"lap_number": 22, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
        {"lap_number": 44, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
        {"lap_number": 45, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
        {"lap_number": 50, "category": "Other", "message": "PIT EXIT INCIDENT INVOLVING CARS 11 (PER) AND 23 (ALB) NOTED - VSC INFRINGEMENT"},
        {"lap_number": 51, "category": "Other", "message": "FIA STEWARDS: PIT EXIT INCIDENT INVOLVING CARS 11 (PER) AND 23 (ALB) WILL BE INVESTIGATED AFTER THE RACE - VSC INFRINGEMENT"},
    ]
    n_9165 = get_neutralized_laps(rc_9165)
    assert 50 not in n_9165 and 51 not in n_9165
    assert {20, 21, 22, 44, 45} <= n_9165

    # Real cached messages from Canada 11291
    rc_11291 = [
        {"lap_number": 3, "category": "Other", "message": "INCIDENT INVOLVING CARS 77 (BOT) AND 18 (STR) NOTED - STARTING PROCEDURE INFRINGEMENT - OUT OF POSITION AT SAFETY CAR LINE"},
        {"lap_number": 10, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CARS 77 (BOT) AND 18 (STR) NO FURTHER ACTION - STARTING PROCEDURE INFRINGEMENT - OUT OF POSITION AT SAFETY CAR LINE"},
        {"lap_number": 31, "category": "SafetyCar", "message": "VSC DEPLOYED"},
        {"lap_number": 32, "category": "SafetyCar", "message": "VSC ENDING"},
        {"lap_number": 46, "category": "SafetyCar", "message": "VSC DEPLOYED"},
        {"lap_number": 46, "category": "SafetyCar", "message": "VSC ENDING"},
        {"lap_number": 53, "category": "SafetyCar", "message": "VSC DEPLOYED"},
        {"lap_number": 54, "category": "SafetyCar", "message": "VSC ENDING"},
        {"lap_number": 55, "category": "Other", "message": "INCIDENT INVOLVING CAR 5 (BOR) NOTED - VSC INFRINGEMENT"},
        {"lap_number": 67, "category": "Other", "message": "FIA STEWARDS: INCIDENT INVOLVING CAR 5 (BOR) UNDER INVESTIGATION - VSC INFRINGEMENT"},
        {"lap_number": 68, "category": "Other", "message": "FIA STEWARDS: 5 SECOND TIME PENALTY FOR CAR 5 (BOR) - VSC INFRINGEMENT"},
    ]
    n_11291 = get_neutralized_laps(rc_11291)
    for false_lap in (3, 10, 55, 67, 68):
        assert false_lap not in n_11291, f"11291 false neutralization on L{false_lap}: {extract_neutralized_spans(rc_11291)}"
    assert {31, 32, 46, 53, 54} <= n_11291


def test_p2_9_corner_insights_missing_sector_boundaries_not_silent_equal_thirds():
    """P2-9: Missing sector_boundaries_pct must mark sectors as unavailable/estimated, not silent 33/67 thirds."""
    from src.analysis import compute_corner_minisector_insights

    n = 100
    tel = {
        "reference_lap_id": "14:50",
        "laps": [
            {
                "lap_id": "14:50",
                "driver_code": "ALO",
                "team_colour": "#229971",
                "distance_pct": [float(i) for i in range(n)],
                "elapsed_s": [float(i) * 0.9 for i in range(n)],
                "speed": [250.0] * n,
            },
            {
                "lap_id": "55:50",
                "driver_code": "SAI",
                "team_colour": "#da291c",
                "distance_pct": [float(i) for i in range(n)],
                "elapsed_s": [float(i) * 0.91 for i in range(n)],
                "speed": [248.0] * n,
            },
        ],
    }
    res = compute_corner_minisector_insights(tel, num_minisectors=25, top_n=5)
    assert res["sector_boundaries_estimated"] is True or res["segments"][0]["sector"] is None


def test_p3_static_asset_cache_headers():
    """P3: HTML, JS, and CSS must send Cache-Control: no-cache while /api/* stays cached."""
    client = TestClient(create_app(StubOpenF1Client()))

    for path in ("/", "/static/js/app.js", "/static/css/styles.css"):
        res = client.get(path)
        assert res.status_code == 200, f"{path} failed: {res.status_code}"
        cc = res.headers.get("Cache-Control", "")
        assert "no-cache" in cc, f"{path} missing no-cache header, got: {cc!r}"
        assert "immutable" not in cc, f"{path} must not be immutable: {cc!r}"

    api = client.get("/api/catalog?year=2023")
    assert api.status_code == 200
    assert api.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
    assert api.headers.get("CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"
    assert api.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"

    for misc in ("/favicon.ico", "/robots.txt", "/sitemap.xml"):
        assert client.get(misc).status_code == 200


def test_d1_untimed_pair_endpoints_agree_zero_laps():
    """D1: When selected drivers have zero positive-duration timed laps, /analysis, /lap-index, and /lap-replay agree on 0."""

    class UntimedPractice11413Stub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Practice", "session_name": "Practice 1"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 51, "name_acronym": "CAM", "full_name": "Cam Driver", "team_name": "Team A", "team_colour": "3671C6"},
                {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull", "team_colour": "3671C6"},
                {"driver_number": 34, "name_acronym": "DRV", "full_name": "Untimed One", "team_name": "Team B", "team_colour": "FF8000"},
                {"driver_number": 11, "name_acronym": "PER", "full_name": "Untimed Two", "team_name": "Team B", "team_colour": "FF8000"},
            ]

        def get_race_control(self, session_key: int):
            return []

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 2, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            t0 = "2026-10-23T17:30:00+00:00"
            if driver_number in (34, 11):
                return [
                    {"lap_number": 1, "date_start": t0, "lap_duration": None, "is_pit_out_lap": True},
                    {"lap_number": 2, "date_start": t0, "lap_duration": 0.0, "is_pit_out_lap": False},
                ]
            if driver_number == 51:
                return [
                    {"lap_number": 1, "date_start": t0, "lap_duration": None, "is_pit_out_lap": True},
                    {"lap_number": 2, "date_start": t0, "lap_duration": 1867.424, "is_pit_out_lap": False},
                ]
            return [
                {"lap_number": 1, "date_start": t0, "lap_duration": None, "is_pit_out_lap": True},
            ]

    client = TestClient(create_app(UntimedPractice11413Stub()))

    an_untimed = client.get("/api/sessions/11413/analysis?drivers=34,11")
    idx_untimed = client.get("/api/sessions/11413/lap-index?drivers=34,11")
    rep_untimed = client.get("/api/sessions/11413/lap-replay?drivers=34,11&lap=1")
    assert an_untimed.status_code == 200
    assert idx_untimed.status_code == 200
    assert rep_untimed.status_code == 200
    assert idx_untimed.json()["total_laps"] == 0
    assert idx_untimed.json()["laps"] == []
    assert an_untimed.json()["total_laps"] == 0
    assert an_untimed.json()["comparison_total_laps"] == 0
    assert rep_untimed.json()["total_laps"] == 0
    assert rep_untimed.json()["comparison_total_laps"] == 0

    # Neighbouring default pair [51, 1] stays at total_laps=2
    an_default = client.get("/api/sessions/11413/analysis?drivers=51,1")
    idx_default = client.get("/api/sessions/11413/lap-index?drivers=51,1")
    assert an_default.status_code == 200
    assert idx_default.status_code == 200
    assert an_default.json()["total_laps"] == 2
    assert an_default.json()["comparison_total_laps"] == 2
    assert idx_default.json()["total_laps"] == 2
    assert idx_default.json()["comparison_total_laps"] == 2


def test_replay_events_use_session_total_laps_for_early_retirement():
    """Replay events in /lap-index must use session total_laps so SC/VSC/flag events past comparison_total_laps are retained."""

    class EarlyRetireRaceStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_session_total_laps(self, session_key: int):
            return 57

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 10, "name_acronym": "GAS", "full_name": "Pierre Gasly", "team_name": "Alpine", "team_colour": "0093CC"},
                {"driver_number": 31, "name_acronym": "OCO", "full_name": "Esteban Ocon", "team_name": "Alpine", "team_colour": "0093CC"},
                {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull", "team_colour": "3671C6"},
            ]

        def get_race_control(self, session_key: int):
            return [
                {"lap_number": 5, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR DEPLOYED"},
                {"lap_number": 6, "category": "SafetyCar", "message": "VIRTUAL SAFETY CAR ENDING"},
                {"lap_number": 35, "category": "SafetyCar", "message": "SAFETY CAR DEPLOYED"},
                {"lap_number": 39, "category": "SafetyCar", "message": "SAFETY CAR IN THIS LAP"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            end = 57 if driver_number == 1 else 10
            return [{"stint_number": 1, "lap_start": 1, "lap_end": end, "compound": "MEDIUM", "tyre_age_at_start": 0}]

        def get_laps(self, session_key: int, driver_number: int):
            n_laps = 57 if driver_number == 1 else 10
            t0 = datetime(2023, 3, 5, 15, 0, 0, tzinfo=timezone.utc)
            return [
                {
                    "lap_number": i,
                    "date_start": (t0 + timedelta(seconds=i * 95)).isoformat(),
                    "lap_duration": 95.0,
                    "is_pit_out_lap": False,
                }
                for i in range(1, n_laps + 1)
            ]

    client = TestClient(create_app(EarlyRetireRaceStub()))
    res = client.get("/api/sessions/9999/lap-index?drivers=10,31")
    assert res.status_code == 200
    body = res.json()
    assert body["comparison_total_laps"] == 10
    assert body["total_laps"] == 57
    events = body["events"]
    assert any(
        ev.get("type") == "sc" and int(ev.get("lap") or 0) == 35
        for ev in events
    ), f"Expected SC event on lap 35 to be retained beyond comparison_total_laps=10; got {events}"


def test_version_endpoint_default_and_sanitized_env(monkeypatch):
    for var in ("VERCEL_GIT_COMMIT_SHA", "GIT_COMMIT_SHA", "RENDER_GIT_COMMIT", "VERCEL_ENV"):
        monkeypatch.delenv(var, raising=False)

    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/version")
    assert res.status_code == 200
    assert res.json() == {"service": "pitwall-tempo", "commit": "unknown", "env": "local"}
    assert res.headers.get("Cache-Control") == "no-store"
    assert res.headers.get("CDN-Cache-Control") == "no-store"
    assert res.headers.get("Vercel-CDN-Cache-Control") == "no-store"

    # Valid Vercel env values
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", "41AD321ABCDEF0123456789abcdef01234567890")
    monkeypatch.setenv("VERCEL_ENV", "production")
    res_prod = TestClient(create_app(StubOpenF1Client())).get("/api/version")
    assert res_prod.status_code == 200
    assert res_prod.json() == {
        "service": "pitwall-tempo",
        "commit": "41ad321abcdef0123456789abcdef01234567890",
        "env": "production",
    }

    # Invalid / injected SHA and unknown env fall back safely
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", "../../etc/passwd;rm")
    monkeypatch.setenv("VERCEL_ENV", "staging-secret-host")
    res_bad = TestClient(create_app(StubOpenF1Client())).get("/api/version")
    assert res_bad.status_code == 200
    assert res_bad.json() == {"service": "pitwall-tempo", "commit": "unknown", "env": "local"}


def test_security_headers_include_x_frame_options_and_apply_on_429():
    client = TestClient(create_app(StubOpenF1Client()))
    home = client.get("/")
    assert home.status_code == 200
    assert home.headers.get("X-Frame-Options") == "DENY"

    cat = client.get("/api/catalog?year=2023")
    assert cat.status_code == 200
    assert cat.headers.get("X-Frame-Options") == "DENY"

    for _ in range(119):
        assert client.get("/api/catalog?year=2023").status_code == 200
    blocked = client.get("/api/catalog?year=2023")
    assert blocked.status_code == 429
    assert blocked.headers.get("X-Frame-Options") == "DENY"
    assert blocked.headers.get("X-Content-Type-Options") == "nosniff"
    assert "default-src 'self'" in blocked.headers.get("Content-Security-Policy", "")
    assert blocked.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert blocked.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"


def test_input_validation_upper_bounds_and_string_limits():
    client = TestClient(create_app(StubOpenF1Client()))
    assert client.get("/api/sessions/1000000000000/drivers").status_code == 422
    assert client.get(f"/api/catalog?year=2023&match_event={'a' * 121}").status_code == 422
    assert client.get(f"/api/catalog?year=2023&match_session={'b' * 121}").status_code == 422
    assert client.get(f"/api/sessions/7953/analysis?drivers={'1,' * 80}1").status_code == 422
    assert client.get(f"/api/sessions/7953/telemetry?laps={'1:1,' * 40}1:1").status_code == 422


def test_openf1_client_rejects_disallowed_endpoint_and_bad_filter_key(tmp_path: Path):
    import pytest
    from src.openf1_client import OpenF1Client

    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    with pytest.raises(ValueError):
        o1.get("../etc/passwd")
    with pytest.raises(ValueError):
        o1.get("sessions/../../evil")
    with pytest.raises(ValueError):
        o1.get("sessions", raw_filters=["foo&evil=1"])


def test_error_responses_do_not_leak_internals():
    import requests as _req

    class FailingClient(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            raise _req.RequestException("upstream C:\\secret\\path token=xyz")

    class TimeoutClient(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            raise _req.Timeout("connect timeout to internal-host:8443")

    r502 = TestClient(create_app(FailingClient())).get("/api/catalog?year=2023")
    assert r502.status_code == 502
    assert r502.json() == {"detail": "Upstream data source unavailable"}
    assert "secret" not in r502.text and "token=" not in r502.text

    r504 = TestClient(create_app(TimeoutClient())).get("/api/catalog?year=2023")
    assert r504.status_code == 504
    assert r504.json() == {"detail": "Upstream data source timed out — please retry"}
    assert "internal-host" not in r504.text


def test_path_traversal_and_extreme_floats_rejected():
    client = TestClient(create_app(StubOpenF1Client()))
    for p in ["/static/../src/app.py", "/static/%2e%2e/src/app.py", "/static/..%2fsrc%2fapp.py"]:
        assert client.get(p).status_code == 404
    for q in ["fuel_effect=nan", "fuel_effect=inf", "iqr_k=nan", "iqr_k=inf", "pit_loss=-1"]:
        assert client.get(f"/api/sessions/7953/analysis?drivers=4,81&{q}").status_code == 422


def test_rate_limit_isolates_distinct_ips_and_applies_security_headers():
    client = TestClient(create_app(StubOpenF1Client()))
    ip_a = {"X-Forwarded-For": "10.0.0.1"}
    ip_b = {"X-Forwarded-For": "10.0.0.2"}

    for _ in range(120):
        res = client.get("/api/catalog?year=2023", headers=ip_a)
        assert res.status_code == 200

    blocked = client.get("/api/catalog?year=2023", headers=ip_a)
    assert blocked.status_code == 429
    assert "retry-after" in blocked.headers
    assert blocked.headers.get("X-Frame-Options") == "DENY"
    assert blocked.headers.get("X-Content-Type-Options") == "nosniff"
    assert "default-src 'self'" in blocked.headers.get("Content-Security-Policy", "")
    assert blocked.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert blocked.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"

    # Distinct client IP is isolated and unaffected
    other = client.get("/api/catalog?year=2023", headers=ip_b)
    assert other.status_code == 200


def test_openf1_client_cold_vs_warm_cache_call_count(tmp_path: Path):
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    calls = 0

    def fake_get(url, timeout=8):
        nonlocal calls
        calls += 1
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = [{"lap_number": 1, "lap_duration": 90.0}]
        return resp

    o1.session.get = fake_get  # type: ignore[assignment]
    cold = o1.get("laps", {"session_key": 7953})
    assert cold == [{"lap_number": 1, "lap_duration": 90.0}]
    assert calls == 1

    warm = o1.get("laps", {"session_key": 7953})
    assert warm == cold
    assert calls == 1


def test_openf1_client_concurrent_same_key_single_flight_no_stampede(tmp_path: Path):
    from concurrent.futures import ThreadPoolExecutor
    import threading
    import time
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    lock = threading.Lock()
    calls = 0
    barrier = threading.Barrier(10)

    def fake_get(url, timeout=8):
        nonlocal calls
        with lock:
            calls += 1
        time.sleep(0.08)
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = [{"session_key": 7953, "lap_number": 1}]
        return resp

    o1.session.get = fake_get  # type: ignore[assignment]

    def worker(_):
        barrier.wait(timeout=5)
        return o1.get("laps", {"session_key": 7953})

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(worker, range(10)))

    assert all(r == [{"session_key": 7953, "lap_number": 1}] for r in results)
    assert calls == 1, f"Expected single-flight 1 upstream call, got {calls} (stampede!)"


def test_openf1_client_concurrent_different_keys_paced_by_min_delay(tmp_path: Path):
    from concurrent.futures import ThreadPoolExecutor
    import threading
    import time
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    min_delay = 0.05
    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=min_delay)
    lock = threading.Lock()
    timestamps: list[float] = []
    barrier = threading.Barrier(4)

    def fake_get(url, timeout=8):
        with lock:
            timestamps.append(time.monotonic())
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = [{"url": url}]
        return resp

    o1.session.get = fake_get  # type: ignore[assignment]

    def worker(sess_key: int):
        barrier.wait(timeout=5)
        return o1.get("laps", {"session_key": sess_key})

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(worker, [1001, 1002, 1003, 1004]))

    assert len(results) == 4
    assert len(timestamps) == 4
    timestamps.sort()
    gaps = [timestamps[i] - timestamps[i - 1] for i in range(1, len(timestamps))]
    assert all(g >= min_delay * 0.75 for g in gaps), f"Expected pacing >= {min_delay * 0.75:.4f}s, got {gaps}"


def test_openf1_client_upstream_429_respects_retry_after_and_never_caches(tmp_path: Path):
    import pytest
    import requests as _req
    import time
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    # Case 1: transient 429 with Retry-After recovers on retry and then caches 200
    o1 = OpenF1Client(cache_dir=tmp_path / "recover", min_delay_s=0.0)
    calls = 0

    def flaky_get(url, timeout=8):
        nonlocal calls
        calls += 1
        resp = MagicMock()
        if calls == 1:
            resp.status_code = 429
            resp.headers = {"Retry-After": "0.1"}
            return resp
        resp.status_code = 200
        resp.json.return_value = [{"ok": True}]
        return resp

    o1.session.get = flaky_get  # type: ignore[assignment]
    t0 = time.monotonic()
    data = o1.get("laps", {"session_key": 7953})
    elapsed = time.monotonic() - t0
    assert data == [{"ok": True}]
    assert calls == 2
    assert elapsed >= 0.08
    # Subsequent call hits cache
    assert o1.get("laps", {"session_key": 7953}) == [{"ok": True}]
    assert calls == 2

    # Case 2: persistent 429 exhausts retries, raises 429 HTTPError, and never caches
    o2 = OpenF1Client(cache_dir=tmp_path / "exhaust", min_delay_s=0.0)
    exhaust_calls = 0

    def always_429(url, timeout=8):
        nonlocal exhaust_calls
        exhaust_calls += 1
        resp = MagicMock()
        resp.status_code = 429
        resp.headers = {"Retry-After": "0.01"}
        http_err = _req.HTTPError("429 Too Many Requests", response=resp)
        resp.raise_for_status.side_effect = http_err
        return resp

    o2.session.get = always_429  # type: ignore[assignment]
    with pytest.raises(_req.HTTPError):
        o2.get("laps", {"session_key": 7953})
    assert exhaust_calls == 3

    # Not cached: a fresh call tries upstream again
    with pytest.raises(_req.HTTPError):
        o2.get("laps", {"session_key": 7953})
    assert exhaust_calls == 6

    # Case 3: App maps exhausted upstream 429 cleanly with Retry-After and security headers
    class RateLimitedStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            resp = MagicMock()
            resp.status_code = 429
            resp.headers = {"Retry-After": "7"}
            raise _req.HTTPError("429", response=resp)

    r429 = TestClient(create_app(RateLimitedStub())).get("/api/catalog?year=2023")
    assert r429.status_code == 429
    assert r429.headers.get("Retry-After") == "7"
    assert r429.headers.get("X-Frame-Options") == "DENY"
    assert r429.headers.get("X-Content-Type-Options") == "nosniff"
    assert "rate-limited" in r429.json()["detail"].lower()


def test_openf1_client_timeout_and_concurrent_error_no_stampede_no_cache(tmp_path: Path):
    from concurrent.futures import ThreadPoolExecutor
    import pytest
    import requests as _req
    import threading
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    lock = threading.Lock()
    calls = 0
    barrier = threading.Barrier(6)

    def timeout_get(url, timeout=8):
        nonlocal calls
        with lock:
            calls += 1
        raise _req.Timeout("mock upstream timeout")

    o1.session.get = timeout_get  # type: ignore[assignment]

    def worker(_):
        barrier.wait(timeout=5)
        with pytest.raises(_req.Timeout):
            o1.get("laps", {"session_key": 9999})
        return True

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(worker, range(6)))

    assert all(results)
    assert calls == 3, f"Expected single-flight 3 timeout attempts, got {calls} (stampede!)"
    assert not any(tmp_path.glob("*.json")), "Timeout error must never be written to disk cache"

    # Subsequent call retries upstream (error was not cached)
    with pytest.raises(_req.Timeout):
        o1.get("laps", {"session_key": 9999})
    assert calls == 6

    # FastAPI maps Timeout to 504 with security headers
    class TimeoutStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            raise _req.Timeout("mock timeout")

    r504 = TestClient(create_app(TimeoutStub())).get("/api/catalog?year=2023")
    assert r504.status_code == 504
    assert r504.headers.get("X-Frame-Options") == "DENY"
    assert r504.headers.get("X-Content-Type-Options") == "nosniff"


def test_tiered_cdn_cache_headers_for_historical_vs_current_session():
    from datetime import datetime, timezone

    cur_year = datetime.now(timezone.utc).year

    class MetaStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            if session_key == 7953:
                return {
                    "session_key": 7953,
                    "session_type": "Race",
                    "session_name": "Race",
                    "date_start": "2023-03-05T15:00:00+00:00",
                }
            if session_key == 9999:
                return {
                    "session_key": 9999,
                    "session_type": "Race",
                    "session_name": "Race",
                    "date_start": f"{cur_year}-03-05T15:00:00+00:00",
                }
            return None

    client = TestClient(create_app(MetaStub()))
    for path in ("/api/sessions/7953/analysis?drivers=4,81", "/api/sessions/7953/lap-index?drivers=4,81"):
        r_hist = client.get(path)
        assert r_hist.status_code == 200
        assert r_hist.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
        assert r_hist.headers.get("CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"
        assert r_hist.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"

    for path in ("/api/sessions/9999/analysis?drivers=4,81", "/api/sessions/9999/lap-index?drivers=4,81"):
        r_cur = client.get(path)
        assert r_cur.status_code == 200
        assert r_cur.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
        assert r_cur.headers.get("CDN-Cache-Control") == "public, s-maxage=3600, stale-while-revalidate=86400"
        assert r_cur.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=3600, stale-while-revalidate=86400"


def test_response_cache_deduplicates_warm_requests_and_versions_key():
    from src.app import CACHE_SCHEMA_VERSION

    assert isinstance(CACHE_SCHEMA_VERSION, str) and len(CACHE_SCHEMA_VERSION) >= 2

    class CountingStub(StubOpenF1Client):
        def __init__(self) -> None:
            super().__init__()
            self.counts: dict[str, int] = {}

        def _bump(self, name: str) -> None:
            self.counts[name] = self.counts.get(name, 0) + 1

        def get_sessions_for_year(self, year: int):
            self._bump(f"sessions:{year}")
            return super().get_sessions_for_year(year)

        def get_drivers(self, session_key: int):
            self._bump(f"drivers:{session_key}")
            return super().get_drivers(session_key)

        def get_laps(self, session_key: int, driver_number: int):
            self._bump(f"laps:{session_key}:{driver_number}")
            return super().get_laps(session_key, driver_number)

        def get_stints(self, session_key: int, driver_number: int):
            self._bump(f"stints:{session_key}:{driver_number}")
            return super().get_stints(session_key, driver_number)

        def get_race_control(self, session_key: int):
            self._bump(f"rc:{session_key}")
            return super().get_race_control(session_key)

    stub = CountingStub()
    client = TestClient(create_app(stub))

    # Catalog warm hit avoids upstream call
    assert client.get("/api/catalog?year=2023").status_code == 200
    assert client.get("/api/catalog?year=2023").status_code == 200
    assert stub.counts["sessions:2023"] == 1

    # Distinct year misses cache
    assert client.get("/api/catalog?year=2024").status_code == 200
    assert stub.counts["sessions:2024"] == 1

    # Drivers warm hit avoids upstream call
    assert client.get("/api/sessions/7953/drivers").status_code == 200
    assert client.get("/api/sessions/7953/drivers").status_code == 200
    assert stub.counts["drivers:7953"] == 1

    # Lap-index warm hit avoids upstream call
    assert client.get("/api/sessions/7953/lap-index?drivers=4,81").status_code == 200
    snap_idx = dict(stub.counts)
    assert client.get("/api/sessions/7953/lap-index?drivers=4,81").status_code == 200
    assert stub.counts == snap_idx

    # Analysis warm hit avoids upstream call
    assert client.get("/api/sessions/7953/analysis?drivers=4,81").status_code == 200
    snap_ana = dict(stub.counts)
    assert client.get("/api/sessions/7953/analysis?drivers=4,81").status_code == 200
    assert stub.counts == snap_ana


def test_response_cache_never_caches_errors():
    import requests as _req

    class FlakyCatalogStub(StubOpenF1Client):
        def __init__(self) -> None:
            super().__init__()
            self.calls = 0

        def get_sessions_for_year(self, year: int):
            self.calls += 1
            if self.calls == 1:
                raise _req.RequestException("transient upstream error")
            return super().get_sessions_for_year(year)

    stub = FlakyCatalogStub()
    client = TestClient(create_app(stub))

    r1 = client.get("/api/catalog?year=2023")
    assert r1.status_code == 502
    assert stub.calls == 1

    r2 = client.get("/api/catalog?year=2023")
    assert r2.status_code == 200
    assert stub.calls == 2

    # Subsequent warm request hits cached 200
    r3 = client.get("/api/catalog?year=2023")
    assert r3.status_code == 200
    assert stub.calls == 2


def test_openf1_client_mem_cache_is_bounded_lru(tmp_path: Path):
    from unittest.mock import MagicMock
    from src.openf1_client import OpenF1Client

    o1 = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0, max_mem_entries=3)

    def fake_get(url, timeout=8):
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = [{"url": url}]
        return resp

    o1.session.get = fake_get  # type: ignore[assignment]

    for key in (101, 102, 103, 104):
        o1.get("laps", {"session_key": key})

    assert len(o1._mem_cache) == 3
    k101 = o1._cache_path("laps", {"session_key": 101}).name
    k104 = o1._cache_path("laps", {"session_key": 104}).name
    assert k101 not in o1._mem_cache
    assert k104 in o1._mem_cache


def test_precomputed_cold_open_zero_upstream_calls():
    from src.app import DEFAULT_PRECOMPUTED_DIR

    class ForbidUpstreamClient(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            raise AssertionError(f"Unexpected upstream catalog call for year={year}")

        def get_drivers(self, session_key: int):
            raise AssertionError(f"Unexpected upstream drivers call for session_key={session_key}")

    client = TestClient(create_app(ForbidUpstreamClient(), precomputed_dir=DEFAULT_PRECOMPUTED_DIR))

    r_cat = client.get("/api/catalog?year=2023")
    assert r_cat.status_code == 200
    body_cat = r_cat.json()
    assert body_cat["year"] == 2023
    assert body_cat["has_events"] is True
    assert len(body_cat["events"]) >= 20
    assert r_cat.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
    assert r_cat.headers.get("CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"
    assert r_cat.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"

    r_match = client.get("/api/catalog?year=2023&match_event=sakhir&match_session=race")
    assert r_match.status_code == 200
    assert r_match.json()["resolution"]["event_preserved"] is True
    assert r_match.json()["resolution"]["session_preserved"] is True
    assert r_match.json()["resolution"]["matched_session_key"] == 7953

    r_drv = client.get("/api/sessions/7953/drivers")
    assert r_drv.status_code == 200
    drv_body = r_drv.json()
    assert drv_body["session_key"] == 7953
    assert len(drv_body["drivers"]) >= 18
    assert r_drv.headers.get("Cache-Control") == "public, max-age=300, s-maxage=3600"
    assert r_drv.headers.get("CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"
    assert r_drv.headers.get("Vercel-CDN-Cache-Control") == "public, s-maxage=86400, stale-while-revalidate=604800"


def test_precomputed_fallback_on_unbundled_year_and_session():
    from src.app import DEFAULT_PRECOMPUTED_DIR

    calls: list[tuple[str, int]] = []

    class TrackingStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            calls.append(("catalog", year))
            return super().get_sessions_for_year(year)

        def get_drivers(self, session_key: int):
            calls.append(("drivers", session_key))
            return super().get_drivers(session_key)

    client = TestClient(create_app(TrackingStub(), precomputed_dir=DEFAULT_PRECOMPUTED_DIR))

    # Bundled 2023 -> 0 upstream calls
    assert client.get("/api/catalog?year=2023").status_code == 200
    assert calls == []

    # Unbundled year 2027 -> falls back to OpenF1 stub
    assert client.get("/api/catalog?year=2027").status_code == 200
    assert ("catalog", 2027) in calls

    # Unbundled session key -> falls back to OpenF1 stub
    assert client.get("/api/sessions/888888/drivers").status_code == 200
    assert ("drivers", 888888) in calls


def test_precomputed_schema_version_mismatch_falls_back(tmp_path: Path):
    import gzip
    import json

    stale_cat = {
        "schema_version": "v0-stale",
        "generated_at": "2020-01-01T00:00:00+00:00",
        "years": {"2023": {"year": 2023, "has_events": False, "gp_count": 0, "events": []}},
    }
    stale_drv = {
        "schema_version": "v0-stale",
        "generated_at": "2020-01-01T00:00:00+00:00",
        "sessions": {"7953": []},
    }
    (tmp_path / "catalogs.json.gz").write_bytes(gzip.compress(json.dumps(stale_cat).encode("utf-8")))
    (tmp_path / "drivers.json.gz").write_bytes(gzip.compress(json.dumps(stale_drv).encode("utf-8")))

    calls: list[str] = []

    class FallbackStub(StubOpenF1Client):
        def get_sessions_for_year(self, year: int):
            calls.append(f"catalog:{year}")
            return super().get_sessions_for_year(year)

        def get_drivers(self, session_key: int):
            calls.append(f"drivers:{session_key}")
            return super().get_drivers(session_key)

    client = TestClient(create_app(FallbackStub(), precomputed_dir=tmp_path))

    r_cat = client.get("/api/catalog?year=2023")
    assert r_cat.status_code == 200
    assert len(r_cat.json()["events"]) == 2
    assert "catalog:2023" in calls

    r_drv = client.get("/api/sessions/7953/drivers")
    assert r_drv.status_code == 200
    assert len(r_drv.json()["drivers"]) == 3
    assert "drivers:7953" in calls


def test_precomputed_bundles_integrity_and_no_telemetry_bloat():
    import gzip
    import json
    from src.app import CACHE_SCHEMA_VERSION, DEFAULT_PRECOMPUTED_DIR

    cat_path = DEFAULT_PRECOMPUTED_DIR / "catalogs.json.gz"
    drv_path = DEFAULT_PRECOMPUTED_DIR / "drivers.json.gz"
    assert cat_path.is_file() and drv_path.is_file()

    cat_raw = gzip.decompress(cat_path.read_bytes()).decode("utf-8")
    drv_raw = gzip.decompress(drv_path.read_bytes()).decode("utf-8")
    cat_data = json.loads(cat_raw)
    drv_data = json.loads(drv_raw)

    assert cat_data["schema_version"] == CACHE_SCHEMA_VERSION
    assert drv_data["schema_version"] == CACHE_SCHEMA_VERSION
    assert cat_data.get("generated_at") and drv_data.get("generated_at")
    assert {"2023", "2024", "2025", "2026"}.issubset(set(cat_data["years"].keys()))
    assert len(drv_data["sessions"]) >= 475

    # Ensure no telemetry / location / replay payloads leaked into bundles
    for forbidden in ('"car_data"', '"samples"', '"speed"', '"throttle"', '"brake"', '"rpm"', '"laps"'):
        assert forbidden not in cat_raw
        assert forbidden not in drv_raw


def test_openf1_client_allows_position_and_caches_starting_grid(tmp_path: Path):
    """OpenF1Client must allow /v1/position and cache get_positions responses."""
    from src.openf1_client import OpenF1Client

    assert "position" in OpenF1Client.ALLOWED_ENDPOINTS
    client = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    assert hasattr(client, "get_positions")

    calls: list[str] = []

    class _FakeResp:
        status_code = 200
        headers = {}

        def json(self):
            return [
                {"session_key": 7953, "driver_number": 1, "position": 1, "date": "2023-03-05T14:01:06.787000+00:00"},
                {"session_key": 7953, "driver_number": 11, "position": 2, "date": "2023-03-05T14:01:06.787000+00:00"},
            ]

        def raise_for_status(self):
            return None

    def _fake_get(url, timeout=8):
        calls.append(url)
        return _FakeResp()

    client.session.get = _fake_get
    first = client.get_positions(7953, date_lte="2023-03-05T15:03:53+00:00")
    second = client.get_positions(7953, date_lte="2023-03-05T15:03:53+00:00")
    assert len(first) == 2 and second == first
    assert len(calls) == 1
    assert "/position?" in calls[0]
    assert "session_key=7953" in calls[0]


def test_lap_replay_exposes_pre_lights_grid_pos_bahrain_7953_ver_vs_per():
    """Lap 1 replay must expose pre-lights grid_pos (VER P1, PER P2) — never post-T1 LEC P2."""

    class BahrainGridStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"},
                {"driver_number": 11, "name_acronym": "PER", "full_name": "Sergio Perez", "team_name": "Red Bull Racing", "team_colour": "3671C6"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 57, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_race_control(self, session_key: int):
            return []

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": 1,
                    "date_start": "2023-03-05T15:03:38.500000+00:00",
                    "lap_duration": 99.359 if driver_number == 1 else 101.405,
                    "is_pit_out_lap": False,
                }
            ]

        def get_positions(self, session_key: int, date_lte: str | None = None):
            # Pre-lights grid: VER P1, PER P2, LEC P3
            # Post-T1 update (+12s after lights out): LEC overtook PER to P2 — must NOT override pre-lights grid!
            return [
                {"driver_number": 1, "position": 1, "date": "2023-03-05T14:01:06.787000+00:00"},
                {"driver_number": 11, "position": 2, "date": "2023-03-05T14:01:06.787000+00:00"},
                {"driver_number": 16, "position": 3, "date": "2023-03-05T14:01:06.787000+00:00"},
                {"driver_number": 11, "position": 3, "date": "2023-03-05T15:03:50.000000+00:00"},
                {"driver_number": 16, "position": 2, "date": "2023-03-05T15:03:50.000000+00:00"},
            ]

    client = TestClient(create_app(BahrainGridStub()))
    res = client.get("/api/sessions/7953/lap-replay?drivers=1,11&lap=1")
    assert res.status_code == 200
    body = res.json()
    assert body["grid_source"] == "openf1_position"
    by_num = {d["number"]: d for d in body["drivers"]}
    assert by_num[1]["grid_pos"] == 1
    assert by_num[11]["grid_pos"] == 2


def test_lap_replay_grid_pos_graceful_degrade_and_qualifying_omitted():
    """If /v1/position fails, lap-replay still returns 200 with grid_pos=None and grid_source=unavailable."""

    class FailingPosStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            if session_key == 7768:
                return {"session_key": session_key, "session_type": "Qualifying", "session_name": "Qualifying"}
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race"}

        def get_drivers(self, session_key: int):
            return [
                {"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris", "team_name": "McLaren", "team_colour": "FF8000"},
                {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"},
            ]

        def get_stints(self, session_key: int, driver_number: int):
            return [{"stint_number": 1, "lap_start": 1, "lap_end": 20, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_race_control(self, session_key: int):
            return []

        def get_laps(self, session_key: int, driver_number: int):
            return [
                {
                    "lap_number": 1,
                    "date_start": "2024-11-03T15:49:57.515000+00:00",
                    "lap_duration": 92.218 if driver_number == 4 else 99.654,
                    "is_pit_out_lap": False,
                }
            ]

        def get_positions(self, session_key: int, date_lte: str | None = None):
            raise RuntimeError("upstream 503")

    client = TestClient(create_app(FailingPosStub()))
    r_race = client.get("/api/sessions/9636/lap-replay?drivers=4,1&lap=1")
    assert r_race.status_code == 200
    b_race = r_race.json()
    assert b_race["grid_source"] == "unavailable"
    assert all(d["grid_pos"] is None for d in b_race["drivers"])

    r_quali = client.get("/api/sessions/7768/lap-replay?drivers=4,1&lap=1")
    assert r_quali.status_code == 200
    b_quali = r_quali.json()
    assert all(d["grid_pos"] is None for d in b_quali["drivers"])


def test_js_grid_start_correction_bahrain_china_brazil_and_guards():
    """Verify resolveStandingGridStartCorrection and existing Race Clock / Ghost / Lapped guards in Node."""
    import json
    import subprocess

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{
  resolveStandingGridStartCorrection,
  computeRaceClockOffsets,
  formatSimGapLabel,
}} from '{sim_replay_url}';

function makeDrv(code, num, gridPos, x0, y0, dx, dy, lapTime = 100) {{
  const samples = [];
  for (let i = 0; i <= 20; i++) {{
    const t = i * 0.25;
    const step = i * i * 0.5;
    samples.push({{ t, x: x0 + dx * step, y: y0 + dy * step, speed: i * 10 }});
  }}
  return {{ code, number: num, gridPos, lapTime, maxT: lapTime, samples }};
}}

const out = {{
  // Bahrain 2023 (7953): VER P1 at (-280,3559), PER P2 at (-280,3575) — wrong direction (+16 units ahead)
  bahrain: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, -280, 3559, 0.03, 1.0, 99.359),
    makeDrv('PER', 11, 2, -280, 3575, 0.03, 1.0, 101.405),
    {{ isRace: true, lap: 1 }}
  ),
  // China 2026 Sprint (11240): SAI P15 & ALO P17 both at (-8325,-7058) — collapsed 0.0m duplicate
  china_sprint: resolveStandingGridStartCorrection(
    makeDrv('SAI', 55, 15, -8325, -7058, 0.9, -0.4, 95),
    makeDrv('ALO', 14, 17, -8325, -7058, 0.9, -0.4, 96),
    {{ isRace: true, lap: 1 }}
  ),
  // Brazil 2024 (9636): NOR P1 at (-3576,-5658), VER P17 at (-3882,-4430) — valid, must NOT override
  brazil: resolveStandingGridStartCorrection(
    makeDrv('NOR', 4, 1, -3576, -5658, 0.242, -0.970, 92.218),
    makeDrv('VER', 1, 17, -3882, -4430, 0.242, -0.970, 99.654),
    {{ isRace: true, lap: 1 }}
  ),
  // Azerbaijan 2023 Sprint (9069): LEC P1 vs PER P2 (53.3 units behind) — valid direction, must NOT override
  azerbaijan_sprint: resolveStandingGridStartCorrection(
    makeDrv('LEC', 16, 1, 1856, -261, 0.92, 0.39, 104),
    makeDrv('PER', 11, 2, 1807, -282, 0.92, 0.39, 104.5),
    {{ isRace: true, lap: 1 }}
  ),
  // Guards: missing gridPos, rolling SC, pit lane, non-race
  missing_grid: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, null, -280, 3559, 0.03, 1.0),
    makeDrv('PER', 11, 2, -280, 3575, 0.03, 1.0),
    {{ isRace: true, lap: 1 }}
  ),
  rolling_sc: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, -280, 3559, 0.03, 1.0),
    makeDrv('PER', 11, 2, -280, 3575, 0.03, 1.0),
    {{ isRace: true, lap: 1, isRollingOrSc: true }}
  ),
  pit_lane: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, -280, 3559, 0.03, 1.0),
    makeDrv('PER', 11, 2, -280, 3575, 0.03, 1.0),
    {{ isRace: true, lap: 1, isPitLane: true }}
  ),
  // Spain 2023 (9102) pit-lane starter P20 far ahead of P1 (>250 units): must NOT be pulled onto grid
  spain_pit_lane_ahead: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, 823, -1121, -0.612, -0.791, 78),
    makeDrv('SAR', 2, 20, -317, -2593, -0.612, -0.791, 82),
    {{ isRace: true, lap: 1 }}
  ),
  // Austria 2023 Sprint (9117) VER P1 vs PER P2 (22.8 units collapsed): MUST be corrected
  austria_sprint: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, 147, -1466, 0.99, 0.14, 70),
    makeDrv('PER', 11, 2, 124.4, -1469.2, 0.99, 0.14, 71),
    {{ isRace: true, lap: 1 }}
  ),
  quali_guard: resolveStandingGridStartCorrection(
    makeDrv('VER', 1, 1, -280, 3559, 0.03, 1.0),
    makeDrv('PER', 11, 2, -280, 3575, 0.03, 1.0),
    {{ isRace: false, lap: 1 }}
  ),
  quali_rc: computeRaceClockOffsets({{ session_type: 'Qualifying', laps: [] }}, [1, 11], 2),
  lapped_label: formatSimGapLabel({{ gapVal: 116.857, isLapped: true, lapsDown: 1, leaderCode: 'VER', lap: 40 }}),
}};
console.log(JSON.stringify(out));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    data = json.loads(proc.stdout)

    assert data["bahrain"]["applied"] is True
    assert data["bahrain"]["reason"] == "wrong-direction"
    assert data["bahrain"]["leaderIndex"] == 0
    assert data["bahrain"]["trailerIndex"] == 1
    assert data["bahrain"]["slotDiff"] == 1
    assert abs(data["bahrain"]["gridGapDistRaw"] - 80.0) < 0.01

    assert data["china_sprint"]["applied"] is True
    assert data["china_sprint"]["reason"] == "same-position"
    assert data["china_sprint"]["leaderIndex"] == 0
    assert data["china_sprint"]["trailerIndex"] == 1
    assert data["china_sprint"]["slotDiff"] == 2
    assert abs(data["china_sprint"]["gridGapDistRaw"] - 160.0) < 0.01

    assert data["brazil"]["applied"] is False
    assert data["azerbaijan_sprint"]["applied"] is False
    assert data["missing_grid"]["applied"] is False
    assert data["rolling_sc"]["applied"] is False
    assert data["pit_lane"]["applied"] is False
    assert data["spain_pit_lane_ahead"]["applied"] is False
    assert data["austria_sprint"]["applied"] is True
    assert data["austria_sprint"]["reason"] == "same-position"
    assert data["austria_sprint"]["gridGapDistRaw"] == 80.0
    assert data["quali_guard"]["applied"] is False
    assert data["quali_rc"]["supported"] is False
    assert data["lapped_label"] == "+1L (1 lap down vs VER L40)"


def test_js_heading_tangent_ignores_submeter_gps_jitter():
    """Sideways-heading regression (9189 Las Vegas, 9507 Miami): ignore sub-meter jitter at t=0."""
    import json
    import math
    import subprocess

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ computeSampleHeadingTangent }} from '{sim_replay_url}';

// Las Vegas 2023 (9189) ALO exact head samples (sub-meter X-only creep at t=0.5s)
const vegasAlo = [
  {{ t: 0.0, x: 2071.0, y: -614.0, speed: 0.0 }},
  {{ t: 0.25, x: 2071.0, y: -614.0, speed: 0.0 }},
  {{ t: 0.5, x: 2071.92, y: -614.0, speed: 2.7 }},
  {{ t: 0.75, x: 2075.1, y: -610.38, speed: 8.7 }},
  {{ t: 1.0, x: 2083.82, y: -599.37, speed: 15.8 }},
  {{ t: 1.25, x: 2095.14, y: -585.44, speed: 24.0 }},
  {{ t: 1.5, x: 2105.53, y: -573.67, speed: 31.5 }},
  {{ t: 1.75, x: 2121.64, y: -555.41, speed: 39.1 }},
];
// Miami 2024 (9507) SAI exact head samples (sub-meter X-only creep at t=0.25..0.5s)
const miamiSai = [
  {{ t: 0.0, x: 2680.0, y: -402.0, speed: 0.0 }},
  {{ t: 0.25, x: 2680.07, y: -402.0, speed: 0.0 }},
  {{ t: 0.5, x: 2680.9, y: -402.0, speed: 4.5 }},
  {{ t: 0.75, x: 2690.46, y: -408.31, speed: 13.3 }},
  {{ t: 1.0, x: 2697.77, y: -412.98, speed: 18.7 }},
  {{ t: 1.25, x: 2709.3, y: -420.28, speed: 29.5 }},
  {{ t: 1.5, x: 2730.21, y: -433.74, speed: 40.4 }},
];
console.log(JSON.stringify({{
  vegas: computeSampleHeadingTangent(vegasAlo, 0.0, 0.1),
  miami: computeSampleHeadingTangent(miamiSai, 0.0, 0.1),
}}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    data = json.loads(proc.stdout)

    def angle_err_deg(tan, dx_raw, dy_raw):
        d = math.hypot(dx_raw, dy_raw)
        tx, tz = dx_raw / d, -dy_raw / d
        dot = max(-1.0, min(1.0, tan["x"] * tx + tan["z"] * tz))
        return math.degrees(math.acos(dot))

    # True launch vectors over 0..1.5s / 0..1.75s
    assert angle_err_deg(data["vegas"], 2121.64 - 2071.0, -555.41 - (-614.0)) < 5.0
    assert angle_err_deg(data["miami"], 2730.21 - 2680.0, -433.74 - (-402.0)) < 5.0


def test_js_null_and_origin_sentinel_coords_not_coerced_to_zero():
    """Off-track/missing-telemetry regression (11436, 9655, 11299): null coords must not become (0,0)."""
    import json
    import subprocess

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ buildLapReplaySession }} from '{sim_replay_url}';

const nullSession = buildLapReplaySession({{
  lap: 1,
  total_laps: 58,
  session_type: 'Race',
  grid_source: 'unavailable',
  flags: {{ missing_telemetry: false }},
  drivers: [
    {{ code: 'ALO', number: 14, lap_time: 100, samples: [{{ t: 0, x: 102, y: 2040 }}, {{ t: 1, x: 122, y: 2041 }}] }},
    {{ code: 'SAI', number: 55, lap_time: 100, samples: [{{ t: 0, x: null, y: null }}, {{ t: 1, x: null, y: null }}, {{ t: 2, x: null, y: null }}] }},
  ],
}});
const originSession = buildLapReplaySession({{
  lap: 1,
  total_laps: 78,
  session_type: 'Race',
  grid_source: 'openf1_position',
  flags: {{ missing_telemetry: false }},
  drivers: [
    {{ code: 'ALO', number: 14, lap_time: 97, samples: [
      {{ t: 0, x: 0, y: 0 }}, {{ t: 0.25, x: 0, y: 0 }},
      {{ t: 6.0, x: -7568.7, y: -6656.6 }}, {{ t: 6.25, x: -7572.1, y: -6652.0 }},
    ] }},
    {{ code: 'SAI', number: 55, lap_time: 93, samples: [
      {{ t: 0, x: -7643.5, y: -6898.2 }}, {{ t: 0.25, x: -7640.0, y: -6890.0 }},
    ] }},
  ],
}});
console.log(JSON.stringify({{
  nullSaiLen: nullSession.drivers[1].samples.length,
  nullMissingFlag: nullSession.flags.missing_telemetry,
  originAloLen: originSession.drivers[0].samples.length,
  originAloFirstX: originSession.drivers[0].samples[0]?.x ?? null,
}}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    data = json.loads(proc.stdout)
    assert data["nullSaiLen"] == 0
    assert data["nullMissingFlag"] is True
    assert data["originAloLen"] == 2
    assert data["originAloFirstX"] == -7568.7


def test_sanitize_replay_samples_drops_origin_sentinels_and_frozen_teleports():
    """Backend sanitization (11299 Monte Carlo, 11240 Shanghai Sprint): drop sentinel/bridge jumps."""
    from src.app import _sanitize_replay_samples

    # 11299-like: leading (0,0) sentinels + interpolated bridge points before real track
    monaco_like = [
        {"t": 0.0, "x": 0.0, "y": 0.0, "speed": 0.0},
        {"t": 0.25, "x": 0.0, "y": 0.0, "speed": 6.7},
        {"t": 0.5, "x": 0.0, "y": 0.0, "speed": 13.7},
        {"t": 2.25, "x": -477.7, "y": -406.69, "speed": 43.4},
        {"t": 2.5, "x": -6090.65, "y": -5185.26, "speed": 46.0},
        {"t": 2.75, "x": -7667.76, "y": -6433.94, "speed": 50.0},
        {"t": 3.0, "x": -7670.1, "y": -6428.0, "speed": 54.0},
        {"t": 3.25, "x": -7673.2, "y": -6420.5, "speed": 58.0},
    ]
    cleaned_monaco, _ = _sanitize_replay_samples(monaco_like)
    valid_monaco = [s for s in cleaned_monaco if s["x"] is not None and s["y"] is not None]
    assert len(valid_monaco) == 3
    assert valid_monaco[0]["x"] == -7667.76

    # 11240-like: frozen coords while speed climbs > 50 km/h, then 7000-unit teleport onto circuit
    # Includes an interpolated bridge sample (-3149.09, -2331.11) creating a ~49° kink into the straight.
    shanghai_like = [
        {"t": float(i) * 0.5, "x": -8325.0, "y": -7058.0, "speed": float(i * 25)}
        for i in range(10)
    ] + [
        {"t": 5.0, "x": -6821.99, "y": -5685.38, "speed": 170.0},
        {"t": 5.5, "x": -3149.09, "y": -2331.11, "speed": 175.0},
        {"t": 5.75, "x": -3231.02, "y": -2269.04, "speed": 218.9},
        {"t": 6.0, "x": -3566.45, "y": -2342.32, "speed": 200.8},
        {"t": 6.25, "x": -3942.51, "y": -2423.52, "speed": 193.0},
    ]
    cleaned_shanghai, _ = _sanitize_replay_samples(shanghai_like)
    valid_shanghai = [s for s in cleaned_shanghai if s["x"] is not None and s["y"] is not None]
    assert len(valid_shanghai) == 3
    assert valid_shanghai[0]["x"] == -3231.02


def test_regression_version_and_ghost_start():
    """Lock /api/version and Ghost Start +0.000s / Race Clock qualifying disabled."""
    import json
    import subprocess
    from fastapi.testclient import TestClient

    client = TestClient(create_app())
    r = client.get("/api/version")
    assert r.status_code == 200
    assert "commit" in r.json()

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ computeDistanceGapSec, computeRaceClockOffsets }} from '{sim_replay_url}';
const s = [{{ t: 0, x: 100, y: 100, distProgress: 0 }}, {{ t: 10, x: 200, y: 200, distProgress: 1 }}];
const d = {{ samples: s }};
console.log(JSON.stringify({{
  ghostGap: computeDistanceGapSec(d, d, s[0], s[0], [0, 0], 0),
  qualiRc: computeRaceClockOffsets({{ session_type: 'Qualifying', laps: [] }}, [14, 55], 1),
}}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["ghostGap"] == 0
    assert out["qualiRc"]["supported"] is False


def test_lap_replay_detects_pit_lane_start_brazil_sprint_9864_and_no_false_positives():
    """9864 Lap 1 SAI launches from pit lane (59 km/h, 548.6 raw units away from stationary ALO)."""
    from datetime import datetime, timedelta

    class _PitStartFakeClient:
        def __init__(self, scenarios):
            self._scenarios = scenarios

        def get_sessions(self, year=None, country_name=None, session_type=None, session_key=None):
            return [{
                "session_key": session_key,
                "session_type": "Race",
                "session_name": "Sprint" if session_key == 9864 else "Race",
                "date_end": "2025-11-08T15:00:00+00:00",
            }]

        def get_drivers(self, session_key):
            sc = self._scenarios[session_key]
            return [
                {"driver_number": d["num"], "name_acronym": d["code"], "team_colour": "006F62", "full_name": d["code"]}
                for d in sc["drivers"]
            ]

        def get_laps(self, session_key, driver_number=None):
            sc = self._scenarios[session_key]
            rows = []
            for d in sc["drivers"]:
                if driver_number is not None and d["num"] != driver_number:
                    continue
                for ln, ldata in d["laps"].items():
                    rows.append({
                        "driver_number": d["num"],
                        "lap_number": ln,
                        "date_start": ldata["date_start"],
                        "lap_duration": ldata["lap_duration"],
                        "is_pit_out_lap": ldata.get("is_pit_out_lap", False),
                        "is_pit_in_lap": False,
                    })
            return rows

        def get_stints(self, session_key, driver_number=None):
            sc = self._scenarios[session_key]
            return [
                {"driver_number": d["num"], "stint_number": 1, "lap_start": 1, "lap_end": 20, "compound": "SOFT", "tyre_age_at_start": 0}
                for d in sc["drivers"]
                if driver_number is None or d["num"] == driver_number
            ]

        def get_pit(self, session_key, driver_number=None):
            return []

        def get_race_control(self, session_key):
            return []

        def get_positions(self, session_key, date_lte=None):
            sc = self._scenarios[session_key]
            return [
                {"driver_number": d["num"], "position": d["grid_pos"], "date": "2025-11-08T14:03:00+00:00"}
                for d in sc["drivers"]
            ]

        def get_car_data_window(self, session_key, driver_number, date_start, date_end):
            sc = self._scenarios[session_key]
            d = next(x for x in sc["drivers"] if x["num"] == driver_number)
            for ldata in d["laps"].values():
                if ldata["date_start"] == date_start:
                    return [
                        {"date": ldata["date_start"], "speed": ldata["v0"], "throttle": 0, "brake": 0, "n_gear": 1, "drs": 0},
                        {"date": ldata["date_t1"], "speed": ldata["v1"], "throttle": 80, "brake": 0, "n_gear": 2, "drs": 0},
                    ]
            return []

        def get_location_window(self, session_key, driver_number, date_start, date_end):
            sc = self._scenarios[session_key]
            d = next(x for x in sc["drivers"] if x["num"] == driver_number)
            for ldata in d["laps"].values():
                if ldata["date_start"] == date_start:
                    x0, y0 = ldata["xy0"]
                    t0_dt = datetime.fromisoformat(ldata["date_start"].replace("Z", "+00:00"))
                    dur = float(ldata["lap_duration"])
                    return [
                        {"date": (t0_dt + timedelta(seconds=dur * k / 4.0)).isoformat(), "x": x0 + k * 400.0, "y": y0 - k * 300.0, "z": 0}
                        for k in range(5)
                    ]
            return []

    t0 = "2025-11-08T14:03:20.793000+00:00"
    t1 = "2025-11-08T14:03:21.793000+00:00"
    l2_t0 = "2025-11-08T14:04:43.552000+00:00"
    l2_t1 = "2025-11-08T14:04:44.552000+00:00"
    scenarios = {
        # Exact Brazil 2025 Sprint (9864) Lap 1 + Lap 2 values
        9864: {
            "drivers": [
                {
                    "num": 14, "code": "ALO", "grid_pos": 5,
                    "laps": {
                        1: {"date_start": t0, "date_t1": t1, "lap_duration": 82.759, "v0": 0.0, "v1": 30.0, "xy0": (-3662.0, -5320.0)},
                        2: {"date_start": l2_t0, "date_t1": l2_t1, "lap_duration": 75.029, "v0": 310.0, "v1": 312.0, "xy0": (-3639.0, -5413.0)},
                    },
                },
                {
                    "num": 55, "code": "SAI", "grid_pos": 20,
                    "laps": {
                        1: {"date_start": t0, "date_t1": t1, "lap_duration": 96.583, "v0": 59.0, "v1": 65.0, "xy0": (-3329.0, -5756.0)},
                        2: {"date_start": l2_t0, "date_t1": l2_t1, "lap_duration": 76.970, "v0": 308.0, "v1": 310.0, "xy0": (-3647.0, -5380.0)},
                    },
                },
            ]
        },
        # Bahrain 7953 normal standing start (both stationary, close together)
        7953: {
            "drivers": [
                {"num": 1, "code": "VER", "grid_pos": 1, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 99.0, "v0": 0.0, "v1": 35.0, "xy0": (1000.0, 2000.0)}}},
                {"num": 11, "code": "PER", "grid_pos": 2, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 100.0, "v0": 0.0, "v1": 32.0, "xy0": (1016.0, 2000.0)}}},
            ]
        },
        # Brazil 9636 normal standing start (both stationary, large grid separation)
        9636: {
            "drivers": [
                {"num": 1, "code": "VER", "grid_pos": 17, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 92.0, "v0": 0.0, "v1": 30.0, "xy0": (-3600.0, -5300.0)}}},
                {"num": 4, "code": "NOR", "grid_pos": 1, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 88.0, "v0": 0.0, "v1": 30.0, "xy0": (-2600.0, -6070.0)}}},
            ]
        },
        # China 11245 normal standing start (both stationary)
        11245: {
            "drivers": [
                {"num": 1, "code": "VER", "grid_pos": 1, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 95.0, "v0": 0.0, "v1": 30.0, "xy0": (500.0, 500.0)}}},
                {"num": 16, "code": "LEC", "grid_pos": 3, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 96.0, "v0": 0.0, "v1": 30.0, "xy0": (620.0, 500.0)}}},
            ]
        },
        # Explicit is_pit_out_lap=True on Lap 1
        9999: {
            "drivers": [
                {"num": 14, "code": "ALO", "grid_pos": 5, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 90.0, "v0": 0.0, "v1": 30.0, "xy0": (0.0, 0.0)}}},
                {"num": 55, "code": "SAI", "grid_pos": 20, "laps": {1: {"date_start": t0, "date_t1": t1, "lap_duration": 99.0, "v0": 0.0, "v1": 10.0, "xy0": (0.0, 0.0), "is_pit_out_lap": True}}},
            ]
        },
    }
    client = TestClient(create_app(client=_PitStartFakeClient(scenarios)))

    # 9864 Lap 1: SAI flagged as pit-lane start; real coordinates & order preserved
    r1 = client.get("/api/sessions/9864/lap-replay?drivers=14,55&lap=1")
    assert r1.status_code == 200
    d1 = r1.json()
    alo, sai = d1["drivers"]
    assert alo["code"] == "ALO" and alo["pit_lane_start"] is False
    assert sai["code"] == "SAI" and sai["pit_lane_start"] is True
    assert sai["samples"][0]["x"] == -3329.0 and sai["samples"][0]["y"] == -5756.0
    assert sai["lap_time"] == 96.583

    # 9864 Lap 2: untouched, both False
    r2 = client.get("/api/sessions/9864/lap-replay?drivers=14,55&lap=2")
    assert r2.status_code == 200
    assert all(drv["pit_lane_start"] is False for drv in r2.json()["drivers"])

    # Zero false positives on normal standing starts
    for sk, drvs in [(7953, "1,11"), (9636, "1,4"), (11245, "1,16")]:
        rn = client.get(f"/api/sessions/{sk}/lap-replay?drivers={drvs}&lap=1")
        assert rn.status_code == 200
        assert all(drv["pit_lane_start"] is False for drv in rn.json()["drivers"]), f"False positive on {sk}"

    # Explicit is_pit_out_lap=True on Lap 1
    re = client.get("/api/sessions/9999/lap-replay?drivers=14,55&lap=1")
    assert re.status_code == 200
    e_alo, e_sai = re.json()["drivers"]
    assert e_alo["pit_lane_start"] is False
    assert e_sai["pit_lane_start"] is True


def test_js_pit_lane_start_normalization_and_ui_contract():
    """simReplay preserves pitLaneStart; simView displays PIT-LANE START badge and guards grid correction."""
    import json
    import subprocess

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ buildLapReplaySession, resolveStandingGridStartCorrection }} from '{sim_replay_url}';
const sess = buildLapReplaySession({{
  lap: 1,
  total_laps: 24,
  session_type: 'Race',
  flags: {{ pit: false, safety_car: false, vsc: false, deleted: false, missing_telemetry: false }},
  drivers: [
    {{ code: 'ALO', number: 14, team_colour: '229971', grid_pos: 5, pit_lane_start: false, lap_time: 82.759, samples: [{{ t: 0, x: -3662, y: -5320, speed: 0 }}, {{ t: 1, x: -3622, y: -5360, speed: 30 }}] }},
    {{ code: 'SAI', number: 55, team_colour: '64C4FF', grid_pos: 20, pit_lane_start: true, lap_time: 96.583, samples: [{{ t: 0, x: -3329, y: -5756, speed: 59 }}, {{ t: 1, x: -3289, y: -5796, speed: 65 }}] }},
  ],
}});
const noCorr = resolveStandingGridStartCorrection(sess.drivers[0], sess.drivers[1], {{ isRace: true, lap: 1, isPitLane: true }});
console.log(JSON.stringify({{
  aloPitStart: sess.drivers[0].pitLaneStart,
  saiPitStart: sess.drivers[1].pitLaneStart,
  noCorr,
}}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["aloPitStart"] is False
    assert out["saiPitStart"] is True
    assert out["noCorr"]["applied"] is False
    assert out["noCorr"]["reason"] == "pit_lane"

    sim_view_src = (repo_root / "web" / "js" / "simView.js").read_text(encoding="utf-8")
    assert "PIT-LANE START:" in sim_view_src
    assert "d1?.pitLaneStart || d2?.pitLaneStart" in sim_view_src
    assert "sim-pit-start-pill" in sim_view_src


def test_lap_replay_unavailable_telemetry_miami_10033_contract():
    """Missing date_start / missing lap rows (Miami 10033) must stay honestly unavailable: GAP —, no fabricated cars, Retry shown."""
    import json
    import subprocess

    class _UnavailableMiamiClient:
        def get_sessions(self, year=None, country_name=None, session_type=None, session_key=None):
            return [{"session_key": 10033, "session_type": "Race", "session_name": "Sprint", "date_end": "2025-05-03T17:00:00+00:00"}]

        def get_drivers(self, session_key):
            return [
                {"driver_number": 14, "name_acronym": "ALO", "team_colour": "229971", "full_name": "ALO"},
                {"driver_number": 55, "name_acronym": "SAI", "team_colour": "64C4FF", "full_name": "SAI"},
            ]

        def get_laps(self, session_key, driver_number=None):
            dur = 93.165 if driver_number == 14 else 97.333
            # L1 has date_start=None; L2..L5 absent; L10 timed to keep total_laps >= 5
            return [
                {"driver_number": driver_number, "lap_number": 1, "date_start": None, "lap_duration": dur, "is_pit_out_lap": False},
                {"driver_number": driver_number, "lap_number": 10, "date_start": None, "lap_duration": 90.0, "is_pit_out_lap": False},
            ]

        def get_stints(self, session_key, driver_number=None):
            return [{"driver_number": driver_number, "stint_number": 1, "lap_start": 1, "lap_end": 18, "compound": "INTERMEDIATE", "tyre_age_at_start": 0}]

        def get_pit(self, session_key, driver_number=None):
            return []

        def get_race_control(self, session_key):
            return []

        def get_positions(self, session_key, date_lte=None):
            return []

        def get_car_data_window(self, session_key, driver_number, date_start, date_end):
            return []

        def get_location_window(self, session_key, driver_number, date_start, date_end):
            return []

    client = TestClient(create_app(client=_UnavailableMiamiClient()))
    for lap in (1, 2, 3, 4, 5):
        r = client.get(f"/api/sessions/10033/lap-replay?drivers=14,55&lap={lap}")
        assert r.status_code == 200
        body = r.json()
        assert body["flags"]["missing_telemetry"] is True
        assert all(d["samples"] == [] for d in body["drivers"])

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ computeDistanceGapSec, formatSimGapLabel }} from '{sim_replay_url}';
const emptyDrv = {{ samples: [] }};
const gapVal = computeDistanceGapSec(emptyDrv, emptyDrv, null, null, [0, 0], 0);
const label = formatSimGapLabel({{ gapVal }});
console.log(JSON.stringify({{ gapVal, label }}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["gapVal"] is None
    assert out["label"] == "—"

    sim_view_src = (repo_root / "web" / "js" / "simView.js").read_text(encoding="utf-8")
    assert "this._lapCache.delete(this._getLapCacheKey(this.selectedLap))" in sim_view_src
    assert "this.thPlayBtn" in sim_view_src and "playEnabled" in sim_view_src
    assert "Telemetry unavailable for Lap" in sim_view_src


def test_replay_schema_version_busts_cdn_cache_and_keeps_precomputed_v1():
    """REPLAY_SCHEMA_VERSION v3 busts Vercel Edge CDN cache for /lap-replay and /lap-index while keeping CACHE_SCHEMA_VERSION v1."""
    import json
    import subprocess
    from src import app as app_mod

    assert app_mod.CACHE_SCHEMA_VERSION == "v1"
    assert app_mod.REPLAY_SCHEMA_VERSION == "v3"

    repo_root = Path(__file__).resolve().parents[1]
    sim_replay_url = (repo_root / "web" / "js" / "simReplay.js").as_uri()
    script = f"""
import {{ REPLAY_SCHEMA_VERSION, fetchLapReplay, fetchLapIndex }} from '{sim_replay_url}';
const capturedUrls = [];
globalThis.window = {{ setTimeout: () => 0, clearTimeout: () => {{}} }};
globalThis.fetch = async (url) => {{
  capturedUrls.push(String(url));
  return {{ ok: true, json: async () => ({{}}) }};
}};
await fetchLapReplay(9864, [14, 55], 1);
await fetchLapIndex(9864, [14, 55]);
console.log(JSON.stringify({{ REPLAY_SCHEMA_VERSION, capturedUrls }}));
"""
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    js = json.loads(proc.stdout)
    assert js["REPLAY_SCHEMA_VERSION"] == app_mod.REPLAY_SCHEMA_VERSION
    assert any("/lap-replay?" in u and "v=v3" in u for u in js["capturedUrls"])
    assert any("/lap-index?" in u and "v=v3" in u for u in js["capturedUrls"])

    # Verify /lap-replay and /lap-index return X-Cache-Schema: v3 on both MISS and HIT,
    # and accept optional ?v=v3 cleanly (backward-compatible when omitted).
    class _SchemaFakeClient:
        def get_sessions(self, **kw):
            return [{"session_key": 9864, "session_type": "Race", "session_name": "Sprint", "date_end": "2025-11-08T15:00:00+00:00"}]

        def get_drivers(self, sk):
            return [
                {"driver_number": 14, "name_acronym": "ALO", "team_colour": "229971", "full_name": "ALO"},
                {"driver_number": 55, "name_acronym": "SAI", "team_colour": "64C4FF", "full_name": "SAI"},
            ]

        def get_laps(self, sk, dn=None):
            t0 = "2025-11-08T14:03:20.793000+00:00"
            rows = [
                {"driver_number": 14, "lap_number": 1, "date_start": t0, "lap_duration": 82.759, "is_pit_out_lap": False},
                {"driver_number": 55, "lap_number": 1, "date_start": t0, "lap_duration": 96.583, "is_pit_out_lap": False},
            ]
            return rows if dn is None else [r for r in rows if r["driver_number"] == dn]

        def get_stints(self, sk, dn=None):
            return [{"driver_number": dn, "stint_number": 1, "lap_start": 1, "lap_end": 24, "compound": "SOFT", "tyre_age_at_start": 0}]

        def get_pit(self, sk, dn=None):
            return []

        def get_race_control(self, sk):
            return []

        def get_positions(self, sk, date_lte=None):
            return []

        def get_car_data_window(self, sk, dn, ds, de):
            t0 = "2025-11-08T14:03:20.793000+00:00"
            t1 = "2025-11-08T14:03:21.793000+00:00"
            v0 = 0.0 if dn == 14 else 59.0
            return [
                {"date": t0, "speed": v0, "throttle": 0, "brake": 0, "n_gear": 1, "drs": 0},
                {"date": t1, "speed": v0 + 10.0, "throttle": 50, "brake": 0, "n_gear": 2, "drs": 0},
            ]

        def get_location_window(self, sk, dn, ds, de):
            from datetime import datetime, timedelta
            t0_dt = datetime.fromisoformat("2025-11-08T14:03:20.793000+00:00")
            dur = 82.759 if dn == 14 else 96.583
            x0, y0 = (-3662.0, -5320.0) if dn == 14 else (-3329.0, -5756.0)
            return [
                {"date": (t0_dt + timedelta(seconds=dur * k / 4.0)).isoformat(), "x": x0 + k * 400.0, "y": y0 - k * 300.0, "z": 0}
                for k in range(5)
            ]

    client = TestClient(create_app(client=_SchemaFakeClient()))
    for url in (
        "/api/sessions/9864/lap-replay?drivers=14,55&lap=1&v=v3",
        "/api/sessions/9864/lap-replay?drivers=14,55&lap=1&v=v3",
        "/api/sessions/9864/lap-replay?drivers=14,55&lap=1",
    ):
        resp = client.get(url)
        assert resp.status_code == 200
        assert resp.headers.get("X-Cache-Schema") == "v3"
        body = resp.json()
        assert body["drivers"][1]["code"] == "SAI"
        assert body["drivers"][1]["pit_lane_start"] is True

    for idx_url in (
        "/api/sessions/9864/lap-index?drivers=14,55&v=v3",
        "/api/sessions/9864/lap-index?drivers=14,55&v=v3",
    ):
        idx_resp = client.get(idx_url)
        assert idx_resp.status_code == 200
        assert idx_resp.headers.get("X-Cache-Schema") == "v3"

    # Cold open on precomputed catalogs/drivers still succeeds with 0 upstream calls
    class _ZeroUpstreamClient:
        def __getattr__(self, name):
            raise AssertionError(f"Unexpected upstream call: {name}")

    zero_client = TestClient(create_app(client=_ZeroUpstreamClient(), precomputed_dir=app_mod.DEFAULT_PRECOMPUTED_DIR))
    cat_resp = zero_client.get("/api/catalog?year=2023")
    drv_resp = zero_client.get("/api/sessions/7953/drivers")
    assert cat_resp.status_code == 200
    assert drv_resp.status_code == 200


def test_f1_missing_lap_rows_break_race_trace_without_spike():
    """F1: Miami 2025 (10033) style missing lap rows break cumulative time & re-zero post-hole race trace."""
    import pandas as pd
    from src.analysis import compute_race_trace

    rows = []
    # Driver A has contiguous laps 1..18 (all 90.0s).
    for lap in range(1, 19):
        rows.append(
            {
                "driver_code": "VER",
                "lap_number": lap,
                "lap_duration": 90.0,
                "date_start": f"2025-05-03T16:{(lap * 90) // 60:02d}:{(lap * 90) % 60:02d}+00:00",
            }
        )
    # Driver B is missing rows L2..L13 (only L1 and L14..L18 present — 12-lap hole!).
    for lap in [1, 14, 15, 16, 17, 18]:
        rows.append(
            {
                "driver_code": "ALO",
                "lap_number": lap,
                "lap_duration": 91.0,
                "date_start": f"2025-05-03T16:{(lap * 90) // 60:02d}:{(lap * 90) % 60:02d}+00:00",
            }
        )

    traced = compute_race_trace(pd.DataFrame(rows))
    alo = traced[traced["driver_code"] == "ALO"].set_index("lap_number")
    ver = traced[traced["driver_code"] == "VER"].set_index("lap_number")

    # After the missing-lap hole (L14..L18), ALO's cumulative_time_s MUST stay NaN (never fabricated).
    for lap in (14, 15, 16, 17, 18):
        assert pd.isna(alo.loc[lap, "cumulative_time_s"]), f"ALO L{lap} cumulative_time_s should be NaN after hole"

    # race_trace_delta_s re-zeros cleanly to 0.0 at L14 (start of contiguous post-hole segment)
    # with no +1000s spike across L14..L18.
    assert alo.loc[14, "race_trace_delta_s"] == 0.0, f"ALO L14 should re-zero to 0.0, got {alo.loc[14, 'race_trace_delta_s']}"
    alo_post = alo.loc[[14, 15, 16, 17, 18], "race_trace_delta_s"]
    assert alo_post.notna().all(), f"ALO post-hole deltas should be populated: {alo_post.to_dict()}"
    assert alo_post.abs().max() < 5.0, f"ALO post-hole deltas spiked: {alo_post.to_dict()}"

    # VER (complete contiguous sequence) must NOT be polluted by ALO's incomplete pace.
    ver_deltas = ver["race_trace_delta_s"].dropna()
    assert not ver_deltas.empty
    assert ver_deltas.abs().max() < 1.0, f"VER race_trace_delta_s polluted by ALO hole: {ver_deltas.to_dict()}"


def test_f1_miami_10033_post_hole_segments_rezero_with_shared_baseline():
    """F1: Post-hole segments (Miami 10033 shape) re-zero cleanly at segment start with shared pace baseline."""
    import pandas as pd
    from src.analysis import compute_race_trace

    rows = []
    # ALO: L1 + L25..L56 (32 contiguous post-hole laps, slightly faster than SAI)
    for lap in [1] + list(range(25, 57)):
        rows.append({"driver_code": "ALO", "lap_number": lap, "lap_duration": 90.0 if lap > 1 else 95.0})
    # SAI: L1 + L26..L57 (32 contiguous post-hole laps, slightly slower than ALO)
    for lap in [1] + list(range(26, 58)):
        rows.append({"driver_code": "SAI", "lap_number": lap, "lap_duration": 90.5 if lap > 1 else 96.0})
    # Isolated single-lap island after a hole should stay NaN
    rows.append({"driver_code": "ALO", "lap_number": 58, "lap_duration": None})
    rows.append({"driver_code": "ALO", "lap_number": 59, "lap_duration": 91.0})

    traced = compute_race_trace(pd.DataFrame(rows))
    alo = traced[traced["driver_code"] == "ALO"].set_index("lap_number")
    sai = traced[traced["driver_code"] == "SAI"].set_index("lap_number")

    # cumulative_time_s stays NaN for every post-hole lap
    assert alo.loc[25:59, "cumulative_time_s"].isna().all()
    assert sai.loc[26:57, "cumulative_time_s"].isna().all()

    # Re-zeros to 0.0 at each segment start
    assert alo.loc[25, "race_trace_delta_s"] == 0.0
    assert sai.loc[26, "race_trace_delta_s"] == 0.0

    alo_post = alo.loc[25:56, "race_trace_delta_s"]
    sai_post = sai.loc[26:57, "race_trace_delta_s"]
    assert alo_post.notna().sum() >= 30
    assert sai_post.notna().sum() >= 30
    assert alo_post.abs().max() < 60.0
    assert sai_post.abs().max() < 60.0

    # Shared baseline: ALO (90.0s) trends positive, SAI (90.5s) trends negative
    assert alo.loc[56, "race_trace_delta_s"] > 0.0
    assert sai.loc[57, "race_trace_delta_s"] < 0.0

    # Invalid lap (L58) and isolated single-lap island (L59) stay NaN
    assert pd.isna(alo.loc[58, "race_trace_delta_s"])
    assert pd.isna(alo.loc[59, "race_trace_delta_s"])


def test_f1_strategy_view_breaks_race_trace_line_across_holes():
    """F1: strategyView.js inserts explicit null break points with connectNulls: false and full dataZoom span."""
    src = (Path(__file__).resolve().parents[1] / "web" / "js" / "strategyView.js").read_text(encoding="utf-8")
    assert "Trace broken & re-zeroed after missing laps" in src
    assert "connectNulls: false" in src
    assert "curX > prevX + 1" in src
    assert "prevX + 1, null" in src
    assert "start: 0, end: 100" in src


def test_f2_simview_track_length_and_driver_order_invariance():
    """F2: Brazil 2025 Sprint (9864) driver-order GAP must be identical for [14,55] and [55,14]."""
    import re
    from pathlib import Path

    sim_view_src = (Path(__file__).resolve().parents[1] / "web" / "js" / "simView.js").read_text(encoding="utf-8")
    # _rebuildTrackIfNeeded must break ties deterministically by driver number/code, not input array order.
    match = re.search(r"const\s+bestRepDrv\s*=\s*this\._session\.drivers[\s\S]*?;", sim_view_src)
    assert match is not None, "bestRepDrv selection not found in simView.js"
    snippet = match.group(0)
    assert "number" in snippet or "code" in snippet, (
        f"bestRepDrv sort lacks deterministic tie-breaker (driver order leaks into _trackLengthWorld): {snippet}"
    )

    # Telemetry reference lap selection must also not depend on arbitrary laps[0] insertion order.
    tel_match = re.search(r"const\s+telRef\s*=[\s\S]*?;", sim_view_src)
    assert tel_match is not None, "telRef selection not found in simView.js"
    tel_snippet = tel_match.group(0)
    assert "sort(" in tel_snippet or "bestRepDrv" not in sim_view_src, (
        f"telRef picks laps[0] directly without deterministic order-invariant sort: {tel_snippet}"
    )


def test_f3_empty_and_partial_responses_never_long_cached():
    """F3: Empty/partial upstream responses must get no-store headers and never be stored in response_cache."""
    import requests

    class EmptyDriversStub(StubOpenF1Client):
        def get_drivers(self, session_key: int):
            return []

    empty_client = TestClient(create_app(EmptyDriversStub()))
    r_drv = empty_client.get("/api/sessions/99999/drivers")
    assert r_drv.status_code == 200
    assert r_drv.headers.get("Cache-Control") == "no-store"
    assert r_drv.headers.get("CDN-Cache-Control") == "no-store"
    assert r_drv.headers.get("Vercel-CDN-Cache-Control") == "no-store"

    class EmptyAnalysisStub(StubOpenF1Client):
        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race", "date_end": "2025-05-03T18:00:00+00:00"}

        def get_laps(self, session_key: int, driver_number: int):
            return []

        def get_race_control(self, session_key: int):
            raise requests.HTTPError("429 Too Many Requests")

    ana_client = TestClient(create_app(EmptyAnalysisStub()))
    r_ana = ana_client.get("/api/sessions/10033/analysis?drivers=4,81")
    assert r_ana.status_code == 200
    assert r_ana.headers.get("Cache-Control") == "no-store"
    assert r_ana.headers.get("CDN-Cache-Control") == "no-store"
    assert r_ana.headers.get("Vercel-CDN-Cache-Control") == "no-store"


def test_f4_lap_replay_invalid_lap_returns_fast_422_without_expensive_fetches():
    """F4: Out-of-range lap on /lap-replay must return 422 BEFORE car_data/location/position/stints/pit fetches."""
    import time

    class CountingStub(StubOpenF1Client):
        def __init__(self):
            super().__init__()
            self.expensive_calls = []

        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race", "date_end": "2025-03-02T17:00:00+00:00"}

        def get_car_data_window(self, *args, **kwargs):
            self.expensive_calls.append("car_data")
            return super().get_car_data_window(*args, **kwargs)

        def get_location_window(self, *args, **kwargs):
            self.expensive_calls.append("location")
            return super().get_location_window(*args, **kwargs)

        def get_stints(self, *args, **kwargs):
            self.expensive_calls.append("stints")
            return super().get_stints(*args, **kwargs)

        def get_pit(self, *args, **kwargs):
            self.expensive_calls.append("pit")
            return []

        def get_positions(self, *args, **kwargs):
            self.expensive_calls.append("position")
            return []

    stub = CountingStub()
    client = TestClient(create_app(stub))
    t0 = time.perf_counter()
    res = client.get("/api/sessions/7953/lap-replay?drivers=4,81&lap=99")
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert res.status_code == 422
    assert stub.expensive_calls == [], f"Expensive upstream calls ran before 422: {stub.expensive_calls}"
    assert elapsed_ms < 500.0, f"422 took too long: {elapsed_ms:.1f}ms"


def test_f18_partial_lap_index_never_cdn_cached_and_recovers_on_retry():
    """F18: Degraded/partial /lap-index responses must return no-store headers and never poison cache."""
    import requests

    class FlakyLapIndexStub(StubOpenF1Client):
        def __init__(self):
            super().__init__()
            self.fail_driver_81 = True
            self.calls = 0

        def get_session_by_key(self, session_key: int):
            return {"session_key": session_key, "session_type": "Race", "session_name": "Race", "date_end": "2023-03-05T17:00:00+00:00"}

        def get_laps(self, session_key: int, driver_number: int):
            self.calls += 1
            if driver_number == 81 and self.fail_driver_81:
                raise requests.HTTPError("429 Too Many Requests")
            return super().get_laps(session_key, driver_number)

    stub = FlakyLapIndexStub()
    client = TestClient(create_app(stub))

    # First call: partial upstream failure (driver 81 429s). Must NOT be cached at CDN or in-process.
    r1 = client.get("/api/sessions/7953/lap-index?drivers=4,81&v=v3")
    assert r1.status_code == 200
    assert r1.headers.get("Cache-Control") == "no-store"
    assert r1.headers.get("CDN-Cache-Control") == "no-store"
    assert r1.headers.get("Vercel-CDN-Cache-Control") == "no-store"
    assert r1.headers.get("X-Cache-Degraded") == "1"

    # Second call: upstream recovers. Must NOT serve stale poisoned partial response from response_cache.
    stub.fail_driver_81 = False
    calls_before = stub.calls
    r2 = client.get("/api/sessions/7953/lap-index?drivers=4,81&v=v3")
    assert r2.status_code == 200
    assert stub.calls > calls_before, "Poisoned partial lap-index was served from in-process response_cache!"
    assert r2.headers.get("X-Cache-Degraded") is None
    assert "s-maxage=86400" in (r2.headers.get("CDN-Cache-Control") or "")


def test_f5_rate_limiter_prefers_trusted_header_and_ignores_spoofed_leftmost_xff():
    """F5: Rate limiter must not let clients bypass limits by spoofing leftmost X-Forwarded-For."""
    client = TestClient(create_app(StubOpenF1Client()))
    for i in range(120):
        res = client.get(
            "/api/version",
            headers={
                "x-vercel-forwarded-for": "203.0.113.10",
                "x-forwarded-for": f"198.51.100.{i}, 203.0.113.10",
            },
        )
        assert res.status_code == 200
    blocked = client.get(
        "/api/version",
        headers={
            "x-vercel-forwarded-for": "203.0.113.10",
            "x-forwarded-for": "198.51.100.250, 203.0.113.10",
        },
    )
    assert blocked.status_code == 429
    assert blocked.headers.get("Retry-After") is not None


def test_f8_endpoint_single_flight_deduplicates_concurrent_lap_index_misses():
    """F8: Concurrent identical /lap-index misses must share one upstream build."""
    import concurrent.futures
    import threading
    import time

    class SlowLapIndexStub(StubOpenF1Client):
        def __init__(self):
            super().__init__()
            self.lock = threading.Lock()
            self.lap_calls = 0

        def get_laps(self, session_key: int, driver_number: int):
            with self.lock:
                self.lap_calls += 1
            time.sleep(0.08)
            return super().get_laps(session_key, driver_number)

    stub = SlowLapIndexStub()
    client = TestClient(create_app(stub))
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(client.get, "/api/sessions/7953/lap-index?drivers=4,81&v=v3") for _ in range(4)]
        results = [f.result() for f in futs]

    assert all(r.status_code == 200 for r in results)
    # 2 drivers => 1 build calls get_laps 2 times (not 8 times for 4 concurrent callers)
    assert stub.lap_calls == 2, f"Expected 2 upstream get_laps calls (single-flight), got {stub.lap_calls}"


def test_f12_driver_order_cache_key_canonicalisation_and_429_no_store():
    """F12: Order-insensitive driver queries share cache; upstream 429 sets no-store + Retry-After."""
    import requests

    class CountingStub(StubOpenF1Client):
        def __init__(self):
            super().__init__()
            self.lap_calls = 0
            self.raise_429 = False

        def get_laps(self, session_key: int, driver_number: int):
            if self.raise_429:
                resp = requests.Response()
                resp.status_code = 429
                resp.headers["Retry-After"] = "7"
                err = requests.HTTPError("429 Too Many Requests", response=resp)
                raise err
            self.lap_calls += 1
            return super().get_laps(session_key, driver_number)

    stub = CountingStub()
    client = TestClient(create_app(stub))
    r1 = client.get("/api/sessions/7953/lap-index?drivers=4,81&v=v3")
    assert r1.status_code == 200
    calls_after_first = stub.lap_calls
    r2 = client.get("/api/sessions/7953/lap-index?drivers=81,4&v=v3")
    assert r2.status_code == 200
    assert stub.lap_calls == calls_after_first, "Reversed driver order should hit canonical cache entry"

    stub.raise_429 = True
    r429 = client.get("/api/sessions/7953/lap-index?drivers=14,4&v=v3")
    assert r429.status_code == 429
    assert r429.headers.get("Retry-After") == "7"
    assert r429.headers.get("Cache-Control") == "no-store"
    assert r429.headers.get("CDN-Cache-Control") == "no-store"


def test_f13_index_html_has_balanced_details_tags():
    """F13: web/index.html must not contain stray/unmatched <details> closing tags."""
    import re

    html = (Path(__file__).resolve().parents[1] / "web" / "index.html").read_text(encoding="utf-8")
    opens = len(re.findall(r"<details\b", html, flags=re.IGNORECASE))
    closes = len(re.findall(r"</details>", html, flags=re.IGNORECASE))
    assert opens == closes, f"Unbalanced <details> tags: {opens} open vs {closes} close"


def test_f16_rejects_arbitrary_cache_bust_version_param():
    """F16: Arbitrary 'v' cache-bust strings on /lap-index and /lap-replay must be rejected with 400."""
    client = TestClient(create_app(StubOpenF1Client()))
    for bad_v in ("evil", "v3&foo=bar", "123", "cachebust99"):
        r_idx = client.get("/api/sessions/7953/lap-index", params={"drivers": "4,81", "v": bad_v})
        assert r_idx.status_code == 400, f"/lap-index accepted bad v={bad_v!r}: {r_idx.status_code}"
        r_rep = client.get("/api/sessions/7953/lap-replay", params={"drivers": "4,81", "lap": 1, "v": bad_v})
        assert r_rep.status_code == 400, f"/lap-replay accepted bad v={bad_v!r}: {r_rep.status_code}"
    ok = client.get("/api/sessions/7953/lap-index", params={"drivers": "4,81", "v": "v3"})
    assert ok.status_code == 200


def test_f17_static_cache_policy_preserves_p3_no_cache_contract():
    """F17: Unhashed HTML/JS/CSS retain P3 no-cache contract; Sim fetches are gated on viewMode === 'sim'."""
    client = TestClient(create_app(StubOpenF1Client()))
    for path in ("/", "/static/js/state.js", "/static/css/styles.css"):
        res = client.get(path)
        assert res.status_code == 200
        assert "no-cache" in (res.headers.get("Cache-Control") or "")

    app_js = (Path(__file__).resolve().parents[1] / "web" / "js" / "app.js").read_text(encoding="utf-8")
    assert "if (store.state.viewMode === 'sim')" in app_js


def test_f10_f15_f11_css_and_2027_dropdown_contract():
    """Verify mobile lower-third CSS, theatre scroll lock CSS, and 2027 season dropdown support."""
    root = Path(__file__).resolve().parents[1]
    css = (root / "web" / "css" / "components.css").read_text(encoding="utf-8")
    assert "html:has(#sim-canvas-wrap.is-theatre)" in css
    assert "overflow: hidden !important" in css
    assert "height: 100dvh" in css
    assert "#sim-canvas-wrap:has(.sim-theatre-status:not(.hidden)) .sim-event-lower-third" in css
    assert "#sim-workspace .sim-event-lower-third" in css

    html = (root / "web" / "index.html").read_text(encoding="utf-8")
    assert '<option value="2027">2027 Season</option>' in html

    app_js = (root / "web" / "js" / "app.js").read_text(encoding="utf-8")
    assert "function setYearSelectValue(year)" in app_js
    assert "renderEmptyDriversState(" in app_js


def test_stale_trace_subtitle_and_empty_roster_notice_reset():
    """Switching from a broken-trace race session to an empty-roster season must clear subtitles and skip false default notice."""
    root = Path(__file__).resolve().parents[1]
    strategy_js = (root / "web" / "js" / "strategyView.js").read_text(encoding="utf-8")
    ws_fn = strategy_js.split("export function renderStrategyWorkspace(", 1)[1]
    no_analysis_block = ws_fn.split("if (!analysis) {", 1)[1].split("return;", 1)[0]
    assert "els.raceTraceTitle" in no_analysis_block, "if (!analysis) must reset els.raceTraceTitle"
    assert "els.raceTraceSubtitle" in no_analysis_block, "if (!analysis) must reset els.raceTraceSubtitle"
    assert "els.racePaceSubtitle" in no_analysis_block, "if (!analysis) must reset els.racePaceSubtitle"

    app_js = (root / "web" / "js" / "app.js").read_text(encoding="utf-8")
    assert "if (dropped.length > 0 && roster.length > 0)" in app_js, (
        "False 'switched to default comparison' notice must be guarded by roster.length > 0"
    )
    empty_roster_block = app_js.split("if (!roster.length) {", 1)[1].split("return;", 1)[0]
    assert "renderStrategy()" in empty_roster_block, "Empty roster path must call renderStrategy() to clear stale subtitles"





















