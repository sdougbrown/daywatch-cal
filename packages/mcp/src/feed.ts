import { VERSION } from './_version.js';

export const MAX_FEED_BYTES = 20 * 1024 * 1024;
const FEED_FETCH_TIMEOUT_MS = 30_000;
const MAX_FEED_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Feed URLs often embed auth tokens (incident.io puts one in the path), so
// anything echoed back to the caller hides long path segments and the query.
export function redactFeedUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '<invalid url>';
  }

  const path = url.pathname
    .split('/')
    .map((segment) => (segment.length > 16 ? '…' : segment))
    .join('/');

  return `${url.origin}${path}${url.search ? '?…' : ''}`;
}

function isLoopbackHost(hostname: string): boolean {
  // URL#hostname keeps brackets on IPv6 literals ('[::1]'); shorthand IPv4
  // literals (127.1, 0x7f000001) are normalized to 127.0.0.1 by the URL parser.
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  );
}

export function parseFeedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
    // webcal:// is how calendar apps advertise .ics feeds; it is plain https.
    if (url.protocol === 'webcal:') {
      url = new URL(url.href.replace(/^webcal:/, 'https:'));
    }
  } catch {
    throw new Error('"url" is not a valid URL.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`"url" must be an https or webcal URL. Got "${url.protocol}//".`);
  }

  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error(
      'Plain http is only allowed for localhost — feed URLs often carry auth tokens. Use https.',
    );
  }

  return url;
}

async function readBodyCapped(response: Response, redactedUrl: string): Promise<string> {
  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    totalBytes += value.byteLength;
    if (totalBytes > MAX_FEED_BYTES) {
      await reader.cancel();
      throw new Error(
        `Response from ${redactedUrl} exceeded the ${MAX_FEED_BYTES / 1024 / 1024} MB feed size limit.`,
      );
    }

    chunks.push(value);
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(merged);
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

function describeFetchFailure(error: unknown): string {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  return cause?.code ?? cause?.message ?? (error instanceof Error ? error.message : String(error));
}

export async function fetchFeedText(
  initialUrl: URL,
): Promise<{ text: string; contentType: string; redactedUrl: string }> {
  let url = initialUrl;
  let redirects = 0;

  for (;;) {
    const redactedUrl = redactFeedUrl(url.href);
    let response: Response;

    try {
      response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
        headers: {
          'user-agent': `daywatch-mcp/${VERSION}`,
          accept: 'text/calendar, text/plain;q=0.9, */*;q=0.8',
        },
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new Error(
          `Request to ${redactedUrl} timed out after ${FEED_FETCH_TIMEOUT_MS / 1000}s.`,
        );
      }

      throw new Error(`Could not reach ${redactedUrl}: ${describeFetchFailure(error)}`, {
        cause: error,
      });
    }

    // Redirects are followed manually so every hop is re-validated against
    // the same scheme/host policy as the initial URL.
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel();

      const location = response.headers.get('location');
      if (!location) {
        throw new Error(
          `Request to ${redactedUrl} redirected (HTTP ${response.status}) without a Location header.`,
        );
      }

      redirects += 1;
      if (redirects > MAX_FEED_REDIRECTS) {
        throw new Error(`Request to ${redactedUrl} exceeded ${MAX_FEED_REDIRECTS} redirects.`);
      }

      try {
        url = parseFeedUrl(new URL(location, url).href);
      } catch (error) {
        throw new Error(
          `Redirect from ${redactedUrl} points to a disallowed URL: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      continue;
    }

    if (!response.ok) {
      await response.body?.cancel();
      const authHint =
        response.status === 401 || response.status === 403
          ? ' The feed may require a valid auth token in the URL.'
          : '';
      throw new Error(`Request to ${redactedUrl} failed with HTTP ${response.status}.${authHint}`);
    }

    let text: string;
    try {
      text = await readBodyCapped(response, redactedUrl);
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new Error(
          `Request to ${redactedUrl} timed out after ${FEED_FETCH_TIMEOUT_MS / 1000}s.`,
        );
      }

      if (error instanceof TypeError) {
        throw new Error(
          `Connection failed while downloading from ${redactedUrl}: ${describeFetchFailure(error)}`,
          { cause: error },
        );
      }

      throw error;
    }

    return {
      text,
      contentType: response.headers.get('content-type') ?? '',
      redactedUrl,
    };
  }
}

// Sniff the body instead of trusting Content-Type — real-world feeds serve
// text/calendar, text/plain, even application/octet-stream.
export function ensureIcsBody(text: string, contentType: string, redactedUrl: string): string {
  const trimmed = text.trimStart();

  if (trimmed === '') {
    throw new Error(
      `Fetched 0 bytes from ${redactedUrl} — the URL returned an empty response. Verify the feed URL (and its token) is correct.`,
    );
  }

  if (!trimmed.startsWith('BEGIN:VCALENDAR')) {
    const head = trimmed.slice(0, 256).toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) {
      throw new Error(
        `${redactedUrl} returned HTML (content-type: ${contentType || 'unknown'}) — likely a login or web page, not an .ics feed. The URL may require authentication.`,
      );
    }

    throw new Error(
      `${redactedUrl} did not return iCalendar data (content-type: ${contentType || 'unknown'}; expected the body to start with BEGIN:VCALENDAR).`,
    );
  }

  return trimmed;
}
