from pathlib import Path
import sys
import tempfile
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.openf1_client import OpenF1Client


def test_raw_filters_preserve_literal_comparison_operators(tmp_path):
    client = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    mock_resp = MagicMock(status_code=200)
    mock_resp.json.return_value = [{"speed": 305}]
    client.session.get = MagicMock(return_value=mock_resp)

    res = client.get_car_data_window(
        11436, 1, "2026-12-06T13:17:23+00:00", "2026-12-06T13:18:51+00:00"
    )

    assert res == [{"speed": 305}]
    called_url = client.session.get.call_args[0][0]
    assert "date>=2026-12-06T13%3A17%3A23%2B00%3A00" in called_url
    assert "date<2026-12-06T13%3A18%3A51%2B00%3A00" in called_url
    assert "%3E" not in called_url and "%3C" not in called_url


def test_raw_filters_cached_distinctly_by_window(tmp_path):
    client = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    mock_resp = MagicMock(status_code=200)
    mock_resp.json.side_effect = [[{"lap": 10}], [{"lap": 11}]]
    client.session.get = MagicMock(return_value=mock_resp)

    r1 = client.get_car_data_window(
        11436, 1, "2026-12-06T13:17:00Z", "2026-12-06T13:18:30Z"
    )
    r2 = client.get_car_data_window(
        11436, 1, "2026-12-06T13:18:30Z", "2026-12-06T13:20:00Z"
    )
    r1_cached = client.get_car_data_window(
        11436, 1, "2026-12-06T13:17:00Z", "2026-12-06T13:18:30Z"
    )

    assert r1 == [{"lap": 10}]
    assert r2 == [{"lap": 11}]
    assert r1_cached == [{"lap": 10}]
    assert client.session.get.call_count == 2


def test_get_sessions_for_year_and_location_window(tmp_path):
    client = OpenF1Client(cache_dir=tmp_path, min_delay_s=0.0)
    mock_resp = MagicMock(status_code=200)
    mock_resp.json.side_effect = [
        [{"session_key": 7953, "year": 2023}],
        [{"x": 120.0, "y": -45.0}],
    ]
    client.session.get = MagicMock(return_value=mock_resp)

    sessions = client.get_sessions_for_year(2023)
    assert sessions == [{"session_key": 7953, "year": 2023}]
    assert "year=2023" in client.session.get.call_args_list[0][0][0]

    locs = client.get_location_window(
        7953, 14, "2023-03-05T15:10:00+00:00", "2023-03-05T15:11:38+00:00"
    )
    assert locs == [{"x": 120.0, "y": -45.0}]
    loc_url = client.session.get.call_args_list[1][0][0]
    assert "/location?" in loc_url
    assert "date>=2023-03-05T15%3A10%3A00%2B00%3A00" in loc_url
    assert "date<2023-03-05T15%3A11%3A38%2B00%3A00" in loc_url


def test_vercel_env_redirects_default_cache_to_tempdir_and_survives_readonly_oserror(
    monkeypatch, tmp_path
):
    monkeypatch.setenv("VERCEL", "1")
    expected_tmp_cache = Path(tempfile.gettempdir()) / "pitwall_openf1_cache"

    client_default = OpenF1Client(min_delay_s=0.0)
    assert client_default.cache_dir == expected_tmp_cache

    client_repo_default = OpenF1Client(
        cache_dir=ROOT / "data" / "cache", min_delay_s=0.0
    )
    assert client_repo_default.cache_dir == expected_tmp_cache

    # Explicit custom cache_dir is still respected, and OSError on mkdir / write_text never crashes API calls
    with patch.object(Path, "mkdir", side_effect=OSError("Read-only file system")):
        ro_client = OpenF1Client(cache_dir=tmp_path / "readonly", min_delay_s=0.0)

    mock_resp = MagicMock(status_code=200)
    mock_resp.json.return_value = [{"session_key": 7953}]
    ro_client.session.get = MagicMock(return_value=mock_resp)

    with patch.object(Path, "write_text", side_effect=OSError("Read-only file system")):
        data = ro_client.get_sessions_for_year(2023)

    assert data == [{"session_key": 7953}]

