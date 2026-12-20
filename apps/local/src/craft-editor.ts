import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { LocalError } from "./http.ts";
import { checkSession, lifetime } from "./lifetime.ts";

// Stable macOS package names and file types from the eleven Craft manifests.
// Installation, plugin registration and file associations cannot add a command.
const editors = new Map<string, { name: string; extensions: Set<string> }>();
function register(name: string, extensions: string) {
  editors.set(name.toLowerCase(), {
    name,
    extensions: new Set(extensions.split(" ")),
  });
}
register("CADCraft", "dxf");
register(
  "DeckCraft",
  "deckcraft pptx potx ppsx slidecraft ppt pot pps txt md rtf",
);
register(
  "EffectCraft",
  "ecproj ecprojx aep aepx ectemplate lottie fcpxml otio edl aaf omf png jpg jpeg tif tiff gif webp bmp tga exr hdr svg psd psb pcraft pdf ai eps vectorcraft dpx cin mp4 mov webm m4v mkv avi mxf wav aif aiff mp3 flac glb gltf obj stl fbx",
);
register(
  "FigCraft",
  "figcraft fig jam xd json svg png jpg jpeg gif webp bmp ttf otf ttc otc",
);
register("FilmCraft", "fcproj");
register("GridCraft", "xlsx xlsm xltx xltm csv tsv xls xlt xlsb ods slk");
register(
  "LightCraft",
  "jpg jpeg png tif tiff webp gif bmp psd psb jxl dng cr2 cr3 crw nef nrw arw sr2 srf raf orf rw2 rwl raw pef srw iiq mrw x3f kdc mos erf 3fr fff mef lcpreset xmp",
);
register("PdfCraft", "pdf");
register(
  "PhotoCraft",
  "pcraft psd psb psdt ora pdn kra krz xcf xcfgz af afdesign afphoto afpub png jpg jpeg tif tiff tx webp gif bmp tga ico qoi exr hdr pbm pgm ppm pam pfm dds fits fit fts dpx cin dcm dicom dc3 iff lbm ilbm heic heif hif dng cr2 cr3 nef nrw arw pef orf rw2 raf svg svgz",
);
register(
  "VectorCraft",
  "vectorcraft drawcraft svg svgz pdf ai ait png pns jpg jpeg jpe jfif jfi jif gif webp tif tiff bmp dib rle tga vda icb vst pcx pxr jpf jpx jp2 j2k j2c jpc heic heif psd pdd psb jxl vctemplate dxf emf wmf pct pic pict cgm plt hpgl hgl hpg eps epsf ps af afdesign afpub cdr cdt cmx pcraft",
);
register("WordCraft", "docx docm dotx dotm odt ott fodt rtf doc dot");

const untrusted = () =>
  new LocalError(
    "untrusted_editor",
    "Could not verify the installed editor.",
    403,
  );

// Pin the bundle, metadata and executable across verification and the final
// authorization round trip. Never resolve an editor by name or default handler.
function identity(app: string, name: string) {
  const executable = join(app, "Contents/MacOS", name);
  const files = [app, join(app, "Contents/Info.plist"), executable];
  try {
    const stamps = files.map((path) => {
      const info = lstatSync(path, { bigint: true });
      if (
        (path === app ? !info.isDirectory() : !info.isFile()) ||
        realpathSync.native(path) !== path ||
        (info.uid !== 0n && Number(info.uid) !== process.getuid?.()) ||
        (info.mode & 0o6022n) !== 0n
      )
        throw untrusted();
      return [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(
        ":",
      );
    });
    accessSync(executable, constants.X_OK);
    return stamps.join("/");
  } catch {
    throw untrusted();
  }
}

export async function prepareEditor(editor: string, file: string) {
  const entry = editors.get(editor);
  if (!entry)
    throw new LocalError("invalid_input", "Choose a supported editor.");
  if (!entry.extensions.has(extname(file).slice(1).toLowerCase()))
    throw new LocalError(
      "unsupported_file",
      "This editor cannot open this file.",
    );
  if (process.platform !== "darwin") return null;
  const run = promisify(execFile);
  const options = {
    timeout: 15000,
    signal: lifetime.getStore(),
    env: { PATH: "/usr/bin:/bin" },
  };
  const requirement = [
    "anchor apple generic",
    `identifier "ai.storyteller.${editor}"`,
    "certificate 1[field.1.2.840.113635.100.6.2.6] exists",
    "certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
    'certificate leaf[subject.OU] = "DJ6XS33FX8"',
  ].join(" and ");
  for (const folder of ["/Applications", join(homedir(), "Applications")]) {
    const app = join(folder, `${entry.name}.app`);
    if (!lstatSync(app, { throwIfNoEntry: false })) continue;
    const stamp = identity(app, entry.name);
    checkSession();
    try {
      await run(
        "/usr/bin/codesign",
        [
          "--verify",
          "--strict",
          "--deep",
          "--all-architectures",
          `-R=${requirement}`,
          app,
        ],
        options,
      );
    } catch {
      checkSession();
      throw untrusted();
    }
    return async () => {
      if (identity(app, entry.name) !== stamp) throw untrusted();
      checkSession();
      try {
        await run("/usr/bin/open", ["-a", app, file], options);
      } catch {
        checkSession();
        throw new LocalError(
          "open_failed",
          "Could not open the file in the editor.",
          409,
        );
      }
    };
  }
  return null;
}
