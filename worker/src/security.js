/* worker/src/security.js — URL 리더 보안·수집 안전선
 * - SSRF 차단: http/https만, 사용자정보·비표준 포트 금지, 사설/루프백/링크로컬/메타데이터 CIDR 차단(IPv4·IPv6)
 *   IPv6는 ::ffff:·NAT64(64:ff9b::/96)·6to4(2002::/16)·Teredo(2001:0000::/32)에 내장된 IPv4도 검사한다.
 * - 호스트명은 DoH(cloudflare-dns.com)로 A/AAAA를 미리 풀어 같은 규칙 적용, 리다이렉트 최대 3회마다 재검증
 * - [한계 — DNS rebinding TOCTOU] DoH 확인은 fetch 전에 한 번일 뿐이고, 이어지는 fetch(current)가 호스트명을
 *   다시 해석해 연결한다. Workers fetch API에는 '해석한 IP로 고정 연결'하는 옵션이 없어, TTL 0 도메인이
 *   DoH에는 공인 IP를, 실제 연결 시점에는 사설·메타데이터 IP를 주는 경우 이 코드만으로는 막지 못한다.
 *   이 레포는 Workers 플랫폼의 사설·링크로컬 egress 차단에 의존하며, 실제 Cloudflare 런타임에서의 동작은
 *   아직 검증하지 않았다(로컬·모의 테스트만 통과). 자세한 내용은 README 4·8절.
 * - 응답 2 MB 상한(스트림 중단) · 8초 타임아웃 · text/html만 · 본문 12,000자 상한
 * - robots.txt / X-Robots-Tag / meta robots(noai·noindex) 존중
 * - HTMLRewriter 스트리밍 본문 추출(Cloudflare 런타임) + 순수 JS 폴백(Node 테스트·비지원 환경용)
 * - 원문 HTML은 반환·저장하지 않는다. 메모리에서 텍스트만 소비 후 폐기.
 */
import '../../public/lens-core.js';

export const LIMITS = {
  MAX_URL_LENGTH: 2048,
  MAX_RESPONSE_BYTES: 2 * 1024 * 1024,
  FETCH_TIMEOUT_MS: 8000,
  MAX_REDIRECTS: 3,
  MAX_TEXT_CHARS: 12000,
  MAX_ROBOTS_BYTES: 64 * 1024,
  USER_AGENT: 'AIorSILens/0.1 (+https://jjoljjol.github.io/)',
};

export class GuardError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = 'GuardError';
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
}

