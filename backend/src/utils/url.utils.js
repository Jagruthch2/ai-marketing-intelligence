// URL validation, normalisation, link resolution and destination-safety helpers.
//
// IMPORTANT: this module does NOT provide complete SSRF protection on its own.
// - Checking DNS before a request is a point-in-time check. A hostile DNS server can answer
//   with a public IP now and a private IP when the HTTP client connects (DNS rebinding).
// - A "safe" URL can answer with a redirect to an unsafe one.
// Stage 3 must therefore (a) connect to the addresses returned by assertPublicDestination
// (or re-check at connection time) and (b) follow redirects manually, validating every hop.
// It must also enforce port restrictions, timeouts and size limits, which are not handled here.
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_URL_LENGTH = 2048;
const ALLOWED_PROTOCOLS = ['http:', 'https:'];

// One small error type; `code` lets API code map errors to responses without parsing messages.
export class UrlError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UrlError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// URL validation and normalisation
// ---------------------------------------------------------------------------

// Checks an already-parsed URL and returns it in normalised string form.
function validateAndNormalise(url) {
  if (!ALLOWED_PROTOCOLS.includes(url.protocol)) {
    throw new UrlError('UNSUPPORTED_PROTOCOL', 'Only http and https URLs are allowed.');
  }
  if (url.username || url.password) {
    throw new UrlError('CREDENTIALS_NOT_ALLOWED', 'URLs containing a username or password are not allowed.');
  }
  // The URL class already lowercases the host, drops default ports and resolves "." / ".." segments.
  // Path case, trailing slashes and the query string are left untouched.
  url.hash = '';

  // Checked on the final string: resolving a relative link or percent-encoding characters can
  // make the result longer than the raw input, and a removed fragment no longer counts.
  const href = url.href;
  if (href.length > MAX_URL_LENGTH) {
    throw new UrlError('URL_TOO_LONG', `URL must be at most ${MAX_URL_LENGTH} characters.`);
  }
  return href;
}

// Validates user input and returns the normalised absolute URL. Throws UrlError if invalid.
export function normalizeUrl(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new UrlError('EMPTY_URL', 'URL must be a non-empty string.');
  }
  const trimmed = input.trim();
  // Cheap guard so a huge string is never parsed. The limit is enforced again on the final URL.
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new UrlError('URL_TOO_LONG', `URL must be at most ${MAX_URL_LENGTH} characters.`);
  }

  let url;
  try {
    url = new URL(trimmed); // throws for relative or malformed URLs
  } catch {
    throw new UrlError('INVALID_URL', 'URL must be absolute and well-formed, e.g. https://example.com.');
  }
  return validateAndNormalise(url);
}

