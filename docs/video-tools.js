// FFmpeg runs in a same-origin worker. The original stays on the user's device.
export const WHATSAPP_VIDEO_LIMIT = 16 * 1024 * 1024;
export const MAX_VIDEO_INPUT = 100 * 1024 * 1024;
const TARGET_VIDEO_BYTES = 14 * 1024 * 1024;

export function videoBitrate(duration, targetBytes = TARGET_VIDEO_BYTES, mute = false) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('No se pudo leer la duración del video.');
  const total = Math.floor(targetBytes * 8 / duration * 0.94);
  const audio = mute ? 0 : total < 220000 ? 48000 : 96000;
  const video = Math.min(2500000, total - audio);
  if (video < 48000) throw new Error('Este video es demasiado largo para prepararlo como una sola pieza. Puedes enviarlo desde WhatsApp Web.');
  return { video, audio };
}

export async function withMediaWorker(file, { signal, onProgress }, processFile) {
  signal?.throwIfAborted();
  const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
  signal?.throwIfAborted();
  const ffmpeg = new FFmpeg();
  const abort = () => ffmpeg.terminate();
  signal?.addEventListener('abort', abort, { once: true });
  let wasmObjectUrl = "";
  try {
    const base = new URL('./vendor/ffmpeg-core/', import.meta.url);
    onProgress('Cargando herramienta multimedia…');
    const manifestResponse = await fetch(new URL('manifest.json', base), { signal });
    if (!manifestResponse.ok) throw new Error('No se pudo cargar la herramienta multimedia. Intenta de nuevo.');
    const manifest = await manifestResponse.json();
    const chunks = await Promise.all(manifest.parts.map(async part => {
      if (!/^\d+\.wasm-part$/.test(part.name)) throw new Error('Herramienta multimedia no válida.');
      const response = await fetch(new URL(part.name, base), { signal });
      if (!response.ok) throw new Error('No se pudo cargar la herramienta multimedia. Intenta de nuevo.');
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== part.size) throw new Error('La descarga quedó incompleta. Intenta de nuevo.');
      return bytes;
    }));
    const wasm = new Blob(chunks, { type: 'application/wasm' });
    if (wasm.size !== manifest.size) throw new Error('La descarga quedó incompleta. Intenta de nuevo.');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await wasm.arrayBuffer()));
    if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== manifest.sha256) {
      throw new Error('La descarga quedó dañada. Intenta de nuevo.');
    }
    signal?.throwIfAborted();
    wasmObjectUrl = URL.createObjectURL(wasm);
    await ffmpeg.load({ coreURL: new URL('ffmpeg-core.js', base).href, wasmURL: wasmObjectUrl });
    if (signal?.aborted) throw new DOMException('Preparación cancelada', 'AbortError');
    const extension = (file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || 'mp4').toLowerCase();
    const input = `input.${extension}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    await ffmpeg.writeFile(input, bytes);
    return await processFile(ffmpeg, input);
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Preparación cancelada', 'AbortError');
    throw error instanceof Error ? error : new Error('No se pudo preparar el archivo. Intenta de nuevo.');
  } finally {
    signal?.removeEventListener('abort', abort);
    ffmpeg.terminate();
    if (wasmObjectUrl) URL.revokeObjectURL(wasmObjectUrl);
  }
}

// Only the selected video stream is written to the new file. Excluding the
// audio stream (rather than changing its playback volume) removes its packets.
const muteOptions = ['-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1'];

async function mutedFile(ffmpeg, path, bytes, source, signal) {
  const failure = 'No se pudo verificar el video sin audio. El original se conserva.';
  const code = await ffmpeg.ffprobe(['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,nb_frames',
    '-of', 'json', path, '-o', 'tracks.json']);
  signal?.throwIfAborted();
  // The bundled wasm core leaves its exit status at -1 even when ffprobe
  // writes a complete report. Require that report, never just the return code.
  if (code !== 0 && code !== -1) throw new Error(failure);
  const report = await ffmpeg.readFile('tracks.json', 'utf8');
  signal?.throwIfAborted();
  let streams;
  try { streams = JSON.parse(report).streams; } catch { throw new Error(failure); }
  if (streams?.length !== 1 || streams[0].codec_type !== 'video' || streams[0].codec_name !== 'h264' ||
      !(Number(streams[0].nb_frames) > 0)) throw new Error(failure);
  return new File([bytes], source.name.replace(/\.[^.]+$/, '') + '-sin-audio.mp4',
    { type: 'video/mp4', lastModified: source.lastModified });
}

export async function prepareWhatsAppVideo(file, {
  onProgress = () => {}, signal, convertVideo = false, mute = false, videoLimit = WHATSAPP_VIDEO_LIMIT,
} = {}) {
  signal?.throwIfAborted();
  if (!file?.size) throw new Error('El video está vacío. Selecciona otro.');
  if (file.size > MAX_VIDEO_INPUT) throw new Error('Selecciona un video de hasta 100 MB para optimizarlo.');
  const copy = file.size <= videoLimit && !convertVideo;
  if (copy && !mute) return file;
  onProgress('Preparando el video…');
  return withMediaWorker(file, { signal, onProgress }, async (ffmpeg, input) => {
    if (copy) {
      onProgress('Quitando audio sin recomprimir el video…');
      signal?.throwIfAborted();
      const output = 'silent.mp4';
      const code = await ffmpeg.exec(['-xerror', '-i', input, '-map', '0:V:0', '-c:v', 'copy',
        ...muteOptions, '-movflags', '+faststart', '-y', output]);
      signal?.throwIfAborted();
      if (code !== 0) throw new Error('No se pudo quitar el audio completo. El video original se conserva.');
      const bytes = await ffmpeg.readFile(output);
      signal?.throwIfAborted();
      if (!bytes.length || bytes.length > videoLimit) {
        const error = new Error('La copia sin audio no cabe en el límite del canal. Puedes convertir el video a MP4.');
        error.code = 'VIDEO_INCOMPATIBLE';
        throw error;
      }
      return mutedFile(ffmpeg, output, bytes, file, signal);
    }
    let duration = 0;
    ffmpeg.on('log', ({ message }) => {
      const match = message.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (match) duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    });
    ffmpeg.on('progress', ({ time }) => {
      if (duration) onProgress(`Optimizando video… ${Math.max(0, Math.min(99, Math.floor(Number(time || 0) / 1000000 / duration * 100)))} %`);
    });
    // This probe intentionally has no output; its duration comes from FFmpeg's log.
    await ffmpeg.exec(['-i', input]);
    if (!duration) {
      // Some cameras write WebM without a duration. Count packets without decoding.
      ffmpeg.on('progress', ({ time }) => { duration = Math.max(duration, Number(time || 0) / 1000000); });
      await ffmpeg.exec(['-i', input, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']);
    }
    const target = Math.floor(videoLimit * TARGET_VIDEO_BYTES / WHATSAPP_VIDEO_LIMIT);
    let { video, audio } = videoBitrate(duration, target, mute);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const output = `ready-${attempt}.mp4`;
      const code = await ffmpeg.exec(['-xerror', '-i', input, '-map', '0:V:0',
        ...(mute ? muteOptions : ['-map', '0:a:0?']),
        '-vf', "scale='min(if(gte(iw,ih),1280,720),iw)':'min(if(gte(iw,ih),720,1280),ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-r', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'baseline', '-level', '3.1',
        '-pix_fmt', 'yuv420p', '-b:v', String(video),
        ...(mute ? [] : ['-c:a', 'aac', '-b:a', String(audio), '-ac', '2', '-ar', '48000']),
        '-movflags', '+faststart', '-y', output]);
      if (signal?.aborted) throw new DOMException('Preparación cancelada', 'AbortError');
      if (code !== 0) throw new Error('No se pudo preparar este video. El archivo original se conserva. Puedes abrir WhatsApp Web.');
      const bytes = await ffmpeg.readFile(output);
      signal?.throwIfAborted();
      if (bytes.length && bytes.length <= videoLimit) {
        if (mute) return mutedFile(ffmpeg, output, bytes, file, signal);
        onProgress('Video listo para enviar');
        return new File([bytes], file.name.replace(/\.[^.]+$/, '') + '-whatsapp.mp4', { type: 'video/mp4', lastModified: file.lastModified });
      }
      video = Math.floor(video * target / Math.max(1, bytes.length) * 0.88);
      if (video < 48000) break;
    }
    throw new Error('No se pudo reducir el video lo suficiente. El original sigue intacto. Puedes abrir WhatsApp Web.');
  });
}