/* ── HTML escape (LLM 출력·에러 메시지 등 모든 동적 텍스트용) ── */
export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ── IP 판별 ─────────────────────────────────────────────── */
export function parseIPv4(ip) {
  const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

const PRIVATE_V4_RANGES = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

export function isPrivateIPv4(ip) {
  const n = typeof ip === 'number' ? ip >>> 0 : parseIPv4(ip);
  if (n === null) return false;
  for (const [base, bits] of PRIVATE_V4_RANGES) {
    const b = parseIPv4(base);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((n & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}

export function parseIPv6(ip) {
  let s = String(ip || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const pct = s.indexOf('%');
  if (pct !== -1) s = s.slice(0, pct);
  if (!s.includes(':')) return null;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (v4 === null) return null;
    s = s.slice(0, lastColon + 1) + ((v4 >>> 16) & 0xffff).toString(16) + ':' + (v4 & 0xffff).toString(16);
  }
  const dbl = s.indexOf('::');
  let groups;
  if (dbl !== -1) {
    const left = s.slice(0, dbl) ? s.slice(0, dbl).split(':') : [];
    const right = s.slice(dbl + 2) ? s.slice(dbl + 2).split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    groups = [...left, ...new Array(missing).fill('0'), ...right];
  } else {
    groups = s.split(':');
  }
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (nums.some((n) => Number.isNaN(n))) return null;
  return nums;
}

export function isPrivateIPv6(ip) {
  const g = parseIPv6(ip);
  if (!g) return false;
  const lowZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (lowZero) {
    if (g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true; // :: , ::1
    if (g[5] === 0xffff || g[5] === 0) return isPrivateIPv4(((g[6] << 16) + g[7]) >>> 0); // ::ffff:a.b.c.d , ::a.b.c.d
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPrivateIPv4(((g[6] << 16) + g[7]) >>> 0); // NAT64 64:ff9b::/96
  }
  if (g[0] === 0x2002) {
    return isPrivateIPv4(((g[1] << 16) + g[2]) >>> 0); // 6to4 2002::/16 — 내장 IPv4(g[1]:g[2])
  }
  if (g[0] === 0x2001 && g[1] === 0x0000) {
    // Teredo 2001:0000::/32 — 서버 IPv4(g[2]:g[3]) · 클라이언트 IPv4(g[6]:g[7] XOR 0xffff)
    const server = ((g[2] << 16) + g[3]) >>> 0;
    const client = (((g[6] ^ 0xffff) << 16) + (g[7] ^ 0xffff)) >>> 0;
    return isPrivateIPv4(server) || isPrivateIPv4(client);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 docs
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  return false;
}

export function isIpLiteral(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').trim();
  return parseIPv4(h) !== null || parseIPv6(h) !== null;
}

export function isPublicIp(ip) {
  const h = String(ip || '').replace(/^\[|\]$/g, '').trim();
  if (parseIPv4(h) !== null) return !isPrivateIPv4(h);
  if (parseIPv6(h) !== null) return !isPrivateIPv6(h);
  return false;
}

/* ── URL 검증 ────────────────────────────────────────────── */
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet'];
const BLOCKED_HOSTS = new Set(['localhost', 'metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data', '169.254.169.254']);

export function validateUrl(raw) {
  if (typeof raw !== 'string') throw new GuardError('invalid_url', 'URL이 필요합니다.');
  const trimmed = raw.trim();
  if (!trimmed) throw new GuardError('invalid_url', 'URL을 입력해 주세요.');
  if (trimmed.length > LIMITS.MAX_URL_LENGTH) throw new GuardError('invalid_url', 'URL이 너무 깁니다(최대 2048자).');
  let u;
  try {
    u = new URL(trimmed);
  } catch (e) {
    throw new GuardError('invalid_url', 'URL 형식이 아닙니다. http:// 또는 https://로 시작하는 주소를 넣어 주세요.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new GuardError('blocked_protocol', 'http/https URL만 읽을 수 있습니다.');
  }
  if (u.username || u.password) {
    throw new GuardError('blocked_url', '사용자 정보(user:pass@)가 들어간 URL은 허용하지 않습니다.');
  }
  if (u.port && u.port !== '80' && u.port !== '443') {
    throw new GuardError('blocked_port', '80/443 포트의 URL만 읽을 수 있습니다.');
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new GuardError('invalid_url', '호스트가 없는 URL입니다.');
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new GuardError('ssrf_blocked', '로컬·내부 호스트는 읽을 수 없습니다.');
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIpLiteral(bare) && !isPublicIp(bare)) {
    throw new GuardError('ssrf_blocked', '내부·사설 네트워크 주소로 향하는 URL은 읽을 수 없습니다.');
  }
  u.hash = '';
  return u;
}

/* ── DoH 이름 해석 + 공인 IP 확인 ────────────────────────── */
export async function resolveHostIps(hostname, { fetchImpl = fetch, timeoutMs = 3000 } = {}) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '');
  if (isIpLiteral(host)) return [host];
  const ips = [];
  for (const type of ['A', 'AAAA']) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
        { headers: { accept: 'application/dns-json' }, signal: ctrl.signal }
      );
      if (!res.ok) continue;
      const data = await res.json();
      for (const ans of (data.Answer || [])) {
        if ((type === 'A' && ans.type === 1) || (type === 'AAAA' && ans.type === 28)) {
          const ip = String(ans.data || '').trim();
          if (ip) ips.push(ip);
        }
      }
    } catch (e) {
      // A 조회 실패는 AAAA로 계속한다
    } finally {
      clearTimeout(timer);
    }
  }
  const unique = Array.from(new Set(ips));
  if (!unique.length) throw new GuardError('dns_failed', '호스트를 찾을 수 없습니다.', 400);
  return unique;
}

export function assertPublicIps(hostname, ips) {
  if (!ips || !ips.length) throw new GuardError('dns_failed', '호스트의 IP를 확인하지 못했습니다.', 400);
  for (const ip of ips) {
    if (!isPublicIp(ip)) {
      throw new GuardError('ssrf_blocked', '내부·사설 네트워크 주소로 향하는 URL은 읽을 수 없습니다.', 400);
    }
  }
}

/* ── 크기 제한 스트림 읽기 · charset 처리 ────────────────── */
function sizeLabel(maxBytes) {
  return maxBytes >= 1024 * 1024 ? Math.round(maxBytes / 1024 / 1024) + ' MB' : Math.round(maxBytes / 1024) + ' KB';
}

async function readBodyWithLimit(res, maxBytes) {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) {
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
    throw new GuardError('too_large', `원문 응답이 ${sizeLabel(maxBytes)}를 넘어 읽지 않았습니다.`, 413);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new GuardError('too_large', `원문 응답이 ${sizeLabel(maxBytes)}를 넘어 읽지 않았습니다.`, 413);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (e) { /* ignore */ }
        throw new GuardError('too_large', `원문 응답이 ${sizeLabel(maxBytes)}를 넘어 읽지 않았습니다.`, 413);
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

export function parseCharset(contentType) {
  const m = String(contentType || '').match(/charset\s*=\s*["']?([\w.-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

export function sniffCharset(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 4096));
  let m = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w.-]+)/i);
  if (m) return m[1].toLowerCase();
  m = head.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w.-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

export function decodeBytes(bytes, charset) {
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch (e) {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/* ── 가드된 fetch (리다이렉트 3회 · 매 홉 재검증) ───────── */
export async function fetchWithGuards(rawUrl, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const resolve = opts.resolve || ((h) => resolveHostIps(h, { fetchImpl }));
  const maxRedirects = opts.maxRedirects ?? LIMITS.MAX_REDIRECTS;
  const timeoutMs = opts.timeoutMs ?? LIMITS.FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? LIMITS.MAX_RESPONSE_BYTES;
  const contentTypePattern = opts.contentTypePattern || /text\/html|application\/xhtml\+xml/i;
  const userAgent = opts.userAgent || LIMITS.USER_AGENT;

  let current = validateUrl(rawUrl);
  let hops = 0;

  while (true) {
    const host = current.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (isIpLiteral(host)) {
      if (!isPublicIp(host)) throw new GuardError('ssrf_blocked', '내부·사설 네트워크 주소로 향하는 URL은 읽을 수 없습니다.', 400);
    } else {
      const ips = await resolve(host);
      assertPublicIps(host, ips);
    }

    // NOTE(TOCTOU): 위 DoH 검사 이후 fetchImpl이 호스트명을 다시 해석한다. 표준 fetch로는 해석된 IP에
    // 연결을 고정할 수 없어 DNS rebinding을 완전히 막지 못한다 — Workers 플랫폼 egress 차단에 의존(상단 주석·README).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'accept-language': 'ko,en;q=0.8',
          ...(opts.headers || {}),
        },
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
        throw new GuardError('timeout', `원문 응답이 ${Math.round(timeoutMs / 1000)}초 안에 오지 않았습니다.`, 504);
      }
      throw new GuardError('fetch_failed', '원문 서버에 연결하지 못했습니다.', 502);
    }

    try {
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
        if (hops >= maxRedirects) {
          throw new GuardError('too_many_redirects', `리다이렉트가 ${maxRedirects}회를 넘어 읽지 않았습니다.`, 400);
        }
        const next = new URL(res.headers.get('location'), current).toString();
        current = validateUrl(next); // 매 홉 프로토콜·호스트·포트·IP 재검증
        hops += 1;
        continue;
      }
      if (!res.ok) {
        const status = res.status;
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
        if (status === 401 || status === 402 || status === 403) {
          throw new GuardError('upstream_blocked', `원문 서버가 접근을 거부했습니다(${status}). 로그인·페이월·차단일 수 있습니다.`, 502, { httpStatus: status });
        }
        throw new GuardError('upstream_http', `원문 서버가 ${status} 응답을 보냈습니다.`, 502, { httpStatus: status });
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentTypePattern.test(ct)) {
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
        throw new GuardError('not_html', `HTML 문서가 아니라서 읽지 않았습니다. (${ct.split(';')[0] || 'content-type 없음'})`, 415);
      }
      let bytes;
      try {
        bytes = await readBodyWithLimit(res, maxBytes);
      } catch (e) {
        if (e instanceof GuardError) throw e;
        if (e && e.name === 'AbortError') throw new GuardError('timeout', '원문 본문을 읽는 중 제한 시간이 지났습니다.', 504);
        throw new GuardError('fetch_failed', '원문 본문을 읽는 중 오류가 났습니다.', 502);
      }
      const charset = parseCharset(ct) || sniffCharset(bytes) || 'utf-8';
      const html = decodeBytes(bytes, charset);
      return { html, finalUrl: current.toString(), status: res.status, hops, headers: res.headers, bytes: bytes.length, charset };
    } finally {
      clearTimeout(timer);
    }
  }
}

