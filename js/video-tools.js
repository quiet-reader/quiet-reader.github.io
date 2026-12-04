import { encodeGif } from './gif-codec.js';

const $ = id => document.getElementById(id);
const formatBytes = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';
const safeName = value => String(value || 'quiet-reader').replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'quiet-reader';

export function initVideoTools() {
  const panel = $('videoEditorPanel');
  if (!panel || panel.dataset.initialized === '1') return;
  panel.dataset.initialized = '1';
  const video = $('videoToolPreview');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const fileInput = $('videoToolFile');
  const gifInput = $('gifOptimizeFile');
  let sourceFile = null, sourceUrl = null, gifFile = null, gifSourceUrl = null, outputUrl = null, outputBlob = null, busy = false;
  const status = $('videoToolStatus');
  const setStatus = value => { status.textContent = value; };
  const setProgress = (value, label) => {
    $('videoToolProgress').value = Math.max(0, Math.min(100, value));
    $('videoToolProgressLabel').textContent = label || Math.round(value) + '%';
  };
  const setBusy = value => {
    busy = value;
    $('videoToolConvert').disabled = value; $('gifOptimizeRun').disabled = value || !gifFile; $('videoToolReset').disabled = value;
  };
  const resetOutput = () => {
    if (outputUrl) URL.revokeObjectURL(outputUrl);
    outputUrl = null; outputBlob = null;
    $('videoToolOutput').removeAttribute('src');
    $('videoToolOutput').classList.add('hidden');
    $('videoToolOutputEmpty').classList.remove('hidden');
    $('videoToolDownload').disabled = true;
    $('videoToolOutputInfo').textContent = 'No GIF created yet';
  };
  const loadVideo = file => {
    if (!file || !file.type.startsWith('video/')) { setStatus('Choose a supported local video file.'); return; }
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    sourceFile = file; sourceUrl = URL.createObjectURL(file); resetOutput();
    video.src = sourceUrl; video.classList.remove('hidden');
    $('videoToolEmpty').classList.add('hidden');
    $('videoToolFileName').textContent = file.name + ' · ' + formatBytes(file.size);
    setStatus('Video selected locally. Nothing is uploaded.');
  };
  fileInput.addEventListener('change', () => { loadVideo(fileInput.files?.[0]); fileInput.value = ''; });
  $('videoToolChoose').addEventListener('click', () => fileInput.click());
  video.addEventListener('loadedmetadata', () => {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    $('videoToolStart').value = '0';
    $('videoToolEnd').value = duration.toFixed(2);
    $('videoToolStart').max = duration; $('videoToolEnd').max = duration;
    $('videoToolDuration').textContent = video.videoWidth + ' × ' + video.videoHeight + ' px · ' + duration.toFixed(2) + ' sec';
  });
  const seek = time => new Promise((resolve, reject) => {
    const target = Math.max(0, Math.min(video.duration || 0, time));
    if (Math.abs(video.currentTime - target) < 0.015 && video.readyState >= 2) { resolve(); return; }
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('Could not read a video frame at ' + target.toFixed(2) + ' seconds.')); };
    const cleanup = () => { video.removeEventListener('seeked', done); video.removeEventListener('error', fail); };
    video.addEventListener('seeked', done, { once: true }); video.addEventListener('error', fail, { once: true });
    video.currentTime = target;
  });
  const targetDimensions = (sourceWidth, sourceHeight, requestedWidth) => {
    const requested = Number(requestedWidth) || 0;\n    const width = Math.max(1, Math.min(sourceWidth, requested > 0 ? requested : sourceWidth));
    return { width: Math.round(width), height: Math.max(1, Math.round(sourceHeight * width / sourceWidth)) };
  };
  const extractVideoFrames = async () => {
    if (!sourceFile || !video.videoWidth || !Number.isFinite(video.duration)) throw new Error('Choose a video and wait for its preview to load.');
    const start = Math.max(0, Number($('videoToolStart').value) || 0);
    const end = Math.min(video.duration, Number($('videoToolEnd').value) || video.duration);
    const fps = Number($('videoToolFps').value) || 10;
    if (end <= start) throw new Error('The end time must be after the start time.');
    const dims = targetDimensions(video.videoWidth, video.videoHeight, $('videoToolWidth').value);
    const count = Math.floor((end - start) * fps) + 1;
    if (count * dims.width * dims.height > 18000000) throw new Error('This conversion would use too much memory. Shorten the clip, lower the frame rate or choose a smaller GIF width.');
    if (count > 180) throw new Error('This selection would create ' + count + ' frames. Shorten the clip or lower the frame rate (maximum 180 frames).');
    canvas.width = dims.width; canvas.height = dims.height;
    const frames = [];
    for (let index = 0; index < count; index++) {
      const time = Math.min(end, start + index / fps);
      await seek(time);
      context.clearRect(0, 0, dims.width, dims.height);
      context.drawImage(video, 0, 0, dims.width, dims.height);
      frames.push({ data: context.getImageData(0, 0, dims.width, dims.height).data, delay: Math.max(1, Math.round(100 / fps)) });
      setProgress((index + 1) / count * 82, 'Reading frame ' + (index + 1) + ' / ' + count);
    }
    return { frames, ...dims, fps };
  };
  const finishGif = (frames, width, height, fps, name, paletteBits) => {
    const blob = encodeGif(frames, width, height, fps, paletteBits);
    if (outputUrl) URL.revokeObjectURL(outputUrl);
    outputBlob = blob; outputUrl = URL.createObjectURL(blob);
    $('videoToolOutput').src = outputUrl;
    $('videoToolOutput').classList.remove('hidden');
    $('videoToolOutputEmpty').classList.add('hidden');
    $('videoToolDownload').disabled = false;
    $('videoToolDownload').dataset.filename = name + '.gif';
    $('videoToolOutputInfo').textContent = width + ' × ' + height + ' px · ' + frames.length + ' frames · ' + formatBytes(blob.size);
    setProgress(100, 'Complete · ' + formatBytes(blob.size));
    setStatus('GIF created locally. Preview it, then download when ready.');
    return blob;
  };
  $('videoToolConvert').addEventListener('click', async () => {
    if (busy) return;
    setBusy(true); resetOutput(); setProgress(0, 'Preparing…');
    try {
      const result = await extractVideoFrames();
      finishGif(result.frames, result.width, result.height, result.fps, safeName(sourceFile.name) + '-gif', Number($('videoToolColors').value));
    } catch (error) { setStatus(error?.message || 'GIF conversion failed.'); setProgress(0, 'Not completed'); }
    finally { setBusy(false); }
  });
  $('videoToolDownload').addEventListener('click', () => {
    if (!outputBlob || !outputUrl) return;
    const link = document.createElement('a'); link.href = outputUrl; link.download = $('videoToolDownload').dataset.filename || 'quiet-reader.gif'; link.click();
  });
  gifInput.addEventListener('change', () => {
    gifFile = gifInput.files?.[0] || null;
    $('gifOptimizeFileName').textContent = gifFile ? gifFile.name + ' · ' + formatBytes(gifFile.size) : 'No GIF selected';
    $('gifOptimizeRun').disabled = !gifFile || busy;
    setStatus(gifFile ? 'GIF selected locally. Optimization is ready.' : 'Choose an animated GIF to optimize.');
    gifInput.value = '';
  });
  $('gifOptimizeChoose').addEventListener('click', () => gifInput.click());
  $('gifOptimizeRun').addEventListener('click', async () => {
    if (!gifFile || busy) return;
    if (typeof ImageDecoder === 'undefined') {
      setStatus('Animated GIF decoding is not supported by this browser yet. Video-to-GIF conversion still works; try this optimizer in a browser with the WebCodecs ImageDecoder API.');
      return;
    }
    setBusy(true); resetOutput(); setProgress(0, 'Reading GIF…');
    let decoder;
    try {
      decoder = new ImageDecoder({ data: await gifFile.arrayBuffer(), type: 'image/gif' });
      await decoder.tracks.ready;
      const track = decoder.tracks.selectedTrack;
      const count = track?.frameCount || 0;
      if (!count) throw new Error('No animated frames were found in this GIF.');
      if (count > 180) throw new Error('This GIF has ' + count + ' frames. The optimizer currently supports up to 180 frames so it can keep memory use safe; use a shorter GIF.');
      const requestedWidth = Number($('gifOptimizeWidth').value) || 0;
      const frames = [];
      let width = 0, height = 0, fpsTotal = 0;
      for (let i = 0; i < count; i++) {
        const decoded = await decoder.decode({ frameIndex: i });
        const image = decoded.image;
        if (!width) {
          const dims = targetDimensions(image.displayWidth || image.codedWidth, image.displayHeight || image.codedHeight, requestedWidth);
          width = dims.width; height = dims.height;
          if (count * width * height > 18000000) throw new Error('This GIF is too large to optimize safely in one pass. Choose a smaller original GIF.');
          canvas.width = width; canvas.height = height;
        }
        context.clearRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        const duration = Math.max(20, Math.min(1000, (image.duration || 100000) / 1000));
        fpsTotal += duration;
        frames.push({ data: context.getImageData(0, 0, width, height).data, delay: Math.max(2, Math.round(duration / 10)) });
        image.close?.();
        setProgress((i + 1) / count * 82, 'Optimizing frame ' + (i + 1) + ' / ' + count);
      }
      const averageFps = Math.max(1, Math.min(50, 1000 / (fpsTotal / frames.length)));
      finishGif(frames, width, height, averageFps, safeName(gifFile.name) + '-optimized', Number($('gifOptimizeColors').value) || 8);
      const savings = (1 - outputBlob.size / gifFile.size) * 100;
      $('videoToolOutputInfo').textContent += ' · ' + (savings >= 0 ? savings.toFixed(1) + '% smaller' : Math.abs(savings).toFixed(1) + '% larger');
      setStatus(savings >= 0 ? 'Optimized GIF is ' + savings.toFixed(1) + '% smaller.' : 'The re-encoded GIF is ' + Math.abs(savings).toFixed(1) + '% larger. Try fewer colors or a smaller width.');
    } catch (error) { setStatus(error?.message || 'GIF optimization failed.'); setProgress(0, 'Not completed'); }
    finally { decoder?.close?.(); setBusy(false); $('gifOptimizeRun').disabled = !gifFile; }
  });
  $('videoToolReset').addEventListener('click', () => {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    sourceUrl = null; sourceFile = null; video.removeAttribute('src'); video.load();
    video.classList.add('hidden'); $('videoToolEmpty').classList.remove('hidden');
    $('videoToolFileName').textContent = 'No video selected'; $('videoToolDuration').textContent = '—';
    resetOutput(); setProgress(0, 'Ready'); setStatus('Choose a local video to begin.');
  });
  window.addEventListener('pagehide', () => { if (sourceUrl) URL.revokeObjectURL(sourceUrl); if (outputUrl) URL.revokeObjectURL(outputUrl); if (gifSourceUrl) URL.revokeObjectURL(gifSourceUrl); });
}
