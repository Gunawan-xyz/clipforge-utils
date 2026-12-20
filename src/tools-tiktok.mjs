// Tools TikTok versi awal khusus uji ID Awan (19 Des 2026).
// Ambil audio saja dan cari link preset AM di komentar publik.
// Bukan downloader video tanpa watermark.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const HOST_TIKTOK = new Set([
  'tiktok.com', 'www.tiktok.com', 'm.tiktok.com',
  'vt.tiktok.com', 'vm.tiktok.com',
]);
const BATAS_KOMENTAR_UTAMA = 100;
const BATAS_TOTAL_KOMENTAR = 250;
const BATAS_THREAD_BALASAN = 20;
const CACHE_MS = 6 * 60 * 60_000;

export function ekstrakLinkTikTok(teks) {
  const cocok = String(teks || '').match(/https?:\/\/[^\s<>()]+/gi) || [];
  for (const mentah of cocok) {
    const bersih = mentah.replace(/[.,!?;:)\]}'"]+$/, '');
    try {
      const url = new URL(bersih);
      if (HOST_TIKTOK.has(url.hostname.toLowerCase())) return url.toString();
    } catch {}
  }
  return null;
}

export function ekstrakLinkPreset(teks) {
  const cocok = String(teks || '').match(
    /https?:\/\/(?:www\.)?(?:alightcreative\.com|alight\.link)\/[^\s<>()]+/gi) || [];
  return [...new Set(cocok.map(link => link.replace(/[.,!?;:)\]}'"]+$/, '')))];
}

function kataJudul(teks) {
  return new Set(String(teks || '').toLowerCase()
    .replace(/#\S+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(kata => kata.length > 2));
}

export function nilaiKandidatPreset(kandidat, metadata) {
  let nilai = 0;
  if (kandidat.dariKreator) nilai += 1000;
  if (kandidat.authorPin) nilai += 100;
  nilai += Math.min(50, Number(kandidat.diggCount) || 0);
  const judul = kataJudul(metadata?.title);
  const komentar = kataJudul(kandidat.teksKomentar);
  for (const kata of judul) if (komentar.has(kata)) nilai += 10;
  return nilai;
}

export function pilihPresetTerbaik(kandidat, metadata) {
  const unik = new Map();
  for (const item of kandidat || []) {
    const lama = unik.get(item.link);
    if (!lama || nilaiKandidatPreset(item, metadata) > nilaiKandidatPreset(lama, metadata)) {
      unik.set(item.link, item);
    }
  }
  return [...unik.values()]
    .sort((a, b) => nilaiKandidatPreset(b, metadata) - nilaiKandidatPreset(a, metadata));
}

function kandidatDariKomentar(komentar, metadata) {
  const user = komentar?.user || {};
  const dariKreator = Boolean(
    (metadata?.uploader && user.unique_id === metadata.uploader)
    || (metadata?.uploader_id && String(user.uid) === String(metadata.uploader_id)));
  return ekstrakLinkPreset(komentar?.text).map(link => ({
    link,
    dariKreator,
    username: user.unique_id || null,
    authorPin: Boolean(komentar?.author_pin),
    diggCount: Number(komentar?.digg_count) || 0,
    teksKomentar: String(komentar?.text || '').slice(0, 500),
  }));
}

async function ambilJsonTikTok(url, metadata) {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0',
      referer: metadata?.webpage_url || 'https://www.tiktok.com/',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`TikTok komentar HTTP ${res.status}`);
  const json = await res.json();
  if (json.status_code !== 0) throw new Error(`TikTok komentar status ${json.status_code}`);
  return json;
}

function bacaCache(file) {
  try {
    const isi = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isi && typeof isi === 'object' && !Array.isArray(isi) ? isi : {};
  } catch { return {}; }
}

function tulisCache(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export async function pindaiPresetKomentar(metadata, { cacheFile } = {}) {
  const videoId = String(metadata?.id || '');
  if (!/^\d+$/.test(videoId)) throw new Error('ID video TikTok tidak terbaca');
  const cache = cacheFile ? bacaCache(cacheFile) : {};
  const tersimpan = cache[videoId];
  if (tersimpan && Date.now() - tersimpan.at < CACHE_MS) {
    return { ...tersimpan.hasil, dariCache: true };
  }

  const komentar = [];
  const threadBalasan = [];
  let cursor = 0;
  let total = Number(metadata.comment_count) || 0;
  for (let halaman = 0; halaman < 5 && komentar.length < BATAS_KOMENTAR_UTAMA; halaman++) {
    const url = 'https://www.tiktok.com/api/comment/list/?' + new URLSearchParams({
      aweme_id: videoId, cursor: String(cursor), count: '20', aid: '1988',
    });
    const json = await ambilJsonTikTok(url, metadata);
    const daftar = Array.isArray(json.comments) ? json.comments : [];
    total = Number(json.total) || total;
    for (const item of daftar) {
      komentar.push(item);
      if (Array.isArray(item.reply_comment)) komentar.push(...item.reply_comment);
      if (item.reply_comment_total > 0 && item.cid) threadBalasan.push(item.cid);
      if (komentar.length >= BATAS_TOTAL_KOMENTAR) break;
    }
    if (!json.has_more || !daftar.length) break;
    cursor = Number(json.cursor) || cursor + 20;
    // Link kreator sudah ketemu, tidak perlu membebani TikTok lagi.
    if (komentar.some(item => kandidatDariKomentar(item, metadata)
      .some(kandidat => kandidat.dariKreator))) break;
  }

  let kandidat = komentar.flatMap(item => kandidatDariKomentar(item, metadata));
  if (!kandidat.some(item => item.dariKreator) && komentar.length < BATAS_TOTAL_KOMENTAR) {
    const thread = [...new Set(threadBalasan)].slice(0, BATAS_THREAD_BALASAN);
    for (let i = 0; i < thread.length; i += 5) {
      const hasil = await Promise.allSettled(thread.slice(i, i + 5).map(cid => {
        const url = 'https://www.tiktok.com/api/comment/list/reply/?' + new URLSearchParams({
          comment_id: String(cid), aweme_id: videoId,
          cursor: '0', count: '20', aid: '1988',
        });
        return ambilJsonTikTok(url, metadata);
      }));
      for (const item of hasil) {
        if (item.status !== 'fulfilled') continue;
        const balasan = Array.isArray(item.value.comments) ? item.value.comments : [];
        komentar.push(...balasan.slice(0, Math.max(0, BATAS_TOTAL_KOMENTAR - komentar.length)));
      }
      if (komentar.length >= BATAS_TOTAL_KOMENTAR) break;
    }
    kandidat = komentar.flatMap(item => kandidatDariKomentar(item, metadata));
  }

  const terpilih = pilihPresetTerbaik(kandidat, metadata);
  const hasil = {
    preset: terpilih[0] || null,
    kandidat: terpilih.slice(0, 5),
    komentarDipindai: Math.min(komentar.length, BATAS_TOTAL_KOMENTAR),
    totalKomentar: total,
    dariCache: false,
  };
  if (cacheFile) {
    cache[videoId] = { at: Date.now(), hasil };
    const entri = Object.entries(cache)
      .sort((a, b) => b[1].at - a[1].at).slice(0, 200);
    tulisCache(cacheFile, Object.fromEntries(entri));
  }
  return hasil;
}

function perintahYtDlp() {
  return process.env.YT_DLP_PATH || 'yt-dlp';
}

export async function ambilMetadataTikTok(link) {
  const { stdout } = await execFileP(perintahYtDlp(), [
    '--dump-single-json', '--no-warnings', '--no-playlist',
    '--socket-timeout', '20', link,
  ], { timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
  const metadata = JSON.parse(stdout);
  if (!metadata?.id) throw new Error('metadata TikTok kosong');
  return metadata;
}

export async function unduhAudioTikTok(link, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const pola = path.join(dir, 'audio.%(ext)s');
  await execFileP(perintahYtDlp(), [
    '--no-warnings', '--no-playlist', '--socket-timeout', '20',
    '--max-filesize', '20M',
    '-f', 'bestaudio[ext=mp3]/bestaudio/best',
    '-x', '--audio-format', 'mp3', '--audio-quality', '128K',
    '-o', pola, link,
  ], { timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  const file = path.join(dir, 'audio.mp3');
  const ukuran = fs.statSync(file).size;
  if (!ukuran || ukuran > 20 * 1024 * 1024) throw new Error('audio TikTok terlalu besar');
  return { file, ukuran };
}
