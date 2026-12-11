/**
 * Probebau für P3 (Spec §14.5): prüft im Debug-Panel, ob getDisplayMedia und Bild-im-Bild in dieser Umgebung
 * (Browser, WebView2, WKWebView) gehen. Rein lokal, es wird nichts gesendet.
 */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function initScreenProbe(): void {
  const start = $<HTMLButtonElement>('debug-screen');
  const stop = $<HTMLButtonElement>('debug-screen-stop');
  const pip = $<HTMLButtonElement>('debug-screen-pip');
  const video = $<HTMLVideoElement>('debug-screen-video');
  const out = $('debug-screen-result');
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastFrames = 0;

  const env = () => {
    const md = navigator.mediaDevices;
    return [
      `getDisplayMedia: ${typeof md?.getDisplayMedia === 'function' ? 'vorhanden' : 'fehlt'}`,
      `Bild-im-Bild: ${document.pictureInPictureEnabled ? 'vorhanden' : 'fehlt'}`,
      navigator.userAgent,
    ];
  };
  const show = (lines: string[]) => (out.textContent = lines.join('\n'));
  const end = (why: string) => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    stop.hidden = pip.hidden = true;
    start.hidden = false;
    show([why, ...env()]);
  };
  const report = () => {
    const track = stream?.getVideoTracks()[0];
    if (!track) return;
    const s = track.getSettings() as MediaTrackSettings & { displaySurface?: string };
    const frames = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    const fps = frames - lastFrames;
    lastFrames = frames;
    show([
      `läuft: ${s.width ?? '?'}×${s.height ?? '?'} angefordert ${s.frameRate ?? '?'} fps, dargestellt ${fps} fps`,
      `Quelle: ${s.displaySurface ?? 'n. v.'} · Element ${video.videoWidth}×${video.videoHeight}`,
      ...env(),
    ]);
  };

  show(env());
  start.onclick = async () => {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false });
    } catch (e) {
      const err = e as Error;
      end(`Fehler: ${err.name ?? 'unbekannt'}: ${err.message ?? String(e)}`);
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (track) track.onended = () => end('beendet (vom System oder Browser)');
    video.srcObject = stream;
    video.hidden = false;
    start.hidden = true;
    stop.hidden = false;
    pip.hidden = !document.pictureInPictureEnabled;
    await video.play().catch(() => {});
    lastFrames = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    report();
    timer = setInterval(report, 1000);
  };
  stop.onclick = () => end('beendet');
  pip.onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch (e) {
      const err = e as Error;
      show([`Bild-im-Bild-Fehler: ${err.name}: ${err.message}`, ...env()]);
    }
  };
}
