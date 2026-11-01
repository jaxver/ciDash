const API = 'https://api.github.com/';

/**
 * Minimal GitHub REST client. Exposes `rate` so callers can stop before the
 * hourly budget is exhausted, and retries transient 5xx / network failures.
 */
export function createGithubClient({ token, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retries = 3 }) {
  if (!token) throw new Error('GITHUB_TOKEN is required');
  const rate = { remaining: Infinity, resetAt: null };

  async function get(path) {
    const url = path.startsWith('http') ? path : API + path;
    let lastError;
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const response = await fetchImpl(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'ciDash',
          },
        });
        const remaining = response.headers.get('x-ratelimit-remaining');
        const reset = response.headers.get('x-ratelimit-reset');
        if (remaining !== null) rate.remaining = Number(remaining);
        if (reset !== null) rate.resetAt = new Date(Number(reset) * 1000);
        if (response.status >= 500) {
          lastError = new Error(`GET ${path} -> HTTP ${response.status}`);
        } else if (!response.ok) {
          const body = (await response.text()).slice(0, 200);
          const error = new Error(`GET ${path} -> HTTP ${response.status}: ${body}`);
          error.status = response.status;
          throw error;
        } else {
          return await response.json();
        }
      } catch (error) {
        if (error.status) throw error; // 4xx is not retryable
        lastError = error;
      }
      await sleep(1000 * 2 ** attempt);
    }
    throw lastError;
  }

  return { get, rate };
}
