(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const video = $('cam');
  const view = $('view');
  const vctx = view.getContext('2d', { alpha: false });
  const stage = $('stage');
  const frame = $('frame');
  const recBtn = $('rec');
  const flashBtn = $('flash');
  const statusText = $('statusText');
  const zoomFill = $('zoomFill');
  const review = $('review');
  const reviewVideo = $('reviewVideo');
  const msg = $('msg');
  const msgText = $('msgText');

  /* ------------------------------------------------------------------
     Prevent iOS page behaviours (pinch zoom, rubber banding, menus)
  ------------------------------------------------------------------ */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((ev) =>
    document.addEventListener(ev, (e) => e.preventDefault(), { passive: false })
  );
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.target && e.target.closest && e.target.closest('#review')) return;
      e.preventDefault();
    },
    { passive: false }
  );
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  /* ------------------------------------------------------------------
     State
  ------------------------------------------------------------------ */
  const MAX_ZOOM = 8;
  const S = { zoom: 1, vel: 0, dir: 0, hold: 0 };

  let W = 640, H = 480;            // output size (4:3 landscape / 3:4 portrait)
  let LW = 384, LH = 288;          // low-res "sensor" buffer for softness
  let GW = 64, GH = 48;            // tiny buffer for bloom
  let lo, lctx, glow, gctx, tmp, tctx;
  let scanLayer, vigLayer, noiseTiles = [];

  let stream = null;
  let audioOut = null;             // processed audio track
  let actx = null;
  let recorder = null;
  let chunks = [];
  let recording = false;
  let lastBlob = null;
  let lastUrl = null;
  let torchOn = false;
  let wakeLock = null;
  let lastDraw = 0;
  let lastZoomPct = -1;

  /* ------------------------------------------------------------------
     Look buffers
  ------------------------------------------------------------------ */
  function mkCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function makeNoise(w, h) {
    const c = mkCanvas(w, h);
    const x = c.getContext('2d');
    const id = x.createImageData(w, h);
    const d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = 128 + (Math.random() + Math.random() - 1) * 120;
      d[i] = v + (Math.random() - 0.5) * 26;
      d[i + 1] = v + (Math.random() - 0.5) * 26;
      d[i + 2] = v + (Math.random() - 0.5) * 26;
      d[i + 3] = 255;
    }
    x.putImageData(id, 0, 0);
    return c;
  }

  function buildBuffers() {
    view.width = W;
    view.height = H;
    LW = Math.round(W * 0.6);
    LH = Math.round(H * 0.6);
    GW = Math.max(16, Math.round(W / 10));
    GH = Math.max(16, Math.round(H / 10));

    lo = mkCanvas(LW, LH); lctx = lo.getContext('2d', { alpha: false });
    glow = mkCanvas(GW, GH); gctx = glow.getContext('2d', { alpha: false });
    tmp = mkCanvas(W, H); tctx = tmp.getContext('2d', { alpha: false });

    // interlace-style scanlines
    scanLayer = mkCanvas(W, H);
    const s = scanLayer.getContext('2d');
    s.fillStyle = 'rgba(0,0,0,0.15)';
    for (let y = 0; y < H; y += 2) s.fillRect(0, y, W, 1);

    // vignette
    vigLayer = mkCanvas(W, H);
    const v = vigLayer.getContext('2d');
    const g = v.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.hypot(W, H) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    v.fillStyle = g;
    v.fillRect(0, 0, W, H);

    // chunky grain tiles
    const nw = Math.round(W / 3), nh = Math.round(H / 3);
    noiseTiles = [];
    for (let i = 0; i < 5; i++) noiseTiles.push(makeNoise(nw, nh));
  }

  function layout() {
    const r = stage.getBoundingClientRect();
    const cs = getComputedStyle(stage);
    const pw = r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ph = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (pw <= 0 || ph <= 0) return;
    const a = W / H;
    let w = pw, h = pw / a;
    if (h > ph) { h = ph; w = ph * a; }
    frame.style.width = Math.floor(w) + 'px';
    frame.style.height = Math.floor(h) + 'px';
  }

  function applyOrientation(force) {
    if (!recording) {
      const land = window.innerWidth > window.innerHeight;
      const nw = land ? 640 : 480;
      if (force || nw !== W) {
        W = nw;
        H = land ? 480 : 640;
        buildBuffers();
      }
    }
    layout();
  }

  /* ------------------------------------------------------------------
     Render loop: camera -> soft low-res -> 2000s handycam look
  ------------------------------------------------------------------ */
  function render(now) {
    requestAnimationFrame(render);
    if (now - lastDraw < 28) return;           // ~30 fps
    const dt = Math.min(0.1, (now - lastDraw) / 1000);
    lastDraw = now;

    updateZoom(dt);

    if (!review.hidden) return;                // pause drawing behind review screen
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) return;

    // cover-crop to output aspect, then apply zoom
    const ta = W / H, va = vw / vh;
    let cw, ch;
    if (va > ta) { ch = vh; cw = vh * ta; } else { cw = vw; ch = vw / ta; }
    cw /= S.zoom; ch /= S.zoom;
    const sx = (vw - cw) / 2, sy = (vh - ch) / 2;

    lctx.imageSmoothingEnabled = true;
    lctx.drawImage(video, sx, sy, cw, ch, 0, 0, LW, LH);

    const c = vctx;
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.imageSmoothingEnabled = true;
    c.drawImage(lo, 0, 0, W, H);               // upscale = soft, low-res feel

    // snapshot for blends
    tctx.drawImage(view, 0, 0);

    // contrast + saturation punch (camcorder video is contrasty)
    c.globalCompositeOperation = 'overlay';
    c.globalAlpha = 0.42;
    c.drawImage(tmp, 0, 0);

    // highlight bloom
    gctx.drawImage(view, 0, 0, GW, GH);
    c.globalCompositeOperation = 'screen';
    c.globalAlpha = 0.26;
    c.drawImage(glow, 0, 0, W, H);

    // horizontal colour smear / ghosting
    c.globalAlpha = 0.14;
    c.drawImage(tmp, 3, 0);

    // warm cast
    c.globalCompositeOperation = 'multiply';
    c.globalAlpha = 1;
    c.fillStyle = 'rgb(255,247,236)';
    c.fillRect(0, 0, W, H);

    // lifted, faded blacks
    c.globalCompositeOperation = 'lighten';
    c.globalAlpha = 0.9;
    c.fillStyle = 'rgb(28,25,34)';
    c.fillRect(0, 0, W, H);

    // grain
    c.globalCompositeOperation = 'overlay';
    c.globalAlpha = 0.28;
    c.imageSmoothingEnabled = false;
    c.drawImage(noiseTiles[(Math.random() * noiseTiles.length) | 0], 0, 0, W, H);
    c.imageSmoothingEnabled = true;

    // scanlines + vignette
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.drawImage(scanLayer, 0, 0);
    c.drawImage(vigLayer, 0, 0);
  }

  /* ------------------------------------------------------------------
     Zoom: motorised W/T rocker feel (slow start, ramps up, eases off)
  ------------------------------------------------------------------ */
  function updateZoom(dt) {
    if (S.dir !== 0) S.hold += dt; else S.hold = 0;
    const base = Math.log(MAX_ZOOM) / 3.2;
    const maxV = base * (0.3 + 0.7 * Math.min(1, S.hold / 1.4));
    const target = S.dir * maxV;
    S.vel += (target - S.vel) * Math.min(1, dt * 7);
    if (S.dir === 0 && Math.abs(S.vel) < 0.003) S.vel = 0;
    let z = S.zoom * Math.exp(S.vel * dt);
    if (z >= MAX_ZOOM) { z = MAX_ZOOM; if (S.vel > 0) S.vel = 0; }
    if (z <= 1) { z = 1; if (S.vel < 0) S.vel = 0; }
    S.zoom = z;
    const pct = Math.round((Math.log(z) / Math.log(MAX_ZOOM)) * 100);
    if (pct !== lastZoomPct) {
      lastZoomPct = pct;
      zoomFill.style.width = pct + '%';
    }
  }

  function bindHold(btn, dir) {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      S.dir = dir;
      btn.classList.add('down');
    });
    const up = () => {
      if (S.dir === dir) S.dir = 0;
      btn.classList.remove('down');
    };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => btn.addEventListener(ev, up));
  }
  bindHold($('zoomIn'), 1);
  bindHold($('zoomOut'), -1);

  // pinch to zoom on the viewfinder too
  let pinchD = 0, pinchZ = 1;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  frame.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) { pinchD = dist(e.touches); pinchZ = S.zoom; }
  }, { passive: true });
  frame.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchD) {
      e.preventDefault();
      S.zoom = Math.min(MAX_ZOOM, Math.max(1, pinchZ * (dist(e.touches) / pinchD)));
      S.vel = 0;
    }
  }, { passive: false });
  frame.addEventListener('touchend', () => { pinchD = 0; }, { passive: true });

  /* ------------------------------------------------------------------
     Camera
  ------------------------------------------------------------------ */
  function showMsg(text, btnLabel) {
    msgText.textContent = text;
    $('msgBtn').textContent = btnLabel || 'Try again';
    msg.hidden = false;
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    audioOut = null;
  }

  async function startCamera() {
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showMsg('This browser cannot access the camera. Open the app in Safari over https.', 'OK');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
      });
    } catch (e) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });
      } catch (e2) {
        showMsg('Camera access was blocked. Allow camera and microphone for this app in Settings, then tap below.', 'Allow camera');
        return;
      }
    }
    video.srcObject = stream;
    try { await video.play(); } catch (_) {}
    msg.hidden = true;
    setupTorch();
  }
  $('msgBtn').addEventListener('click', () => { msg.hidden = true; startCamera(); });

  function setupTorch() {
    let ok = false;
    try {
      const t = stream.getVideoTracks()[0];
      ok = !!(t && t.getCapabilities && t.getCapabilities().torch);
    } catch (_) {}
    torchOn = false;
    flashBtn.classList.remove('on');
    flashBtn.hidden = !ok;   // only shown on devices that expose a flash/torch to the web
  }

  flashBtn.addEventListener('click', async () => {
    if (!stream) return;
    const t = stream.getVideoTracks()[0];
    torchOn = !torchOn;
    try {
      await t.applyConstraints({ advanced: [{ torch: torchOn }] });
    } catch (_) {
      torchOn = false;
    }
    flashBtn.classList.toggle('on', torchOn);
  });

  /* ------------------------------------------------------------------
     Audio: slightly dull, compressed, a touch of tape hiss
  ------------------------------------------------------------------ */
  function getAudioTrack() {
    if (!stream) return null;
    const tracks = stream.getAudioTracks();
    if (!tracks.length) return null;
    if (audioOut) return audioOut;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      actx = actx || new AC();
      if (actx.state === 'suspended') actx.resume();
      const src = actx.createMediaStreamSource(new MediaStream(tracks));
      const hp = actx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 130;
      const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 8500;
      const comp = actx.createDynamicsCompressor();
      const dest = actx.createMediaStreamDestination();
      src.connect(hp); hp.connect(lp); lp.connect(comp); comp.connect(dest);

      const nb = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
      const nd = nb.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      const ns = actx.createBufferSource(); ns.buffer = nb; ns.loop = true;
      const ng = actx.createGain(); ng.gain.value = 0.004;
      const nl = actx.createBiquadFilter(); nl.type = 'lowpass'; nl.frequency.value = 6000;
      ns.connect(ng); ng.connect(nl); nl.connect(dest);
      ns.start();

      audioOut = dest.stream.getAudioTracks()[0];
      return audioOut;
    } catch (_) {
      return tracks[0];
    }
  }

  /* ------------------------------------------------------------------
     Recording
  ------------------------------------------------------------------ */
  const MIMES = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    return MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  }

  function setRecUi(on) {
    recBtn.classList.toggle('on', on);
    frame.classList.toggle('recording', on);
    statusText.textContent = on ? 'REC' : 'STBY';
  }

  async function startRec() {
    if (!stream || recording) return;
    if (!window.MediaRecorder) {
      showMsg('Recording is not supported on this version of iOS. Update to iOS 14.3 or newer.', 'OK');
      return;
    }
    const out = view.captureStream(30);
    const at = getAudioTrack();
    if (at) out.addTrack(at);

    const mime = pickMime();
    let rec;
    try {
      const opts = { videoBitsPerSecond: 3500000, audioBitsPerSecond: 96000 };
      if (mime) opts.mimeType = mime;
      rec = new MediaRecorder(out, opts);
    } catch (_) {
      try { rec = new MediaRecorder(out); } catch (e2) {
        showMsg('This browser could not start recording.', 'OK');
        return;
      }
    }
    chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = () => finishRec(rec.mimeType || mime || 'video/mp4');
    rec.start();
    recorder = rec;
    recording = true;
    setRecUi(true);
    keepAwake();
  }

  function stopRec() {
    if (!recording || !recorder) return;
    try { recorder.stop(); } catch (_) { finishRec(recorder.mimeType || 'video/mp4'); }
  }

  function finishRec(type) {
    recording = false;
    setRecUi(false);
    const blob = new Blob(chunks, { type: type.split(';')[0] || 'video/mp4' });
    chunks = [];
    recorder = null;
    if (blob.size < 2000) { applyOrientation(); return; }
    lastBlob = blob;
    lastUrl = URL.createObjectURL(blob);
    reviewVideo.src = lastUrl;
    review.hidden = false;
    reviewVideo.play().catch(() => {});
  }

  recBtn.addEventListener('click', () => (recording ? stopRec() : startRec()));

  /* ------------------------------------------------------------------
     Save / discard
  ------------------------------------------------------------------ */
  function closeReview() {
    reviewVideo.pause();
    reviewVideo.removeAttribute('src');
    reviewVideo.load();
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = null;
    lastBlob = null;
    review.hidden = true;
    applyOrientation();
  }

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  $('discard').addEventListener('click', closeReview);

  $('save').addEventListener('click', async () => {
    if (!lastBlob) return;
    const ext = lastBlob.type.includes('mp4') ? 'mp4' : 'webm';
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const name = `cam-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
    const file = new File([lastBlob], name, { type: lastBlob.type });

    // On iPhone the share sheet has "Save Video" which puts it in the camera roll.
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        closeReview();
      } catch (e) {
        if (e && e.name !== 'AbortError') { download(lastBlob, name); closeReview(); }
        // AbortError = they closed the sheet; stay on the review screen
      }
      return;
    }
    download(lastBlob, name);
    closeReview();
  });

  /* ------------------------------------------------------------------
     Keep screen awake, handle app switching
  ------------------------------------------------------------------ */
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (recording) stopRec();
    } else {
      keepAwake();
      const live = stream && stream.getVideoTracks().some((t) => t.readyState === 'live');
      if (!live) startCamera();
      else video.play().catch(() => {});
      applyOrientation();
    }
  });

  /* ------------------------------------------------------------------
     Boot
  ------------------------------------------------------------------ */
  window.addEventListener('resize', () => applyOrientation());
  window.addEventListener('orientationchange', () => {
    setTimeout(applyOrientation, 120);
    setTimeout(applyOrientation, 450);
  });
  if ('ResizeObserver' in window) new ResizeObserver(layout).observe(stage);

  applyOrientation(true);
  keepAwake();
  startCamera();
  requestAnimationFrame(render);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
})();
