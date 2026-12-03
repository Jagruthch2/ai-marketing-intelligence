import { describe, it, expect, vi } from 'vitest';
import {
  UrlError,
  normalizeUrl,
  resolveLink,
  isInternalUrl,
  isPublicIp,
  assertPublicDestination,
} from '../src/utils/url.utils.js';

// Runs fn and returns the UrlError code it throws (fails the test if it does not throw a UrlError).
function errorCode(fn) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UrlError);
    return err.code;
  }
  throw new Error('Expected a UrlError to be thrown');
}

async function asyncErrorCode(promise) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(UrlError);
    return err.code;
  }
  throw new Error('Expected a UrlError to be thrown');
}

describe('normalizeUrl - validation', () => {
  it('accepts valid http and https URLs', () => {
    expect(normalizeUrl('http://example.com/')).toBe('http://example.com/');
    expect(normalizeUrl('https://example.com/pricing')).toBe('https://example.com/pricing');
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeUrl('  https://example.com/a \n')).toBe('https://example.com/a');
  });

  it.each([[''], ['   '], [undefined], [null], [42], [{}]])('rejects empty or non-string input: %j', (input) => {
    expect(errorCode(() => normalizeUrl(input))).toBe('EMPTY_URL');
  });

  it.each([['not a url'], ['example.com'], ['/relative/path'], ['//example.com'], ['http://'], ['https://exa mple.com']])(
    'rejects malformed or relative URL: %s',
    (input) => {
      expect(errorCode(() => normalizeUrl(input))).toBe('INVALID_URL');
    },
  );

  it.each([
    ['ftp://example.com/file'],
    ['file:///etc/passwd'],
    ['javascript:alert(1)'],
    ['data:text/html,hi'],
    ['mailto:a@example.com'],
  ])('rejects unsupported protocol: %s', (input) => {
    expect(errorCode(() => normalizeUrl(input))).toBe('UNSUPPORTED_PROTOCOL');
  });

  it.each([['https://user@example.com/'], ['https://user:pass@example.com/'], ['https://:pass@example.com/']])(
    'rejects embedded credentials: %s',
    (input) => {
      expect(errorCode(() => normalizeUrl(input))).toBe('CREDENTIALS_NOT_ALLOWED');
    },
  );

  it('rejects overly long URLs', () => {
    expect(errorCode(() => normalizeUrl(`https://example.com/${'a'.repeat(2100)}`))).toBe('URL_TOO_LONG');
  });
});

describe('normalizeUrl - normalisation', () => {
  it('removes fragments', () => {
    expect(normalizeUrl('https://example.com/page#section')).toBe('https://example.com/page');
    expect(normalizeUrl('https://example.com/page?a=1#section')).toBe('https://example.com/page?a=1');
  });

  it('lowercases the hostname and drops default ports', () => {
    expect(normalizeUrl('HTTPS://EXAMPLE.Com:443/')).toBe('https://example.com/');
    expect(normalizeUrl('http://Example.com:80/x')).toBe('http://example.com/x');
  });

  it('keeps non-default ports', () => {
    expect(normalizeUrl('https://example.com:8443/')).toBe('https://example.com:8443/');
  });

  it('adds the root slash to a bare origin', () => {
    expect(normalizeUrl('https://example.com')).toBe('https://example.com/');
  });

  it('preserves query parameters, including their order', () => {
    expect(normalizeUrl('https://example.com/search?q=a+b&page=2&q=c')).toBe(
      'https://example.com/search?q=a+b&page=2&q=c',
    );
  });

  it('preserves path casing and meaningful trailing slashes', () => {
    expect(normalizeUrl('https://example.com/About/Team/')).toBe('https://example.com/About/Team/');
    expect(normalizeUrl('https://example.com/About/Team')).toBe('https://example.com/About/Team');
  });

  it('does not treat http and https as the same resource', () => {
    expect(normalizeUrl('http://example.com/')).not.toBe(normalizeUrl('https://example.com/'));
  });

  it('is idempotent', () => {
    const once = normalizeUrl('HTTPS://Example.com:443/A/../B/?x=1#frag');
    expect(once).toBe('https://example.com/B/?x=1');
    expect(normalizeUrl(once)).toBe(once);
  });
});

