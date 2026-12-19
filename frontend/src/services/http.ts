// Requests to our own server about the account. Rejects with an Error that also
// carries `status` (0 = no answer arrived) and, when the server sends them, a
// short `code` and the account's copy of a trip.

const UNREACHABLE = "Can't reach Driftwise right now. Check your connection and try again.";

export async function call<T>(method: string, url: string, body?: unknown, version?: string, leaving = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(version ? { "X-Trip-Version": version } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: leaving,                       // let it finish after the tab has closed
      signal: AbortSignal.timeout(45_000),      // never wait forever for an answer
    });
  } catch {
    throw Object.assign(new Error(UNREACHABLE), { status: 0 });
  }
  const data = await res.json().catch(() => null);
  // (a "fine" that isn't ours, like a hotel wifi sign-in page, must not count as saved)
  if (!data && res.ok) throw Object.assign(new Error(UNREACHABLE), { status: 0 });
  if (!res.ok) throw Object.assign(new Error(data?.error || "Something went wrong. Please try again."), { status: res.status, code: data?.code, trip: data?.trip, version: data?.version });
  return data as T;
}
