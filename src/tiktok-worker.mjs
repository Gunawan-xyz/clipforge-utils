// Worker Tools TikTok Audio + Preset dan Downloader.
// Mesin utama permanen instabox-fourty dua proses systemd
// (22 Des 2026, arahan Awan), runner Clipforge empat proses
// cadangan IP blokir/geofence dan overflow. Tiap proses claim
// satu job dari antrean VPS,
// mengambil media dengan yt-dlp, memindai komentar khusus
// Audio + Preset, mengunggah hasil balik ke antrean, lalu complete.
// IP runner kena blokir TikTok: job dikembalikan antre dan runner
// berikutnya yang mencoba, bukan langsung gagal ke member.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {
  ambilMetadataTikTok, unduhAudioTikTok, pindaiPresetKomentar,
  unduhVideoTikTok, fotoSlideshowTikTok, unduhFotoSlideshowTikTok,
  ambilMediaFotoSlideshowTikTok, postingFotoTikTok,
  unduhKlipLiveTikTok, buatVideoFotoTikTok,
} from './tools-tiktok.mjs';

const QUEUE = String(process.env.QUEUE_URL || 'https://antre.luminarender.my.id')
  .replace(/\/$/, '');
const SECRET = process.env.QUEUE_SECRET_WORKER || process.env.QUEUE_SECRET_RUNNER || '';
const WORKER_ID = process.env.WORKER_ID || '';
// Nilai 0 berarti permanen: tidak keluar karena idle dan tidak
// ada batas runtime, dipakai service systemd instabox-fourty.
// Runner Clipforge tetap memakai batas sesi workflow-nya.
const IDLE_EXIT_MS = process.env.TIKTOK_IDLE_EXIT_MS === undefined
  ? 180_000 : Number(process.env.TIKTOK_IDLE_EXIT_MS);
const MAX_RUNTIME_MS = process.env.TIKTOK_MAX_RUNTIME_MS === undefined
  ? 25 * 60_000 : Number(process.env.TIKTOK_MAX_RUNTIME_MS);
if (!SECRET || !/^(?:runner-clipforge-tiktok-[a-z0-9-]+|instabox-fourty-tiktok-[12])$/i.test(WORKER_ID)) {
  console.error('QUEUE_SECRET_WORKER dan WORKER_ID worker TikTok resmi wajib ada');
  process.exit(1);
}

