export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

/** JSON API call. Writes carry the CSRF header. Owner calls detect an expired OAuth session. */
export async function api(method, path, { body, headers = {}, owner = false } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (method !== 'GET') h['x-party-planner'] = '1';
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      redirect: owner ? 'manual' : 'follow',
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  // Forward-auth redirects to the OAuth provider when the login expired: reload to log in again.
  if (res.type === 'opaqueredirect' || res.status === 401) {
    location.reload();
    throw new ApiError(401, 'login');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'internal', data?.message);
  return data;
}

export const guestApi = (token) => (method, path, body) =>
  api(method, '/api/guest' + path, { body, headers: { 'x-guest-token': token } });

export const cohostApi = (token) => (method, path, body) =>
  api(method, '/api/cohost' + path, { body, headers: { 'x-cohost-token': token } });

export const ownerSeriesApi = (id) => (method, path, body) =>
  api(method, `/api/admin/series/${encodeURIComponent(id)}` + path, { body, owner: true });

export const ownerApi = (method, path, body) => api(method, '/api/admin' + path, { body, owner: true });
