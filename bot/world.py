"""The world view: where the Surg-E dummies are, which of them the wrench can reach, and the Okay button."""
import re
import cv2
import numpy as np


NORMAL_PITCH = 88.0     # one tile, in pixels of a 1280-wide picture, at the zoom the bot was first built on


def _faces(frame):
    """Green Surg-E face blobs [(x, y, w, h)] of any size."""
    b, g, r = [frame[:, :, i].astype(int) for i in range(3)]
    face = ((g > 170) & (r > 100) & (r < 190) & (b > 80) & (b < 170) & (g - r > 35) & (g - b > 35)).astype(np.uint8)
    n, _, st, cen = cv2.connectedComponentsWithStats(cv2.morphologyEx(face, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)))
    return [(cen[i][0], cen[i][1], st[i][2], st[i][3]) for i in range(1, n) if st[i][4] > 40]


def tile(frame):
    """The size of one tile on screen right now, in pixels, measured from the dummy grid: the commonest distance
    between neighbouring faces on the same row. None if there are too few faces to tell. Makes the bot zoom-proof."""
    f = [(x, y, w) for x, y, w, h in _faces(frame) if w >= 8 and 0.9 <= w / max(h, 1) <= 1.8]
    d = []
    for x, y, w in f:
        near = [x2 - x for x2, y2, w2 in f if 0 < x2 - x < 9 * w and abs(y2 - y) < 0.25 * w and 0.75 < w2 / w < 1.33]
        if near:
            d.append(min(near))
    if len(d) < 4:
        return None
    d = np.array(d)
    m = np.median(d)
    d = d[np.abs(d - m) < 0.15 * m]                    # gaps where a dummy is missing count double: leave them out
    return float(np.median(d)) if len(d) >= 3 else None


def surges(frame, pitch=None):
    """Every whole Surg-E head on screen as (x, y, marked, score, pitch): y is the click point (middle of the dummy),
    score the light-grey pixel count round it in normal-zoom units (the wrench marker adds to it)."""
    z = frame.shape[1] / 1280.0
    pitch = pitch or tile(frame) or NORMAL_PITCH * z
    k = pitch / NORMAL_PITCH                           # pixels per normal-zoom pixel
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    grey = ((hsv[:, :, 1] < 45) & (hsv[:, :, 2] > 135)).astype(np.uint8)
    H, W = frame.shape[:2]
    out = []
    for x, y, w, h in _faces(frame):
        if not (20 * k <= w <= 30 * k * 1.5 and 15 * k <= h <= 24 * k * 1.5 and w * h > 220 * k * k):
            continue                                    # a whole face only: a covered one could be anything
        x, y = int(x), int(y)
        # keep clear of the game's own buttons round the edge and of the chat box (screen units, not zoom)
        if x < 150 * z or x > 1130 * z or y < 160 * z or y > 850 * z:
            continue
        t = grey[max(0, int(y - 22 * k)):int(y + 62 * k), max(0, int(x - 42 * k)):int(x + 42 * k)]
        sc = t.sum() / (k * k)
        out.append((x, int(y + 22 * k), 850 <= sc <= 1100, int(sc), pitch))
    return out