/* ── robots.txt / X-Robots-Tag / meta robots ─────────────── */
export function parseRobotsTxt(txt) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of String(txt || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (!current) {
        current = { agents: ['*'], rules: [] };
        groups.push(current);
      }
      lastWasAgent = false;
      if (key === 'disallow' && val === '') continue; // 빈 Disallow = 제한 없음
      current.rules.push({ allow: key === 'allow', path: val });
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function robotsPathToRegex(p) {
  let out = '';
  for (const ch of p) {
    if (ch === '*') out += '.*';
    else if (ch === '$') out += '$';
    else out += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + out);
}

export function isAllowedByRobots(txt, pathWithQuery, uaToken = 'AIorSILens') {
  const groups = parseRobotsTxt(txt);
  const uaLower = String(uaToken || '').toLowerCase();
  let matched = groups.filter((g) => g.agents.some((a) => a !== '*' && uaLower.includes(a)));
  if (!matched.length) matched = groups.filter((g) => g.agents.includes('*'));
  if (!matched.length) return { allowed: true, rule: null };
  const path = pathWithQuery || '/';
  let best = null;
  for (const g of matched) {
    for (const r of g.rules) {
      if (!r.path) continue;
      let re;
      try { re = robotsPathToRegex(r.path); } catch (e) { continue; }
      if (re.test(path)) {
        const len = r.path.length;
        if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) {
          best = { len, allow: r.allow, rule: r.path };
        }
      }
    }
  }
  if (!best) return { allowed: true, rule: null };
  return { allowed: best.allow, rule: best.rule };
}

