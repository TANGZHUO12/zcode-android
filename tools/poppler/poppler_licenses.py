#!/usr/bin/env python3
"""Extract complete Poppler / dependency license texts from verified source archives.

No license file is copied from old build prefixes. Every payload below comes from a
pinned archive whose SHA-256 and byte size are checked before tarfile opens it.
"""
import sys
from pathlib import Path

sys.dont_write_bytecode = True

# (archive id, path relative to topDir, destination relative to licenses/)
LICENSE_SOURCES = (
    ("poppler", "COPYING", "licenses/poppler/COPYING"),
    ("poppler", "COPYING3", "licenses/poppler/COPYING3"),
    ("poppler", "cmake/modules/COPYING-CMAKE-SCRIPTS", "licenses/poppler/COPYING-CMAKE-SCRIPTS"),
    ("poppler-data", "COPYING", "licenses/poppler-data/COPYING"),
    ("poppler-data", "COPYING.adobe", "licenses/poppler-data/COPYING.adobe"),
    ("poppler-data", "COPYING.gpl2", "licenses/poppler-data/COPYING.gpl2"),
    ("poppler-data", "README", "licenses/poppler-data/README"),
    ("freetype", "LICENSE.TXT", "licenses/freetype/LICENSE.TXT"),
    ("freetype", "docs/FTL.TXT", "licenses/freetype/FTL.TXT"),
    ("freetype", "docs/GPLv2.TXT", "licenses/freetype/GPLv2.TXT"),
    ("libjpeg-turbo", "LICENSE.md", "licenses/libjpeg-turbo/LICENSE.md"),
    ("libjpeg-turbo", "README.ijg", "licenses/libjpeg-turbo/README.ijg"),
    ("openjpeg", "LICENSE", "licenses/openjpeg/LICENSE"),
    ("openjpeg", "thirdparty/liblcms2/COPYING", "licenses/openjpeg/thirdparty-liblcms2-COPYING"),
    ("openjpeg", "thirdparty/libpng/LICENSE", "licenses/openjpeg/thirdparty-libpng-LICENSE"),
    ("libpng", "LICENSE", "licenses/libpng/LICENSE"),
    ("lcms2", "LICENSE", "licenses/lcms2/LICENSE"),
    ("expat", "COPYING", "licenses/expat/COPYING"),
    ("fontconfig", "COPYING", "licenses/fontconfig/COPYING"),
)

REQUIRED_LICENSES = tuple(item[2] for item in LICENSE_SOURCES) + ("licenses/SOURCES.txt", "licenses/NOTICE.txt")


def load_lock(lock_path: Path) -> dict:
    import json
    lock = json.loads(Path(lock_path).read_text(encoding="utf-8"))
    if lock.get("schema") != 1 or not isinstance(lock.get("archives"), list) or len(lock["archives"]) != 9:
        raise ValueError("sources.lock.json must be schema 1 with exactly 9 archives")
    ids = [entry.get("id") for entry in lock["archives"]]
    if len(set(ids)) != 9:
        raise ValueError("duplicate component id in sources.lock.json")
    return lock


def sources_text(lock: dict) -> bytes:
    lines = [
        "Poppler Android corresponding-source and license inventory",
        "Generated deterministically from tools/poppler/sources.lock.json.",
        "All nine archives are shipped unmodified in tools/poppler/sources/ and verified by SHA-256 before extraction.",
        "",
    ]
    for entry in lock["archives"]:
        lines.extend([
            f"component: {entry['id']} {entry['version']}",
            f"role: {entry['role']}",
            f"archive: {entry['filename']}",
            f"url: {entry['url']}",
            f"sha256: {entry['sha256']}",
            f"bytes: {entry['bytes']}",
            f"license: {entry['license']}",
        ])
        if "tagCommit" in entry:
            lines.append(f"tag-commit: {entry['tagCommit']}")
        if "signerFingerprint" in entry:
            lines.append(f"openpgp-signer: {entry['signerFingerprint']} ({entry['releaseKey']}, signature {entry['signature']})")
        lines.append("")
    return "\n".join(lines).encode("utf-8")


