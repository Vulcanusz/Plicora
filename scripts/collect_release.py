"""Collect candidate binaries, source and notices; never publish a release."""
import argparse
import hashlib
import tempfile
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'release-candidate'
FONT = 'liberation-fonts-1.07.4.tar.gz'
URL = 'https://deb.debian.org/debian/pool/main/f/fonts-liberation/fonts-liberation_1.07.4.orig.tar.gz'

FONT_SHA256 = 'ad98b7498dc2992f7f0868f79b65ce4a720a3acdb63ab3f1f1cb6881117a5406'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def check_font_source(path):
    if digest(path) != FONT_SHA256:
        raise RuntimeError('Font source SHA-256 mismatch')
    with tarfile.open(path, 'r:gz') as archive:
        names = {Path(m.name).name.lower() for m in archive if m.isfile()}
    for suffix in ('regular', 'bold', 'italic', 'bolditalic'):
        if f'liberationsans-{suffix}.sfd' not in names:
            raise RuntimeError(f'Missing editable Sans {suffix} source')
    if not {'copying', 'license.txt', 'makefile'} <= names:
        raise RuntimeError('Missing font license or build materials')


def prepare_font_source(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.part')
    try:
        with urllib.request.urlopen(URL, timeout=90) as response, temporary.open('wb') as dest:
            shutil.copyfileobj(response, dest)
        check_font_source(temporary)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    print('PASS: verified font source')


def main(font_source):
    font_source = Path(font_source).resolve()
    check_font_source(font_source)
    if font_source.is_relative_to(OUT.resolve()):
        raise RuntimeError('Font source must be outside the output directory')
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    font = OUT / FONT
    shutil.copy2(font_source, font)
    check_font_source(font)
    metadata = json.loads(subprocess.check_output([
        'cargo', 'metadata', '--locked', '--format-version', '1',
        '--filter-platform', 'x86_64-pc-windows-msvc',
        '--manifest-path', str(ROOT/'src-tauri/Cargo.toml')], encoding='utf-8'))
    notices = OUT / 'licenses'
    notices.mkdir()
    inventory = []
    for pkg in metadata['packages']:
        if not pkg.get('source'):
            continue
        row = {k: pkg.get(k) for k in ('name', 'version', 'license', 'license_file', 'repository')}
        crate = Path(pkg['manifest_path']).parent
        files = {p for p in crate.iterdir() if p.is_file() and p.name.upper().startswith(('LICENSE', 'LICENCE', 'COPYING', 'NOTICE', 'COPYRIGHT'))}
        if pkg.get('license_file'):
            p = crate/pkg['license_file']
            if p.is_file(): files.add(p)
        target = notices / f"{pkg['name']}-{pkg['version']}"
        if files:
            target.mkdir(exist_ok=True)
            for p in files:
                shutil.copy2(p, target/p.name)
        row['collected_notice_files'] = sorted(p.name for p in files)
        inventory.append(row)
    (OUT/'rust-license-inventory.json').write_text(json.dumps(inventory, indent=2), encoding='utf-8')
    pdf = ROOT/'vendor/pdfjs'
    for p in pdf.rglob('*'):
        if p.is_file() and p.name.upper().startswith(('LICENSE', 'NOTICE', 'COPYING')):
            dest = notices/'pdfjs'/p.relative_to(pdf)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dest)
    for name in ('LICENSE', 'THIRD_PARTY_NOTICES.md', 'PRIVACY.md'):
        shutil.copy2(ROOT/name, OUT/name)
    target = ROOT/'src-tauri/target/release'
    installers = list((target/'bundle/nsis').glob('*-setup.exe'))
    if len(installers) != 1:
        raise RuntimeError(f'Expected one NSIS installer, got {len(installers)}')
    exe = target/'plicora.exe'
    shutil.copy2(installers[0], OUT/'Plicora-v1-Windows-x64-setup.exe')
    with zipfile.ZipFile(OUT/'Plicora-v1-Windows-x64-portable.zip', 'w', zipfile.ZIP_DEFLATED, strict_timestamps=False) as z:
        z.write(exe, 'Plicora.exe')
        for name in (FONT, 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'PRIVACY.md', 'rust-license-inventory.json'):
            z.write(OUT/name, name)
        for p in notices.rglob('*'):
            if p.is_file(): z.write(p, p.relative_to(OUT).as_posix())
    (OUT/'REVIEW.txt').write_text('Private candidate only. Review licenses, font correspondence, audit and Windows installer before redistribution. Portable requires WebView2. Unsigned.\n', encoding='utf-8')
    files = sorted(p for p in OUT.rglob('*') if p.is_file())
    (OUT/'SHA256SUMS.txt').write_text(''.join(f'{digest(p)}  {p.relative_to(OUT).as_posix()}\n' for p in files), encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--prepare-font', type=Path)
    modes.add_argument('--font-source', type=Path)
    args = parser.parse_args()
    if args.prepare_font:
        prepare_font_source(args.prepare_font)
    elif args.font_source:
        main(args.font_source)
    else:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / FONT
            prepare_font_source(path)
            main(path)
