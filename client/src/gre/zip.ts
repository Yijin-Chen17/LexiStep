import { BANK_LIMITS } from '../../../shared/gre-bank.ts';

const signature = { local: 0x04034b50, entry: 0x02014b50, end: 0x06054b50 };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, number) => {
  for (let bit = 0; bit < 8; bit += 1) number = number & 1 ? 0xedb88320 ^ (number >>> 1) : number >>> 1;
  return number;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function allowed(path: string) {
  return path === 'bank.json' || path === 'report.json' || /^assets\/[a-z\d][a-z\d_-]{0,95}\.(png|jpg|webp)$/i.test(path);
}

function check(condition: unknown, message = 'ZIP 内容不完整或格式不受支持。'): asserts condition {
  if (!condition) throw new Error(message);
}

function header(length: number, entries: readonly [offset: number, size: 2 | 4, value: number][]) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  for (const [offset, size, value] of entries) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
  }
  return bytes;
}

export function makeZip(files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>) {
  check(files.size <= BANK_LIMITS.entries && files.has('bank.json'), '题包文件数量无效或缺少 bank.json。');
  const local = [];
  const directory = [];
  let offset = 0;
  let directoryBytes = 0;
  for (const [key, bytes] of files) {
    check(allowed(key) && bytes instanceof Uint8Array, '题包文件路径或内容无效。');
    check(bytes.length <= (key.startsWith('assets/') ? BANK_LIMITS.asset : BANK_LIMITS.manifest), `文件 ${key} 超出大小限制。`);
    const name = encoder.encode(key);
    const crc = crc32(bytes);
    local.push(header(30, [[0, 4, signature.local], [4, 2, 20], [6, 2, 0x800], [12, 2, 33],
      [14, 4, crc], [18, 4, bytes.length], [22, 4, bytes.length], [26, 2, name.length]]), name, bytes);
    directory.push(header(46, [[0, 4, signature.entry], [4, 2, 20], [6, 2, 20], [8, 2, 0x800], [14, 2, 33],
      [16, 4, crc], [20, 4, bytes.length], [24, 4, bytes.length], [28, 2, name.length], [42, 4, offset]]), name);
    offset += 30 + name.length + bytes.length;
    directoryBytes += 46 + name.length;
    check(offset + directoryBytes + 22 <= BANK_LIMITS.archive, 'ZIP 大小超过限制，请分批导出。');
  }
  const end = header(22, [[0, 4, signature.end], [8, 2, files.size], [10, 2, files.size], [12, 4, directoryBytes], [16, 4, offset]]);
  return new Blob([...local, ...directory, end], { type: 'application/zip' });
}

async function inflate(source: Uint8Array<ArrayBuffer>, size: number) {
  const reader = new Blob([source]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const result = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) {
        await reader.cancel();
        throw new Error('ZIP 解压尺寸与目录记录不一致。');
      }
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  check(offset === size);
  return result;
}

export async function readZip(blob: Blob) {
  check(blob.size >= 22 && blob.size <= BANK_LIMITS.archive, 'ZIP 文件为空或超出大小限制。');
  const data = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(data.buffer);
  const short = (offset: number) => view.getUint16(offset, true);
  const long = (offset: number) => view.getUint32(offset, true);
  let end = data.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (long(end) !== signature.end || end + 22 + short(end + 20) !== data.length)) end -= 1;
  check(end >= earliest && short(end + 4) === 0 && short(end + 6) === 0);
  const count = short(end + 10);
  const start = long(end + 16);
  check(short(end + 8) === count && count <= BANK_LIMITS.entries && start + long(end + 12) === end);

  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let cursor = start;
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    check(cursor + 46 <= end && long(cursor) === signature.entry);
    const flags = short(cursor + 8);
    const method = short(cursor + 10);
    const checksum = long(cursor + 16);
    const compressed = long(cursor + 20);
    const length = long(cursor + 24);
    const nameLength = short(cursor + 28);
    const local = long(cursor + 42);
    const next = cursor + 46 + nameLength + short(cursor + 30) + short(cursor + 32);
    check(next <= end && local + 30 <= start && long(local) === signature.local &&
      !(flags & ~0x80e) && short(local + 6) === flags && short(local + 8) === method && [0, 8].includes(method));
    const name = decoder.decode(data.subarray(cursor + 46, cursor + 46 + nameLength));
    const content = local + 30 + short(local + 26) + short(local + 28);
    check(content + compressed <= start && short(local + 26) === nameLength &&
      decoder.decode(data.subarray(local + 30, local + 30 + nameLength)) === name);
    cursor = next;
    if (name === 'assets/' && length === 0 && checksum === 0 && (compressed === 0 || (method === 8 && compressed === 2))) continue;
    check(allowed(name) && !files.has(name), `ZIP 内的路径无效或重复：${name}`);
    total += length;
    check(total <= BANK_LIMITS.total && length <= (name.startsWith('assets/') ? BANK_LIMITS.asset : BANK_LIMITS.manifest), 'ZIP 解压内容超过限制。');
    const source = data.subarray(content, content + compressed);
    if (method === 0) check(compressed === length);
    const bytes = method === 0 ? source : await inflate(source, length);
    check(crc32(bytes) === checksum, `文件 ${name} 校验失败。`);
    files.set(name, bytes);
  }
  check(cursor === end && files.has('bank.json'), 'ZIP 缺少有效的 bank.json。');
  return files;
}
