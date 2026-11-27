"""Build public/data/antakya.json from a Copernicus EMS grading package.

Usage:
    python tools/build_site.py <unzipped EMSR648_AOI11_GRA_MONIT01 folder> public/data/antakya.json

Keeps buildings (with damage grade), streets, and water inside a box around
central Antakya, and stores them in metres from the box centre so the
simulator never has to deal with map projections.
"""
import glob
import json
import math
import os
import sys

CENTER = (36.1610, 36.2075)  # lon, lat - old town / Asi river crossing
HALF_M = (1000, 950)  # half width, half height of the site box in metres

GRADES = {
    'Destroyed': 1,
    'Damaged': 2,
    'Possibly damaged': 3,
    'No visible damage': 4,
}
ROAD_CLASS = {
    '2111-Highways': 0,
    '21120-Primary Road': 0,
    '21121-Secondary Road': 0,
    '21122-Local Road': 1,
    '21124-Cart Track': 2,
}

KX = 111320 * math.cos(math.radians(CENTER[1]))
KY = 110540


def to_m(p):
    return (round((p[0] - CENTER[0]) * KX, 1), round((p[1] - CENTER[1]) * KY, 1))


def inside(x, y, margin=80):
    return abs(x) <= HALF_M[0] + margin and abs(y) <= HALF_M[1] + margin


def layer(folder, name):
    path = glob.glob(os.path.join(folder, f'*_{name}_*.json'))
    if not path:
        return []
    with open(path[0], encoding='utf-8') as f:
        return json.load(f)['features']


def rings(geom):
    c = geom['coordinates']
    if geom['type'] == 'Polygon':
        return [c[0]]
    if geom['type'] == 'MultiPolygon':
        return [p[0] for p in c]
    if geom['type'] == 'LineString':
        return [c]
    if geom['type'] == 'MultiLineString':
        return c
    return []


def flat(pts):
    out = []
    for x, y in pts:
        out += [x, y]
    return out


def keep(pts):
    return any(inside(x, y) for x, y in pts)


def main(folder, out):
    site = {
        'name': 'Antakya city centre',
        'center': list(CENTER),
        'bbox': [-HALF_M[0], -HALF_M[1], HALF_M[0], HALF_M[1]],
        'source': [
            'Damage grading © European Union, Copernicus EMS (EMSR648, Antakya, 2023)',
            'Base data © OpenStreetMap contributors',
        ],
        'buildings': [],
        'roads': [],
        'water': [],
        'labels': [],
    }

    for f in layer(folder, 'builtUpA'):
        g = GRADES.get(f['properties'].get('damage_gra'), 5)
        for r in rings(f['geometry']):
            pts = [to_m(p) for p in r]
            if keep(pts):
                site['buildings'].append({'g': g, 'r': flat(pts)})

    named = {}
    for f in layer(folder, 'transportationL'):
        k = ROAD_CLASS.get(f['properties'].get('info'), 1)
        name = f['properties'].get('name') or 'Unknown'
        for r in rings(f['geometry']):
            pts = [to_m(p) for p in r]
            if not keep(pts):
                continue
            site['roads'].append({'k': k, 'r': flat(pts)})
            if name != 'Unknown' and len(pts) > 1:
                named.setdefault(name, []).append(pts)

    for f in layer(folder, 'hydrographyA'):
        for r in rings(f['geometry']):
            pts = [to_m(p) for p in r]
            if keep(pts):
                site['water'].append({'a': True, 'r': flat(pts)})
    river = []
    for f in layer(folder, 'hydrographyL'):
        name = f['properties'].get('name') or ''
        for r in rings(f['geometry']):
            pts = [to_m(p) for p in r]
            if keep(pts):
                site['water'].append({'a': False, 'r': flat(pts), 'w': 34 if 'Asi' in name else 6})
                if 'Asi' in name:
                    river.append(pts)

    # one label per street name, on its longest piece, never upside down
    def seg_len(pts):
        return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))

    def label_for(pts, text, kind):
        mid = len(pts) // 2
        a, b = pts[max(0, mid - 1)], pts[min(len(pts) - 1, mid)]
        ang = math.atan2(b[1] - a[1], b[0] - a[0])
        if ang > math.pi / 2:
            ang -= math.pi
        if ang < -math.pi / 2:
            ang += math.pi
        x, y = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        if inside(x, y, 0):
            site['labels'].append({'t': text, 'x': round(x, 1), 'y': round(y, 1), 'a': round(ang, 3), 'k': kind})

    for name, pieces in named.items():
        longest = max(pieces, key=seg_len)
        if seg_len(longest) > 60:
            label_for(longest, name, 'street')
    if river:
        label_for(max(river, key=seg_len), 'Asi Nehri', 'water')

    with open(out, 'w', encoding='utf-8') as f:
        json.dump(site, f, ensure_ascii=False, separators=(',', ':'))
    counts = {g: sum(1 for b in site['buildings'] if b['g'] == g) for g in range(1, 6)}
    print(f"{len(site['buildings'])} buildings {counts}, {len(site['roads'])} roads, "
          f"{len(site['water'])} water, {len(site['labels'])} labels, {os.path.getsize(out) // 1024} KB")


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
