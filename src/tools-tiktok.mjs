// Tools TikTok: Audio + Preset semua member dan Downloader
// khusus uji ID Awan (19-21 Des 2026). Audio + Preset mengambil
// MP3 dan mencari link preset AM di komentar publik. Downloader
// pilihan Tanpa WM Biasa, Tanpa WM HD, dan Audio Only.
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

// yt-dlp menolak URL /photo/, posting yang sama terbaca lewat
// /video/ sebagai audio plus sampul. Link asli tetap disimpan
// di metadata supaya caption hasil menunjuk posting foto.
export function linkYtDlpTikTok(link) {
  try {
    const url = new URL(String(link || ''));
    if (HOST_TIKTOK.has(url.hostname.toLowerCase())) {
      url.pathname = url.pathname.replace(/\/photo\/(\d+)/, '/video/$1');
    }
    return url.toString();
  } catch { return String(link || ''); }
}
// Link share aplikasi TikTok bentuknya pendek vt/vm.tiktok.com
// yang redirect ke /photo/ atau /video/. yt-dlp mengikuti
// redirect itu lalu menolak URL /photo/ sebagai Unsupported URL
// (kejadian share foto Awan 22 Des 2026 15.48 WITA), jadi link
// pendek diselesaikan dulu ke URL aslinya sebelum masuk yt-dlp
// atau gallery-dl. Gagal resolve berarti link asli dipakai apa
// adanya, perilaku lama tidak berubah.
export async function selesaikanLinkTikTok(link) {
  let kini = String(link || '');
  try {
    for (let lompat = 0; lompat < 5; lompat++) {
      const url = new URL(kini);
      if (!HOST_TIKTOK.has(url.hostname.toLowerCase())) break;
      if (/\/(?:photo|video)\/\d+/.test(url.pathname)) break;
      const res = await fetch(kini, {
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(15_000),
      });
      const tujuan = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!tujuan) break;
      kini = new URL(tujuan, kini).toString();
    }
  } catch { return String(link || ''); }
  return kini;
}
export function postingFotoTikTok(link, metadata) {
  return /\/photo\/\d+/.test(String(link || ''))
    || /\/photo\/\d+/.test(String(metadata?.webpage_url || ''))
    || String(metadata?.thumbnail || '').includes('photomode');
}

