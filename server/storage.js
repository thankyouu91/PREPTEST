/**
 * Audio storage with two interchangeable drivers.
 *
 * Why an adapter instead of writing straight to disk: the container this
 * platform runs in is disposable, so anything written to local disk is gone on
 * the next deploy. Local disk is still the right choice while developing —
 * no keys, no network, instant. So the call sites talk to one interface and
 * the driver is picked from the environment:
 *
 *   AUDIO_STORAGE=disk       (default) files under data/uploads/audio
 *   AUDIO_STORAGE=supabase   Supabase Storage bucket, survives redeploys
 *
 * The Supabase driver needs SUPABASE_URL and SUPABASE_SERVICE_KEY. It uses the
 * service key, so it must only ever run on the server — never ship that key to
 * a browser.
 *
 * Security notes, because this is the one place the platform accepts a file
 * from outside:
 *   · The client filename is never used. Keys are generated here.
 *   · Content type is checked AND the first bytes are sniffed, so renaming
 *     evil.exe to song.mp3 does not get through.
 *   · Size is capped before anything touches storage.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/* 10 MB is generous for a single test item: a 3 minute clip at 128 kbps is
   about 2.8 MB. Anything bigger is a mistake or an attack. */
const MAX_BYTES = 10 * 1024 * 1024;

/* Prompt audio is MP3 only: those files are uploaded by an admin who can save
   in whatever format is asked for, and one format keeps the player, the storage
   and the AI scoring path simple. */
const ACCEPTED_MIME = ['audio/mpeg', 'audio/mp3'];
const EXTENSION = 'mp3';

/* Candidate recordings are a different problem. A browser records with
   MediaRecorder, which produces WebM/Opus or Ogg/Opus — no browser encodes MP3,
   and converting server side would mean shipping ffmpeg. Gemini reads all three
   containers, so the recording is stored as produced and handed to the model as
   it is; refusing them would simply mean nobody can answer a speaking part.
   Sniffed on content like everything else, never on the declared type. */
const RECORDING_MIME = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/mp3'];

/* Relative to this file, like DATA_DIR in server/db.js, and not to the working
   directory: a server started from another folder would otherwise open the
   database in one place and look for its recordings in another. */
