#!/usr/bin/env python3
"""Reassemble split public archives and verify every published research file."""
from pathlib import Path
import hashlib, json
ROOT = Path(__file__).resolve().parent
parts = json.loads((ROOT/'PUBLIC-PARTS.json').read_text(encoding='utf-8'))['parts']
delivery = json.loads((ROOT/'PUBLIC-DELIVERY-MANIFEST.json').read_text(encoding='utf-8'))['files']
def digest(path):
    with path.open('rb') as stream:
        h = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024*1024), b''):
            h.update(chunk)
        return h.hexdigest()
for expected in delivery:
    name = expected['file']
    target = ROOT/name
    if name in parts:
        for row in parts[name]:
            piece = ROOT/row['file']
            if piece.stat().st_size != row['bytes'] or digest(piece) != row['sha256']:
                raise RuntimeError('Corrupt part: '+row['file'])
        if not target.exists():
            with target.open('xb') as out:
                for row in parts[name]:
                    with (ROOT/row['file']).open('rb') as source:
                        for chunk in iter(lambda: source.read(1024*1024), b''):
                            out.write(chunk)
    if target.stat().st_size != expected['public_bytes'] or digest(target)!=expected['public_sha256']:
        raise RuntimeError('Corrupt archive: '+name)
    print('OK', name, expected['public_sha256'])
print('All', len(delivery), 'research files verified')
