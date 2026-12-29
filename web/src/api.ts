/** Calls the platform through the gateway. The API key travels in a cookie. */
export async function call<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `Error ${response.status}`);
  return body as T;
}

export const post = <T>(path: string, body?: unknown, headers: Record<string, string> = {}) =>
  call<T>(path, {
    method: 'POST',
    headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Buttons that break things on purpose. */
export const pressOps = (path: string) => post(`/ops/${path}`, undefined, { 'x-demo-control': 'yes' });
