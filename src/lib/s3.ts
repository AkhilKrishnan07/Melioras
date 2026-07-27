// Minimal, dependency-free S3-compatible client (AWS Signature V4). Enough for
// off-site backup mirroring: PUT an object, DELETE an object, LIST a prefix.
// Works with AWS S3, Cloudflare R2, and Backblaze B2's S3 API. Path-style URLs
// (`<endpoint>/<bucket>/<key>`) so custom endpoints (R2) work without DNS.
//
// Signing follows the documented SigV4 spec; signV4Canonical/sign are exported
// so the e2e suite can validate them against AWS's published test vectors
// (no live credentials needed to prove the math is right).
import { createHash, createHmac } from 'crypto';
import { backupConfig, backupS3Enabled } from '../config';

const ALGO = 'AWS4-HMAC-SHA256';
const SERVICE = 's3';

const sha256hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC3986 encode; when `encodeSlash` is false, `/` is left as-is (path URIs). */
function uriEncode(str: string, encodeSlash = true): string {
  let out = '';
  for (const ch of Buffer.from(str, 'utf8').toString('binary')) {
    if (/[A-Za-z0-9\-._~]/.test(ch)) out += ch;
    else if (ch === '/' && !encodeSlash) out += ch;
    else out += '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export interface SignInput {
  method: string;
  host: string;
  canonicalUri: string; // already-encoded path, e.g. /bucket/key
  query: Record<string, string>; // unencoded
  headers: Record<string, string>; // must include host + x-amz-* used below
  payloadHash: string; // hex sha256 of body (or 'UNSIGNED-PAYLOAD')
  region: string;
  accessKey: string;
  secretKey: string;
  amzDate: string; // YYYYMMDDTHHMMSSZ
}

/** Build the SigV4 canonical request + string-to-sign (pure — unit-testable). */
export function signV4Canonical(input: SignInput): { canonicalRequest: string; stringToSign: string; credentialScope: string; signedHeaders: string } {
  const dateStamp = input.amzDate.slice(0, 8);
  const canonicalQuery = Object.keys(input.query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(input.query[k])}`)
    .join('&');
  const headerKeys = Object.keys(input.headers)
    .map((h) => h.toLowerCase())
    .sort();
  const canonicalHeaders = headerKeys.map((h) => `${h}:${input.headers[Object.keys(input.headers).find((k) => k.toLowerCase() === h)!].trim()}\n`).join('');
  const signedHeaders = headerKeys.join(';');
  const canonicalRequest = [input.method, input.canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, input.payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${input.region}/${SERVICE}/aws4_request`;
  const stringToSign = [ALGO, input.amzDate, credentialScope, sha256hex(canonicalRequest)].join('\n');
  return { canonicalRequest, stringToSign, credentialScope, signedHeaders };
}

/** Derive the SigV4 signature hex (pure — unit-testable). */
export function sign(secretKey: string, dateStamp: string, region: string, stringToSign: string): string {
  const kDate = hmac('AWS4' + secretKey, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, SERVICE);
  const kSigning = hmac(kService, 'aws4_request');
  return createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
}

function amzNow(): string {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
}

interface RequestOpts {
  method: string;
  key?: string; // object key (for PUT/DELETE) — appended after the bucket
  query?: Record<string, string>;
  body?: Buffer;
  contentType?: string;
}

/** Signed request against the configured bucket. Returns the raw Response. */
async function s3Request(opts: RequestOpts): Promise<Response> {
  const { s3 } = backupConfig;
  const url = new URL(s3.endpoint);
  const host = url.host;
  const amzDate = amzNow();
  const dateStamp = amzDate.slice(0, 8);
  const body = opts.body ?? Buffer.alloc(0);
  const payloadHash = sha256hex(body);
  // Path-style: /<bucket>[/<key>]. Encode each segment, keep separators.
  const keyPath = opts.key ? '/' + uriEncode(opts.key, false) : '';
  const canonicalUri = `/${uriEncode(s3.bucket)}${keyPath}`;
  const headers: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (opts.contentType) headers['content-type'] = opts.contentType;

  const { stringToSign, credentialScope, signedHeaders } = signV4Canonical({
    method: opts.method,
    host,
    canonicalUri,
    query: opts.query ?? {},
    headers,
    payloadHash,
    region: s3.region,
    accessKey: s3.accessKey,
    secretKey: s3.secretKey,
    amzDate,
  });
  const signature = sign(s3.secretKey, dateStamp, s3.region, stringToSign);
  const authorization = `${ALGO} Credential=${s3.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const qs = Object.keys(opts.query ?? {})
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(opts.query![k])}`)
    .join('&');
  const reqUrl = `${s3.endpoint}${canonicalUri}${qs ? `?${qs}` : ''}`;
  return fetch(reqUrl, {
    method: opts.method,
    headers: { ...headers, Authorization: authorization },
    body: opts.method === 'PUT' ? body : undefined,
  });
}

export function s3Enabled(): boolean {
  return backupS3Enabled;
}

function fullKey(key: string): string {
  return backupConfig.s3.prefix ? `${backupConfig.s3.prefix}/${key}` : key;
}

export async function s3Put(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
  const res = await s3Request({ method: 'PUT', key: fullKey(key), body, contentType });
  if (!res.ok) throw new Error(`S3 PUT ${key} failed: ${res.status} ${res.statusText} ${(await res.text()).slice(0, 200)}`);
}

export async function s3Delete(key: string): Promise<void> {
  const res = await s3Request({ method: 'DELETE', key: fullKey(key) });
  if (!res.ok && res.status !== 404) throw new Error(`S3 DELETE ${key} failed: ${res.status} ${res.statusText}`);
}

/** List object keys under a prefix (relative to the configured backup prefix). */
export async function s3List(prefix: string): Promise<string[]> {
  const res = await s3Request({ method: 'GET', query: { 'list-type': '2', prefix: fullKey(prefix) } });
  if (!res.ok) throw new Error(`S3 LIST ${prefix} failed: ${res.status} ${res.statusText}`);
  const xml = await res.text();
  const keys: string[] = [];
  const re = /<Key>([^<]+)<\/Key>/g;
  let m: RegExpExecArray | null;
  const strip = backupConfig.s3.prefix ? `${backupConfig.s3.prefix}/` : '';
  while ((m = re.exec(xml))) keys.push(strip && m[1].startsWith(strip) ? m[1].slice(strip.length) : m[1]);
  return keys;
}
