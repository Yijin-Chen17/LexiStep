import type { BankAsset, GreBank } from '../../../shared/gre-bank.ts';
import { BANK_LIMITS, validateBank } from '../../../shared/gre-bank.ts';
import { makeZip, readZip } from './zip.ts';

function isImage(bytes: Uint8Array, type: BankAsset['media_type']) {
  if (type === 'image/png') {
    if (bytes.length < 45 || ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((byte, index) => bytes[index] === byte)) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 && width * height <= 16_000_000 && view.getUint32(bytes.length - 8) === 0x49454e44;
  }
  if (type === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return type === 'image/webp' && bytes.length >= 16 && new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' &&
    new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP';
}

export async function readBundle(file: Blob) {
  const contents = await readZip(file);
  let data: unknown;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents.get('bank.json'))); }
  catch { throw new Error('题包的 bank.json 不是有效的 UTF-8 JSON。'); }
  const bank = validateBank(data);
  const assets = new Map<string, Blob>();
  for (const asset of bank.assets) {
    const bytes = contents.get(asset.path);
    if (!bytes || !isImage(bytes, asset.media_type)) throw new Error(`缺少图片或图片格式无效：${asset.path}`);
    const blob = new Blob([bytes], { type: asset.media_type });
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(blob);
        const validSize = bitmap.width * bitmap.height <= 16_000_000;
        bitmap.close();
        if (!validSize) throw new Error();
      } catch {
        throw new Error(`图片无法读取或尺寸过大：${asset.path}`);
      }
    }
    assets.set(asset.id, blob);
  }
  return { bank, assets };
}

export async function writeBundle(bank: GreBank, blobs: ReadonlyMap<string, Blob>, report?: unknown) {
  validateBank(bank);
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2));
  const files = new Map([['bank.json', json(bank)]]);
  for (const asset of bank.assets) {
    const blob = blobs.get(asset.id);
    if (!blob || blob.size > BANK_LIMITS.asset) throw new Error(`图片缺失或过大：${asset.path}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!isImage(bytes, asset.media_type)) throw new Error(`图片格式无效：${asset.path}`);
    files.set(asset.path, bytes);
  }
  if (report) files.set('report.json', json(report));
  return makeZip(files);
}
