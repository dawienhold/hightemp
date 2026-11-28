"""Build the small Windows distribution; Python is only used during packaging."""
from pathlib import Path
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'docs/downloads/crypto-windows-paper.zip'
SOURCES = [ROOT / n for n in (
    'Start Crypto Paper.cmd', 'Stop Crypto Paper.cmd', 'Open Crypto Dashboard.cmd',
    'README-WINDOWS.md', 'docs/crypto.html', 'docs/crypto.js', 'docs/crypto.css', 'docs/nav.css',
)]
for directory in ('scripts/crypto', 'scripts/crypto-live'):
    SOURCES.extend(p for p in sorted((ROOT / directory).iterdir()) if p.suffix in ('.js', '.json'))

def build():
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    package = {'name': 'hightemp-crypto-paper-desktop', 'private': True, 'engines': {'node': '>=22'},
               'scripts': {'start': 'node scripts/crypto/desktop.js start',
                           'stop': 'node scripts/crypto/desktop.js stop',
                           'dashboard': 'node scripts/crypto/desktop.js open'}}
    with zipfile.ZipFile(OUTPUT, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for source in SOURCES:
            rel = source.relative_to(ROOT).as_posix()
            content = source.read_bytes()
            if rel.endswith('.cmd'):
                content = content.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
            info = zipfile.ZipInfo('HighTemp-Crypto-Paper/' + rel, date_time=(2026, 11, 28, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, content)
        info = zipfile.ZipInfo('HighTemp-Crypto-Paper/package.json', date_time=(2026, 11, 28, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, json.dumps(package, indent=2) + '\n')
    print(f'{OUTPUT.name}: {OUTPUT.stat().st_size:,} bytes; {len(SOURCES) + 1} files')

if __name__ == '__main__':
    build()
