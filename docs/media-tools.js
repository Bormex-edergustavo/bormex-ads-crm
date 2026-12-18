// All conversions happen on this device. Only the resulting File goes to the composer.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media#supported-media-types
import { prepareWhatsAppVideo, withMediaWorker, WHATSAPP_VIDEO_LIMIT, MAX_VIDEO_INPUT } from './video-tools.js?v=20261218-mute-1';

const MB = 1024 * 1024;
const MAX_IMAGE = 5 * MB;
const MAX_AUDIO = 16 * MB;
const OPUS = 'audio/ogg; codecs=opus';
const documentTypes = new Map(Object.entries({
  txt: 'text/plain', pdf: 'application/pdf',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}));
const audioTypes = new Map(Object.entries({
  mp3: 'audio/mpeg', aac: 'audio/aac', amr: 'audio/amr', m4a: 'audio/mp4',
}));
const videoTypes = new Map(Object.entries({ mp4: 'video/mp4', '3gp': 'video/3gpp', '3gpp': 'video/3gpp' }));

function extension(file) {
  return file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || '';
}

function setMime(file, mime) {
  return file.type === mime ? file : new File([file], file.name, { type: mime, lastModified: file.lastModified });
}

function converted(file, content, suffix, type) {
  const name = file.name.replace(/\.[^.]+$/, '') + '-whatsapp.' + suffix;
  return new File([content], name, { type, lastModified: file.lastModified });
}

function prepareDocument(file, mime) {
  const expected = documentTypes.get(extension(file));
  if (!expected) {
    const error = new Error('WhatsApp no acepta este formato como documento.');
    error.canShareLink = file.size <= 50 * MB;
    throw error;
  }
  if (mime && mime !== expected && mime !== 'application/octet-stream') {
    throw new Error('El tipo de documento no coincide con su extensión. Revisa el archivo original.');
  }
  return setMime(file, expected);
}

function isMonoOpus(bytes) {
  if (bytes.length < 47 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'OggS') return false;
  const start = 27 + bytes[26]; // Ogg page header and lacing table
  return String.fromCharCode(...bytes.subarray(start, start + 8)) === 'OpusHead' && bytes[start + 9] === 1;
}

async function prepareAudio(file, { voice, signal, onProgress, mime }) {
  const ext = extension(file);
  if (file.size <= MAX_AUDIO) {
    const expected = audioTypes.get(ext);
    const declared = mime.replace(/^audio\/x-m4a$/, 'audio/mp4').replace(/^audio\/mp3$/, 'audio/mpeg').replace(/^audio\/x-aac$/, 'audio/aac');
    if (!voice && expected && [expected, '', 'application/octet-stream'].includes(declared)) {
      return setMime(file, expected);
    }
    if (ext === 'ogg' && isMonoOpus(new Uint8Array(await file.slice(0, 320).arrayBuffer()))) return setMime(file, OPUS);
  }

  // A WebM recording cannot be made into a voice note by renaming it to .ogg.
  return withMediaWorker(file, { signal, onProgress }, async (ffmpeg, input) => {
    const output = voice ? 'voice.ogg' : 'audio.m4a';
    const codec = voice
      ? ['-ac', '1', '-c:a', 'libopus', '-application', 'voip']
      : ['-ac', '2', '-c:a', 'aac', '-movflags', '+faststart'];
    let bitrate = voice ? 24000 : 160000;
    for (let attempt = 0; attempt < 2; attempt++) {
      onProgress(voice ? 'Preparando nota de voz…' : 'Preparando audio…');
      const code = await ffmpeg.exec(['-xerror', '-i', input, '-map', '0:a:0', '-map_metadata', '-1',
        '-vn', '-ar', '48000', ...codec, '-b:a', String(bitrate), '-y', output]);
      signal?.throwIfAborted();
      if (code !== 0) throw new Error('No se pudo leer el audio completo. Prueba otra grabación o un archivo MP3.');
      const bytes = await ffmpeg.readFile(output);
      if (!bytes.length || (voice && !isMonoOpus(bytes))) throw new Error('La grabación no se pudo preparar. Inténtalo de nuevo.');
      if (bytes.length <= MAX_AUDIO) return voice
        ? converted(file, bytes, 'ogg', OPUS)
        : converted(file, bytes, 'm4a', 'audio/mp4');
      bitrate = Math.floor(bitrate * MAX_AUDIO / bytes.length * 0.92);
      if (bitrate < (voice ? 12000 : 48000)) break;
    }
    throw new Error('El audio supera los 16 MB incluso después de reducirlo. Prueba un fragmento más corto.');
  });
}

