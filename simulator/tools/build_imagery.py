"""Cut the Antakya site out of the Copernicus EMSR648 grading map (GeoPDF)
and warp it onto a plain lat/lon grid so the simulator can lay it under the map.

Usage:
    pip install pymupdf pillow numpy
    python tools/build_imagery.py EMSR648_AOI11_GRA_MONIT01_r1_RTP01_v2.pdf public/data/antakya-copernicus.jpg

The PDF's "Map Display" viewport carries its own corner coordinates
(/VP -> /Measure -> /GPTS), which is what this uses.
"""
import math
import re
import sys

import numpy as np
import pymupdf
from PIL import Image

CENTER = (36.1610, 36.2075)  # lon, lat - same as build_site.py
HALF_M = (1700, 1500)  # a bit bigger than the site box so panning doesn't run off the photo
DPI = 600  # render the PDF this sharp before warping
M_PER_PX = 1.25


def main(pdf, out):
    doc = pymupdf.open(pdf)
    page = doc[0]
    vp = next(v for v in page_viewports(doc, page) if v['name'].startswith('Map Display'))
    x0, y0, x1, y1 = vp['bbox']
    gpts = vp['gpts']  # lat, lon pairs
    lpts = vp['lpts']  # u, v pairs, 0..1 across the viewport

    # least-squares affine lon,lat -> u,v (the frame is UTM, so lat/lon is nearly affine here)
    a = np.array([[lon, lat, 1] for lat, lon in gpts])
    cu = np.linalg.lstsq(a, np.array([u for u, _ in lpts]), rcond=None)[0]
    cv = np.linalg.lstsq(a, np.array([v for _, v in lpts]), rcond=None)[0]
    h = page.rect.height

    def to_page(lon, lat):
        u = cu @ [lon, lat, 1]
        v = cv @ [lon, lat, 1]
        return x0 + u * (x1 - x0), h - (y0 + v * (y1 - y0))

    kx = 111320 * math.cos(math.radians(CENTER[1]))
    ky = 110540
    lon_w, lon_e = CENTER[0] - HALF_M[0] / kx, CENTER[0] + HALF_M[0] / kx
    lat_s, lat_n = CENTER[1] - HALF_M[1] / ky, CENTER[1] + HALF_M[1] / ky

    corners = [to_page(lo, la) for lo in (lon_w, lon_e) for la in (lat_s, lat_n)]
    cx0 = min(p[0] for p in corners) - 5
    cy0 = min(p[1] for p in corners) - 5
    cx1 = max(p[0] for p in corners) + 5
    cy1 = max(p[1] for p in corners) + 5
    pix = page.get_pixmap(clip=pymupdf.Rect(cx0, cy0, cx1, cy1), dpi=DPI)
    src = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)

    w = int(2 * HALF_M[0] / M_PER_PX)
    hh = int(2 * HALF_M[1] / M_PER_PX)
    dlon = (lon_e - lon_w) / w
    dlat = (lat_n - lat_s) / hh
    s = DPI / 72

    def src_px(i, j):
        x, y = to_page(lon_w + i * dlon, lat_n - j * dlat)
        return (x - cx0) * s, (y - cy0) * s

    p00, p10, p01 = src_px(0, 0), src_px(1, 0), src_px(0, 1)
    coeffs = (p10[0] - p00[0], p01[0] - p00[0], p00[0], p10[1] - p00[1], p01[1] - p00[1], p00[1])
    img = src.transform((w, hh), Image.AFFINE, coeffs, resample=Image.BICUBIC)
    img.save(out, quality=84)
    print(f'{out}: {w}x{hh} px, bounds S {lat_s:.6f} W {lon_w:.6f} N {lat_n:.6f} E {lon_e:.6f}')


def page_viewports(doc, page):
    """Read /VP entries (bbox, name, GPTS, LPTS) without a GDAL install."""
    out = []
    text = doc.xref_object(page.xref)
    for m in re.finditer(r'/BBox \[([^\]]+)\]\s*/Name <([0-9A-F]+)>\s*/Measure (\d+) 0 R', text):
        bbox = [float(x) for x in m.group(1).split()]
        name = bytes.fromhex(m.group(2)).decode('utf-16').strip('\x00')
        meas = doc.xref_object(int(m.group(3)))
        g = [float(x) for x in re.search(r'/GPTS \[([^\]]+)\]', meas).group(1).split()]
        l = [float(x) for x in re.search(r'/LPTS \[([^\]]+)\]', meas).group(1).split()]
        out.append({'bbox': bbox, 'name': name, 'gpts': list(zip(g[::2], g[1::2])), 'lpts': list(zip(l[::2], l[1::2]))})
    return out


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
