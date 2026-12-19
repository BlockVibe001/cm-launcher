const fs = require('fs');
const path = require('path');
const { shell } = require('electron');
const { downloadFile } = require('./minecraft/downloader');
const downloads = require('./system/downloads');

const API = 'https://api.github.com/repos/horizon-rust/horizon/releases?per_page=100';
const CACHE_MS = 10 * 60 * 1000;
const ASSET_PREFIX = 'https://github.com/horizon-rust/horizon/releases/download/';
const API_ASSET_PREFIX = 'https://api.github.com/repos/horizon-rust/horizon/releases/assets/';
const ASSET_NAMES = new Set([
  'horizon-launcher-setup.exe',
  'horizon-launcher-windows-x64.zip',
  'horizon-launcher-setup-arm64.exe',
  'horizon-launcher-windows-arm64.zip',
]);
let cache = null;
let cacheAt = 0;

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'NebulaLauncher-Horizon',
      },
    });
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

function windowsAssets(assets) {
  return (Array.isArray(assets) ? assets : [])
    .filter((a) => a && String(a.browser_download_url || '').startsWith(ASSET_PREFIX))
    .filter((a) => ASSET_NAMES.has(String(a.name || '')))
    .map((a) => ({
      name: a.name,
      url: a.url,
      browserUrl: a.browser_download_url,
      size: Number(a.size) || 0,
    }));
}

async function listReleases(force) {
  if (!force && cache && Date.now() - cacheAt < CACHE_MS) return cache;
  const raw = await getJson(API);
  const releases = (Array.isArray(raw) ? raw : [])
    .filter((r) => r && r.tag_name)
    .map((r) => {
      const m = /launcher@([0-9.]+)/.exec(r.tag_name);
      return {
        tag: r.tag_name,
        version: m ? m[1] : r.tag_name,
        name: r.name || r.tag_name,
        date: r.published_at ? String(r.published_at).slice(0, 10) : '',
        prerelease: !!r.prerelease,
        url: r.html_url || '',
        assets: windowsAssets(r.assets),
      };
    })
    .filter((r) => r.assets.length);
  cache = { total: releases.length, releases };
  cacheAt = Date.now();
  return cache;
}

function safeName(s) { return String(s || '').replace(/[^A-Za-z0-9._-]/g, '_'); }

async function download(opts) {
  const o = opts || {};
  const url = String(o.url || '');
  if (!url.startsWith(API_ASSET_PREFIX) && !url.startsWith(ASSET_PREFIX)) {
    throw new Error('不是 Horizon 官方下载地址');
  }
  if (!o.gameDir) throw new Error('缺少游戏目录');
  const tag = safeName(String(o.tag || '').replace(/@/g, '-'));
  const name = safeName(o.name || path.basename(url));
  if (!ASSET_NAMES.has(name)) throw new Error('不支持的文件名');
  const dir = path.join(o.gameDir, 'horizon', tag);
  const dest = path.join(dir, name);
  if (fs.existsSync(dest)) {
    const st = fs.statSync(dest);
    if (st.isFile() && st.size > 0 && (!o.size || st.size === Number(o.size))) {
      return { ok: true, path: dest, size: st.size, existing: true };
    }
    fs.rmSync(dest, { force: true });
  }
  await downloads.track(`下载 Horizon ${tag}`, 'horizon', (onProgress) =>
    downloadFile(url, dest, null, null, onProgress, {
      raw: true,
      size: o.size,
      label: name,
      headers: url.startsWith(API_ASSET_PREFIX) ? { Accept: 'application/octet-stream' } : {},
    }), { url, dest });
  const st = fs.statSync(dest);
  return { ok: true, path: dest, size: st.size, existing: false };
}

async function openDir(gameDir) {
  if (!gameDir) throw new Error('缺少游戏目录');
  const dir = path.join(gameDir, 'horizon');
  fs.mkdirSync(dir, { recursive: true });
  const r = await shell.openPath(dir);
  if (r) throw new Error(r);
  return { ok: true, path: dir };
}

module.exports = { listReleases, download, openDir };