async function antrean(pathname, body) {
  const res = await fetch(`${QUEUE}${pathname}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${SECRET}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`antrean ${pathname} HTTP ${res.status}: ${json.error || ''}`);
  return json;
}

function klasifikasiGagal(err) {
  const pesan = String(err?.stderr || err?.message || err || '');
  const geofence = /status code 10231/i.test(pesan);
  const permanen = !geofence && /private video|video unavailable|not available|removed|deleted|does not exist|invalid url|unsupported url/i
    .test(pesan);
  const blokir = /http error (403|429)|status code 403|status code 429|forbidden|too many requests|rate.?limit|blocked|captcha|login required|sign in to confirm|unable to download webpage|failed to extract|tiktok komentar http (403|429)|tiktok komentar status/i
    .test(pesan);
  const jaringan = /fetch failed|network|econn|etimedout|timed out|timeout|socket|temporary failure|connection reset/i
    .test(pesan);
  return {
    blocked: blokir || geofence,
    retryable: !permanen && (blokir || jaringan || geofence),
    error: pesan.replace(/\s+/g, ' ').slice(0, 500),
  };
}

function metadataRingkas(metadata, extra = {}) {
  return {
    id: metadata.id,
    title: metadata.title,
    description: metadata.description,
    track: metadata.track,
    uploader: metadata.uploader,
    duration: metadata.duration,
    comment_count: metadata.comment_count,
    webpage_url: metadata.webpage_url,
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    ...extra,
  };
}
async function sha256Rentang(file, mulai, akhir) {
  const hash = crypto.createHash('sha256');
  for await (const potongan of fs.createReadStream(file, { start: mulai, end: akhir })) {
    hash.update(potongan);
  }
  return hash.digest('hex');
}
async function uploadHasil(job, indeks, hasil, tipe, nama) {
  const ukuran = fs.statSync(hasil.file).size;
  const kepalaDasar = {
    authorization: `Bearer ${SECRET}`,
    'x-lumina-worker-id': WORKER_ID,
    'x-lumina-tipe-hasil': tipe,
    'x-lumina-nama-hasil': nama,
    'x-lumina-width': String(hasil.width || 0),
    'x-lumina-height': String(hasil.height || 0),
    'x-lumina-duration': String(hasil.duration || 0),
    'content-type': tipe === 'video' ? 'video/mp4'
      : tipe === 'foto' ? 'image/jpeg' : 'audio/mpeg',
  };
  // Video besar diunggah per 32 MB supaya tidak kena batas
  // request Cloudflare dan tidak dibaca utuh ke RAM runner.
  // Antrean menggabung dan memverifikasi hash totalnya.
  if (tipe === 'video' && ukuran > 32 * 1024 * 1024) {
    const ukuranPotongan = 32 * 1024 * 1024;
    const jumlah = Math.ceil(ukuran / ukuranPotongan);
    const shaTotal = await sha256Rentang(hasil.file, 0, ukuran - 1);
    for (let potongan = 0; potongan < jumlah; potongan++) {
      const mulai = potongan * ukuranPotongan;
      const akhir = Math.min(ukuran, mulai + ukuranPotongan) - 1;
      const shaPotongan = await sha256Rentang(hasil.file, mulai, akhir);
      let galatTerakhir;
      for (let coba = 1; coba <= 4; coba++) {
        try {
          const upload = await fetch(
            `${QUEUE}/tiktok/jobs/${job.id}/upload-hasil/${indeks}/potongan/${potongan}`, {
              method: 'POST',
              headers: {
                ...kepalaDasar,
                'content-length': String(akhir - mulai + 1),
                'x-lumina-size': String(ukuran),
                'x-lumina-sha256': shaTotal,
                'x-lumina-chunk-count': String(jumlah),
                'x-lumina-chunk-size': String(ukuranPotongan),
                'x-lumina-chunk-sha256': shaPotongan,
              },
              body: fs.createReadStream(hasil.file, { start: mulai, end: akhir }),
              duplex: 'half',
              signal: AbortSignal.timeout(600_000),
            });
          const hasilUpload = await upload.json().catch(() => ({}));
          if (!upload.ok || !hasilUpload.ok) {
            throw new Error(`upload potongan hasil TikTok HTTP ${upload.status}: ${hasilUpload.error || ''}`);
          }
          if (potongan === jumlah - 1 && !hasilUpload.lengkap) {
            throw new Error('potongan terakhir hasil TikTok belum lengkap di antrean');
          }
          galatTerakhir = null;
          break;
        } catch (err) {
          galatTerakhir = err;
          if (/HTTP 4\d\d/.test(err.message) && !/HTTP 408|HTTP 409|HTTP 429/.test(err.message)) break;
          if (coba < 4) await new Promise(r => setTimeout(r, coba * 5000));
        }
      }
      if (galatTerakhir) throw galatTerakhir;
    }
    return ukuran;
  }
  const isi = fs.readFileSync(hasil.file);
  const upload = await fetch(`${QUEUE}/tiktok/jobs/${job.id}/upload-hasil/${indeks}`, {
    method: 'POST',
    headers: kepalaDasar,
    body: isi,
    signal: AbortSignal.timeout(180_000),
  });
  const hasilUpload = await upload.json().catch(() => ({}));
  if (!upload.ok) {
    throw new Error(`upload hasil TikTok HTTP ${upload.status}: ${hasilUpload.error || ''}`);
  }
  return isi.length;
}
function namaHasilTikTok(metadata, akhiran) {
  const dasar = String(metadata.title || metadata.track || 'tiktok')
    .replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70)
    || 'tiktok';
  return `${dasar}${akhiran}`;
}

async function kerjakan(job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-tiktok-'));
  const heartbeat = setInterval(() => {
    antrean(`/tiktok/jobs/${job.id}/heartbeat`, { workerId: WORKER_ID })
      .catch(err => console.error('heartbeat TikTok gagal:', err.message));
  }, 15_000);
  heartbeat.unref?.();
  try {
    const t0 = Date.now();
    console.log(`[${WORKER_ID}] ambil job TikTok ${job.id}`);
    const metadata = await ambilMetadataTikTok(job.link);
    const tMetadata = Date.now() - t0;
    const cache = await antrean(`/tiktok/jobs/${job.id}/cache-check`, {
      workerId: WORKER_ID,
      metadata: metadataRingkas(metadata),
    });
    if (cache.cached) {
      console.log(`[${WORKER_ID}] job TikTok ${job.id} kena cache video`);
      return;
    }
    if (job.jenis === 'downloader') {
      const mode = ['biasa', 'hd', 'audio'].includes(job.mode) ? job.mode : 'biasa';
      let totalByte = 0;
      let photoCount = 0;
      let liveCount = 0;
      let infoVideo = {};
      if (mode === 'audio') {
        const audio = await unduhAudioTikTok(job.link, dir,
          { boostVolume: true });
        totalByte += await uploadHasil(job, 0, audio, 'audio',
          namaHasilTikTok(metadata, '.mp3'));
      } else {
        let mediaFoto = fotoSlideshowTikTok(metadata)
          .map(fotoUrl => ({ fotoUrl, liveUrl: null }));
        if (postingFotoTikTok(job.link, metadata)) {
          try {
            const lengkap = await ambilMediaFotoSlideshowTikTok(job.link);
            if (lengkap.length >= mediaFoto.length) mediaFoto = lengkap;
          } catch (err) {
            console.error('gallery-dl slideshow TikTok gagal, pakai sampul:', err.message);
          }
        }
        if (mediaFoto.length) {
          // Posting foto jadi satu video total 15 detik, jatah
          // tiap foto rata, audio dari TikTok-nya. Foto live
          // memakai klip geraknya bila terbaca, sisanya diam.
          const foto = await unduhFotoSlideshowTikTok(
            mediaFoto.map(item => item.fotoUrl), dir);
          const items = [];
          for (const [indeks, item] of foto.entries()) {
            const live = mediaFoto[indeks]?.liveUrl
              ? await unduhKlipLiveTikTok(mediaFoto[indeks].liveUrl, dir, indeks)
              : null;
            items.push({ ...item, liveFile: live?.file || null });
          }
          let audioFile = null;
          try {
            audioFile = (await unduhAudioTikTok(job.link, dir)).file;
          } catch (err) {
            console.error('audio posting foto TikTok gagal, video senyap:',
              err.message);
          }
          const video = await buatVideoFotoTikTok(items, audioFile, dir, mode);
          infoVideo = video;
          photoCount = video.photoCount;
          liveCount = video.liveCount;
          totalByte += await uploadHasil(job, 0, video, 'video',
            namaHasilTikTok(metadata, '.mp4'));
        } else {
          // HD yang hasilnya besar tidak diturunkan ke Biasa.
          // Bot mengirim tautan download 24 jam di atas 50 MB.
          const video = await unduhVideoTikTok(job.link, dir, mode);
          infoVideo = video;
          totalByte += await uploadHasil(job, 0, video, 'video',
            namaHasilTikTok(metadata, '.mp4'));
        }
      }
      await antrean(`/tiktok/jobs/${job.id}/complete`, {
        workerId: WORKER_ID,
        metadata: metadataRingkas(metadata, {
          width: infoVideo.width || metadata.width,
          height: infoVideo.height || metadata.height,
          duration: infoVideo.duration || metadata.duration,
          fps: infoVideo.fps || metadata.fps,
          photoCount,
          liveCount,
        }),
      });
      console.log(`[${WORKER_ID}] job downloader TikTok ${job.id} ${mode} selesai ${totalByte} byte metadata ${tMetadata}ms total ${Date.now() - t0}ms`);
      return;
    }
    let komentarBlokir = null;
    const [audio, pindai] = await Promise.all([
      unduhAudioTikTok(job.link, dir),
      pindaiPresetKomentar(metadata).catch(err => {
        const kelas = klasifikasiGagal(err);
        if (kelas.blocked) komentarBlokir = err;
        console.error('pindai komentar TikTok gagal:', kelas.error);
        return {
          preset: null,
          kandidat: [],
          komentarDipindai: 0,
          totalKomentar: metadata.comment_count || 0,
          gagal: true,
        };
      }),
    ]);
    if (komentarBlokir) throw komentarBlokir;
    const isi = fs.readFileSync(audio.file);
    const upload = await fetch(`${QUEUE}/tiktok/jobs/${job.id}/upload-audio`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SECRET}`,
        'x-lumina-worker-id': WORKER_ID,
        'content-type': 'audio/mpeg',
      },
      body: isi,
      signal: AbortSignal.timeout(120_000),
    });
    const hasilUpload = await upload.json().catch(() => ({}));
    if (!upload.ok) {
      throw new Error(`upload audio TikTok HTTP ${upload.status}: ${hasilUpload.error || ''}`);
    }
    await antrean(`/tiktok/jobs/${job.id}/complete`, {
      workerId: WORKER_ID,
      metadata: metadataRingkas(metadata),
      pindai,
    });
    console.log(`[${WORKER_ID}] job TikTok ${job.id} selesai ${isi.length} byte`);
  } catch (err) {
    const kelas = klasifikasiGagal(err);
    console.error(`[${WORKER_ID}] job TikTok ${job.id} gagal:`, kelas.error);
    await antrean(`/tiktok/jobs/${job.id}/fail`, {
      workerId: WORKER_ID,
      error: kelas.error,
      retryable: kelas.retryable,
      blocked: kelas.blocked,
    }).catch(e => console.error('lapor gagal TikTok ke antrean gagal:', e.message));
  } finally {
    clearInterval(heartbeat);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const mulai = Date.now();
let terakhirAdaJob = Date.now();
while (!MAX_RUNTIME_MS || Date.now() - mulai < MAX_RUNTIME_MS) {
  let hasil;
  try {
    hasil = await antrean('/tiktok/claim', { workerId: WORKER_ID });
  } catch (err) {
    console.error('claim TikTok gagal:', err.message);
    await new Promise(r => setTimeout(r, 10_000));
    continue;
  }
  if (!hasil.job) {
    if (IDLE_EXIT_MS && Date.now() - terakhirAdaJob >= IDLE_EXIT_MS) break;
    await new Promise(r => setTimeout(r, 1000));
    continue;
  }
  terakhirAdaJob = Date.now();
  await kerjakan(hasil.job);
  terakhirAdaJob = Date.now();
}
console.log(`[${WORKER_ID}] worker TikTok selesai`);
