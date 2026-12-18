// Endpoint hygiene: turn whatever the user pasted into the URL we actually
// POST to. Relays are usually documented as a base URL ("https://host/v1"),
// while a chat request goes to "<base>/chat/completions" — pasting the base by
// itself is the single most common mistake, so it is repaired here instead of
// failing later with a 404.

/**
 * @param {string} endpoint
 * @returns {string} the chat-completions URL, or the input unchanged when it is
 *   empty, unparsable, or already points somewhere specific we must not touch.
 */
export function canonicalEndpoint(endpoint) {
  const raw = typeof endpoint === 'string' ? endpoint.trim() : ''
  if (!raw) return ''

  let url
  try {
    url = new URL(raw)
  } catch {
    return raw
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return raw

  const path = url.pathname.replace(/\/+$/, '')

  // Already a chat endpoint (…/chat/completions).
  if (/\/chat\/completions$/i.test(path)) return url.href

  // A bare origin means the OpenAI default: /v1/chat/completions.
  if (path === '') {
    url.pathname = '/v1/chat/completions'
    return url.href
  }

  // A base ending in /v1 — the relay convention.
  if (/\/v1$/i.test(path)) {
    url.pathname = `${path}/chat/completions`
    return url.href
  }

  // Anything else (…/completions, a custom gateway path) is left alone.
  return url.href
}