describe('resolveLink', () => {
  const page = 'https://example.com/blog/post/';

  it('resolves relative links', () => {
    expect(resolveLink('../about', page)).toBe('https://example.com/blog/about');
    expect(resolveLink('/pricing?plan=pro', page)).toBe('https://example.com/pricing?plan=pro');
    expect(resolveLink('next', page)).toBe('https://example.com/blog/post/next');
  });

  it('resolves protocol-relative links using the page scheme', () => {
    expect(resolveLink('//cdn.example.org/lib.js', page)).toBe('https://cdn.example.org/lib.js');
    expect(resolveLink('//cdn.example.org/lib.js', 'http://example.com/')).toBe('http://cdn.example.org/lib.js');
  });

  it('normalises absolute links and removes fragments', () => {
    expect(resolveLink('HTTPS://Other.com:443/x#top', page)).toBe('https://other.com/x');
    expect(resolveLink('/docs#install', page)).toBe('https://example.com/docs');
  });

  it('treats a fragment-only link as the page itself', () => {
    expect(resolveLink('#top', page)).toBe(page);
  });

  it.each([
    ['mailto:hi@example.com'],
    ['tel:+123456'],
    ['javascript:void(0)'],
    ['data:text/plain,hello'],
    ['ftp://example.com/file'],
  ])('returns null for non-http scheme: %s', (href) => {
    expect(resolveLink(href, page)).toBeNull();
  });

  it.each([[''], ['   '], [undefined], [null], [123], ['http://'], ['https://user:pw@example.com/']])(
    'returns null for empty, malformed or unsafe link: %j',
    (href) => {
      expect(resolveLink(href, page)).toBeNull();
    },
  );

  it('throws if the page URL itself is invalid', () => {
    expect(errorCode(() => resolveLink('/a', 'not a url'))).toBe('INVALID_URL');
  });
});

describe('isInternalUrl', () => {
  const boundary = 'https://example.com/';

  it('matches the exact hostname regardless of path, scheme or case', () => {
    expect(isInternalUrl('https://example.com/a/b', boundary)).toBe(true);
    expect(isInternalUrl('http://EXAMPLE.com/a', boundary)).toBe(true);
  });

  it('classifies other hosts as external', () => {
    expect(isInternalUrl('https://other.com/', boundary)).toBe(false);
  });

  it('does not include subdomains or www aliases', () => {
    expect(isInternalUrl('https://www.example.com/', boundary)).toBe(false);
    expect(isInternalUrl('https://blog.example.com/', boundary)).toBe(false);
    expect(isInternalUrl('https://example.com/', 'https://www.example.com/')).toBe(false);
  });

  it('is not fooled by look-alike hostnames', () => {
    expect(isInternalUrl('https://example.com.evil.com/', boundary)).toBe(false);
    expect(isInternalUrl('https://evilexample.com/', boundary)).toBe(false);
  });

  it('returns false for invalid input', () => {
    expect(isInternalUrl('not a url', boundary)).toBe(false);
    expect(isInternalUrl('https://example.com/', 'not a url')).toBe(false);
  });
});

describe('isPublicIp', () => {
  it.each([['8.8.8.8'], ['1.1.1.1'], ['93.184.216.34'], ['172.15.255.255'], ['172.32.0.1'], ['2606:4700:4700::1111'], ['2a00:1450:4001::1']])(
    'accepts public address %s',
    (ip) => {
      expect(isPublicIp(ip)).toBe(true);
    },
  );

  it.each([
    ['127.0.0.1'],
    ['127.255.255.254'],
    ['0.0.0.0'],
    ['10.0.0.1'],
    ['172.16.0.1'],
    ['172.31.255.255'],
    ['192.168.1.1'],
    ['169.254.169.254'],
    ['100.64.0.1'],
    ['192.0.2.1'],
    ['198.18.0.1'],
    ['224.0.0.1'],
    ['240.0.0.1'],
    ['255.255.255.255'],
  ])('rejects non-public IPv4 %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each([
    ['::1'],
    ['::'],
    ['fe80::1'],
    ['fc00::1'],
    ['fd12:3456:789a::1'],
    ['ff02::1'],
    ['2001:db8::1'],
    ['2002:c0a8:0101::1'],
    ['64:ff9b::7f00:1'],
  ])('rejects non-public IPv6 %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each([['::ffff:127.0.0.1'], ['::ffff:7f00:1'], ['::ffff:10.0.0.1'], ['::ffff:192.168.0.1'], ['::ffff:169.254.169.254'], ['::ffff:8.8.8.8']])(
    'rejects IPv4-mapped IPv6 %s (even a mapped public address is rejected by design)',
    (ip) => {
      expect(isPublicIp(ip)).toBe(false);
    },
  );

  it.each([['fe80::1%eth0'], ['999.1.1.1'], ['127.1'], ['0177.0.0.1'], ['example.com'], [''], [undefined], [null], [8888]])(
    'fails closed on unparseable value %j',
    (ip) => {
      expect(isPublicIp(ip)).toBe(false);
    },
  );
});

