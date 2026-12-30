// Webhook delivery is opt-in. The destination and optional bearer credential
// are operator configuration, never part of the team snapshot.
export function alertsDisabled() {
  const flag = String(process.env.DSH_TEAM_ALERTS_DISABLE ?? '').trim().toLowerCase()
  return !['', '0', 'false', 'off'].includes(flag)
}

function endpoint(raw) {
  try {
    const url = new URL(raw)
    if (url.username || url.password) return ''
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return url.protocol === 'https:' || (local && url.protocol === 'http:') ? url.href : ''
  } catch {
    return ''
  }
}

export function readWebhookConfig() {
  const url = alertsDisabled() ? '' : endpoint(process.env.DSH_TEAM_ALERT_WEBHOOK_URL)
  return { url, token: url ? (process.env.DSH_TEAM_ALERT_WEBHOOK_TOKEN ?? '').trim() : '' }
}

export async function sendWebhookAlert({
  title, content, event = 'alert', team = '', metadata = {}, url, token = '', timeoutMs = 5000,
}, fetchImpl = globalThis.fetch) {
  const target = endpoint(url)
  if (!target || alertsDisabled()) return false
  const headers = { 'content-type': 'application/json', 'user-agent': 'dsh-team' }
  if (token) headers.authorization = `Bearer ${token}`
  try {
    const response = await fetchImpl(target, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ event, title, text: `${title}\n${content}`, content, team, metadata, timestamp: new Date().toISOString() }),
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    // An error may include the URL. Only report success/failure to the runtime.
    return false
  }
}
