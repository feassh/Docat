/**
 * Minimal, standards-compliant UTF-8 ZIP archive builder (STORE method 0, CRC-32, UTF-8 flag 0x0800).
 * Zero Node-only dependencies — works natively in Cloudflare Workers, Node.js, and Browsers.
 */

export interface ZipEntryInput {
  path: string;
  data: Uint8Array | string;
  lastModified?: Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export function createZipArchive(entries: ZipEntryInput[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBytes = enc.encode(cleanPath);
    const dataBytes = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const checksum = crc32(dataBytes);
    const { dosTime, dosDate } = toDosTimeDate(entry.lastModified ?? new Date());

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true);         // Version needed (2.0)
    lv.setUint16(6, 0x0800, true);     // General purpose bit flag: UTF-8 filename
    lv.setUint16(8, 0, true);          // Compression method: 0 (STORE)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true); // Compressed size
    lv.setUint32(22, dataBytes.length, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);         // Extra field length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central file header signature
    cv.setUint16(4, 20, true);         // Version made by
    cv.setUint16(6, 20, true);         // Version needed
    cv.setUint16(8, 0x0800, true);     // UTF-8 flag
    cv.setUint16(10, 0, true);         // Method: STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);         // Extra length
    cv.setUint16(32, 0, true);         // Comment length
    cv.setUint16(34, 0, true);         // Disk number start
    cv.setUint16(36, 0, true);         // Internal attributes
    cv.setUint32(38, 0, true);         // External attributes
    cv.setUint32(42, offset, true);    // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((acc, p) => acc + p.length, 0);

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const output = new Uint8Array(new ArrayBuffer(totalSize));
  let pos = 0;
  for (const p of localParts) {
    output.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    output.set(p, pos);
    pos += p.length;
  }
  output.set(eocd, pos);
  return output;
}

export interface ParsedZipEntry {
  path: string;
  data: Uint8Array;
  isDirectory: boolean;
}

export interface ParseZipOptions {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
  maxSingleEntryBytes?: number;
}

function sanitizeZipEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0) return null;
  if (segments.some((s) => s === '..')) return null;
  return segments.join('/');
}

async function inflateRawWithLimit(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持 DecompressionStream，无法解压 Deflate ZIP');
  }

  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(new ArrayBuffer(compressed.byteLength));
  copy.set(compressed);
  const writePromise = writer.write(copy).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error('ZIP 条目解压体积超出安全上限');
        }
        chunks.push(value);
      }
    }
  } finally {
    await writePromise.catch(() => {});
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Pure Web Standards ZIP archive reader supporting STORE (0) and DEFLATE (8).
 * Guards against ZIP-slip path traversal, ZIP bombs, and CRC-32 corruption.
 */
export async function parseZipArchive(
  input: Uint8Array | ArrayBuffer,
  options: ParseZipOptions = {},
): Promise<ParsedZipEntry[]> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const maxEntries = options.maxEntries ?? 1000;
  const maxTotalBytes = options.maxTotalUncompressedBytes ?? 80 * 1024 * 1024;
  const maxSingleBytes = options.maxSingleEntryBytes ?? 20 * 1024 * 1024;

  if (bytes.byteLength < 22) {
    throw new Error('无效的 ZIP 文件（文件过小）');
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD) scanning backwards
  const minEocdOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocdOffset; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    throw new Error('无效的 ZIP 文件（缺少中央目录结束记录）');
  }

  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const centralSize = dv.getUint32(eocdOffset + 12, true);
  const centralOffset = dv.getUint32(eocdOffset + 16, true);

  if (totalEntries > maxEntries) {
    throw new Error(`ZIP 文件包含过多条目（最多支持 ${maxEntries} 个文件）`);
  }
  if (centralOffset + centralSize > bytes.byteLength) {
    throw new Error('ZIP 中央目录偏移越界，文件可能已损坏');
  }

  const dec = new TextDecoder('utf-8', { fatal: false });
  const entries: ParsedZipEntry[] = [];
  let cursor = centralOffset;
  let cumulativeUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > bytes.byteLength || dv.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('ZIP 中央目录格式损坏');
    }

    const flags = dv.getUint16(cursor + 8, true);
    const method = dv.getUint16(cursor + 10, true);
    const expectedCrc = dv.getUint32(cursor + 16, true);
    const compressedSize = dv.getUint32(cursor + 20, true);
    const uncompressedSize = dv.getUint32(cursor + 24, true);
    const nameLen = dv.getUint16(cursor + 28, true);
    const extraLen = dv.getUint16(cursor + 30, true);
    const commentLen = dv.getUint16(cursor + 32, true);
    const localHeaderOffset = dv.getUint32(cursor + 42, true);

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const rawName = dec.decode(nameBytes);
    cursor += 46 + nameLen + extraLen + commentLen;

    // Encrypted entries are not supported
    if ((flags & 0x0001) !== 0) {
      throw new Error(`暂不支持加密 ZIP 条目: ${rawName}`);
    }

    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
    const cleanPath = sanitizeZipEntryPath(rawName);
    if (!cleanPath) continue;

    if (isDirectory) {
      entries.push({ path: cleanPath, data: new Uint8Array(0), isDirectory: true });
      continue;
    }

    if (uncompressedSize > maxSingleBytes) {
      throw new Error(`ZIP 内单个文件过大（${cleanPath}），上限为 ${Math.round(maxSingleBytes / 1024 / 1024)} MB`);
    }
    cumulativeUncompressed += uncompressedSize;
    if (cumulativeUncompressed > maxTotalBytes) {
      throw new Error(`ZIP 解压总大小超过上限（${Math.round(maxTotalBytes / 1024 / 1024)} MB）`);
    }

    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      dv.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new Error(`ZIP 本地文件头损坏: ${cleanPath}`);
    }

    const localNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > bytes.byteLength) {
      throw new Error(`ZIP 文件数据截断: ${cleanPath}`);
    }

    const rawSlice = bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      data = rawSlice.slice();
    } else if (method === 8) {
      data = await inflateRawWithLimit(rawSlice, maxSingleBytes);
    } else {
      throw new Error(`不支持的 ZIP 压缩算法 (${method}): ${cleanPath}`);
    }

    if (crc32(data) !== expectedCrc) {
      throw new Error(`ZIP 文件 CRC-32 校验失败: ${cleanPath}`);
    }

    entries.push({ path: cleanPath, data, isDirectory: false });
  }

  return entries;
}