describe('assertPublicDestination', () => {
  const lookupReturning = (...addresses) =>
    vi.fn().mockResolvedValue(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));

  it('accepts a hostname that resolves only to public IPs and returns them', async () => {
    const lookup = lookupReturning('93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946');
    const addresses = await assertPublicDestination('https://example.com/page', { lookup });

    expect(addresses).toEqual(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
    expect(lookup).toHaveBeenCalledWith('example.com');
  });

  it('rejects a hostname that resolves to a private IP', async () => {
    const lookup = lookupReturning('10.0.0.5');
    expect(await asyncErrorCode(assertPublicDestination('https://internal.example.com/', { lookup }))).toBe('BLOCKED_HOST');
  });

  it('rejects when ANY resolved address is non-public (mixed results)', async () => {
    const lookup = lookupReturning('93.184.216.34', '169.254.169.254');
    expect(await asyncErrorCode(assertPublicDestination('https://mixed.example.com/', { lookup }))).toBe('BLOCKED_HOST');

    const mixedV6 = lookupReturning('93.184.216.34', '::1');
    expect(await asyncErrorCode(assertPublicDestination('https://mixed6.example.com/', { lookup: mixedV6 }))).toBe('BLOCKED_HOST');
  });

  it('rejects a hostname that resolves to an IPv4-mapped IPv6 loopback', async () => {
    const lookup = lookupReturning('::ffff:127.0.0.1');
    expect(await asyncErrorCode(assertPublicDestination('https://sneaky.example.com/', { lookup }))).toBe('BLOCKED_HOST');
  });

  it('reports DNS lookup failures clearly', async () => {
    const lookup = vi.fn().mockRejectedValue(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    const err = await assertPublicDestination('https://missing.example.com/', { lookup }).catch((e) => e);

    expect(err).toBeInstanceOf(UrlError);
    expect(err.code).toBe('DNS_LOOKUP_FAILED');
    expect(err.message).toContain('missing.example.com');
    expect(err.message).not.toContain('getaddrinfo'); // internal error details are not leaked
  });

  it('reports an empty DNS answer', async () => {
    const lookup = vi.fn().mockResolvedValue([]);
    expect(await asyncErrorCode(assertPublicDestination('https://empty.example.com/', { lookup }))).toBe('DNS_NO_ADDRESSES');
  });

  it('rejects localhost by name without trusting the resolver', async () => {
    const lookup = lookupReturning('93.184.216.34'); // even if a resolver claims it is public
    expect(await asyncErrorCode(assertPublicDestination('http://localhost:3000/', { lookup }))).toBe('BLOCKED_HOST');
    expect(await asyncErrorCode(assertPublicDestination('http://app.localhost/', { lookup }))).toBe('BLOCKED_HOST');
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ['http://127.0.0.1/'],
    ['http://10.1.2.3/'],
    ['http://192.168.0.1:8080/'],
    ['http://169.254.169.254/latest/meta-data/'],
    ['http://0.0.0.0/'],
    ['http://[::1]/'],
    ['http://[::ffff:127.0.0.1]/'],
    ['http://[fd00::1]/'],
    ['http://2130706433/'], // decimal form of 127.0.0.1
    ['http://0x7f.1/'], // hex form of 127.0.0.1
  ])('rejects private IP literal %s without any DNS lookup', async (url) => {
    const lookup = vi.fn();
    expect(await asyncErrorCode(assertPublicDestination(url, { lookup }))).toBe('BLOCKED_HOST');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('accepts public IP literals without any DNS lookup', async () => {
    const lookup = vi.fn();
    expect(await assertPublicDestination('http://8.8.8.8/', { lookup })).toEqual(['8.8.8.8']);
    expect(await assertPublicDestination('https://[2606:4700:4700::1111]/', { lookup })).toEqual(['2606:4700:4700::1111']);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not reveal the resolved IP in the error message', async () => {
    const lookup = lookupReturning('10.9.8.7');
    const err = await assertPublicDestination('https://internal.example.com/', { lookup }).catch((e) => e);
    expect(err.message).not.toContain('10.9.8.7');
  });

  it('rejects an invalid URL', async () => {
    expect(await asyncErrorCode(assertPublicDestination('not a url', { lookup: vi.fn() }))).toBe('INVALID_URL');
  });
});

// Regression tests for issues found in review of the first Stage 2 implementation.
describe('regression: isInternalUrl reuses normalizeUrl validation', () => {
  const boundary = 'https://example.com/';

  it.each([['ftp://example.com/file'], ['javascript://example.com/%0aalert(1)'], ['file://example.com/etc/passwd']])(
    'returns false for a same-host URL with an unsupported protocol: %s',
    (url) => {
      expect(isInternalUrl(url, boundary)).toBe(false);
    },
  );

  it('returns false for a same-host URL with embedded credentials', () => {
    expect(isInternalUrl('https://user:pw@example.com/', boundary)).toBe(false);
  });

  it('returns false when the boundary URL is unsupported or has credentials', () => {
    expect(isInternalUrl('https://example.com/a', 'ftp://example.com/')).toBe(false);
    expect(isInternalUrl('https://example.com/a', 'https://user@example.com/')).toBe(false);
  });

  it('returns false for an over-long URL', () => {
    expect(isInternalUrl(`https://example.com/${'a'.repeat(2100)}`, boundary)).toBe(false);
  });

  it('still returns true for valid same-host URLs', () => {
    expect(isInternalUrl('http://EXAMPLE.com:80/a#frag', boundary)).toBe(true);
  });
});

describe('regression: assertPublicDestination reuses normalizeUrl validation', () => {
  it.each([
    ['ftp://example.com/', 'UNSUPPORTED_PROTOCOL'],
    ['javascript://example.com/%0aalert(1)', 'UNSUPPORTED_PROTOCOL'],
    ['https://user:pw@example.com/', 'CREDENTIALS_NOT_ALLOWED'],
    [`https://example.com/${'a'.repeat(2100)}`, 'URL_TOO_LONG'],
    ['', 'EMPTY_URL'],
    ['not a url', 'INVALID_URL'],
  ])('rejects %s with %s before any DNS lookup', async (url, code) => {
    const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    expect(await asyncErrorCode(assertPublicDestination(url, { lookup }))).toBe(code);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('regression: MAX_URL_LENGTH applies to the final normalised URL', () => {
  const origin = 'https://example.com/'; // 20 characters

  it('accepts a normalised URL of exactly 2048 characters and rejects 2049', () => {
    expect(normalizeUrl(origin + 'a'.repeat(2028))).toHaveLength(2048);
    expect(errorCode(() => normalizeUrl(origin + 'a'.repeat(2029)))).toBe('URL_TOO_LONG');
  });

  it('rejects input that is short but grows past the limit once percent-encoded', () => {
    const input = origin + '\u00e9'.repeat(400); // 420 characters typed, 2420 after encoding
    expect(input.length).toBeLessThanOrEqual(2048);
    expect(errorCode(() => normalizeUrl(input))).toBe('URL_TOO_LONG');
  });

  it('measures the length after the fragment is removed', () => {
    // The fragment alone would encode to 2400+ characters, but it is dropped from the final URL.
    expect(normalizeUrl(`${origin}a#${'\u00e9'.repeat(400)}`)).toBe('https://example.com/a');
  });

  it('resolveLink returns null when the resolved URL is too long, even though base and href are each short', () => {
    const base = `${origin}${'a'.repeat(1900)}/`;
    const href = 'b'.repeat(200);

    expect(base.length).toBeLessThanOrEqual(2048);
    expect(href.length).toBeLessThanOrEqual(2048);
    expect(resolveLink(href, base)).toBeNull();
  });

  it('assertPublicDestination rejects a URL that is too long once normalised', async () => {
    const lookup = vi.fn();
    const url = origin + '\u00e9'.repeat(400);

    expect(await asyncErrorCode(assertPublicDestination(url, { lookup }))).toBe('URL_TOO_LONG');
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('regression: trailing-dot localhost aliases', () => {
  it.each([
    ['http://localhost./'],
    ['http://LOCALHOST./'],
    ['http://app.localhost./'],
    ['http://localhost../'],
    ['http://app.localhost../'],
  ])('rejects %s before DNS resolution', async (url) => {
    const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    expect(await asyncErrorCode(assertPublicDestination(url, { lookup }))).toBe('BLOCKED_HOST');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not block hostnames that merely contain or end like "localhost"', async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    for (const url of ['http://localhost.example.com/', 'http://notlocalhost/', 'http://notlocalhost./']) {
      expect(await assertPublicDestination(url, { lookup })).toEqual(['93.184.216.34']);
    }
  });
});
