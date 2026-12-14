/*
 * Slack workflow webhooks (Workflow Builder "From a webhook" triggers). The workflow defines the variables it
 * accepts and lays out the message itself; Vibrato only posts the variable values as JSON.
 * The URL is a secret like a Discord webhook: it stays in ~/.vibrato.
 */

/** Slack's own workflow trigger endpoints only, so the setting cannot be turned into a request to anywhere else. */
const SLACK_RE = /^https:\/\/hooks\.slack\.com\/(?:triggers|workflows)\/[\w-]{2,80}(?:\/[\w-]{2,80}){2,3}$/;

export function validSlackWebhook(url: string): boolean {
  return SLACK_RE.test(url.trim());
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

export async function sendSlack(url: string, vars: Record<string, string>, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<void> {
  if (!validSlackWebhook(url)) throw new Error('Not a Slack workflow webhook URL.');
  const res = await fetchImpl(url.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vars),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Slack answered ${res.status}.`);
}

/** Chat services cap a message near 2000 characters; each part stays under this, leaving room for the other lines. */
export const PART_MAX = 1900;
/** More parts than this and the rest is cut, so a runaway answer cannot flood the channel. */
export const PARTS_MAX = 5;
const CUT_MARK = '\n…(생략)';

/**
 * Split long text into parts of at most `max` characters, at a line break when one is in the second half
 * of the part, never inside a surrogate pair. Past `limit` parts the last one is cut and marked.
 */
export function splitText(text: string, max = PART_MAX, limit = PARTS_MAX): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  const safeCut = (s: string, at: number) => (/[\uD800-\uDBFF]/.test(s[at - 1] ?? '') ? at - 1 : at);
  while (rest.length > max && parts.length < limit - 1) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = safeCut(rest, max);
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest.length > max) rest = rest.slice(0, safeCut(rest, max - CUT_MARK.length)).trimEnd() + CUT_MARK;
  parts.push(rest);
  return parts;
}
