import { crc32, inflateRawSync } from "node:zlib";
import { relativeFilePath } from "@work-system/protocol/projects";

const office = new Map([
  ["docx", ["word/document.xml", "wordprocessingml.document"]],
  ["xlsx", ["xl/workbook.xml", "spreadsheetml.sheet"]],
  ["pptx", ["ppt/presentation.xml", "presentationml.presentation"]],
]);

// Blank Office documents use ordinary single-volume ZIPs. Inspect the actual
// parts, including compressed content types, without extracting to disk.
function officeDocument(data: Buffer, main: string, family: string) {
  const end = data.length - 22;
  if (
    data.readUInt32LE(0) !== 0x04034b50 ||
    data.readUInt32LE(end) !== 0x06054b50 ||
    data.readUInt32LE(end + 4) !== 0 ||
    data.readUInt16LE(end + 20) !== 0
  )
    return false;
  const count = data.readUInt16LE(end + 10);
  const directory = data.readUInt32LE(end + 16);
  if (directory + data.readUInt32LE(end + 12) !== end) return false;
  const names = new Set<string>();
  let offset = directory,
    remaining = 100 * 1024 * 1024;
  let declared = false;
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) return false;
    const method = data.readUInt16LE(offset + 10);
    const size = data.readUInt32LE(offset + 24);
    const length = data.readUInt16LE(offset + 28);
    const name = data.toString("utf8", offset + 46, offset + 46 + length);
    const local = data.readUInt32LE(offset + 42);
    const start = local + 30 + length + data.readUInt16LE(local + 28);
    const stop = start + data.readUInt32LE(offset + 20);
    if (
      data.readUInt16LE(offset + 8) & 1 ||
      (method !== 0 && method !== 8) ||
      size > remaining ||
      stop > directory ||
      data.readUInt32LE(local) !== 0x04034b50 ||
      data.readUInt16LE(local + 8) !== method ||
      data.readUInt16LE(local + 26) !== length ||
      data.toString("utf8", local + 30, local + 30 + length) !== name ||
      !relativeFilePath.safeParse(name.replace(/\/$/, "")).success ||
      /(?:vbaProject|activeX|embeddings|externalLinks|macrosheets|\.js$|\.bin$)/i.test(
        name,
      ) ||
      names.has(name)
    )
      return false;
    names.add(name);
    remaining -= size;
    const packed = data.subarray(start, stop);
    const part =
      method === 8
        ? inflateRawSync(packed, { maxOutputLength: size || 1 })
        : packed;
    if (part.length !== size || crc32(part) !== data.readUInt32LE(offset + 16))
      return false;
    if (name === "[Content_Types].xml") {
      const xml = part.toString("utf8");
      declared =
        xml.includes(
          `application/vnd.openxmlformats-officedocument.${family}.main+xml`,
        ) && !/macroEnabled|vbaProject|activeX|oleObject/i.test(xml);
    }
    if (name === main && !size) return false;
    offset +=
      46 +
      length +
      data.readUInt16LE(offset + 30) +
      data.readUInt16LE(offset + 32);
  }
  return (
    offset === end && declared && names.has(main) && names.has("_rels/.rels")
  );
}

// This is a closed policy for creation only. Viewing and editing keep their
// own format checks. A package cannot register a generator or a config file.
export function validFileTemplate(
  extension: string,
  path: string,
  bytes: Uint8Array,
) {
  if (
    !bytes.length ||
    !relativeFilePath.safeParse(path).success ||
    path.includes(":") ||
    !path.toLowerCase().endsWith(`.${extension}`)
  )
    return false;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const [main, family] = office.get(extension) ?? [];
    if (main && family) return officeDocument(data, main, family);
    switch (extension) {
      case "ai":
      case "pdf": {
        const pdf = data.toString("latin1");
        return (
          /^%PDF-[12]\.\d\s/.test(pdf) &&
          /startxref\s+\d+\s+%%EOF\s*$/.test(pdf) &&
          !/\/(?:JS|JavaScript|Launch|AA|OpenAction|RichMedia|EmbeddedFile|XFA|Encrypt|ObjStm)\b/.test(
            pdf.replace(/#([0-9a-f]{2})/gi, (_, hex) =>
              String.fromCharCode(Number.parseInt(hex, 16)),
            ),
          )
        );
      }
      case "psd":
        return (
          data.length >= 40 &&
          data.toString("latin1", 0, 4) === "8BPS" &&
          data.readUInt16BE(4) === 1 &&
          data.readUInt16BE(12) > 0 &&
          data.readUInt32BE(14) > 0 &&
          data.readUInt32BE(18) > 0
        );
      case "dxf": {
        const drawing = data.toString("latin1").trim();
        return (
          /^0\s+SECTION\s+2\s+/.test(drawing) &&
          /\bENDSEC\s+0\s+EOF$/.test(drawing) &&
          !data.includes(0) &&
          !/\b(?:OLE2FRAME|VBA_PROJECT)\b/i.test(drawing)
        );
      }
      default:
        return false;
    }
  } catch {
    return false;
  }
}