// Resolves a link found in a page (relative, protocol-relative or absolute) against that page's URL.
// Returns a normalised http(s) URL string, or null if the link is unusable
// (mailto:, tel:, javascript:, data:, malformed, too long, has credentials, ...).
// Does not touch the network. Does not interpret <base href>.
export function resolveLink(href, pageUrl) {
  const base = normalizeUrl(pageUrl); // a bad page URL is a programming error, so let it throw
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  if (trimmed === '' || trimmed.length > MAX_URL_LENGTH) return null;

  try {
    return validateAndNormalise(new URL(trimmed, base));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Internal link classification
// ---------------------------------------------------------------------------

// Initial crawl boundary: a URL is "internal" only if its normalised hostname is exactly the
// boundary URL's hostname. Both inputs must pass normalizeUrl (http/https, no credentials,
// length limit), otherwise the result is false. Subdomains and www aliases are NOT included,
// so example.com and www.example.com are different. Scheme and port are not compared (http vs
// https of the same host both count as internal). This is a conservative crawl boundary, not a
// universal definition of "internal".
//
// If the first request redirects (e.g. example.com -> www.example.com), the crawler should NOT
// silently widen the boundary. Intended Stage 3 approach: validate every redirect hop with
// assertPublicDestination, and if the chain ends on a safe URL, pass that final URL as
// `boundaryUrl` for the rest of the crawl (and tell the user which host was audited).
export function isInternalUrl(url, boundaryUrl) {
  try {
    return new URL(normalizeUrl(url)).hostname === new URL(normalizeUrl(boundaryUrl)).hostname;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Destination safety (partial SSRF protection, see header comment)
// ---------------------------------------------------------------------------

// Non-public IPv4 ranges (IANA special-purpose registry). Everything else is treated as public.
const BLOCKED_IPV4 = [
  ['0.0.0.0', 8], // "this network" / unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (includes cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // deprecated 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved (includes broadcast 255.255.255.255)
];

// IPv6 is an allow-list: only global unicast 2000::/3 can be public. This automatically rejects
// ::, ::1, fc00::/7 (unique local), fe80::/10 (link-local), ff00::/8 (multicast), NAT64 (64:ff9b::/96)
// and IPv4-mapped addresses (::ffff:0:0/96). Mapped addresses are rejected outright, even when the
// embedded IPv4 address is public, because no legitimate public site needs one.
// Inside 2000::/3 we still block these non-public ranges:
const BLOCKED_IPV6_INSIDE_GLOBAL = [
  ['2001::', 23], // IETF protocol assignments (Teredo, benchmarking, ORCHID, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['3fff::', 20], // documentation
];

const blockedRanges = new net.BlockList();
for (const [network, prefix] of BLOCKED_IPV4) blockedRanges.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of BLOCKED_IPV6_INSIDE_GLOBAL) blockedRanges.addSubnet(network, prefix, 'ipv6');

const globalUnicastV6 = new net.BlockList();
globalUnicastV6.addSubnet('2000::', 3, 'ipv6');

// True only if the string is a well-formed IP address that passes OUR conservative
// public-destination policy, i.e. it is not in any range blocked above. This does not prove the
// address is publicly routable or safe to contact. Fails closed: anything unparseable
// (including zoned IPv6 like fe80::1%eth0 and non-canonical IPv4) is false.
export function isPublicIp(ip) {
  if (typeof ip !== 'string') return false;
  const family = net.isIP(ip);
  if (family === 4) return !blockedRanges.check(ip, 'ipv4');
  if (family === 6) {
    if (ip.includes('%')) return false;
    return globalUnicastV6.check(ip, 'ipv6') && !blockedRanges.check(ip, 'ipv6');
  }
  return false;
}

// OS resolver (getaddrinfo), the same one an HTTP client would use. Returns every address, not just one.
function defaultLookup(hostname) {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

// Checks that a URL's host passes our public-destination policy and returns the checked IP
// addresses as an array of strings, e.g. ['93.184.216.34', '2606:2800::1'] (never objects).
// - The URL must first pass normalizeUrl (http/https, no credentials, length limit); nothing is
//   resolved otherwise.
// - IP literals are checked directly (no DNS) and returned as a one-element array.
// - Hostnames are resolved, and ALL returned addresses must be public.
// `lookup` is injectable: async (hostname) => [{ address, family }, ...]
// Throws UrlError: any normalizeUrl code, BLOCKED_HOST, DNS_LOOKUP_FAILED or DNS_NO_ADDRESSES.
// Error messages deliberately do not reveal which IP a hostname resolved to.
export async function assertPublicDestination(url, { lookup = defaultLookup } = {}) {
  let hostname = new URL(normalizeUrl(url)).hostname;

  const blocked = () => new UrlError('BLOCKED_HOST', 'This host is not a public internet address and cannot be audited.');

  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);

  if (net.isIP(hostname)) {
    if (!isPublicIp(hostname)) throw blocked();
    return [hostname];
  }

  // Resolvers differ on "localhost", so reject it by name as well as by address.
  // Trailing dots are ignored because "localhost." is the same name.
  const nameWithoutTrailingDots = hostname.replace(/\.+$/, '');
  if (nameWithoutTrailingDots === 'localhost' || nameWithoutTrailingDots.endsWith('.localhost')) throw blocked();

  let results;
  try {
    results = await lookup(hostname);
  } catch {
    throw new UrlError('DNS_LOOKUP_FAILED', `Could not resolve hostname "${hostname}".`);
  }
  if (!Array.isArray(results) || results.length === 0) {
    throw new UrlError('DNS_NO_ADDRESSES', `Hostname "${hostname}" did not resolve to any address.`);
  }

  const addresses = results.map((entry) => entry?.address);
  if (!addresses.every(isPublicIp)) throw blocked();
  return addresses;
}