const DISK_ROOT = process.env.AUDIO_DIR || path.join(__dirname, '..', 'data', 'uploads', 'audio');
/* Read at call time, so a test can pick a driver after this module has loaded. */
const supabase = () => ({
  url: (process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
  serviceKey: process.env.SUPABASE_SERVICE_KEY || '',
  bucket: process.env.SUPABASE_AUDIO_BUCKET || 'exam-audio'
});

const driverName_ = () => (process.env.AUDIO_STORAGE || 'disk').toLowerCase();

/**
 * Is this really an MP3?
 *
 * Two legal openings: an ID3v2 tag ("ID3"), or a raw frame header whose sync
 * word is eleven set bits — 0xFF followed by a byte whose top three bits are
 * set. Checking the declared content type alone is not enough: that value is
 * chosen by whoever is uploading.
 */
function looksLikeMp3(buf) {
  if (!buf || buf.length < 3) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;      // "ID3"
  return buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0;                          // frame sync
}

/**
 * Is this one of the containers a browser actually records into?
 *
 * WebM and Matroska both open with the EBML magic 1A 45 DF A3; Ogg opens with
 * the four bytes "OggS"; an MP4/M4A has "ftyp" at offset 4. MP3 counts too, for
 * a client that manages to produce one.
 */
function looksLikeRecording(buf) {
  if (!buf || buf.length < 12) return false;
  if (looksLikeMp3(buf)) return true;
  if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) return true;   // EBML
  if (buf[0] === 0x4F && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return true;   // "OggS"
  if (buf.slice(4, 8).toString('latin1') === 'ftyp') return true;                              // MP4/M4A
  return false;
}

/**
 * Which container a recording actually is, from its first bytes.
 *
 * The same four signatures looksLikeRecording() accepts, named. `get()` hands
 * back bytes and nothing else — a stored recording carries no type, and the
 * declared one at upload time was never trusted — so whoever sends those bytes
 * to a transcription service has to work the type out again here. The service
 * decides by the filename's extension, and a WebM sent as `answer.mp3` is
 * refused as an invalid format; the exam path sniffed and the drill path did
 * not, until this moved here to be shared.
 */
function sniffMime(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (b.length >= 4 && b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return 'audio/webm';
  if (b.length >= 4 && b.slice(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (b.length >= 12 && b.slice(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  if (looksLikeMp3(b)) return 'audio/mpeg';
  return 'audio/webm';
}

/** Reject anything we would not want to store, with a reason worth showing. */
function validate(buf, mime) {
  if (!buf || !buf.length) return 'Empty upload';
  if (buf.length > MAX_BYTES) return `File is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB`;
  if (!ACCEPTED_MIME.includes(String(mime || '').toLowerCase().split(';')[0].trim())) {
    return 'Only MP3 audio is accepted';
  }
  if (!looksLikeMp3(buf)) return 'File does not look like an MP3';
  return null;
}

/* Keys are generated, never derived from the upload. Two levels of directory
   keep any one folder from growing to hundreds of thousands of entries. */
function newKey() {
  const id = crypto.randomBytes(16).toString('hex');
  return `${id.slice(0, 2)}/${id}.${EXTENSION}`;
}

/* Defence in depth: a key only ever comes from newKey(), but a stored value
   could be tampered with, so refuse anything that could climb out of the root. */
function safeKey(key) {
  return typeof key === 'string' && /^[0-9a-f]{2}\/[0-9a-f]{32}\.mp3$/.test(key);
}

/* ------------------------------ disk ------------------------------ */

const diskDriver = {
  name: 'disk',
  async put(buf, key) {
    const file = path.join(DISK_ROOT, key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, buf);
  },
  async get(key) {
    return { body: await fs.promises.readFile(path.join(DISK_ROOT, key)) };
  },
  async remove(key) {
    await fs.promises.rm(path.join(DISK_ROOT, key), { force: true });
  }
};

/* ---------------------------- supabase ---------------------------- */

function supabaseHeaders(extra) {
  const { serviceKey } = supabase();
  return Object.assign({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`
  }, extra || {});
}

const supabaseDriver = {
  name: 'supabase',
  async put(buf, key) {
    const { url, bucket } = supabase();
    const res = await fetch(`${url}/storage/v1/object/${bucket}/${key}`, {
      method: 'POST',
      headers: supabaseHeaders({ 'Content-Type': 'audio/mpeg', 'x-upsert': 'true' }),
      body: buf
    });
    if (!res.ok) throw new Error(`Supabase upload failed: ${res.status} ${await res.text()}`);
  },
  async get(key) {
    const { url, bucket } = supabase();
    const res = await fetch(`${url}/storage/v1/object/${bucket}/${key}`, {
      headers: supabaseHeaders()
    });
    if (!res.ok) throw new Error(`Supabase download failed: ${res.status}`);
    return { body: Buffer.from(await res.arrayBuffer()) };
  },
  async remove(key) {
    const { url, bucket } = supabase();
    const res = await fetch(`${url}/storage/v1/object/${bucket}/${key}`, {
      method: 'DELETE',
      headers: supabaseHeaders()
    });
    /* A missing object is not an error worth propagating: the caller wanted it
       gone and it is gone. */
    if (!res.ok && res.status !== 404) throw new Error(`Supabase delete failed: ${res.status}`);
  }
};

function pickDriver() {
  const want = driverName_();
  if (want === 'supabase') {
    if (!supabase().url || !supabase().serviceKey) {
      throw new Error('AUDIO_STORAGE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_KEY');
    }
    return supabaseDriver;
  }
  return diskDriver;
}

/* ------------------------------ api ------------------------------ */

/**
 * Store one audio file. Returns the generated key and its size; the caller
 * writes those onto whatever row owns the audio.
 */
async function put(buf, mime) {
  const bad = validate(buf, mime);
  if (bad) { const e = new Error(bad); e.code = 'INVALID_AUDIO'; throw e; }
  const key = newKey();
  await pickDriver().put(buf, key);
  return { key, bytes: buf.length, driver: pickDriver().name };
}

/**
 * Store a candidate's spoken answer.
 *
 * Same keys, same drivers, same size cap as prompt audio — only the accepted
 * containers differ, because this side of the platform takes what the browser
 * can produce rather than what an admin was asked to upload.
 */
async function putRecording(buf, mime) {
  if (!buf || !buf.length) { const e = new Error('Empty upload'); e.code = 'INVALID_AUDIO'; throw e; }
  if (buf.length > MAX_BYTES) {
    const e = new Error(`File is larger than ${Math.round(MAX_BYTES / 1024 / 1024)} MB`);
    e.code = 'INVALID_AUDIO'; throw e;
  }
  const declared = String(mime || '').toLowerCase().split(';')[0].trim();
  if (declared && !RECORDING_MIME.includes(declared)) {
    const e = new Error('Unsupported recording format'); e.code = 'INVALID_AUDIO'; throw e;
  }
  if (!looksLikeRecording(buf)) {
    const e = new Error('File does not look like an audio recording'); e.code = 'INVALID_AUDIO'; throw e;
  }
  const key = newKey();
  await pickDriver().put(buf, key);
  return { key, bytes: buf.length, driver: pickDriver().name };
}

/** Read one audio file back as a Buffer. */
async function get(key) {
  if (!safeKey(key)) { const e = new Error('Bad audio key'); e.code = 'INVALID_KEY'; throw e; }
  return pickDriver().get(key);
}

/** Delete one audio file. Safe to call for a key that is already gone. */
async function remove(key) {
  if (!safeKey(key)) return;
  await pickDriver().remove(key);
}

module.exports = {
  MAX_BYTES, ACCEPTED_MIME, RECORDING_MIME, EXTENSION, sniffMime,
  put, putRecording, get, remove,
  validate, looksLikeMp3, safeKey, newKey,
  /* Also the way a caller asks "would this work?", since it throws for a driver
     that is named but not configured. */
  driverName: () => pickDriver().name
};
