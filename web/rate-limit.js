/** Token bucket per client address, held in memory only. */
export function rateLimiter({ perMinute, maxClients = 10_000, now = Date.now }) {
  const buckets = new Map();
  return (key) => {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= maxClients) buckets.delete(buckets.keys().next().value);
      b = { tokens: perMinute, at: t };
    }
    buckets.delete(key); // re-insert so the oldest client is always first
    buckets.set(key, b);
    b.tokens = Math.min(perMinute, b.tokens + ((t - b.at) / 60_000) * perMinute);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}
