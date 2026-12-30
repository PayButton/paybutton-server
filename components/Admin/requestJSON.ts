export async function requestJSON (url: string, options?: RequestInit): Promise<any> {
  const res = await fetch(url, options)
  // A proxy timeout or crash returns an HTML error page, not JSON.
  const json = await res.json().catch(() => undefined)
  if (!res.ok || json === undefined) throw new Error(json?.message ?? `HTTP ${res.status}`)
  return json
}
