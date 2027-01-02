"""Lightweight OpenF1 API client with local JSON caching and polite retries."""

from __future__ import annotations

from collections import OrderedDict
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any
import urllib.parse

import requests

_REPO_DEFAULT_CACHE_DIR = Path(__file__).resolve().parents[1] / "data" / "cache"


def _is_default_repo_cache(cache_dir: str | Path) -> bool:
    candidate = Path(cache_dir)
    if candidate == Path("data/cache"):
        return True
    try:
        return candidate.resolve() == _REPO_DEFAULT_CACHE_DIR.resolve()
    except OSError:
        return candidate == _REPO_DEFAULT_CACHE_DIR


class _InFlightRequest:
    """Transient single-flight coordination slot for one uncached OpenF1 key."""

    __slots__ = ("event", "data", "error")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.data: list[dict[str, Any]] | None = None
        self.error: BaseException | None = None


class OpenF1Client:
    """Client for the public OpenF1 REST API (v1)."""

    BASE_URL = "https://api.openf1.org/v1"
    ALLOWED_ENDPOINTS = frozenset(
        {
            "meetings",
            "sessions",
            "drivers",
            "stints",
            "laps",
            "race_control",
            "pit",
            "car_data",
            "location",
            "position",
        }
    )
    _FILTER_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

    def __init__(
        self,
        cache_dir: str | Path = "data/cache",
        min_delay_s: float = 0.35,
        max_mem_entries: int = 256,
        mem_ttl_s: float = 300.0,
    ) -> None:
        if os.environ.get("VERCEL") and _is_default_repo_cache(cache_dir):
            self.cache_dir = Path(tempfile.gettempdir()) / "pitwall_openf1_cache"
        else:
            self.cache_dir = Path(cache_dir)
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass
        self.min_delay_s = min_delay_s
        self.max_mem_entries = max(1, int(max_mem_entries))
        self.mem_ttl_s = max(0.0, float(mem_ttl_s))
        self._last_request_ts = 0.0
        self._rate_lock = threading.Lock()
        self._inflight_lock = threading.Lock()
        self._inflight: dict[str, _InFlightRequest] = {}
        self._mem_cache: OrderedDict[str, tuple[float, list[dict[str, Any]]]] = OrderedDict()
        self._session_distance_cache: dict[int, int] = {}
        self.session = requests.Session()

    def _mem_get(self, key: str) -> list[dict[str, Any]] | None:
        with self._rate_lock:
            entry = self._mem_cache.get(key)
            if entry is None:
                return None
            expires_at, val = entry
            if self.mem_ttl_s > 0 and time.monotonic() >= expires_at:
                self._mem_cache.pop(key, None)
                return None
            self._mem_cache.move_to_end(key)
            return val

    def _mem_put(self, key: str, data: list[dict[str, Any]]) -> None:
        with self._rate_lock:
            expires_at = time.monotonic() + self.mem_ttl_s if self.mem_ttl_s > 0 else float("inf")
            self._mem_cache[key] = (expires_at, data)
            self._mem_cache.move_to_end(key)
            while len(self._mem_cache) > self.max_mem_entries:
                self._mem_cache.popitem(last=False)

    def _cache_path(
        self,
        endpoint: str,
        params: dict[str, Any],
        raw_filters: list[str] | None = None,
    ) -> Path:
        payload: dict[str, Any] = {"endpoint": endpoint, "params": params}
        if raw_filters:
            payload["raw_filters"] = list(raw_filters)
        canonical = json.dumps(payload, sort_keys=True)
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]
        return self.cache_dir / f"{endpoint}_{digest}.json"

    def get(
        self,
        endpoint: str,
        params: dict[str, Any] | None = None,
        raw_filters: list[str] | None = None,
        use_cache: bool = True,
    ) -> list[dict[str, Any]]:
        """Fetch an OpenF1 endpoint, using disk cache when available.

        `raw_filters` (such as `date>=...` and `date<...`) are appended literally
        to the query string without percent-encoding `<`, `>`, or `=`.
        """
        if endpoint not in self.ALLOWED_ENDPOINTS:
            raise ValueError(f"Disallowed OpenF1 endpoint: {endpoint!r}")
        params = params or {}
        cleaned_filters = [f.strip() for f in (raw_filters or []) if f and f.strip()]
        cache_file = self._cache_path(endpoint, params, cleaned_filters or None)

        if use_cache:
            cached = self._mem_get(cache_file.name)
            if cached is not None:
                return cached
            try:
                if cache_file.exists():
                    data = json.loads(cache_file.read_text(encoding="utf-8"))
                    self._mem_put(cache_file.name, data)
                    return data
            except (OSError, json.JSONDecodeError):
                pass

        base_url = f"{self.BASE_URL}/{endpoint}"
        query_parts: list[str] = []
        if params:
            query_parts.append(urllib.parse.urlencode(sorted(params.items())))
        if cleaned_filters:
            for flt in cleaned_filters:
                for op in (">=", "<=", ">", "<", "="):
                    if op in flt:
                        key, val = flt.split(op, 1)
                        key = key.strip()
                        if not self._FILTER_KEY_RE.fullmatch(key):
                            raise ValueError(f"Invalid OpenF1 filter key: {key!r}")
                        query_parts.append(f"{key}{op}{urllib.parse.quote(val, safe='')}")
                        break
                else:
                    raise ValueError(f"Malformed OpenF1 filter expression: {flt!r}")
        # Validate and build the request URL before claiming a single-flight slot.
        url = f"{base_url}?{'&'.join(query_parts)}" if query_parts else base_url

        flight: _InFlightRequest | None = None
        is_leader = False
        if use_cache:
            with self._inflight_lock:
                # Re-check mem cache under lock to close the TOCTOU window after a leader finishes.
                cached = self._mem_get(cache_file.name)
                if cached is not None:
                    return cached
                existing = self._inflight.get(cache_file.name)
                if existing is not None:
                    flight = existing
                else:
                    flight = _InFlightRequest()
                    self._inflight[cache_file.name] = flight
                    is_leader = True
            if not is_leader:
                flight.event.wait()
                if flight.error is not None:
                    raise flight.error
                return flight.data if flight.data is not None else []

        # Bounded retry budget so a single upstream call never hangs > 20s on serverless
        max_attempts = 3
        try:
            for attempt in range(max_attempts):
                with self._rate_lock:
                    now = time.monotonic()
                    next_allowed = max(now, self._last_request_ts + self.min_delay_s)
                    self._last_request_ts = next_allowed
                wait_s = next_allowed - now
                if wait_s > 0:
                    time.sleep(wait_s)

                try:
                    resp = self.session.get(url, timeout=8)
                except requests.Timeout:
                    if attempt + 1 < max_attempts:
                        time.sleep(0.8 * (attempt + 1))
                        continue
                    raise

                if resp.status_code == 200:
                    data = resp.json()
                    if use_cache:
                        self._mem_put(cache_file.name, data)
                        try:
                            cache_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
                        except OSError:
                            pass
                    if is_leader and flight is not None:
                        flight.data = data
                    return data
                if resp.status_code == 404:
                    if is_leader and flight is not None:
                        flight.data = []
                    return []
                if resp.status_code in (429, 500, 502, 503, 504):
                    if attempt + 1 < max_attempts:
                        delay_s = 0.8 * (attempt + 1)
                        if resp.status_code == 429:
                            raw_retry = resp.headers.get("Retry-After") if getattr(resp, "headers", None) else None
                            if raw_retry is not None:
                                try:
                                    delay_s = max(delay_s, min(float(raw_retry), 4.0))
                                except ValueError:
                                    pass
                        with self._rate_lock:
                            self._last_request_ts = max(
                                self._last_request_ts, time.monotonic() + delay_s
                            )
                        time.sleep(delay_s)
                        continue
                    resp.raise_for_status()

                resp.raise_for_status()

            resp.raise_for_status()
            if is_leader and flight is not None:
                flight.data = []
            return []
        except BaseException as exc:
            if is_leader and flight is not None:
                flight.error = exc
            raise
        finally:
            if is_leader and flight is not None:
                with self._inflight_lock:
                    self._inflight.pop(cache_file.name, None)
                flight.event.set()

    def get_meetings(self, year: int) -> list[dict[str, Any]]:
        return self.get("meetings", {"year": year})

    def get_sessions_for_meeting(self, meeting_key: int) -> list[dict[str, Any]]:
        return self.get("sessions", {"meeting_key": meeting_key})

    def get_sessions_for_year(self, year: int) -> list[dict[str, Any]]:
        return self.get("sessions", {"year": year})

    def get_session_by_key(self, session_key: int) -> dict[str, Any] | None:
        """Return session metadata for a specific session_key, or None if not found."""
        sessions = self.get("sessions", {"session_key": session_key})
        return sessions[0] if sessions else None

    def get_session(self, year: int, country_name: str, session_name: str = "Race") -> dict[str, Any]:
        """Return the matching session metadata dictionary."""
        sessions = self.get(
            "sessions",
            {"year": year, "country_name": country_name, "session_name": session_name},
        )
        if not sessions:
            raise ValueError(f"No session found for {year} {country_name} ({session_name})")
        return sessions[0]

    def get_drivers(self, session_key: int) -> list[dict[str, Any]]:
        return self.get("drivers", {"session_key": session_key})

    def get_stints(self, session_key: int, driver_number: int) -> list[dict[str, Any]]:
        return self.get("stints", {"session_key": session_key, "driver_number": driver_number})

    def get_session_stints(self, session_key: int) -> list[dict[str, Any]]:
        return self.get("stints", {"session_key": session_key})

    def get_laps(self, session_key: int, driver_number: int) -> list[dict[str, Any]]:
        return self.get("laps", {"session_key": session_key, "driver_number": driver_number})

    def get_session_laps(self, session_key: int) -> list[dict[str, Any]]:
        return self.get("laps", {"session_key": session_key})

    def get_session_total_laps(self, session_key: int) -> int | None:
        """Return actual session distance (highest timed lap_number across all drivers), cached."""
        key = int(session_key)
        with self._rate_lock:
            cached = self._session_distance_cache.get(key)
        if cached is not None:
            return cached

        laps = self.get_session_laps(key) or []
        max_lap = 0
        for row in laps:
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

        if max_lap > 0:
            with self._rate_lock:
                self._session_distance_cache[key] = max_lap
            return max_lap
        return None

    def get_race_control(self, session_key: int) -> list[dict[str, Any]]:
        return self.get("race_control", {"session_key": session_key})

    def get_pit(
        self,
        session_key: int,
        driver_number: int | None = None,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"session_key": session_key}
        if driver_number is not None:
            params["driver_number"] = driver_number
        return self.get("pit", params)

    def get_car_data_window(
        self,
        session_key: int,
        driver_number: int,
        date_start: str,
        date_end: str,
    ) -> list[dict[str, Any]]:
        return self.get(
            "car_data",
            params={"session_key": session_key, "driver_number": driver_number},
            raw_filters=[f"date>={date_start}", f"date<{date_end}"],
        )

    def get_location_window(
        self,
        session_key: int,
        driver_number: int,
        date_start: str,
        date_end: str,
    ) -> list[dict[str, Any]]:
        return self.get(
            "location",
            params={"session_key": session_key, "driver_number": driver_number},
            raw_filters=[f"date>={date_start}", f"date<{date_end}"],
        )

    def get_positions(
        self,
        session_key: int,
        date_lte: str | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch /v1/position rows for a session (used for Lap 1 starting grid order)."""
        raw_filters = [f"date<={date_lte}"] if date_lte else None
        return self.get(
            "position",
            params={"session_key": int(session_key)},
            raw_filters=raw_filters,
        )
