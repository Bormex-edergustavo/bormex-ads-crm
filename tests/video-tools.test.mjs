import assert from 'node:assert/strict';
import { videoBitrate, prepareWhatsAppVideo, MAX_VIDEO_INPUT, WHATSAPP_VIDEO_LIMIT } from '../video-tools.js';

const original = new File(['small video'], 'small.mp4', { type: 'video/mp4' });
assert.equal(await prepareWhatsAppVideo(original), original);
console.log('PASS Small videos keep the original without loading the converter');

const rate = videoBitrate(149.54);
assert((rate.video + rate.audio) * 149.54 / 8 < WHATSAPP_VIDEO_LIMIT);
assert.equal(rate.audio, 96000);
for (const duration of [0, NaN, Infinity, 100000]) assert.throws(() => videoBitrate(duration));
console.log('PASS A complete video has a bounded bitrate and invalid durations fail explicitly');

await assert.rejects(() => prepareWhatsAppVideo({ size: MAX_VIDEO_INPUT + 1 }), /100 MB/);
console.log('PASS Inputs above the conversion limit fail before loading the worker');

const controller = new AbortController(); controller.abort();
await assert.rejects(() => prepareWhatsAppVideo({ size: WHATSAPP_VIDEO_LIMIT + 1 }, { signal: controller.signal }), { name: 'AbortError' });
console.log('PASS A cancelled conversion cannot continue to upload');

assert.equal(videoBitrate(144, undefined, true).audio, 0);
await assert.rejects(prepareWhatsAppVideo(original, { mute: true, signal: controller.signal }), { name: 'AbortError' });
await assert.rejects(prepareWhatsAppVideo({ size: MAX_VIDEO_INPUT + 1 }, { mute: true }), /100 MB/);

// Exercise the vendored FFmpeg wrapper and real conversion commands without
// loading a browser worker, downloading binaries or requiring a native codec.
const savedFetch = globalThis.fetch, savedWorker = globalThis.Worker;
const stream = { codec_name: 'h264', codec_type: 'video', nb_frames: '24' };
const commands = [];
let streams = [stream], exitCode = 0, outputSize = 16, stopped = 0;
const chunk = new Uint8Array([0]);
const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', chunk)).toString('hex');
globalThis.fetch = async url => url.pathname.endsWith('manifest.json')
  ? Response.json({ size: 1, sha256, parts: [{ name: '0.wasm-part', size: 1 }] })
  : new Response(chunk);
globalThis.Worker = class {
  terminate() { stopped++; }
  postMessage({ id, type, data }) {
    queueMicrotask(() => {
      let result = true;
      if (type === 'EXEC') {
        this.onmessage({ data: { type: 'LOG', data: { message: 'Duration: 00:00:01.00' } } });
        commands.push(data.args);
        result = exitCode;
      }
      if (type === 'FFPROBE') result = -1;
      if (type === 'READ_FILE') result = data.path === 'tracks.json'
        ? JSON.stringify({ streams }) : new Uint8Array(outputSize);
      this.onmessage({ data: { id, type, data: result } });
    });
  }
};

try {
  const mute = { mute: true };
  const output = await prepareWhatsAppVideo(original, mute);
  assert.equal(output.type, 'video/mp4');
  assert.equal(output.name, 'small-sin-audio.mp4');
  assert.equal(output.lastModified, original.lastModified);
  assert.equal(commands.length, 1);
  assert(commands[0].includes('copy') && !commands[0].includes('-vf'));
  assert.equal(await prepareWhatsAppVideo(original), original);
  await prepareWhatsAppVideo(original, { ...mute, convertVideo: true });
  assert(commands.at(-1).includes('libx264'));
  const large = { ...original, name: original.name, size: WHATSAPP_VIDEO_LIMIT + 1, arrayBuffer: () => original.arrayBuffer() };
  await prepareWhatsAppVideo(large, mute);
  assert(commands.at(-1).includes('libx264'));
  await prepareWhatsAppVideo(large, { ...mute, videoLimit: 25 * 1024 * 1024 });
  assert(commands.at(-1).includes('copy'));
  for (const args of commands.filter(c => c.includes('-c:v'))) {
    assert(args.includes('-an') && !args.includes('-c:a') && !args.includes('0:a:0?'));
    assert.equal(args.filter(s => s === '-map').length, 1);
  }
  console.log('PASS Mute copies in-limit video, and explicitly converted or oversized clips exclude audio');

  for (streams of [[], [stream, { codec_type: 'audio' }], [{ ...stream, nb_frames: '0' }]]) {
    await assert.rejects(prepareWhatsAppVideo(original, mute), /verificar/);
  }
  streams = [stream];
  exitCode = 1;
  await assert.rejects(prepareWhatsAppVideo(original, mute), /quitar el audio/);
  exitCode = 0;
  outputSize = WHATSAPP_VIDEO_LIMIT + 1;
  await assert.rejects(prepareWhatsAppVideo(original, mute), { code: 'VIDEO_INCOMPATIBLE' });
  outputSize = 16;
  const cancel = new AbortController(), previous = stopped;
  await assert.rejects(prepareWhatsAppVideo(original, { ...mute, signal: cancel.signal,
    onProgress: message => { if (message.startsWith('Quitando')) cancel.abort(); } }), { name: 'AbortError' });
  assert(stopped > previous);
  assert.equal((await prepareWhatsAppVideo(original, mute)).size, outputSize);
  assert.equal(await original.text(), 'small video');
  console.log('PASS Bad output, retained audio and cancellation never fall back to the source video');
} finally {
  globalThis.fetch = savedFetch;
  if (savedWorker === undefined) delete globalThis.Worker;
  else globalThis.Worker = savedWorker;
}