def surges_over_time(grab, n=8, gap=0.15):
    """Which dummies the wrench can reach. The game's marker over those pulses about once a second, so a reachable
    dummy's reading swings by hundreds from frame to frame and a plain one's does not move at all (measured
    6 December 2026: plain 894-948 with a spread under 10, marked spread 250-630). A fixed level does not work: the
    plain reading itself moves from one evening to the next. Returns ([(x, y, marked, spread)], pitch)."""
    import time
    seen, pitches = {}, []
    for i in range(n):
        f = grab()
        p = tile(f)
        if p:
            pitches.append(p)
        for x, y, m, s, _ in surges(f, p):
            key = (round(x / 20), round(y / 20))
            e = seen.setdefault(key, [x, y, s, s, 0])
            e[2], e[3], e[4] = min(e[2], s), max(e[3], s), e[4] + 1
        if i < n - 1:
            time.sleep(gap)
    pitch = float(np.median(pitches)) if pitches else None
    return [(x, y, hi - lo >= 100 and c >= n // 2, hi - lo) for x, y, lo, hi, c in seen.values()], pitch


def player_name(frame, ocr):
    """The name in the box at the top left (the player's own)."""
    z = frame.shape[1] / 1280.0
    crop = cv2.resize(frame[int(12 * z):int(56 * z), int(95 * z):int(320 * z)], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    for t, x, y in find_words(crop, ocr):
        t = re.sub(r'[^A-Za-z0-9_]', '', t)
        if len(t) >= 3:
            return t
    return None


def similar(read, name):
    """The text reader's version of a name against the name: a letter or two may be misread ("AirCafcher") and
    a stray mark read on either end ("aPlayerNamela"), but nothing shorter than the name less two letters."""
    import difflib
    read, name = read.lower(), name.lower()
    if len(read) < max(3, len(name) - 2):
        return False
    if name in read:
        return True
    best = max(difflib.SequenceMatcher(None, read[i:i + len(name)], name).ratio() for i in range(max(1, len(read) - len(name) + 1)))
    return best >= 0.8


def find_player(grab, ocr, name, tries=3):
    """Where the player stands: the name tag over the character. Returns (x, tag_y) or None. The text reader misses
    the tag at one size and reads it at another (the hat and the sparkles round it change from frame to frame), so the
    middle of the screen is read at 1x, 2x and 3x, then the wider screen. The dummy row the player stands in has its
    faces 0.6 tile below the tag (measured at 0.66x, 1x and 1.5x zoom on 6 December 2026)."""
    import time
    key = re.sub(r'[^a-z0-9]', '', name.lower())
    crops = [((0.3, 0.2, 0.7, 0.65), 1), ((0.3, 0.2, 0.7, 0.65), 2), ((0.3, 0.2, 0.7, 0.65), 3),
             ((0.1, 0.1, 0.5, 0.85), 2), ((0.5, 0.1, 0.9, 0.85), 2)]
    for i in range(tries):
        f = grab()
        H, W = f.shape[:2]
        for (a0, b0, a1, b1), fx in crops:
            x0, y0, x1, y1 = int(W * a0), int(H * b0), int(W * a1), int(H * b1)
            r, _ = ocr(cv2.resize(f[y0:y1, x0:x1], None, fx=fx, fy=fx, interpolation=cv2.INTER_CUBIC))
            hits = []
            for box, t, sc in r or []:
                t = re.sub(r'[^a-z0-9]', '', t.lower())
                if similar(t, key):
                    hits.append((int((box[0][0] + box[2][0]) / 2 / fx) + x0, int((box[0][1] + box[2][1]) / 2 / fx) + y0))
            if len(hits) == 1:
                return hits[0]
        time.sleep(0.25)
    return None


def _slot_yellow(frame, x0=425, x1=550):
    """Rows (y) holding the yellow corners round a selected hotbar slot between x0 and x1 (normal-zoom units),
    searched from the bottom edge up to the middle of the screen (the hotbar moves up when the inventory is open).
    The yellow dashed lines of the world give a few rows at most; the corners give 30 or more."""
    z = frame.shape[1] / 1280.0
    H = frame.shape[0]
    y0 = int(H * 0.55)
    p = frame[y0:H, int(x0 * z):int(x1 * z)].astype(int)
    b, g, r = p[:, :, 0], p[:, :, 1], p[:, :, 2]
    return np.nonzero(((r > 200) & (g > 150) & (g < 215) & (b < 120)).sum(1) >= 3)[0] + y0


def wrench_selected(frame):
    """True when the yellow corners sit round the first hotbar slot (the wrench), else False."""
    z = frame.shape[1] / 1280.0
    rows = _slot_yellow(frame)
    return len(rows) >= 30 * z and rows.max() - rows.min() < 140 * z


def wrench_slot(frame):
    """Centre of the first hotbar slot, taken from whichever slot shows the yellow selection corners, or None when no
    hotbar is on screen (then a click would land on the world)."""
    z = frame.shape[1] / 1280.0
    rows = _slot_yellow(frame, 425, 860)
    if len(rows) < 30 * z or rows.max() - rows.min() > 140 * z:
        return None
    return int(490 * z), int((rows.min() + rows.max()) / 2)


def find_words(frame, ocr, y0=0):
    """Every piece of text on screen with its centre: [(text, x, y)]. Slow; used only between surgeries."""
    r, _ = ocr(frame)
    out = []
    for box, text, _ in r or []:
        out.append((text, int((box[0][0] + box[2][0]) / 2), int((box[0][1] + box[2][1]) / 2) + y0))
    return out


def confirm_dialog(frame, ocr):
    """The "Are you sure you want to perform surgery" window: returns the Okay button's centre, or None."""
    words = find_words(frame, ocr)
    text = re.sub(r'[^a-z]', '', ' '.join(w[0] for w in words).lower())
    if 'performsurgery' not in text and 'anatomicaldummy' not in text:
        return None, text
    for t, x, y in words:
        if re.sub(r'[^a-z]', '', t.lower()) in ('okay', 'okayl', 'okayi', 'okay1'):
            return (x, y), text
    for t, x, y in words:                                # "Cancel Okay!" read as one piece: Okay is its right part
        s = re.sub(r'[^a-z]', '', t.lower())
        if s.startswith('cancel') and 'okay' in s:
            return (x + int(0.25 * len(t) * 20), y), text
    return None, text


import os
_X = cv2.imread(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'close_x.png'))


def close_button(frame):
    """The X in the corner of a window that is not ours (the player's own menu, say). Returns its centre or None."""
    z = frame.shape[1] / 1280.0
    t = _X if abs(z - 1) < 0.02 else cv2.resize(_X, None, fx=z, fy=z, interpolation=cv2.INTER_AREA)
    _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(frame, t, cv2.TM_CCOEFF_NORMED))
    return (x + t.shape[1] // 2, y + t.shape[0] // 2) if score > 0.8 else None
