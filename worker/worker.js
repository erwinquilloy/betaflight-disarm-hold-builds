// Cloudflare Worker: starts Betaflight disarm-hold builds for the download page, so testers need
// no GitHub account. It holds a GitHub token that can only run this repo's Actions (secret GH_TOKEN).
//
//   POST /build  {version, target, options: [...]}  -> {state, key, ...}
//   GET  /status?key=<key>                          -> {state, ...}
// state: ready (file, url, size, sha256) | building | failed (log) | none
//
// The request is checked against the same allow lists as request.py, and the workflow checks it again.

const REPO = 'erwinquilloy/betaflight-disarm-hold-builds';
const RAW = 'https://raw.githubusercontent.com/' + REPO + '/main/';
const API = 'https://api.github.com/repos/' + REPO;
const ORIGINS = ['https://erwinquilloy.github.io'];
const MAX_ACTIVE = 8;                           // builds running at once, across all users

const ACTIVE = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

function reply(request, status, body) {
  const origin = request.headers.get('Origin') || '';
  const h = {'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Vary': 'Origin'};
  if (ORIGINS.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return new Response(body === null ? null : JSON.stringify(body), {status, headers: h});
}

function gh(env, path, init = {}) {
  return fetch(API + path, {
    ...init,
    headers: {
      'Authorization': 'Bearer ' + env.GH_TOKEN,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bf-disarm-hold-worker',
      ...(init.body ? {'Content-Type': 'application/json'} : {}),
    },
  });
}

async function json(url) {
  const r = await fetch(url, {cf: {cacheTtl: 300, cacheEverything: true}, headers: {'User-Agent': 'bf-disarm-hold-worker'}});
  if (!r.ok) throw new Error(url + ' answered ' + r.status);
  return r.json();
}

// same key as request.py and the page
async function keyOf(version, target, options) {
  const text = 'bf1|' + version + '|' + target + '|' + options.join(' ');
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, '0')).join('').slice(0, 10);
}

// mirrors request.py; returns an error text or null
async function check(version, target, options) {
  const versions = await json(RAW + 'versions.json');
  if (!Object.prototype.hasOwnProperty.call(versions, version)) return 'unknown version';
  if (!/^[A-Z0-9][A-Z0-9_]{1,40}$/.test(target)) return 'target name is not valid';
  if (options.length > 40) return 'too many options';
  const groups = await json(RAW + 'options/' + version + '.json');
  const allowed = {};
  for (const g of Object.keys(groups)) allowed[g] = new Set(groups[g].map(o => o.value).filter(Boolean));
  if (options.some(o => !Object.values(allowed).some(s => s.has(o)))) return 'option not offered for ' + version;
  const count = g => options.filter(o => allowed[g].has(o)).length;
  if (count('radioProtocols') !== 1) return 'pick exactly one radio protocol';
  if (count('telemetryProtocols') > 1) return 'pick at most one telemetry protocol';
  if (count('motorProtocols') !== 1) return 'pick exactly one motor protocol';
  if (!options.includes('USE_OSD_HD')) return 'OSD (HD) is required';
  // the board must have an option build of this release, like in the Betaflight App
  const t = await fetch('https://build.betaflight.com/api/targets/' + target, {headers: {'User-Agent': 'bf-disarm-hold-worker'}});
  if (!t.ok) return 'unknown target';
  const rel = ((await t.json()).releases || []).find(r => r.release === version);
  if (!rel || rel.withdrawn || !rel.cloudBuild) return target + ' has no ' + version + ' option build';
  return null;
}

async function state(env, key) {
  const r = await gh(env, '/releases/tags/b-' + key);
  if (r.ok) {
    const a = (await r.json()).assets.find(x => x.name.endsWith('.hex'));
    if (a) return {state: 'ready', key, file: a.name, url: a.browser_download_url, size: a.size,
      sha256: (a.digest || '').replace('sha256:', '')};
  } else if (r.status !== 404) {
    throw new Error('GitHub answered ' + r.status);
  }
  const runs = await gh(env, '/actions/workflows/build.yml/runs?event=workflow_dispatch&per_page=50');
  if (!runs.ok) throw new Error('GitHub answered ' + runs.status);
  const list = (await runs.json()).workflow_runs || [];
  const mine = list.find(x => x.display_title === 'Build ' + key);   // newest first
  const active = list.filter(x => ACTIVE.includes(x.status)).length;
  if (mine && ACTIVE.includes(mine.status)) return {state: 'building', key, since: mine.created_at, active};
  // the release is created before the run ends, so a finished run without one failed
  if (mine && mine.conclusion && mine.conclusion !== 'success') return {state: 'failed', key, log: mine.html_url, active};
  return {state: 'none', key, active};
}

async function build(request, env) {
  if (env.LIMITER) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const {success} = await env.LIMITER.limit({key: ip});
    if (!success) return reply(request, 429, {error: 'Too many build requests from your connection. Wait a minute.'});
  }
  let req;
  try { req = await request.json(); } catch { return reply(request, 400, {error: 'bad request'}); }
  const version = String(req.version || '');
  const target = String(req.target || '').toUpperCase();
  const options = Array.isArray(req.options) ? Array.from(new Set(req.options.map(String))).sort() : [];
  const bad = await check(version, target, options);
  if (bad) return reply(request, 400, {error: bad});
  const key = await keyOf(version, target, options);
  const now = await state(env, key);
  if (now.state === 'ready' || now.state === 'building') return reply(request, 200, now);
  if (now.active >= MAX_ACTIVE) return reply(request, 503, {error: 'The builder is busy. Try again in a few minutes.'});
  const d = await gh(env, '/actions/workflows/build.yml/dispatches', {
    method: 'POST',
    body: JSON.stringify({ref: 'main', inputs: {version, target, options: options.join(' '), key}}),
  });
  if (d.status !== 204) return reply(request, 502, {error: 'GitHub did not start the build (' + d.status + ').'});
  return reply(request, 202, {state: 'building', key, since: new Date().toISOString()});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return reply(request, 204, null);
    try {
      if (request.method === 'POST' && url.pathname === '/build') return await build(request, env);
      if (request.method === 'GET' && url.pathname === '/status') {
        const key = url.searchParams.get('key') || '';
        if (!/^[0-9a-f]{10}$/.test(key)) return reply(request, 400, {error: 'bad key'});
        return reply(request, 200, await state(env, key));
      }
      return reply(request, 404, {error: 'not found'});
    } catch (e) {
      return reply(request, 502, {error: 'Server error: ' + e.message});
    }
  },
};
