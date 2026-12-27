import { readFileSync } from 'node:fs';

// Cold install and build each peaked near 250 MiB in testing. Leave headroom for
// child processes and the running site. Cache hits and prebuilt starts skip this.
export function checkHeadroom(stage, available = availableMiB(), minimum = Number(process.env.LEXISTEP_MIN_FREE_MIB ?? 384)) {
  if (!Number.isFinite(minimum) || minimum < 0) throw new Error('LEXISTEP_MIN_FREE_MIB 应为非负数。');
  if (available < minimum) {
    throw new Error(`${stage}前可用内存仅 ${available} MiB，低于部署保护值 ${minimum} MiB。已停止本次部署，请改用预构建包或释放内存。`);
  }
}

function availableMiB() {
  if (process.platform !== 'linux') return Infinity;
  let bytes = process.availableMemory();
  try {
    const kb = readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)/m)?.[1];
    if (kb) bytes = Math.min(bytes, Number(kb) * 1024);
  } catch { /* Some containers don't mount /proc. */ }
  return Math.floor(bytes / 1024 ** 2);
}
