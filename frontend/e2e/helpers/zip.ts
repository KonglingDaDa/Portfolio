import assert from 'node:assert/strict';
import { inflateRawSync, deflateRawSync } from 'node:zlib';

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A single executable release ZIP; Unix mode is required by the real updater. */
export function executableZip(name: string, bytes: Buffer): Buffer {
  const filename = Buffer.from(name, 'utf8');
  const compressed = deflateRawSync(bytes);
  const crc = crc32(bytes);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(bytes.length, 24);
  central.writeUInt16LE(filename.length, 28); central.writeUInt32LE((0o100755 << 16) >>> 0, 38);
  const directory = Buffer.concat([central, filename]);
  const prefix = Buffer.concat([local, filename, compressed]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(prefix.length, 16);
  return Buffer.concat([prefix, directory, end]);
}

/** Read actual downloaded ZIP bytes (central directory also supports Go's data descriptors).
 * No paths are extracted to disk. CRC and uncompressed size are verified for every entry. */
export function readZip(bytes: Buffer): Map<string, Buffer> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'ZIP end-of-directory missing');
  const count = bytes.readUInt16LE(end + 10);
  const files = new Map<string, Buffer>();
  let offset = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16);
    const size = bytes.readUInt32LE(offset + 20), unpacked = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const local = bytes.readUInt32LE(offset + 42);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const payload = bytes.subarray(start, start + size);
    assert.ok(method === 0 || method === 8, `Unsupported ZIP method ${method}`);
    const data = method === 8 ? inflateRawSync(payload) : payload;
    assert.equal(data.length, unpacked, `ZIP length: ${name}`);
    assert.equal(crc32(data), crc, `ZIP checksum: ${name}`);
    assert.ok(!files.has(name), `Duplicate ZIP entry: ${name}`);
    files.set(name, data);
    offset += 46 + nameLength + extra + comment;
  }
  return files;
}