export async function ambilMetadataTikTok(linkMentah) {
  const link = await selesaikanLinkTikTok(linkMentah);
  // Status 10231 adalah geofence TikTok: video hidup di HP Awan
  // tetapi ditolak dari wilayah runner (job HD 21 Des 2026 07.20
  // WITA). Coba petunjuk negara ID lalu US sebelum menyerah,
  // runner berikutnya juga masih bisa mencoba wilayah lain.
  const cobaMetadata = negara => execFileP(perintahYtDlp(), [
    '--dump-single-json', '--no-warnings', '--no-playlist',
    '--socket-timeout', '15', '--retries', '2',
    ...(negara ? ['--xff', negara] : []),
    linkYtDlpTikTok(link),
  ], { timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
  let stdout = '';
  try {
    ({ stdout } = await cobaMetadata(null));
  } catch (err) {
    const pesan = String(err?.stderr || err?.message || '');
    if (!/status code 10231|video not available/i.test(pesan)) throw err;
    // Petunjuk negara ID dan US dicoba paralel, bukan berurutan:
    // geofence gagalnya cepat, tidak menunggu dua kali timeout.
    try {
      ({ stdout } = await Promise.any([cobaMetadata('ID'), cobaMetadata('US')]));
    } catch { throw err; }
  }
  const metadata = JSON.parse(stdout);
  if (!metadata?.id) throw new Error('metadata TikTok kosong');
  if (postingFotoTikTok(link, metadata)) {
    metadata._postingFoto = true;
    if (/\/photo\/\d+/.test(String(link || ''))) metadata.webpage_url = String(link);
  }
  return metadata;
}

// Volume hasil downloader (25 Des 2026, arahan Awan): audio
// mentah TikTok terdengar lebih kecil daripada di aplikasi
// TikTok, sama seperti hasil ssstik.io. Aplikasi menaikkan
// keras suara saat memutar, berkas unduhan tidak. Hasil
// downloader dinaikkan mendekati keras aplikasi. Putaran
// pertama target -14 LUFS minimal +2 dB masih kurang keras
// menurut Awan, jadi dinaikkan lagi: target -11 LUFS,
// minimal +4 dB, maksimal +10 dB, limiter 0,95 menjaga
// puncak suara tidak pecah. Audio + Preset tidak dinaikkan,
// audionya dipakai apa adanya buat render preset.
export const TARGET_LUFS_TIKTOK = -11;
export const GAIN_MIN_DB_TIKTOK = 4;
export const GAIN_MAKS_DB_TIKTOK = 10;
export function gainVolumeTikTokDariLufs(lufs) {
  const nilai = Number(lufs);
  if (!Number.isFinite(nilai)) return 5;
  const gain = Math.min(GAIN_MAKS_DB_TIKTOK,
    Math.max(GAIN_MIN_DB_TIKTOK, TARGET_LUFS_TIKTOK - nilai));
  return Math.round(gain * 10) / 10;
}
export function filterVolumeTikTok(gainDb) {
  return `volume=${gainDb}dB,alimiter=limit=0.95:level=false`;
}
async function adaAudioTikTok(file) {
  try {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file,
    ], { timeout: 30_000, killSignal: 'SIGKILL' });
    return Boolean(String(stdout || '').trim());
  } catch { return false; }
}
// Ukur keras audio asli (LUFS terintegrasi) lalu hitung gain.
// null berarti tidak ada trek audio. Pengukuran gagal jatuh
// ke +5 dB, tetap dinaikkan seperti arahan Awan.
export async function ukurGainVolumeTikTok(file) {
  if (!await adaAudioTikTok(file)) return null;
  try {
    const { stderr } = await execFileP(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner', '-i', file, '-map', '0:a:0',
      '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
    ], { timeout: 300_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
    const cocok = String(stderr || '').match(/\{[^{}]*"input_i"[^{}]*\}/);
    if (!cocok) return 5;
    return gainVolumeTikTokDariLufs(JSON.parse(cocok[0]).input_i);
  } catch { return 5; }
}

export async function unduhAudioTikTok(linkMentah, dir, opsi = {}) {
  const link = await selesaikanLinkTikTok(linkMentah);
  fs.mkdirSync(dir, { recursive: true });
  const pola = path.join(dir, 'audio.%(ext)s');
  await execFileP(perintahYtDlp(), [
    '--no-warnings', '--no-playlist', '--socket-timeout', '15',
    '--retries', '3', '--fragment-retries', '3',
    '--max-filesize', '20M',
    '-f', 'bestaudio[ext=mp3]/bestaudio/best',
    '-x', '--audio-format', 'mp3', '--audio-quality', '128K',
    '-o', pola, linkYtDlpTikTok(link),
  ], { timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  let file = path.join(dir, 'audio.mp3');
  // Audio Only downloader ikut dinaikkan volumenya. Pemanggil
  // Audio + Preset dan video foto tidak meminta ini: yang satu
  // audionya apa adanya, yang satu dinaikkan di video fotonya.
  if (opsi.boostVolume) {
    const gain = await ukurGainVolumeTikTok(file);
    if (gain != null) {
      const hasil = path.join(dir, 'audio-volume.mp3');
      await execFileP(process.env.FFMPEG_PATH || 'ffmpeg', [
        '-y', '-i', file, '-map', '0:a:0',
        '-af', filterVolumeTikTok(gain),
        '-c:a', 'libmp3lame', '-b:a', '160k', hasil,
      ], { timeout: 300_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
      if (!fs.existsSync(hasil) || !fs.statSync(hasil).size) {
        throw new Error('naikkan volume audio TikTok gagal');
      }
      file = hasil;
    }
  }
  const ukuran = fs.statSync(file).size;
  if (!ukuran || ukuran > 20 * 1024 * 1024) throw new Error('audio TikTok terlalu besar');
  return { file, ukuran };
}

// Downloader TikTok uji Awan (21 Des 2026): pilihan Tanpa WM
// Biasa, Tanpa WM HD, Audio Only. yt-dlp mengambil format
// playAddr tanpa watermark bawaan TikTok, bukan downloadAddr
// berwatermark. Biasa dinormalisasi buat story WhatsApp:
// maksimal 720x1280 portrait atau 1280x720 landscape, 30FPS,
// H.264, tanpa upscale sumber yang lebih kecil. HD mengambil
// video+audio terbaik yang tersedia lalu
// digabung MP4. HD bukan upscale: format terbaik asli TikTok
// yang tersedia, sumber 720p tetap 720p. Hasil sampai 1 GiB,
// di atas batas kirim Telegram 50 MB bot mengirim tautan
// download 24 jam, bukan menurunkan kualitas diam-diam.
export async function infoMediaTikTok(file) {
  try {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,codec_name,r_frame_rate',
      '-show_entries', 'format=duration', '-of', 'json', file,
    ], { timeout: 30_000, killSignal: 'SIGKILL' });
    const json = JSON.parse(stdout);
    const stream = json.streams?.[0] || {};
    const [pembilang, penyebut] = String(stream.r_frame_rate || '').split('/').map(Number);
    return {
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0,
      duration: Math.round(Number(json.format?.duration) || 0),
      fps: penyebut ? Math.round(pembilang / penyebut) : 0,
      codec: String(stream.codec_name || ''),
    };
  } catch {
    return { width: 0, height: 0, duration: 0, fps: 0, codec: '' };
  }
}

export async function unduhVideoTikTok(linkMentah, dir, mode = 'biasa') {
  const link = await selesaikanLinkTikTok(linkMentah);
  fs.mkdirSync(dir, { recursive: true });
  const pola = path.join(dir, `video-${mode}.%(ext)s`);
  const format = mode === 'hd'
    ? 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best'
    // Biasa dahulukan H.264 <=720p: hasil bisa remux tanpa
    // encode ulang, jauh lebih cepat daripada H.265.
    : 'best[ext=mp4][vcodec^=avc1][width<=720][height<=1280]/best[ext=mp4][vcodec^=avc1][width<=1280][height<=720]/best[ext=mp4][width<=720][height<=1280]/best[width<=720][height<=1280]/best[ext=mp4][width<=1280][height<=720]/best[width<=1280][height<=720]/best[ext=mp4]/best';
  await execFileP(perintahYtDlp(), [
    '--no-warnings', '--no-playlist', '--socket-timeout', '15',
    '--retries', '3', '--fragment-retries', '3', '--concurrent-fragments', '4',
    '--max-filesize', '1G', '-f', format,
    '--merge-output-format', 'mp4', '-o', pola, linkYtDlpTikTok(link),
  ], { timeout: 900_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  const kandidat = fs.readdirSync(dir)
    .filter(nama => nama.startsWith(`video-${mode}.`))
    .map(nama => path.join(dir, nama))
    .filter(file => fs.statSync(file).size > 0)
    .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  const unduhan = kandidat[0];
  if (!unduhan) throw new Error('video TikTok tidak terunduh');
  if (fs.statSync(unduhan).size > 1024 * 1024 * 1024) {
    throw new Error('video TikTok terlalu besar');
  }
  const file = mode === 'biasa'
    ? await normalisasiVideoBiasaTikTok(unduhan, dir)
    : await naikkanVolumeVideoTikTok(unduhan, dir);
  const ukuran = fs.statSync(file).size;
  if (!ukuran || ukuran > 1024 * 1024 * 1024) {
    throw new Error('video TikTok terlalu besar');
  }
  return { file, ukuran, ...(await infoMediaTikTok(file)) };
}

// HD: video disalin apa adanya, hanya audio yang diolah
// ulang buat menaikkan volume. Tanpa trek audio berkas asli
// dikembalikan utuh.
export async function naikkanVolumeVideoTikTok(file, dir) {
  const gain = await ukurGainVolumeTikTok(file);
  if (gain == null) return file;
  const hasil = path.join(dir, 'video-hd-volume.mp4');
  await execFileP(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0',
    '-map_metadata', '0', '-c:v', 'copy',
    '-af', filterVolumeTikTok(gain),
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', hasil,
  ], { timeout: 900_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  if (!fs.existsSync(hasil) || !fs.statSync(hasil).size) {
    throw new Error('naikkan volume video TikTok HD gagal');
  }
  return hasil;
}

// Story WhatsApp paling pas 720x1280 30FPS H.264. Sumber yang
// lebih kecil tidak di-upscale, landscape dijaga 1280x720.
export async function normalisasiVideoBiasaTikTok(file, dir) {
  const info = await infoMediaTikTok(file);
  const landscape = info.width > info.height;
  const kotak = landscape ? [1280, 720] : [720, 1280];
  const hasil = path.join(dir, 'video-biasa-720.mp4');
  // Sudah H.264, di dalam kotak 720p, maks 30FPS: video copy
  // saja (detik), tidak encode ulang. Encode hanya bila sumber
  // H.265, lebih besar dari kotak, atau di atas 30FPS. Audio
  // selalu diolah ulang buat menaikkan volume, kecuali sumber
  // memang tidak punya trek audio.
  const sudahPas = info.codec === 'h264'
    && info.width > 0 && info.width <= kotak[0]
    && info.height > 0 && info.height <= kotak[1]
    && (!info.fps || info.fps <= 30);
  const gain = await ukurGainVolumeTikTok(file);
  const argumenAudio = gain == null
    ? ['-c:a', 'copy']
    : ['-af', filterVolumeTikTok(gain), '-c:a', 'aac', '-b:a', '160k'];
  const argumen = sudahPas
    ? ['-y', '-i', file, '-map', '0:v:0', '-map', '0:a?',
      '-c:v', 'copy', ...argumenAudio,
      '-movflags', '+faststart', hasil]
    : ['-y', '-i', file,
      '-map', '0:v:0', '-map', '0:a?',
      '-vf', `scale=w=${kotak[0]}:h=${kotak[1]}:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23',
      '-profile:v', 'high', '-level', '4.0',
      ...(gain == null ? ['-c:a', 'aac', '-b:a', '128k'] : argumenAudio),
      '-movflags', '+faststart', hasil];
  await execFileP(process.env.FFMPEG_PATH || 'ffmpeg', argumen,
    { timeout: 900_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  if (!fs.existsSync(hasil) || !fs.statSync(hasil).size) {
    throw new Error('normalisasi video TikTok Biasa gagal');
  }
  return hasil;
}

function urlGambarTikTok(url) {
  try {
    const u = new URL(String(url || ''));
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:'
      && (/(^|\.)tiktokcdn(-[a-z]+)?\.com$/.test(host)
        || host.endsWith('.tiktok.com'));
  } catch { return false; }
}

// Slideshow foto TikTok: yt-dlp bisa memberi entries, format
// gambar, atau thumbnails berisi semua foto. Video biasa juga
// punya thumbnails beberapa ukuran sampul yang sama, jadi foto
// hanya diambil bila URL-nya /photo/, ada entries, atau format
// gambarnya memang isi posting.
export function fotoSlideshowTikTok(metadata) {
  const m = metadata || {};
  const entries = Array.isArray(m.entries) ? m.entries.filter(Boolean) : [];
  const formats = Array.isArray(m.formats) ? m.formats : [];
  const formatGambar = formats.filter(f =>
    /^(jpe?g|png|webp)$/i.test(String(f.ext || ''))
    && urlGambarTikTok(f.url));
  const postingFoto = m._postingFoto === true
    || /\/photo\//.test(String(m.webpage_url || ''))
    || String(m.thumbnail || '').includes('photomode')
    || entries.length > 1 || formatGambar.length > 1;
  if (!postingFoto) return [];
  const urls = [];
  const tambah = (url) => {
    if (urlGambarTikTok(url) && !urls.includes(String(url))) urls.push(String(url));
  };
  for (const entry of entries) {
    tambah(entry.url);
    const thumbs = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
    const terbesar = [...thumbs].sort((a, b) =>
      ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))[0];
    if (terbesar) tambah(terbesar.url);
    else tambah(entry.thumbnail);
  }
  if (urls.length < 2) {
    for (const format of formatGambar) tambah(format.url);
  }
  if (!urls.length && postingFoto) {
    for (const thumb of Array.isArray(m.thumbnails) ? m.thumbnails : []) tambah(thumb.url);
    tambah(m.thumbnail);
  }
  return urls.slice(0, 20);
}

export async function unduhFotoSlideshowTikTok(urls, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const hasil = [];
  await Promise.all(urls.slice(0, 20).map(async (url, indeks) => {
    if (!urlGambarTikTok(url)) return;
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.tiktok.com/' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`foto TikTok HTTP ${res.status}`);
    const isi = Buffer.from(await res.arrayBuffer());
    if (!isi.length || isi.length > 10 * 1024 * 1024) {
      throw new Error('foto TikTok terlalu besar');
    }
    const tipe = String(res.headers.get('content-type') || '');
    const ekstensi = tipe.includes('png') ? 'png'
      : tipe.includes('webp') ? 'webp' : 'jpg';
    const file = path.join(dir, `foto-${String(indeks + 1).padStart(2, '0')}.${ekstensi}`);
    fs.writeFileSync(file, isi);
    hasil[indeks] = { file, ukuran: isi.length, ...(await infoMediaTikTok(file)) };
  }));
  const bersih = hasil.filter(Boolean);
  if (!bersih.length) throw new Error('foto slideshow TikTok tidak terunduh');
  return bersih;
}


// Daftar foto slideshow lengkap tidak diberikan yt-dlp. gallery-dl
// di runner membaca posting foto publik, hasil URL-nya tetap
// disaring ke CDN TikTok sebelum diunduh worker.
export async function ambilUrlFotoSlideshowTikTok(linkMentah) {
  const link = await selesaikanLinkTikTok(linkMentah);
  const { stdout } = await execFileP(process.env.GALLERY_DL_PATH || 'gallery-dl', [
    '--get-urls', '--no-mtime', String(link || ''),
  ], { timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  const urls = [...new Set(String(stdout || '').split(/\s+/)
    .map(url => url.trim()).filter(urlGambarTikTok))];
  return urls.slice(0, 20);
}

// Foto live TikTok: tiap foto di imagePost bisa membawa klip
// gerak pendeknya sendiri. gallery-dl --get-urls hanya memberi
// URL gambar diamnya, jadi data lengkapnya diambil lewat -j
// (JSON) dan klip live dicari di dalam objek tiap foto. Kalau
// TikTok tidak menyerahkan klipnya, foto itu diperlakukan diam.
function cariUrlLiveTikTok(objek, jalur = '') {
  const kandidat = [];
  const jalan = (nilai, kunci) => {
    if (typeof nilai === 'string') {
      if (urlGambarTikTok(nilai)
          && (/\.mp4(?:\?|$)/i.test(nilai) || /live|video/i.test(kunci))) {
        kandidat.push({ url: nilai, live: /live/i.test(kunci) });
      }
      return;
    }
    if (Array.isArray(nilai)) {
      nilai.forEach(item => jalan(item, kunci));
      return;
    }
    if (nilai && typeof nilai === 'object') {
      for (const [k, v] of Object.entries(nilai)) {
        if (k === 'imageURL') continue;
        jalan(v, `${kunci}.${k}`);
      }
    }
  };
  jalan(objek, jalur);
  kandidat.sort((a, b) => Number(b.live) - Number(a.live));
  return kandidat[0]?.url || null;
}

export function mediaFotoDariGalleryDl(json) {
  const cariImagePost = (nilai, dalam = 0) => {
    if (!nilai || typeof nilai !== 'object' || dalam > 8) return null;
    if (Array.isArray(nilai.imagePost?.images)) return nilai.imagePost.images;
    for (const v of Object.values(nilai)) {
      const ketemu = cariImagePost(v, dalam + 1);
      if (ketemu) return ketemu;
    }
    return null;
  };
  const images = cariImagePost(json) || [];
  return images.slice(0, 20).map(img => {
    const urlList = img?.imageURL?.urlList || [];
    const fotoUrl = urlList.find(urlGambarTikTok) || null;
    return { fotoUrl, liveUrl: cariUrlLiveTikTok(img) };
  }).filter(item => item.fotoUrl);
}

export async function ambilMediaFotoSlideshowTikTok(linkMentah) {
  const link = await selesaikanLinkTikTok(linkMentah);
  try {
    const { stdout } = await execFileP(process.env.GALLERY_DL_PATH || 'gallery-dl', [
      '-j', '--no-mtime', String(link || ''),
    ], { timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
    const media = mediaFotoDariGalleryDl(JSON.parse(stdout));
    if (media.length) return media;
  } catch (err) {
    console.error('gallery-dl JSON slideshow TikTok gagal, pakai daftar URL:',
      err.message);
  }
  const urls = await ambilUrlFotoSlideshowTikTok(link);
  return urls.map(fotoUrl => ({ fotoUrl, liveUrl: null }));
}

export async function unduhKlipLiveTikTok(url, dir, indeks) {
  if (!urlGambarTikTok(url)) return null;
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.tiktok.com/' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return null;
    const isi = Buffer.from(await res.arrayBuffer());
    if (!isi.length || isi.length > 30 * 1024 * 1024) return null;
    const file = path.join(dir,
      `live-${String(indeks + 1).padStart(2, '0')}.mp4`);
    fs.writeFileSync(file, isi);
    const info = await infoMediaTikTok(file);
    if (!info.width || !info.height || !info.duration) {
      fs.rmSync(file, { force: true });
      return null;
    }
    return { file, ukuran: isi.length, ...info };
  } catch { return null; }
}

// Posting foto jadi satu video total 15 detik (arahan Awan
// 22 Des 2026): tiap foto dapat jatah rata 15 dibagi jumlah
// foto, audio TikTok dipotong atau diisi senyap sampai 15
// detik. Foto live memakai klip geraknya selama jatahnya,
// diulang kalau klipnya lebih pendek dari jatah dan dipotong
// kalau lebih panjang. Biasa maksimal 720x1280, HD maksimal
// 1080x1920, sumber lebih kecil tidak di-upscale.
export const DURASI_VIDEO_FOTO_TIKTOK = 15;
export async function buatVideoFotoTikTok(items, audioFile, dir, mode = 'biasa') {
  const daftar = (items || []).filter(item => item?.file).slice(0, 20);
  if (!daftar.length) throw new Error('foto TikTok kosong buat video');
  fs.mkdirSync(dir, { recursive: true });
  const landscape = daftar[0].width > daftar[0].height;
  const kotak = mode === 'hd'
    ? (landscape ? [1920, 1080] : [1080, 1920])
    : (landscape ? [1280, 720] : [720, 1280]);
  const lebarSumber = Math.max(...daftar.map(item => item.width || 0));
  const tinggiSumber = Math.max(...daftar.map(item => item.height || 0));
  const skala = Math.min(1, kotak[0] / (lebarSumber || kotak[0]),
    kotak[1] / (tinggiSumber || kotak[1]));
  const genap = nilai => Math.max(2, Math.round(nilai / 2) * 2);
  const lebar = genap((lebarSumber || kotak[0]) * skala);
  const tinggi = genap((tinggiSumber || kotak[1]) * skala);
  const jatah = DURASI_VIDEO_FOTO_TIKTOK / daftar.length;
  const argumen = ['-y'];
  for (const item of daftar) {
    if (item.liveFile) {
      argumen.push('-stream_loop', '-1', '-t', jatah.toFixed(3),
        '-i', item.liveFile);
    } else {
      argumen.push('-loop', '1', '-framerate', '30', '-t',
        jatah.toFixed(3), '-i', item.file);
    }
  }
  if (audioFile) argumen.push('-i', audioFile);
  else argumen.push('-f', 'lavfi', '-t', String(DURASI_VIDEO_FOTO_TIKTOK),
    '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  const gain = audioFile ? await ukurGainVolumeTikTok(audioFile) : null;
  const filterVolume = gain == null ? '' : `,${filterVolumeTikTok(gain)}`;
  const filter = daftar.map((_, i) =>
    `[${i}:v]scale=w=${lebar}:h=${tinggi}:force_original_aspect_ratio=decrease,` +
    `pad=${lebar}:${tinggi}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,` +
    `format=yuv420p[v${i}]`).join(';') + ';' +
    daftar.map((_, i) => `[v${i}]`).join('') +
    `concat=n=${daftar.length}:v=1:a=0[video];` +
    `[${daftar.length}:a]aresample=44100${filterVolume},apad,atrim=0:${DURASI_VIDEO_FOTO_TIKTOK}[audio]`;
  const hasil = path.join(dir, `video-foto-${mode}.mp4`);
  argumen.push('-filter_complex', filter, '-map', '[video]',
    '-map', '[audio]', '-t', String(DURASI_VIDEO_FOTO_TIKTOK),
    '-c:v', 'libx264', '-preset', 'superfast',
    '-crf', mode === 'hd' ? '20' : '23',
    '-profile:v', 'high', '-level', '4.0',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart', hasil);
  await execFileP(process.env.FFMPEG_PATH || 'ffmpeg', argumen,
    { timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  if (!fs.existsSync(hasil) || !fs.statSync(hasil).size) {
    throw new Error('video foto TikTok gagal dibuat');
  }
  return {
    file: hasil, ukuran: fs.statSync(hasil).size,
    ...(await infoMediaTikTok(hasil)),
    photoCount: daftar.length,
    liveCount: daftar.filter(item => item.liveFile).length,
  };
}