export function parseXRobotsTag(value) {
  const tokens = String(value || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
  let noai = false;
  let noindex = false;
  for (const t of tokens) {
    if (t === 'noai' || t === 'noimageai' || t === 'no-imageai' || t === 'noai-train' || t === 'no-ai') noai = true;
    if (t === 'noindex' || t === 'none') noindex = true;
  }
  return { noai, noindex };
}

function parseAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    attrs[m[1].toLowerCase()] = decodeEntities(val);
  }
  return attrs;
}

export function detectRobotsMeta(html) {
  const found = { noai: false, noindex: false, content: '' };
  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(String(html || '')))) {
    const attrs = parseAttrs(m[0]);
    const name = (attrs.name || attrs.property || '').toLowerCase();
    if (name !== 'robots' && name !== 'googlebot' && name !== 'ai') continue;
    const content = (attrs.content || '').toLowerCase();
    found.content += (found.content ? ',' : '') + content;
    const flags = parseXRobotsTag(content);
    if (flags.noai) found.noai = true;
    if (flags.noindex) found.noindex = true;
  }
  return found;
}

export async function fetchRobotsTxt(origin, opts = {}) {
  const url = new URL('/robots.txt', origin).toString();
  try {
    const res = await fetchWithGuards(url, {
      ...opts,
      maxBytes: LIMITS.MAX_ROBOTS_BYTES,
      timeoutMs: opts.robotsTimeoutMs ?? 4000,
      contentTypePattern: /text\/plain|text\/html|application\/octet-stream|application\/xhtml/i,
    });
    return { robotsTxt: res.html, status: res.status };
  } catch (e) {
    if (e instanceof GuardError) {
      if (e.httpStatus >= 400 && e.httpStatus < 500) return { robotsTxt: null, status: e.httpStatus }; // 4xx = robots 없음 → 허용
      if (e.code === 'not_html') return { robotsTxt: null, status: 200 };
    }
    // 5xx·타임아웃·연결 실패 → RFC 9309: robots.txt에 접근 불가하면 수집 보류(보수적 거부)
    return { robotsTxt: null, unavailable: true, error: e };
  }
}

