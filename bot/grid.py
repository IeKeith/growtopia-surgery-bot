"""Finds the tool tray of the surgery window: 15 grey squares, 6 + 6 + 3, wherever the window has moved to."""
import cv2
import numpy as np

PITCH = (132.6, 113.0)        # distance between squares at the 1024-wide size
BOX = (80, 67)                # size of one square at that size
COLS, ROWS = 6, 3
SLOTS = [(c, r) for r in range(ROWS) for c in range(COLS) if r < 2 or c < 3]


def grey_boxes(frame, z):
    """Grey squares of the tray size. z = window width / 1024."""
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    m = ((hsv[:, :, 1] < 40) & (hsv[:, :, 2] > 120) & (hsv[:, :, 2] < 215)).astype(np.uint8) * 255
    k = max(3, int(round(5 * z)) | 1)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((k, k), np.uint8))
    _, _, st, _ = cv2.connectedComponentsWithStats(m)
    out = []
    for x, y, w, h, a in st[1:]:
        if 0.85 * BOX[0] * z < w < 1.2 * BOX[0] * z and 0.85 * BOX[1] * z < h < 1.2 * BOX[1] * z and a > 0.3 * w * h:
            out.append((x, y, w, h, a))
    return out


def find_tray(frame, z):
    """Returns {(col, row): (cx, cy, fill)} for the 15 squares, or None when no tray is on screen.
    fill = share of the square that is plain grey: about 0.93 when empty, lower under an icon."""
    boxes = grey_boxes(frame, z)
    if len(boxes) < 8:
        return None
    px, py = PITCH[0] * z, PITCH[1] * z
    best = None
    for bx, by, *_ in boxes:                       # try each box as a lattice anchor, keep the one most boxes agree with
        fit = []
        for x, y, w, h, a in boxes:
            c, r = (x - bx) / px, (y - by) / py
            if abs(c - round(c)) < 0.08 and abs(r - round(r)) < 0.08:
                fit.append((int(round(c)), int(round(r)), x, y, w, h, a))
        if best is None or len(fit) > len(best):
            best = fit
    if len(best) < 8:
        return None
    c0, r0 = min(f[0] for f in best), min(f[1] for f in best)
    c1, r1 = max(f[0] for f in best), max(f[1] for f in best)
    if c1 - c0 != COLS - 1 or r1 - r0 > ROWS - 1 or r1 == r0:
        return None                                # both end columns and at least the two full rows must be seen
    full = [r for r in range(r0, r1 + 1) if sum(1 for f in best if f[1] == r) >= 5]
    if not full or full[0] != r0:
        return None                                # the top row seen must be a full one (the third row has 3 squares)
    ox = float(np.median([x - (c - c0) * px for c, r, x, *_ in best]))
    oy = float(np.median([y - (r - r0) * py for c, r, x, y, *_ in best]))
    seen = {(c - c0, r - r0): a / (BOX[0] * z * BOX[1] * z) for c, r, x, y, w, h, a in best}
    tray = {'rows_seen': r1 - r0 + 1}
    for c, r in SLOTS:
        tray[(c, r)] = (ox + c * px + BOX[0] * z / 2, oy + r * py + BOX[1] * z / 2, seen.get((c, r), 0.0))
    return tray
