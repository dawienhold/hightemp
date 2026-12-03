"""Build the small Windows distribution; Python is only used during packaging."""
from pathlib import Path
import argparse
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'docs/downloads/crypto-windows-paper.zip'
SOURCES = [ROOT / n for n in (
    'Start Crypto Paper.cmd', 'Stop Crypto Paper.cmd', 'Open Crypto Dashboard.cmd', 'Check Polymarket US Connection.cmd', 'Fund and Start Crypto Paper.cmd',
    'README-WINDOWS.md', 'docs/desktop-controls.js', 'docs/crypto.html', 'docs/crypto.js', 'docs/crypto.css', 'docs/nav.css',
)]
for directory in ('scripts/crypto', 'scripts/crypto-live'):
    SOURCES.extend(p for p in sorted((ROOT / directory).iterdir()) if p.suffix in ('.js', '.json'))

def package_files():
    package = {'name': 'hightemp-crypto-paper-desktop', 'private': True, 'engines': {'node': '>=22'},
               'scripts': {'start': 'node scripts/crypto/desktop.js start',
                           'stop': 'node scripts/crypto/desktop.js stop',
                           'dashboard': 'node scripts/crypto/desktop.js open'}}
    files = {}
    for source in SOURCES:
        name = source.relative_to(ROOT).as_posix()
        content = source.read_bytes().replace(b'\r\n', b'\n')
        if name.endswith('.cmd'):
            content = content.replace(b'\n', b'\r\n')
        files['HighTemp-Crypto-Paper/' + name] = content
    files['HighTemp-Crypto-Paper/package.json'] = (json.dumps(package, indent=2) + '\n').encode()
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='verify the published package against the source tree')
    files = package_files()
    if parser.parse_args().check:
        with zipfile.ZipFile(OUTPUT) as archive:
            if sorted(archive.namelist()) != sorted(files):
                raise SystemExit('Windows package file list differs from the source manifest')
            for name, content in files.items():
                if archive.read(name) != content:
                    raise SystemExit(f'Windows package is out of date: {name}')
    else:
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(OUTPUT, 'w') as archive:
            for name, content in files.items():
                info = zipfile.ZipInfo(name, date_time=(2026, 11, 28, 0, 0, 0))
                archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    print(f'{OUTPUT.name}: {len(files)} files')


if __name__ == '__main__':
    main()
