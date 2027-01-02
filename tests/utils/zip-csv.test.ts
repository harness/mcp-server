import { describe, it, expect } from "vitest";
import { crc32, deflateRawSync } from "node:zlib";
import { parseZipCsv } from "../../src/utils/zip-csv.js";
import { dashboardDataExtract } from "../../src/registry/extractors.js";

function writeUint16LE(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt16LE(value, offset);
}

function writeUint32LE(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt32LE(value, offset);
}

function createZip(
  entries: Array<{ name: string; content: string; compression?: "store" | "deflate" }>,
): ArrayBuffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const rawData = Buffer.from(entry.content, "utf-8");
    const compressed =
      entry.compression === "deflate" ? deflateRawSync(rawData) : rawData;
    const compressionMethod = entry.compression === "deflate" ? 8 : 0;
    const checksum = crc32(rawData) >>> 0;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    writeUint32LE(localHeader, 0, 0x04034b50);
    writeUint16LE(localHeader, 4, 20); // version needed
    writeUint16LE(localHeader, 6, 0); // flags
    writeUint16LE(localHeader, 8, compressionMethod);
    writeUint16LE(localHeader, 10, 0); // mod time
    writeUint16LE(localHeader, 12, 0); // mod date
    writeUint32LE(localHeader, 14, checksum);
    writeUint32LE(localHeader, 18, compressed.length);
    writeUint32LE(localHeader, 22, rawData.length);
    writeUint16LE(localHeader, 26, nameBuf.length);
    writeUint16LE(localHeader, 28, 0); // extra length
    nameBuf.copy(localHeader, 30);

    const localOffset = offset;
    localParts.push(localHeader, compressed);
    offset += localHeader.length + compressed.length;

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    writeUint32LE(centralHeader, 0, 0x02014b50);
    writeUint16LE(centralHeader, 4, 20); // version made by
    writeUint16LE(centralHeader, 6, 20); // version needed
    writeUint16LE(centralHeader, 8, 0); // flags
    writeUint16LE(centralHeader, 10, compressionMethod);
    writeUint16LE(centralHeader, 12, 0); // mod time
    writeUint16LE(centralHeader, 14, 0); // mod date
    writeUint32LE(centralHeader, 16, checksum);
    writeUint32LE(centralHeader, 20, compressed.length);
    writeUint32LE(centralHeader, 24, rawData.length);
    writeUint16LE(centralHeader, 28, nameBuf.length);
    writeUint16LE(centralHeader, 30, 0); // extra length
    writeUint16LE(centralHeader, 32, 0); // comment length
    writeUint16LE(centralHeader, 34, 0); // disk number start
    writeUint32LE(centralHeader, 42, localOffset);
    nameBuf.copy(centralHeader, 46);
    centralParts.push(centralHeader);
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  writeUint32LE(eocd, 0, 0x06054b50);
  writeUint16LE(eocd, 4, 0); // disk number
  writeUint16LE(eocd, 6, 0); // central dir disk
  writeUint16LE(eocd, 8, entries.length);
  writeUint16LE(eocd, 10, entries.length);
  writeUint32LE(eocd, 12, centralDir.length);
  writeUint32LE(eocd, 16, offset);
  writeUint16LE(eocd, 20, 0); // comment length
  const zipBuffer = Buffer.concat([...localParts, centralDir, eocd]);
  return zipBuffer.buffer.slice(zipBuffer.byteOffset, zipBuffer.byteOffset + zipBuffer.byteLength);
}

describe("parseZipCsv", () => {
  it("parses store-compressed CSV tables from a ZIP buffer", () => {
    const zip = createZip([
      {
        name: "deployments.csv",
        content: "service,count\napi,12\nweb,8\n",
      },
      {
        name: "notes.txt",
        content: "ignored non-csv entry",
      },
    ]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        deployments: [
          { service: "api", count: "12" },
          { service: "web", count: "8" },
        ],
      },
    });
  });

  it("parses deflate-compressed CSV tables", () => {
    const zip = createZip([
      {
        name: "metrics.csv",
        content: "metric,value\nlatency_ms,42\n",
        compression: "deflate",
      },
    ]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        metrics: [{ metric: "latency_ms", value: "42" }],
      },
    });
  });

  it("keeps commas inside quoted fields and headers", () => {
    const zip = createZip([
      {
        name: "costs.csv",
        content: 'service,"Cost, USD",owner\n"checkout, eu","1,234.56",payments\nsearch,980.00,platform\n',
      },
    ]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        costs: [
          { service: "checkout, eu", "Cost, USD": "1,234.56", owner: "payments" },
          { service: "search", "Cost, USD": "980.00", owner: "platform" },
        ],
      },
    });
  });

  it("keeps line breaks and escaped quotes inside quoted fields", () => {
    const zip = createZip([
      {
        name: "failures.csv",
        content: 'pipeline,error,status\r\ndeploy,"step ""apply"" failed\n\nexit code 1",Failed\r\nbuild,,Success\r\n',
      },
    ]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        failures: [
          { pipeline: "deploy", error: 'step "apply" failed\n\nexit code 1', status: "Failed" },
          { pipeline: "build", error: "", status: "Success" },
        ],
      },
    });
  });

  it("skips blank lines, trims unquoted fields and fills missing cells", () => {
    const zip = createZip([{ name: "t.csv", content: "\na , b,c\n 1 ,2\n\n   \n,,\n4,5,6" }]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        t: [
          { a: "1", b: "2", c: "" },
          { a: "", b: "", c: "" },
          { a: "4", b: "5", c: "6" },
        ],
      },
    });
  });

  it("keeps a quoted empty value in a single-column table", () => {
    const zip = createZip([{ name: "owners.csv", content: 'owner\npayments\n""\n\nplatform\n' }]);

    expect(parseZipCsv(zip)).toEqual({
      tables: {
        owners: [{ owner: "payments" }, { owner: "" }, { owner: "platform" }],
      },
    });
  });

  it("returns empty tables for ZIPs with no CSV entries", () => {
    const zip = createZip([{ name: "readme.txt", content: "no tables here" }]);
    expect(parseZipCsv(zip)).toEqual({ tables: {} });
  });
});

describe("dashboardDataExtract", () => {
  it("delegates ArrayBuffer responses to parseZipCsv", () => {
    const zip = createZip([
      {
        name: "summary.csv",
        content: "status,total\nsuccess,5\n",
      },
    ]);

    expect(dashboardDataExtract(zip)).toEqual({
      tables: {
        summary: [{ status: "success", total: "5" }],
      },
    });
  });

  it("passes through non-buffer responses unchanged", () => {
    const raw = { status: "ERROR", message: "not ready" };
    expect(dashboardDataExtract(raw)).toBe(raw);
  });
});
