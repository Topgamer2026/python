// Browser-only Buffer shim for workoutFile.js.
//
// Implements only what the .workout protobuf writer needs:
//   Buffer.from(string, "utf8"), Buffer.from(array), Buffer.alloc(n),
//   Buffer.concat(list) and writeDoubleLE(value, offset).
//
// Instances are real Uint8Arrays, so they work anywhere a Uint8Array is
// accepted (Blob parts, fetch bodies, download helpers, etc.).

class Buffer extends Uint8Array {
  static from(value, encoding = "utf8") {
    if (typeof value === "string") {
      return new Buffer(new TextEncoder().encode(value));
    }
    if (value instanceof Buffer) {
      return new Buffer(value);
    }
    if (value instanceof Uint8Array) {
      return new Buffer(value);
    }
    if (value instanceof ArrayBuffer) {
      return new Buffer(new Uint8Array(value));
    }
    if (Array.isArray(value) || value != null && typeof value.length === "number") {
      return new Buffer(Uint8Array.from(value));
    }
    throw new TypeError("Buffer.from: unsupported input");
  }

  static alloc(size, fill = 0) {
    const b = new Buffer(Math.max(0, Number(size) || 0));
    if (fill !== 0) b.fill(fill);
    return b;
  }

  static concat(list) {
    const parts = Array.from(list || []);
    let length = 0;
    for (const part of parts) length += part.length;
    const out = new Buffer(length);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  writeDoubleLE(value, offset = 0) {
    new DataView(this.buffer, this.byteOffset, this.byteLength).setFloat64(offset, value, true);
    return offset + 8;
  }
}

export { Buffer };
