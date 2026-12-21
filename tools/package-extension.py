#!/usr/bin/env python3
"""Build the shareable extension ZIP, without copying local workspace documents."""
import json
import os
from pathlib import Path
import re
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / 'apps' / 'extension'
RELEASE = ROOT / 'release'
EXTENSION_FILES = '''assistant.mjs background.mjs batch.mjs bind.mjs config.mjs content.js
    conclusion.mjs context-tools.mjs engine.mjs example.mjs manifest.json model.mjs options.html options.mjs
    page.mjs panel.css panel.html panel.mjs popup.html popup.mjs qax-rules.mjs qax.mjs review.mjs
    rule-criteria.mjs session-config.mjs session.mjs time.mjs'''.split()
RELEASE_FILES = ('安装说明.md', 'AI 使用提示词.md', 'docs/rules-complete.md',
                 'docs/model-judgment-revision.md', 'docs/rule-table-review.md')


def main():
    version = json.loads((EXTENSION / 'manifest.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'[0-9]+(?:\.[0-9]+){1,3}', version):
        raise ValueError(f'Invalid manifest version: {version!r}')
    prefix = f'badcase-extension-{version}'
    files = {f'extension/{name}': EXTENSION / name for name in EXTENSION_FILES}
    files.update({name: RELEASE / name for name in RELEASE_FILES})
    for name, path in files.items():
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'Missing file or unexpected symlink: {name}')
        if name in RELEASE_FILES and version not in path.read_text(encoding='utf-8'):
            raise ValueError(f'Update {name} for version {version} before publishing')
    out = ROOT / 'dist' / 'badcase-extension.zip'
    out.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        archive = Path(tmp) / out.name
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name, path in sorted(files.items()):
                z.writestr(f'{prefix}/{name}', path.read_bytes())
        with zipfile.ZipFile(archive) as z:
            if z.testzip() is not None or set(z.namelist()) != {f'{prefix}/{name}' for name in files}:
                raise ValueError('Release archive failed verification')
        os.replace(archive, out)
    print(out)


if __name__ == '__main__':
    main()