def notice_text(lock: dict) -> bytes:
    poppler_version = next(e["version"] for e in lock["archives"] if e["id"] == "poppler")
    data_version = next(e["version"] for e in lock["archives"] if e["id"] == "poppler-data")
    body = f"""Poppler {poppler_version} Android arm64 runtime — third-party notices and source availability

WHAT IS IN THIS PACKAGE
- Executables (in the App's protected nativeLibraryDir, never in this zip):
  libpoppler.so (shared core, SONAME libpoppler.so) and the PIE entry programs
  libzcpdftotext.so, libzcpdftoppm.so, libzcpdfinfo.so (Poppler {poppler_version}).
- Controlled default entry: files/bin/{{pdftotext,pdftoppm,pdfinfo}} ->
  nativeLibraryDir/libzcpopplerwrap.so, which execs those nativeLibraryDir tools with
  fixed resource paths. This directory's data and licenses are read-only resources.
- Font backend: FONT_CONFIGURATION=fontconfig. fontconfig {next(e['version'] for e in lock['archives'] if e['id'] == 'fontconfig')}
  and expat {next(e['version'] for e in lock['archives'] if e['id'] == 'expat')} are statically linked into libpoppler.so.
- Statically linked libraries: freetype 2.14.1, libjpeg-turbo 3.1.2, OpenJPEG 2.5.3,
  libpng 1.6.47, Little CMS 2.16, expat 2.7.1, fontconfig 2.16.0.
- Runtime mapping data: poppler-data {data_version} (cMap, cidToUnicode, nameToUnicode, unicodeMap).
- Dynamic system/App libraries (not copied into this runtime zip): Android libz.so,
  libm.so, libdl.so, libc.so, and the App's existing libc++_shared.so.

LICENSE TERMS AND FULL TEXTS
- Poppler is licensed under the GNU General Public License, version 2 or (at your
  option) any later version. Verbatim texts are included at:
    licenses/poppler/COPYING   (GPL version 2)
    licenses/poppler/COPYING3  (GPL version 3)
- poppler-data combines several license terms; its notices and full texts are in
  licenses/poppler-data/COPYING, COPYING.adobe and COPYING.gpl2.
- FreeType is used under the FreeType License (FTL.TXT; GPL-2.0 alternative text is
  also preserved in GPLv2.TXT and LICENSE.TXT explains the choice).
- libjpeg-turbo (LICENSE.md, README.ijg), OpenJPEG (LICENSE and bundled third-party
  notices), libpng (LICENSE), lcms2 (LICENSE), expat (COPYING) and fontconfig (COPYING)
  texts are all preserved under their original component directories.
- ZCode's own launcher wrapper (tools/native/zcode-poppler-wrapper.c) is distributed
  under the repository's LICENSE; Poppler itself remains separate executable GPL code
  spawned as an independent process.

HOW END USERS GET THE CORRESPONDING SOURCE FOR GPL COMPLIANCE
Official release download page (the same official page where this App's APK is published):
    https://github.com/TANGZHUO12/zcode-android/releases
Official source repository (for browsing source history and the files below):
    https://github.com/TANGZHUO12/zcode-android  (directory tools/poppler/)

For the official release of this App that contains Poppler {poppler_version}, download the
companion source archive published on that same release page:
    poppler-{poppler_version}-corresponding-source.tar.gz
The release build pipeline publishes the matching SHA-256 checksum sidecar file next to it:
    poppler-{poppler_version}-corresponding-source.tar.gz.sha256
Download both files, then verify the archive checksum with your standard checksum tool, e.g.:
    sha256sum -c poppler-{poppler_version}-corresponding-source.tar.gz.sha256
(or on macOS: shasum -a 256 -c poppler-{poppler_version}-corresponding-source.tar.gz.sha256)
Only after checksum verification succeeds, extract the archive with your normal archive tool.

WHAT THE CORRESPONDING SOURCE ARCHIVE CONTAINS
After extracting, open the directory poppler-{poppler_version}-corresponding-source/:
  - tools/poppler/sources/: all nine unmodified upstream source archives listed in
    licenses/SOURCES.txt (Poppler {poppler_version}, poppler-data {data_version}, freetype,
    libjpeg-turbo, OpenJPEG, libpng, lcms2, expat, fontconfig), plus Poppler's OpenPGP signature.
  - tools/poppler/sources.lock.json: exact official URLs, byte sizes and SHA-256 values.
  - tools/poppler/patches/0001-zcode-poppler-data-env.patch: the sole Poppler source change.
  - tools/poppler/ and tools/pack-poppler-runtime.py and tools/build-native.sh: the complete
    clean build, configuration, link, packaging and verification scripts.
  - tools/poppler/BUILD-INSTRUCTIONS.txt: step-by-step offline rebuild instructions you can
    follow from the extracted directory without needing this App's repository checkout.
If you build and redistribute these binaries yourself, you must accompany them with the
complete corresponding source you used (the unmodified upstream archives plus the patch
and exact build scripts above), in accordance with GPL version 2 section 3 or GPL version 3
section 6 as applicable.
"""
    return body.encode("utf-8")


def collect_license_files(lock: dict, sources_dir: Path, safe_read_member, archive_paths: dict = None) -> dict:
    """Return {relative_license_path: bytes} for every license and metadata file."""
    by_id = {entry["id"]: entry for entry in lock["archives"]}
    result = {}
    for component_id, rel_member, dest_rel in LICENSE_SOURCES:
        entry = by_id[component_id]
        member_name = f"{entry['topDir']}/{rel_member}"
        archive_path = archive_paths[component_id] if archive_paths is not None else Path(sources_dir) / entry["filename"]
        payload = safe_read_member(
            archive_path,
            member_name,
            entry["sha256"],
            entry["bytes"],
            entry["topDir"],
        )
        if not payload.strip():
            raise ValueError(f"empty license text: {member_name}")
        result[dest_rel] = payload
    result["licenses/SOURCES.txt"] = sources_text(lock)
    result["licenses/NOTICE.txt"] = notice_text(lock)
    return result
