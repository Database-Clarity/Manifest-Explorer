/**
 * Cron trigger that starts the "Update manifest history" workflow as soon as
 * Bungie publishes a new manifest, instead of waiting for GitHub's schedule.
 *
 * It is an accelerator, not a requirement: the workflow keeps its own schedule.
 * Each check stores its outcome in `updater/trigger.json`; the scheduled
 * workflow reads that and raises an issue when this trigger stopped working.
 *
 * GITHUB_DISPATCH_TOKEN is a Worker secret: a fine-grained token for this one
 * repository with only "Actions: write". Without it the trigger stays off.
 */

const MANIFEST_URL = 'https://www.bungie.net/Platform/Destiny2/Manifest/';
const WORKFLOW_URL =
  'https://api.github.com/repos/Database-Clarity/Manifest-Explorer/actions/workflows/update-manifest-history.yml';
const VERSIONS_KEY = 'v1/versions.json';
const STATE_KEY = 'updater/trigger.json';

/** A version that still is not recorded after this long is started again. */
const RESTART_AFTER_MS = 6 * 60 * 60 * 1000;

interface TriggerBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string): Promise<unknown>;
}

export interface TriggerEnv {
  MANIFEST_HISTORY: TriggerBucket;
  GITHUB_DISPATCH_TOKEN?: string;
}

interface TriggerState {
  checkedAt: string;
  error: string | null;
  startedVersion?: string;
  startedAt?: string;
}

export async function triggerUpdateIfNeeded(env: TriggerEnv): Promise<void> {
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) return;

  const bucket = env.MANIFEST_HISTORY;
  const stored = await bucket.get(STATE_KEY);
  const previous = stored ? (JSON.parse(await stored.text()) as TriggerState) : null;
  const state: TriggerState = {
    ...previous,
    checkedAt: new Date().toISOString(),
    error: null,
  };
  try {
    // Asked on every check, so a revoked token shows up before it is needed.
    await callGitHub(WORKFLOW_URL, token);

    const live = await readLiveVersion();
    const alreadyStarted =
      state.startedVersion === live &&
      Date.now() - Date.parse(state.startedAt ?? '') < RESTART_AFTER_MS;
    if (!alreadyStarted && !(await isRecorded(bucket, live))) {
      await callGitHub(`${WORKFLOW_URL}/dispatches`, token, { ref: 'main' });
      state.startedVersion = live;
      state.startedAt = state.checkedAt;
      console.log(JSON.stringify({ event: 'history-update-started', version: live }));
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'history-trigger-error', error: state.error }));
  }
  await bucket.put(STATE_KEY, JSON.stringify(state));
}

async function readLiveVersion(): Promise<string> {
  const response = await fetch(MANIFEST_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Bungie answered HTTP ${response.status}`);
  const payload = (await response.json()) as { Response?: { version?: string } };
  const version = payload.Response?.version?.trim();
  if (!version) throw new Error('Bungie did not return a manifest version');
  return version;
}

async function isRecorded(bucket: TriggerBucket, version: string): Promise<boolean> {
  const object = await bucket.get(VERSIONS_KEY);
  if (!object) throw new Error('History has not been bootstrapped');
  const index = JSON.parse(await object.text()) as { versions: { version?: string }[] };
  return index.versions.some((entry) => entry.version === version);
}

async function callGitHub(url: string, token: string, body?: object): Promise<void> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'manifest-explorer-history-trigger',
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`);
}
