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
    client = TestClient(create_app(StubOpenF1Client()))
    res = client.get("/api/catalog?year=2023")
    assert res.status_code == 200
    assert "default-src 'self'" in res.headers.get("Content-Security-Policy", "")
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert res.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"
    assert res.headers.get("Cache-Control") == "public, s-maxage=3600, stale-while-revalidate=86400"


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
    assert cat.headers.get("cache-control") == "public, s-maxage=3600, stale-while-revalidate=86400"


def test_api_rate_limit_returns_429():
    client = TestClient(create_app(StubOpenF1Client()))
    for _ in range(120):
        res = client.get("/api/catalog?year=2023")
        assert res.status_code == 200
    blocked = client.get("/api/catalog?year=2023")
    assert blocked.status_code == 429
    assert "Rate limit exceeded" in blocked.json()["detail"]
    assert "retry-after" in blocked.headers