// Inspect MP4 sample descriptions, skipping pixel and audio data. Searching the
// raw file for "hvc1" can match a title or the contents of a frame.
function inspectTrackTable(bytes) {
  const data = new DataView(bytes);
  const tag = offset => String.fromCharCode(...new Uint8Array(bytes, offset, 4));
  function* boxes(from, end, path) {
    for (let at = from; at + 8 <= end;) {
      let size = data.getUint32(at) || end - at;
      const header = size === 1 ? 16 : 8;
      if (at + header > end) return;
      if (size === 1) size = Number(data.getBigUint64(at + 8));
      if (size < header || size > end - at) return;
      if (tag(at + 4) === path[0]) {
        if (path.length === 1) yield { from: at + header, end: at + size };
        else yield* boxes(at + header, at + size, path.slice(1));
      }
      at += size;
    }
  }
  const video = [], audio = [];
  for (const track of boxes(0, bytes.byteLength, ['moov', 'trak', 'mdia'])) {
    const handler = boxes(track.from, track.end, ['hdlr']).next().value;
    if (!handler || handler.from + 12 > handler.end) return null;
    const kind = tag(handler.from + 8);
    if (!['vide', 'soun'].includes(kind)) continue;
    const table = boxes(track.from, track.end, ['minf', 'stbl', 'stsd']).next().value;
    if (!table || table.from + 16 > table.end) return null;
    (kind === 'vide' ? video : audio).push(tag(table.from + 12));
  }
  return video.length ? { video, audio } : null;
}

// Read just the movie metadata, including when a camera writes it after a
// large media payload. Files are immutable, so the composer can reuse this
// result while switching between the original and a muted draft.
const trackCache = new WeakMap();
async function videoTracks(file, signal) {
  signal?.throwIfAborted();
  if (!file?.size || file.size > MAX_VIDEO_INPUT) return null;
  if (trackCache.has(file)) return trackCache.get(file);
  for (let at = 0, boxes = 0; at + 8 <= file.size && boxes < 256; boxes++) {
    const header = new DataView(await file.slice(at, at + 16).arrayBuffer());
    signal?.throwIfAborted();
    let size = header.getUint32(0) || file.size - at;
    if (size === 1) {
      if (header.byteLength < 16) return null;
      size = Number(header.getBigUint64(8));
      if (size < 16) return null;
    }
    if (size < 8 || size > file.size - at) return null;
    if (header.getUint32(4) === 0x6d6f6f76) { // moov
      const bytes = await file.slice(at, at + size).arrayBuffer();
      signal?.throwIfAborted();
      const tracks = inspectTrackTable(bytes);
      trackCache.set(file, tracks);
      return tracks;
    }
    at += size;
  }
  return null;
}

export async function hasAudioTrack(file, signal) {
  const tracks = await videoTracks(file, signal);
  return tracks ? tracks.audio.length > 0 : null;
}

async function prepareVideo(file, options) {
  if (file.size > options.videoLimit || options.convertVideo) return prepareWhatsAppVideo(file, options);
  const mime = videoTypes.get(extension(file));
  const tracks = await videoTracks(file, options.signal);
  const compatible = tracks?.video.length === 1 && ['avc1', 'avc3'].includes(tracks.video[0]);
  // A muted copy can discard incompatible or multiple audio streams and
  // repackage an H.264 camera MOV without re-encoding any frames.
  if (!compatible || (!options.mute && (!mime || tracks.audio.length > 1 || tracks.audio.some(codec => codec !== 'mp4a')))) {
    const error = new Error('WhatsApp necesita video MP4 o 3GP con H.264 y audio AAC opcional. Puedes preparar una copia compatible.');
    error.code = 'VIDEO_INCOMPATIBLE';
    throw error;
  }
  if (options.mute && (tracks.audio.length || !mime)) return prepareWhatsAppVideo(file, options);
  return setMime(file, mime);
}

async function decodePhoto(file, signal) {
  try {
    return await createImageBitmap(file);
  } catch {
    signal?.throwIfAborted();
    if (/^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
      try {
        const { heicTo } = await import('./vendor/heic-to/heic-to.min.js');
        signal?.throwIfAborted();
        return await heicTo({ blob: file, type: 'bitmap' });
      } catch {
        signal?.throwIfAborted();
      }
    }
    throw new Error('No se pudo abrir la imagen. Prueba una copia en JPG o PNG.');
  }
}

