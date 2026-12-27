export function micUnavailable() {
  if (!window.isSecureContext) return '录音需要 HTTPS 或本机 localhost。';
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return '当前浏览器不支持麦克风录音。';
  return '';
}

export function microphoneError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return '未获麦克风权限，请在网站设置中允许录音。';
    if (error.name === 'NotFoundError') return '没有找到麦克风，请连接后重试。';
  }
  return '无法使用麦克风，请检查设备是否可用。';
}

export async function startRecording(signal: AbortSignal, ended: (audio: Blob | undefined, interrupted: boolean) => void) {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let released = false;
  function release() {
    if (released) return;
    released = true;
    stream.getTracks().forEach(track => track.stop());
  }
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 48000 });
    const chunks: Blob[] = [];
    let requestedStop = false;
    let settled = false;
    function settle(failed: boolean) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', stop);
      release();
      if (signal.aborted) return;
      const audio = !failed && chunks.length ? new Blob(chunks, { type: chunks[0].type || recorder.mimeType }) : undefined;
      ended(audio, failed || !requestedStop);
    }
    function stop() {
      if (settled || requestedStop) return;
      try {
        // An interrupted recorder may already be inactive while its final
        // data and stop events are still queued behind the timer callback.
        if (recorder.state !== 'inactive') {
          requestedStop = true;
          recorder.stop();
        }
      } catch {
        settle(true);
      } finally {
        release();
      }
    }
    recorder.ondataavailable = event => {
      if (!settled && event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => settle(true);
    recorder.onstop = () => settle(false);
    recorder.start();
    signal.addEventListener('abort', stop, { once: true });
    return stop;
  } catch (error) {
    release();
    throw error;
  }
}
