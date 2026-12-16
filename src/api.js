export async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const apiBaseUrl = __DEV_API_PROXY__ ? '' : __BACKEND_URL__;
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers,
    credentials: 'include'
  });
  const responseText = await response.text();
  let payload = {};

  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error(`The server returned an invalid response (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (HTTP ${response.status}).`);
  }
  return payload;
}

export async function generateStructured(kind, prompt, provider = 'auto') {
  return apiRequest('/api/ai/generate', {
    method: 'POST',
    body: JSON.stringify({ kind, prompt, provider })
  });
}
