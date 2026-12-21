/**
 * Security utilities for input validation and sanitization.
 */
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import zlib from 'zlib';

// Addresses a server-side fetch must never reach: loopback, private, link-local (cloud
// metadata), CGNAT, documentation/benchmark, multicast/reserved, IPv6 ULA/link-local and the
// NAT64/6to4/Teredo prefixes that can wrap an IPv4 address. BlockList also matches
// IPv4-mapped IPv6 (::ffff:127.0.0.1) against the IPv4 rules.
const BLOCKED_ADDRESSES = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED_ADDRESSES.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) BLOCKED_ADDRESSES.addSubnet(prefix, bits, 'ipv6');
// This host's own public addresses too: services bound to 0.0.0.0 but firewalled from the
// internet would otherwise be reachable through them.
for (const iface of Object.values(os.networkInterfaces())) {
  for (const { address, family } of iface || []) {
    BLOCKED_ADDRESSES.addAddress(address.replace(/%.*$/, ''), family === 'IPv6' || family === 6 ? 'ipv6' : 'ipv4');
  }
}

/**
 * True when an IP address is not a public unicast address (or not an IP at all).
 * @param {string} address
 */
export function isBlockedAddress(address) {
  const family = net.isIP(address);
  if (!family) return true;
  return BLOCKED_ADDRESSES.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Validate that a URL is safe to fetch (SSRF protection), without DNS: protocol, credentials,
 * IP literals and internal host names. Host names are checked again at connect time by
 * safeFetch, which also re-validates every redirect — plain fetch() must not be used for
 * user-supplied URLs.
 * @param {string} urlString
 * @returns {URL} parsed URL if valid
 * @throws {Error} if URL is unsafe
 */
export function validateExternalUrl(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error('Ungültige URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Nur HTTP/HTTPS URLs sind erlaubt');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs mit Zugangsdaten sind nicht erlaubt');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error('Lokale URLs sind nicht erlaubt');
  }
  // The URL parser already normalizes 2130706433, 0x7f.1 etc. to dotted IPv4.
  if (net.isIP(hostname) && isBlockedAddress(hostname)) {
    throw new Error('Private/reservierte IP-Adressen sind nicht erlaubt');
  }
  if (!net.isIP(hostname) && (!hostname.includes('.') || /\.(internal|local|lan|home|intranet|corp)$/.test(hostname))) {
    throw new Error('Interne Hostnamen sind nicht erlaubt');
  }

  return parsed;
}

/** dns.lookup replacement for outgoing sockets: refuses names that resolve to a blocked address. */
function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some(a => isBlockedAddress(a.address))) {
      return callback(new Error('Private/reservierte IP-Adressen sind nicht erlaubt'));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function requestOnce(url, headers, deadline, maxBytes) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error('Zeitüberschreitung beim Laden der URL'));
    const client = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };

    // agent: false → a fresh socket whose address went through safeLookup (no pooled reuse).
    const req = client.request(url, {
      method: 'GET',
      agent: false,
      lookup: safeLookup,
      headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers },
    }, (res) => {
      const status = res.statusCode || 0;
      if (REDIRECT_STATUSES.has(status) && res.headers.location) {
        res.resume();
        return finish(resolve, { status, headers: res.headers, body: Buffer.alloc(0) });
      }
      if (Number(res.headers['content-length']) > maxBytes) {
        req.destroy();
        return finish(reject, new Error('Antwort zu groß'));
      }
      const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
      const stream = encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate'
        ? res.pipe(zlib.createUnzip())
        : encoding === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
      const chunks = [];
      let size = 0;
      stream.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          stream.destroy();
          return finish(reject, new Error('Antwort zu groß'));
        }
        chunks.push(chunk);
      });
      stream.on('end', () => finish(resolve, {
        status,
        ok: status >= 200 && status < 300,
        statusText: res.statusMessage || '',
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
      stream.on('error', (e) => finish(reject, e));
      res.on('error', (e) => finish(reject, e));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(reject, new Error('Zeitüberschreitung beim Laden der URL'));
    }, remaining);
    req.on('error', (e) => finish(reject, e));
    req.end();
  });
}

/**
 * GET a user-supplied URL without SSRF: validates the URL, checks every resolved address at
 * connect time (no DNS-rebinding window), follows at most `maxRedirects` redirects and
 * re-validates each hop, and caps time and (decompressed) size.
 * @param {string} urlString
 * @param {{ timeoutMs?: number, maxBytes?: number, maxRedirects?: number, headers?: Record<string,string> }} [options]
 * @returns {Promise<{ ok: boolean, status: number, statusText: string, headers: import('http').IncomingHttpHeaders, body: Buffer, url: string }>}
 */
export async function safeFetch(urlString, { timeoutMs = 15000, maxBytes = 10 * 1024 * 1024, maxRedirects = 5, headers = {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let current = urlString;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const url = validateExternalUrl(current);
    const res = await requestOnce(url, headers, deadline, maxBytes);
    if (REDIRECT_STATUSES.has(res.status) && res.headers.location) {
      current = new URL(res.headers.location, url).toString();
      continue;
    }
    return { ...res, url: url.toString() };
  }
  throw new Error('Zu viele Weiterleitungen');
}

/**
 * File extension of a JPEG/PNG/WebP/GIF/AVIF image judged by its magic bytes, else null.
 * @param {Buffer} buf
 */
export function imageExtensionFromBytes(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return '.gif';
  if (buf.toString('ascii', 4, 8) === 'ftyp' && /^avi[fs]$/.test(buf.toString('ascii', 8, 12))) return '.avif';
  return null;
}

/**
 * Sanitize user input before embedding in LLM prompts.
 * Removes control characters and excessive whitespace that could be used
 * to inject fake system/assistant messages or formatting tricks.
 * @param {string} text
 * @param {number} [maxLength=50000] maximum allowed length
 * @returns {string}
 */
export function sanitizeLlmInput(text, maxLength = 50000) {
  if (typeof text !== 'string') return '';

  return text
    // Remove non-printable control chars (keep newlines, tabs, normal space)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    // Collapse sequences of >3 newlines
    .replace(/\n{4,}/g, '\n\n\n')
    // Truncate
    .slice(0, maxLength);
}

/**
 * Validate that a string only contains safe characters for use as a filename.
 * @param {string} filename
 * @returns {boolean}
 */
export function isValidFilename(filename) {
  return /^[a-zA-Z0-9_.-]+$/.test(filename) && !filename.includes('..');
}

/**
 * Escape HTML special characters to prevent XSS.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
