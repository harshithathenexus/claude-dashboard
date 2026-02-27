import { test, expect } from '@playwright/test';
import { execSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

// ─── Profile config ────────────────────────────────────────────────────────
const PROFILES = [
  { id: 1, name: 'Harshitha', dir: 'Profile 2' },
  { id: 2, name: 'Sushmitha', dir: 'Profile 3' },
];

const CHROME_BIN  = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USAGE_URL   = 'https://claude.ai/settings/usage';
const OUTPUT_JSON = path.join(__dirname, '../../src/main/resources/static/usage-data.json');

// Collect results from all tests, written in afterAll
const results: any[] = [];

// ─── Open Chrome profile and navigate directly to usage page ───────────────
function openProfileAndWait(profileDir: string): void {
  try { execSync('pkill -9 -f "Google Chrome"', { stdio: 'ignore' }); } catch {}
  execSync('sleep 2');

  const child = spawn(CHROME_BIN, [
    `--profile-directory=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    USAGE_URL,
  ], { detached: true, stdio: 'ignore' });
  child.unref();

  execSync('sleep 13');
}

// ─── Bring Chrome to front and copy the active tab content ─────────────────
function readClaudeTabText(): string {
  execSync(`osascript -e '
    tell application "Google Chrome" to activate
    delay 1
    tell application "System Events"
      tell process "Google Chrome"
        keystroke "a" using command down
        delay 0.5
        keystroke "c" using command down
      end tell
    end tell
    delay 0.5
  '`);
  return execSync('pbpaste', { encoding: 'utf8' });
}

// ─── Parsers ───────────────────────────────────────────────────────────────
function parsePct(str: string): number {
  const m = str.match(/(\d+)%/);
  return m ? parseInt(m[1]) : 0;
}

function formatReset(str: string): string {
  if (!str || str === 'N/A') return '—';
  // "Resets in 3 hr 27 min" → "3h 27m"
  const inMatch = str.match(/(\d+)\s*hr[s]?\s*(\d+)?\s*min[s]?/i);
  if (inMatch) return `${inMatch[1]}h ${inMatch[2] ?? '0'}m`;
  // "Resets Fri 9:30 AM" → "Fri 9:30 AM"
  const dayMatch = str.match(/[Rr]esets?\s+(.+)/);
  if (dayMatch) return dayMatch[1].trim();
  return str;
}

function parseUsage(text: string) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  const after = (keyword: string, n = 1): string => {
    const i = lines.findIndex(l => l.toLowerCase().includes(keyword.toLowerCase()));
    return i !== -1 && lines[i + n] ? lines[i + n] : 'N/A';
  };

  const sessionPctRaw   = after('Current session', 2);
  const sessionResetRaw = after('Current session', 1);
  const weeklyPctRaw    = after('All models', 2);
  const weeklyResetRaw  = after('All models', 1);
  const sonnetPctRaw    = after('Sonnet only', 2);
  const sonnetResetRaw  = after('Sonnet only', 1);

  const sessionPct = parsePct(sessionPctRaw);
  const weeklyPct  = parsePct(weeklyPctRaw);
  const sonnetPct  = parsePct(sonnetPctRaw);

  const status = (() => {
    const worst = Math.max(sessionPct, weeklyPct);
    if (worst >= 90) return 'critical';
    if (worst >= 60) return 'warning';
    return 'healthy';
  })();

  return {
    sessionPct,
    sessionReset: formatReset(sessionResetRaw),
    weeklyPct,
    weeklyReset:  formatReset(weeklyResetRaw),
    sonnetPct,
    sonnetReset:  formatReset(sonnetResetRaw),
    status,
    lastSeen: 'just now',
  };
}

function icon(pct: number): string {
  if (pct >= 90) return '🔴';
  if (pct >= 60) return '🟡';
  return '🟢';
}

function printUsage(name: string, d: ReturnType<typeof parseUsage>): void {
  const line = '─'.repeat(56);
  console.log(`\n${line}`);
  console.log(`  Account  : ${name}`);
  console.log(line);
  console.log(`  Session  : ${icon(d.sessionPct)} ${String(d.sessionPct + '%').padEnd(12)}  ${d.sessionReset}`);
  console.log(`  Weekly   : ${icon(d.weeklyPct)}  ${String(d.weeklyPct  + '%').padEnd(12)}  ${d.weeklyReset}`);
  console.log(`  Sonnet   : ${icon(d.sonnetPct)}  ${String(d.sonnetPct  + '%').padEnd(12)}  ${d.sonnetReset}`);
  console.log(`  Status   : ${d.status.toUpperCase()}`);
  console.log(line);
}

// ─── Write JSON after all tests ────────────────────────────────────────────
test.afterAll(() => {
  if (results.length === 0) return;
  const payload = { lastUpdated: new Date().toISOString(), accounts: results };
  fs.mkdirSync(path.dirname(OUTPUT_JSON), { recursive: true });
  fs.writeFileSync(OUTPUT_JSON, JSON.stringify(payload, null, 2));
  console.log(`\n✅ Usage data saved → ${OUTPUT_JSON}`);
});

// ─── Tests ─────────────────────────────────────────────────────────────────
for (const profile of PROFILES) {
  test(`Claude usage — ${profile.name}`, async () => {
    console.log(`\n[${profile.name}] Opening Chrome → ${USAGE_URL}`);

    openProfileAndWait(profile.dir);
    const pageText = readClaudeTabText();

    expect(pageText.length).toBeGreaterThan(50);

    if (/service disruption|return soon/i.test(pageText)) {
      console.log(`[${profile.name}] ✗ Claude.ai is temporarily down`);
      results.push({ id: profile.id, name: profile.name, status: 'error', lastSeen: 'just now' });
      return;
    }

    if (!pageText.toLowerCase().includes('usage')) {
      console.log(`[${profile.name}] ✗ Unexpected page — needs login?`);
      results.push({ id: profile.id, name: profile.name, status: 'needs_login', lastSeen: 'just now' });
      return;
    }

    const data = parseUsage(pageText);
    printUsage(profile.name, data);
    results.push({ id: profile.id, name: profile.name, ...data });
  });
}