// Non-looping GIFs can still have several frames. Count image descriptors
// without scanning compressed pixels for false positives.
function animatedGif(bytes) {
  const tableBytes = flags => flags & 128 ? 3 * (2 << (flags & 7)) : 0;
  let offset = 13 + tableBytes(bytes[10]);
  let frames = 0;
  while (offset < bytes.length) {
    const marker = bytes[offset++];
    if (marker === 0x2c) {
      if (++frames === 2) return true;
      offset += 10 + tableBytes(bytes[offset + 8]);
    } else if (marker === 0x21) offset++;
    else break;
    while (bytes[offset]) offset += 1 + bytes[offset];
    offset++;
  }
  return false;
}

function hasTransparency(context, width, height) {
  // Read small strips to avoid a second full size copy on mobile.
  for (let y = 0; y < height; y += 128) {
    const { data } = context.getImageData(0, y, width, Math.min(128, height - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  }
  return false;
}

async function preparePhoto(file, options) {
  const { signal, onProgress, mime } = options;
  const ext = extension(file);
  if (file.size <= MAX_IMAGE && ['png', 'jpg', 'jpeg'].includes(ext)) {
    const head = new Uint8Array(await file.slice(0, 26).arrayBuffer());
    if (ext !== 'png' && head[0] === 255 && head[1] === 216 && head[2] === 255) return setMime(file, 'image/jpeg');
    if (ext === 'png' && head[0] === 137 && head[24] === 8 && [2, 6].includes(head[25])) return setMime(file, 'image/png');
  }
  if (ext === 'gif' || mime === 'image/gif') {
    if (animatedGif(new Uint8Array(await file.arrayBuffer()))) return prepareWhatsAppVideo(file, { ...options, convertVideo: true });
  }
  if (ext === 'webp' || mime === 'image/webp') {
    const head = new Uint8Array(await file.slice(0, 21).arrayBuffer());
    if (head[15] === 88 && head[20] & 2) throw new Error('Esta imagen WebP está animada. Usa un GIF o video MP4 para conservar el movimiento.');
  }

  onProgress('Preparando foto…');
  const photo = await decodePhoto(file, signal);
  const canvas = document.createElement('canvas');
  try {
    signal?.throwIfAborted();
    // Bound large camera images to the canvas area available on mobile.
    let scale = Math.min(1, Math.sqrt(16_000_000 / (photo.width * photo.height)), 8192 / Math.max(photo.width, photo.height));
    let keepAlpha = ['webp', 'png', 'gif'].includes(ext) || /^image\/(webp|png|gif)$/.test(mime);
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = Math.max(1, Math.floor(photo.width * scale));
      canvas.height = Math.max(1, Math.floor(photo.height * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: keepAlpha && file.size > MAX_IMAGE });
      if (!ctx) break;
      ctx.imageSmoothingQuality = 'high';
      if (!keepAlpha) {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
      const encode = () => new Promise(resolve => canvas.toBlob(resolve, keepAlpha ? 'image/png' : 'image/jpeg', attempt ? 0.88 : 0.95));
      let blob = await encode();
      if (!attempt && keepAlpha && blob?.size > MAX_IMAGE && !hasTransparency(ctx, canvas.width, canvas.height)) {
        // Keep opaque photos at full resolution before considering a resize.
        keepAlpha = false;
        blob = await encode();
      }
      signal?.throwIfAborted();
      if (blob?.size && blob.size <= MAX_IMAGE) {
        return converted(file, blob, blob.type === 'image/png' ? 'png' : 'jpg', blob.type);
      }
      if (attempt || keepAlpha) scale *= Math.min(0.9, Math.sqrt(MAX_IMAGE / (blob?.size || MAX_IMAGE)) * 0.96);
    }
    throw new Error('No se pudo preparar una foto de hasta 5 MB. Prueba una imagen más pequeña.');
  } finally {
    photo.close();
    canvas.width = canvas.height = 1;
  }
}

export async function prepareWhatsAppMedia(file, { type, voice = false, convertVideo = false, mute = false,
  videoLimit = WHATSAPP_VIDEO_LIMIT, signal, onProgress = () => {} } = {}) {
  signal?.throwIfAborted();
  if (!file?.size) throw new Error('El archivo está vacío. Selecciona otro.');
  if (file.size > 100 * MB) throw new Error('Selecciona un archivo de hasta 100 MB.');
  const mime = (file.type || '').split(';')[0].trim().toLowerCase();
  const options = { voice, convertVideo, mute, videoLimit, signal, onProgress, mime };
  let result;
  switch (type) {
    case 'document': result = prepareDocument(file, mime); break;
    case 'image': result = await preparePhoto(file, options); break;
    case 'video': result = await prepareVideo(file, options); break;
    case 'audio': result = await prepareAudio(file, options); break;
    default: throw new Error('No se reconoce este tipo de archivo.');
  }
  signal?.throwIfAborted();
  return result;
}
