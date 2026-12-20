/**
 * PitWall Tempo — HTTP API Client
 * Consumes FastAPI JSON endpoints for catalog, drivers, session analysis, and distance-aligned telemetry.
 */

async function fetchJson(url, signal, timeoutMs = 25000) {
  const timeoutCtrl = new AbortController();
  const timer = window.setTimeout(() => timeoutCtrl.abort(), timeoutMs);
  const onParentAbort = () => timeoutCtrl.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: timeoutCtrl.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError' && !signal?.aborted) {
      throw new Error('Request timed out — click Retry to try again');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const errBody = await response.json();
      if (errBody && errBody.detail) {
        detail = typeof errBody.detail === 'string'
          ? errBody.detail
          : JSON.stringify(errBody.detail);
      }
    } catch (_) {
      // keep status fallback
    }
    throw new Error(detail);
  }

  return response.json();
}

export async function fetchCatalog(year, signal) {
  const params = new URLSearchParams({ year: String(year) });
  return fetchJson(`/api/catalog?${params.toString()}`, signal);
}

export async function fetchSessionDrivers(sessionKey, signal) {
  return fetchJson(`/api/sessions/${encodeURIComponent(sessionKey)}/drivers`, signal);
}

export async function fetchTopDrivers(sessionKey, limit = 2, signal) {
  const params = new URLSearchParams({ limit: String(limit) });
  return fetchJson(`/api/sessions/${encodeURIComponent(sessionKey)}/top-drivers?${params.toString()}`, signal);
}

export async function fetchSessionAnalysis(
  sessionKey,
  { drivers = [], fuelEffect = 0.06, iqrK = 1.5, pitLoss = 23.0 } = {},
  signal
) {
  const params = new URLSearchParams({
    drivers: drivers.join(','),
    fuel_effect: Number(fuelEffect).toFixed(3),
    iqr_k: Number(iqrK).toFixed(2),
    pit_loss: Number(pitLoss).toFixed(1),
  });
  return fetchJson(
    `/api/sessions/${encodeURIComponent(sessionKey)}/analysis?${params.toString()}`,
    signal
  );
}

export async function fetchSessionTelemetry(sessionKey, lapTokens = [], signal) {
  const params = new URLSearchParams({
    laps: lapTokens.join(','),
  });
  return fetchJson(
    `/api/sessions/${encodeURIComponent(sessionKey)}/telemetry?${params.toString()}`,
    signal
  );
}
