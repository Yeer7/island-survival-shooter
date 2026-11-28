"""Shrink a .glb without touching its geometry.

Each embedded image is decoded with Pillow, resized so its longest side is at most
--max px, and re-encoded (JPEG for opaque images, PNG when it has alpha). With
--compact the standard glTF vertex data is also stored in smaller, lossless types:
  * indices   UINT32 -> UINT16 when every index fits (< 65535 vertices),
  * JOINTS_0  UINT16 -> UINT8 when every joint index is <= 255,
  * WEIGHTS_0 FLOAT  -> UINT8 normalized, each vertex renormalised to sum to 255,
and extensions the runtime ignores (FB_ngon_encoding, unused KHR_materials_volume)
are dropped. The BIN chunk is rebuilt with every bufferView re-aligned. Usage:
    python scripts/repack_glb.py in.glb out.glb --max 512 [--compact]
"""
import argparse, io, json, struct
from PIL import Image

try:
    import numpy as np
except ImportError:  # --compact needs numpy; texture resizing does not.
    np = None

COMP = {5120: 'i1', 5121: 'u1', 5122: 'i2', 5123: 'u2', 5125: 'u4', 5126: 'f4'}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def read_glb(path):
    data = open(path, 'rb').read()
    magic, version, length = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67, 'not a glb'
    off = 12
    js = binc = None
    while off < length:
        clen, ctype = struct.unpack_from('<II', data, off)
        chunk = data[off + 8: off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode('utf8'))
        elif ctype == 0x004E4942:
            binc = bytes(chunk)
        off += 8 + clen
    return js, binc


def write_glb(path, js, binc):
    jb = json.dumps(js, separators=(',', ':')).encode('utf8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    binc += b'\0' * ((4 - len(binc) % 4) % 4)
    total = 12 + 8 + len(jb) + 8 + len(binc)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A) + jb)
        f.write(struct.pack('<II', len(binc), 0x004E4942) + binc)


def read_accessor(js, binc, ai):
    """An accessor's data as an (count, n) array; only tightly packed views are handled."""
    acc = js['accessors'][ai]
    bv = js['bufferViews'][acc['bufferView']]
    n = NCOMP[acc['type']]
    dt = np.dtype('<' + COMP[acc['componentType']])
    assert bv.get('byteStride', dt.itemsize * n) == dt.itemsize * n, 'interleaved views are not supported'
    off = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    arr = np.frombuffer(binc, dtype=dt, count=acc['count'] * n, offset=off)
    return arr.reshape(acc['count'], n)


def compact(js, binc, replace):
    """Store indices, joints and weights in smaller types (lossless for rendering)."""
    shared = {}
    for a in js['accessors']:
        if 'bufferView' in a:
            shared[a['bufferView']] = shared.get(a['bufferView'], 0) + 1

    def own_view(ai):
        a = js['accessors'][ai]
        return shared.get(a['bufferView']) == 1 and not a.get('byteOffset')

    done = set()
    for mesh in js.get('meshes', []):
        for prim in mesh['primitives']:
            prim.get('extensions', {}).pop('FB_ngon_encoding', None)
            if not prim.get('extensions'):
                prim.pop('extensions', None)
            nverts = js['accessors'][prim['attributes']['POSITION']]['count']
            jobs = []
            if 'indices' in prim:
                jobs.append(('indices', prim['indices']))
            for key in ('JOINTS_0', 'WEIGHTS_0'):
                if key in prim['attributes']:
                    jobs.append((key, prim['attributes'][key]))
            for kind, ai in jobs:
                if ai in done or not own_view(ai):
                    continue
                acc = js['accessors'][ai]
                data = read_accessor(js, binc, ai)
                out = None
                if kind == 'indices' and acc['componentType'] == 5125 and nverts < 65535:
                    out = data.astype('<u2')
                    acc['componentType'] = 5123
                elif kind == 'JOINTS_0' and acc['componentType'] == 5123 and data.max() <= 255:
                    out = data.astype('u1')
                    acc['componentType'] = 5121
                elif kind == 'WEIGHTS_0' and acc['componentType'] == 5126:
                    w = np.clip(data.astype(np.float64), 0, None)
                    s = w.sum(axis=1, keepdims=True)
                    s[s == 0] = 1
                    q = np.rint(w / s * 255).astype(np.int32)
                    # Renormalise: put the rounding error on each vertex's largest weight.
                    err = 255 - q.sum(axis=1)
                    big = q.argmax(axis=1)
                    q[np.arange(len(q)), big] += err
                    out = np.clip(q, 0, 255).astype('u1')
                    acc['componentType'] = 5121
                    acc['normalized'] = True
                    acc.pop('min', None)
                    acc.pop('max', None)
                if out is not None:
                    replace[acc['bufferView']] = out.tobytes()
                    done.add(ai)
    # Drop extensions nothing uses any more.
    used = set(js.get('extensionsUsed', []))
    if 'FB_ngon_encoding' in used:
        used.discard('FB_ngon_encoding')
    if 'KHR_materials_volume' in used and not any('KHR_materials_volume' in m.get('extensions', {}) for m in js.get('materials', [])):
        used.discard('KHR_materials_volume')
    if used:
        js['extensionsUsed'] = sorted(used)
    else:
        js.pop('extensionsUsed', None)
    if 'extensionsRequired' in js:
        js['extensionsRequired'] = [e for e in js['extensionsRequired'] if e in used]
        if not js['extensionsRequired']:
            js.pop('extensionsRequired')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('dst')
    ap.add_argument('--max', type=int, default=512)
    ap.add_argument('--quality', type=int, default=86)
    ap.add_argument('--compact', action='store_true', help='smaller lossless index/joint/weight types')
    a = ap.parse_args()
    js, binc = read_glb(a.src)
    views = js.get('bufferViews', [])
    replace = {}
    for img in js.get('images', []):
        if 'bufferView' not in img:
            continue
        bv = views[img['bufferView']]
        raw = binc[bv.get('byteOffset', 0): bv.get('byteOffset', 0) + bv['byteLength']]
        im = Image.open(io.BytesIO(raw))
        im.load()
        if max(im.size) > a.max:
            s = a.max / max(im.size)
            im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
        out = io.BytesIO()
        alpha = im.mode in ('RGBA', 'LA') and im.getextrema()[-1][0] < 255
        if alpha:
            im.save(out, 'PNG', optimize=True)
            img['mimeType'] = 'image/png'
        else:
            im.convert('RGB').save(out, 'JPEG', quality=a.quality)
            img['mimeType'] = 'image/jpeg'
        replace[img['bufferView']] = out.getvalue()
    if a.compact:
        assert np is not None, '--compact needs numpy'
        compact(js, binc, replace)
    newbin = bytearray()
    for i, bv in enumerate(views):
        while len(newbin) % 4:
            newbin.append(0)
        chunk = replace.get(i)
        if chunk is None:
            o = bv.get('byteOffset', 0)
            chunk = binc[o: o + bv['byteLength']]
        bv['byteOffset'] = len(newbin)
        bv['byteLength'] = len(chunk)
        newbin += chunk
    js['buffers'][0]['byteLength'] = len(newbin)
    write_glb(a.dst, js, bytes(newbin))


if __name__ == '__main__':
    main()
