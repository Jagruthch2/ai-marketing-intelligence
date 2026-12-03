// Mirrors the backend rules so obvious mistakes are caught before a request is sent.
// The backend remains the authority (it also blocks private addresses).
const MAX_URL_LENGTH = 2048

// Returns { url } (trimmed) when valid, otherwise { error } with a message for the user.
export function validateUrl(input) {
  const url = typeof input === 'string' ? input.trim() : ''
  if (url === '') return { error: 'Enter a website URL, for example https://example.com/.' }
  if (url.length > MAX_URL_LENGTH) return { error: `The URL must be at most ${MAX_URL_LENGTH} characters.` }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return { error: 'Enter a full URL including https://, for example https://example.com/.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'Only http and https URLs can be audited.' }
  }
  if (parsed.username || parsed.password) {
    return { error: 'URLs containing a username or password are not allowed.' }
  }
  return { url }
}
