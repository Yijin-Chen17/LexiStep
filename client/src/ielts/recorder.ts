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

export async function startRecording(signal: AbortSignal, ended: (audio?: Blob) => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach(track => track.stop());
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 48000 });
    const chunks: Blob[] = [];
    let failed = false;
    function stop() {
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    }
    recorder.ondataavailable = event => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => {
      failed = true;
      stop();
    };
    recorder.onstop = () => {
      release();
      signal.removeEventListener('abort', stop);
      if (!signal.aborted) ended(!failed && chunks.length
        ? new Blob(chunks, { type: chunks[0].type || recorder.mimeType }) : undefined);
    };
    recorder.start();
    signal.addEventListener('abort', stop, { once: true });
    return stop;
  } catch (error) {
    release();
    throw error;
  }
}