/* ── 도메인 옵트아웃 블록리스트 ──────────────────────────── */
export function parseBlockedDomains(value) {
  return String(value || '').split(',')
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

export function isDomainBlocked(hostname, blockedList) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  for (const d of blockedList || []) {
    const dom = String(d || '').toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    if (!dom) continue;
    if (host === dom || host.endsWith('.' + dom)) return true;
  }
  return false;
}

/* ── 엔티티 디코드 · 텍스트 정리 ─────────────────────────── */
export function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return m; } })
    .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(Number(d)); } catch (e) { return m; } });
}

export function cleanText(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' '))
    .replace(/[\u00a0\u200b\u200c\u200d\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ── 본문 추출: 순수 JS 폴백 (Node 테스트 · HTMLRewriter 없는 환경) ── */
const BLOCK_RX = /<(h1|h2|h3|h4|p|li|blockquote|pre|figcaption)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;

export function extractWithRegex(html, finalUrl, maxChars = LIMITS.MAX_TEXT_CHARS) {
  const doc = String(html || '');
  const headMatch = doc.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i);
  const head = headMatch ? headMatch[1] : doc.slice(0, 8000);
  const metas = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let mm;
  while ((mm = metaRe.exec(head))) {
    const a = parseAttrs(mm[0]);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (key && a.content != null && metas[key] == null) metas[key] = a.content;
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
  const htmlTag = doc.match(/<html\b[^>]*>/i);
  const htmlAttrs = htmlTag ? parseAttrs(htmlTag[0]) : {};
  const robotsMeta = detectRobotsMeta(doc);

  let cleanDoc = doc.replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  let region = cleanDoc;
  let regionKind = 'body';
  const art = cleanDoc.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i);
  const main = cleanDoc.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i);
  if (art) { region = art[1]; regionKind = 'article'; }
  else if (main) { region = main[1]; regionKind = 'main'; }
  else {
    const body = cleanDoc.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
    if (body) region = body[1];
  }
  region = region.replace(/<(nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  if (regionKind !== 'article') region = region.replace(/<header\b[^>]*>[\s\S]*?<\/header\s*>/gi, ' ');

  const blocks = [];
  BLOCK_RX.lastIndex = 0;
  let bm;
  while ((bm = BLOCK_RX.exec(region))) {
    const tag = bm[1].toLowerCase();
    const text = cleanText(bm[2]);
    if (!text || text.length < 2) continue;
    if (blocks.length && blocks[blocks.length - 1].text === text) continue;
    blocks.push({ tag, text });
  }
  if (!blocks.length) {
    const fallback = cleanText(region);
    if (fallback) blocks.push({ tag: 'p', text: fallback });
  }
  let text = blocks.map((b) => b.text).join('\n\n');
  if (text.length > maxChars) text = text.slice(0, maxChars).trim();

  let host = '';
  try { host = new URL(finalUrl).hostname; } catch (e) { /* ignore */ }
  const h1 = blocks.find((b) => b.tag === 'h1');
  return {
    title: cleanText(metas['og:title'] || (titleTag ? titleTag[1] : '') || (h1 ? h1.text : '')),
    site: cleanText(metas['og:site_name'] || host),
    byline: cleanText(metas['author'] || metas['article:author'] || ''),
    published: cleanText(metas['article:published_time'] || metas['datepublished'] || ''),
    lang: (htmlAttrs.lang || '').toLowerCase() || 'unknown',
    description: cleanText(metas['og:description'] || metas['description'] || ''),
    canonical: cleanText(metas['og:url'] || ''),
    robotsMeta,
    text,
    charCount: text.length,
  };
}

/* ── 본문 추출: HTMLRewriter 스트리밍 (Cloudflare Workers) ── */
export async function extractWithHTMLRewriter(html, Rewriter, finalUrl, maxChars = LIMITS.MAX_TEXT_CHARS) {
  const meta = { title: '', ogTitle: '', description: '', ogDescription: '', siteName: '', author: '', published: '', lang: '', canonical: '', robots: '' };
  const blocks = [];
  let skipDepth = 0;
  let articleDepth = 0;
  let mainDepth = 0;
  let titleBuf = '';
  let buf = '';
  let bufTag = 'p';

  const pushBlock = (tag, raw) => {
    if (skipDepth > 0) return;
    const text = cleanText(raw);
    if (!text || text.length < 2) return;
    const prev = blocks[blocks.length - 1];
    if (prev && prev.text === text) return;
    blocks.push({ tag: String(tag || 'p').toLowerCase(), text, inArticle: articleDepth > 0, inMain: mainDepth > 0 });
  };

  const rewriter = new Rewriter()
    .on('html', { element(el) { meta.lang = (el.getAttribute('lang') || '').toLowerCase(); } })
    .on('title', {
      element(el) {
        titleBuf = '';
        el.onEndTag(() => { if (titleBuf.trim()) meta.title = cleanText(titleBuf); titleBuf = ''; });
      },
      text(chunk) { titleBuf += chunk.text; },
    })
    .on('meta', {
      element(el) {
        const key = (el.getAttribute('property') || el.getAttribute('name') || el.getAttribute('itemprop') || '').toLowerCase().trim();
        const content = el.getAttribute('content') || '';
        if (!key || !content) return;
        if (key === 'og:title') meta.ogTitle = content;
        else if (key === 'description') meta.description = meta.description || content;
        else if (key === 'og:description') meta.ogDescription = meta.ogDescription || content;
        else if (key === 'og:site_name') meta.siteName = content;
        else if (key === 'author' || key === 'article:author') meta.author = meta.author || content;
        else if (key === 'article:published_time' || key === 'datepublished') meta.published = meta.published || content;
        else if (key === 'robots' || key === 'googlebot' || key === 'ai') meta.robots = meta.robots ? meta.robots + ',' + content : content;
      },
    })
    .on('link', {
      element(el) {
        const rel = (el.getAttribute('rel') || '').toLowerCase();
        if (rel === 'canonical') meta.canonical = el.getAttribute('href') || '';
      },
    })
    .on('article', {
      element(el) {
        articleDepth += 1;
        el.onEndTag(() => { articleDepth = Math.max(0, articleDepth - 1); });
      },
    })
    .on('main', {
      element(el) {
        mainDepth += 1;
        el.onEndTag(() => { mainDepth = Math.max(0, mainDepth - 1); });
      },
    })
    .on('nav, footer, aside, form, svg, noscript, template, iframe', {
      element(el) {
        skipDepth += 1;
        el.onEndTag(() => { skipDepth = Math.max(0, skipDepth - 1); });
      },
    })
    .on('header', {
      element(el) {
        const skip = articleDepth === 0;
        if (skip) skipDepth += 1;
        el.onEndTag(() => { if (skip) skipDepth = Math.max(0, skipDepth - 1); });
      },
    })
    .on('p, h1, h2, h3, h4, li, pre, figcaption', {
      element(el) {
        buf = '';
        bufTag = el.tagName || 'p';
        el.onEndTag(() => { pushBlock(bufTag, buf); buf = ''; });
      },
      text(chunk) { buf += chunk.text; },
    });

  await rewriter.transform(new Response(html)).text();

  const robotsMeta = parseXRobotsTag(meta.robots);
  const artBlocks = blocks.filter((b) => b.inArticle);
  const mainBlocks = blocks.filter((b) => b.inMain);
  const charSum = (arr) => arr.reduce((n, b) => n + b.text.length, 0);
  let chosen;
  if (charSum(artBlocks) >= 200) chosen = artBlocks;
  else if (charSum(mainBlocks) >= 200) chosen = mainBlocks;
  else chosen = blocks;

  let text = chosen.map((b) => b.text).join('\n\n');
  if (text.length > maxChars) text = text.slice(0, maxChars).trim();
  const h1 = blocks.find((b) => b.tag === 'h1');

  let host = '';
  try { host = new URL(finalUrl).hostname; } catch (e) { /* ignore */ }
  return {
    title: cleanText(meta.ogTitle || meta.title || (h1 ? h1.text : '') || ''),
    site: cleanText(meta.siteName || host),
    byline: cleanText(meta.author),
    published: cleanText(meta.published),
    lang: meta.lang || 'unknown',
    description: cleanText(meta.ogDescription || meta.description),
    canonical: meta.canonical || '',
    robotsMeta,
    text,
    charCount: text.length,
  };
}

export async function extractArticle(html, finalUrl, opts = {}) {
  const maxChars = opts.maxChars ?? LIMITS.MAX_TEXT_CHARS;
  const Rewriter = opts.HTMLRewriterClass || (typeof HTMLRewriter !== 'undefined' ? HTMLRewriter : null);
  if (Rewriter) return extractWithHTMLRewriter(html, Rewriter, finalUrl, maxChars);
  return extractWithRegex(html, finalUrl, maxChars);
}

/* ── API 응답용 원문 메타 (본문 텍스트·HTML 제외) ───────── */
export function toSourceMeta(extracted, finalUrl) {
  let host = '';
  try { host = new URL(finalUrl).hostname; } catch (e) { /* ignore */ }
  const charCount = extracted.charCount || (extracted.text ? extracted.text.length : 0);
  const excerpt = String(extracted.text || '').slice(0, 140) + (charCount > 140 ? '…' : '');
  return {
    url: finalUrl,
    host,
    site: extracted.site || host,
    title: extracted.title || host,
    byline: extracted.byline || '',
    published: extracted.published || '',
    lang: extracted.lang || 'unknown',
    charCount,
    readingMinutes: Math.max(1, Math.round(charCount / 500)),
    excerpt,
  };
}

/* ── 전체 수집 파이프라인: 검증 → robots → 가드 fetch → noai → 추출 ── */
export async function fetchAndExtract(rawUrl, opts = {}) {
  const env = opts.env || {};
  const url = validateUrl(rawUrl);
  const host = url.hostname.toLowerCase();

  if (isDomainBlocked(host, parseBlockedDomains(env.BLOCKED_DOMAINS))) {
    throw new GuardError('blocked_domain', '이 도메인은 옵트아웃(차단) 목록에 있어 읽지 않습니다.', 403);
  }
  if (env.CACHE && typeof env.CACHE.get === 'function') {
    try {
      const blocked = await env.CACHE.get('blocked:' + host);
      if (blocked) throw new GuardError('blocked_domain', '이 도메인은 옵트아웃(차단) 목록에 있어 읽지 않습니다.', 403);
    } catch (e) {
      if (e instanceof GuardError) throw e;
    }
  }

  const robots = await fetchRobotsTxt(url.origin, opts);
  if (robots.unavailable) {
    throw new GuardError('robots_unavailable', 'robots.txt를 확인할 수 없어 원문을 읽지 않았습니다.', 502);
  }
  if (robots.robotsTxt) {
    const dec = isAllowedByRobots(robots.robotsTxt, url.pathname + url.search, 'AIorSILens');
    if (!dec.allowed) throw new GuardError('robots_disallowed', '원문 사이트의 robots.txt가 이 경로의 수집을 허용하지 않습니다.', 403);
  }

  const res = await fetchWithGuards(url.toString(), opts);
  const finalUrl = res.finalUrl;

  try {
    const finalU = new URL(finalUrl);
    if (finalU.origin !== url.origin) {
      const r2 = await fetchRobotsTxt(finalU.origin, opts);
      if (r2.unavailable) throw new GuardError('robots_unavailable', '최종 이동 주소의 robots.txt를 확인할 수 없어 읽지 않았습니다.', 502);
      if (r2.robotsTxt) {
        const d2 = isAllowedByRobots(r2.robotsTxt, finalU.pathname + finalU.search, 'AIorSILens');
        if (!d2.allowed) throw new GuardError('robots_disallowed', '최종 주소의 robots.txt가 이 경로의 수집을 허용하지 않습니다.', 403);
      }
    }
  } catch (e) {
    if (e instanceof GuardError) throw e;
  }

  const xrt = parseXRobotsTag(res.headers.get('x-robots-tag'));
  if (xrt.noai || xrt.noindex) {
    throw new GuardError('noai_meta', '이 페이지는 X-Robots-Tag로 검색·AI 사용을 거부(noai/noindex)하고 있어 읽지 않았습니다.', 403);
  }

  const extracted = await extractArticle(res.html, finalUrl, { HTMLRewriterClass: opts.HTMLRewriterClass, maxChars: opts.maxChars });
  const rm = extracted.robotsMeta || {};
  if (rm.noai || rm.noindex) {
    throw new GuardError('noai_meta', '이 페이지는 메타 태그로 검색·AI 사용을 거부(noai/noindex)하고 있어 읽지 않았습니다.', 403);
  }
  if (!extracted.text || extracted.charCount < 200) {
    throw new GuardError('unreadable_content', '원문 본문을 읽지 못했습니다. 로그인·페이월·스크립트 렌더링 페이지일 수 있습니다.', 422);
  }

  return { source: toSourceMeta(extracted, finalUrl), text: extracted.text };
}
