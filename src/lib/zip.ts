export type ZipEntry = { name: string; bytes: Uint8Array<ArrayBuffer> };

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

async function crc32(bytes: Uint8Array, signal?: AbortSignal) {
  let crc = 0xffffffff;
  const chunkSize = 2 * 1024 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    signal?.throwIfAborted();
    const end = Math.min(offset + chunkSize, bytes.length);
    for (let index = offset; index < end; index++) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    // Yield while hashing large images so the download spinner and canvas stay responsive.
    if (end < bytes.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Store already-compressed image files in a standard UTF-8 ZIP without recompressing them. */
export async function createZip(entries: ZipEntry[], signal?: AbortSignal): Promise<Blob> {
  if (!entries.length || entries.length > 0xffff) throw new Error('没有可打包的图片。');
  const local: BlobPart[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >>> 1);
  const dosDate = ((Math.max(1980, Math.min(2107, now.getFullYear())) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  let offset = 0;
  let directorySize = 0;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const name = new TextEncoder().encode(entry.name);
    if (name.length > 0xffff || offset + entry.bytes.length + name.length + 30 > 0xffffffff) throw new Error('图片体积过大，无法打包下载。');
    const crc = await crc32(entry.bytes, signal);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(10, dosTime, true);
    view.setUint16(12, dosDate, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, entry.bytes.length, true);
    view.setUint32(22, entry.bytes.length, true);
    view.setUint16(26, name.length, true);
    header.set(name, 30);
    local.push(header, entry.bytes);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    central.set(header.subarray(6, 28), 8);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);
    directory.push(central);
    directorySize += central.length;
    offset += header.length + entry.bytes.length;
  }
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  signal?.throwIfAborted();
  return new Blob([...local, ...directory, end], { type: 'application/zip' });
}
