"""Reads the surgery window off one screen picture: the readout lines, the message, and which tool buttons are there.

Text is read line by line. Each piece of a line is first looked up among pieces seen before (bot/learned/pieces.npz);
only a piece never seen is sent to the local text reader (RapidOCR, runs offline), and then remembered.
"""
import json, os, re, sys, time
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'tools'))
import grid
from read_clip import squash, parse, FIST_DESKTOP

SLOT = {'defib': (0, 0), 'sponge': (1, 0), 'anesthetic': (2, 0), 'stitches': (3, 0), 'scalpel': (4, 0), 'ultrasound': (5, 0),
        'antiseptic': (0, 1), 'fixit': (1, 1), 'labkit': (2, 1), 'antibiotics': (3, 1), 'transfusion': (4, 1), 'splint': (5, 1),
        'pins': (0, 2), 'clamp': (1, 2)}
TOOL_AT = {v: k for k, v in SLOT.items()}
EMPTY = cv2.imread(os.path.join(HERE, 'empty_slot.png')).astype(np.float32)
ICON = {t: cv2.imread(os.path.join(HERE, 'icons', f'icon_{t}.png')) for t in SLOT}
LINE = 33.4            # line pitch at the 1024-wide size
DIAG = [('brokehisarm', 'broken_arm'), ('brokehisleg', 'broken_leg'), ('braintumor', 'brain_tumor'), ('appendicitis', 'appendicitis'),
        ('nosejob', 'nose_job'), ('heartattack', 'heart_attack'), ('worldlock', 'swallowed_wl'), ('puncturedlung', 'serious_trauma'),
        ('massivetrauma', 'massive_trauma'), ('spineisdamaged', 'herniated_disc'), ('tumorintheirlung', 'lung_tumor'),
        ('liverinfection', 'liver_infection'), ('monkeyflu', 'monkey_flu'), ('turtleflu', 'turtle_flu'), ('birdflu', 'bird_flu'),
        ('kidney', 'kidney_failure'), ('everything', 'broken_everything'), ('headinjury', 'serious_head_injury'),
        # headlines after the organ is reached or fixed (for joining a surgery part-way)
        ('theappendix', 'appendicitis'), ('foundthetumor', 'brain_tumor'), ('heartisnowexposed', 'heart_attack'),
        ('newarteries', 'heart_attack'), ('openedthestomach', 'swallowed_wl'), ('gotthelockout', 'swallowed_wl'),
        ('vertebrae', 'herniated_disc'), ('verfebrae', 'herniated_disc'), ('repairedthedisc', 'herniated_disc'),
        ('lungpuncture', 'serious_trauma'), ('internalbleed', 'massive_trauma'), ('nasalarea', 'nose_job')]

_ocr = None
def ocr():
    global _ocr
    if _ocr is None:
        from rapidocr_onnxruntime import RapidOCR
        _ocr = RapidOCR()
    return _ocr


class Pieces:
    """Pictures of text pieces already read, so the same piece is never sent to the text reader twice."""
    def __init__(self, path=os.path.join(HERE, 'learned', 'pieces.npz')):
        self.path, self.items, self.dirty, self.hits, self.misses = path, {}, False, 0, 0   # (h, w) -> [(mask, text)]
        if os.path.exists(path):
            try:
                z = np.load(path, allow_pickle=True)
                for m, t in zip(z['masks'], z['texts']):
                    self.items.setdefault(m.shape, []).append((m, str(t)))
            except Exception:                              # cut short (the bot stopped while saving): start afresh
                self.items = {}
                os.replace(path, path + '.broken')

    def find(self, mask):
        """The remembered text of a piece that looks the same, allowing one pixel of drift.
        Two pieces that differ in a single digit differ by 40 pixels or more, so the match must be much closer than that."""
        h, w = mask.shape
        limit = min(0.03 * max(1, int(mask.sum())), 30)
        for dh in (0, -1, 1):
            for dw in (0, -1, 1):
                for m, t in self.items.get((h + dh, w + dw), ()):
                    hh, ww = min(h, m.shape[0]) - 1, min(w, m.shape[1]) - 1
                    if hh < 4 or ww < 4:
                        continue
                    for oy in (0, 1):
                        for ox in (0, 1):
                            for py in (0, 1):
                                for px in (0, 1):
                                    if (oy and py) or (ox and px):
                                        continue
                                    a = mask[oy:oy + hh, ox:ox + ww]
                                    c = m[py:py + hh, px:px + ww]
                                    edge = int(mask.sum()) - int(a.sum()) + int(m.sum()) - int(c.sum())
                                    if int((a != c).sum()) + edge < limit:
                                        self.hits += 1
                                        return t
        self.misses += 1
        return None

    def add(self, mask, text):
        self.items.setdefault(mask.shape, []).append((mask.copy(), text))
        self.dirty = True

    def save(self):
        if not self.dirty:
            return
        masks, texts = [], []
        for v in self.items.values():
            for m, t in v:
                masks.append(m); texts.append(t)
        arr = np.empty(len(masks), dtype=object)
        arr[:] = masks
        tmp = self.path + '.tmp.npz'                       # written whole first, so a stop mid-save cannot spoil it
        np.savez_compressed(tmp, masks=arr, texts=np.array(texts, dtype=object))
        os.replace(tmp, self.path)
        self.dirty = False

    def __len__(self):
        return sum(len(v) for v in self.items.values())


def text_mask(img):
    """Text is brighter and more colourful than the see-through teal window behind it."""
    return (img.max(2) > 186).astype(np.uint8)


def colour_of(img, mask):
    px = img[mask > 0]
    if len(px) < 20:
        return 'none'
    b, g, r = np.median(px, 0)
    if r > 170 and g < 110 and b < 120:
        return 'red'
    if r > 185 and 110 <= g < 215 and b < 140:
        return 'orange'
    if g > 170 and r < 160 and b < 160:
        return 'green'
    if b > 170 and r < 190:
        return 'blue'
    return 'pale'


def tools_on_tray(frame, tray, z):
    """Which buttons hold a tool, by comparing each square with an empty one. Returns {tool: (x, y)} click points.
    A window taller than the screen cuts the bottom row at its lower edge: only the part that shows is compared, and
    the click goes to the middle of that part."""
    out, scores = {}, {}
    edge = frame.shape[0] - 37 * z                       # the window's inner bottom edge when it fills the screen
    for k, tool in TOOL_AT.items():
        cx, cy, _ = tray[k]
        w, h = 35 * z, 29 * z
        if cx + w >= frame.shape[1] or cx - w < 0 or cy - h < 0:
            continue
        bottom = min(cy + h, edge, frame.shape[0] - 1)
        rows = int(58 * (bottom - (cy - h)) / (2 * h))
        if rows < 14:
            continue                                      # too little of the square shows to tell
        p = frame[int(round(cy - h)):int(round(cy + h)), int(round(cx - w)):int(round(cx + w))]
        if p.shape[0] < 10:
            continue
        p = cv2.resize(p, (70, 58), interpolation=cv2.INTER_AREA).astype(np.float32)[:rows]
        busy = float((np.abs(p - EMPTY[:rows]).max(2) > 38).mean())
        scores[tool] = round(busy, 3)
        if busy > 0.045:
            out[tool] = (cx, cy if rows >= 56 else (cy - h + bottom) / 2)
    return out, scores


def read(frame, pieces=None, full=False, learn=True):
    """Returns None when no settled surgery window is on screen, else a dict with the readout.
    full=True reads every piece with the text reader and ignores the remembered pieces (the slow, careful way).
    learn=False only uses remembered pieces: if any piece is new it returns {'ok': False, 'unknown': True} at once,
    which is how a window that is still fading in is told from one that is ready."""
    z = frame.shape[1] / 1024.0
    tray = grid.find_tray(frame, z)
    if not tray:
        return None
    left = tray[(0, 0)][0] - grid.BOX[0] * z / 2          # left edge of the first square
    top = tray[(0, 0)][1] - grid.BOX[1] * z / 2
    x0 = int(max(0, left - 16 * z))
    # the fist icon marks the top of the window
    fist = FIST_DESKTOP if abs(z - 1) < 0.02 else cv2.resize(FIST_DESKTOP, None, fx=z, fy=z, interpolation=cv2.INTER_CUBIC)
    band = frame[:max(1, int(top)), max(0, x0 - int(20 * z)):x0 + int(140 * z)]
    score, fy = 0.0, 0
    if band.shape[0] > fist.shape[0] + 2 and band.shape[1] > fist.shape[1] + 2:
        _, score, _, (fx, fy) = cv2.minMaxLoc(cv2.matchTemplate(band, fist, cv2.TM_CCOEFF_NORMED))
    scrolled = score < 0.6                                 # no fist: the window is taller than the screen and has been scrolled
    first = 4 * z if scrolled else fy + 47 * z             # top of the first text line under the title
    rows, colours, lines, t_read = [], [], [], 0.0
    n = int(round((top - 44 * z - first) / (LINE * z))) + 1
    # the window sits in the middle of the screen, so its right edge mirrors its left one: stop just short of the border
    x1 = int(min(frame.shape[1], frame.shape[1] - left + 20 * z))
    for j in range(n):
        y = top - 44 * z - (n - 1 - j) * LINE * z
        ya, yb = int(round(y - 3 * z)), int(round(y + LINE * z - 2 * z))
        strip = frame[max(0, ya):yb, x0:x1]
        m = text_mask(strip)
        cols = np.where(m.sum(0) > 0)[0]
        if len(cols) < 5:
            continue
        # pieces are separated by gaps wider than a word space
        cut = np.where(np.diff(cols) > 17 * z)[0]
        parts, texts = [], []
        for a, b in zip([cols[0]] + [cols[i + 1] for i in cut], [cols[i] for i in cut] + [cols[-1]]):
            if b - a < 12 * z:
                continue                                   # a sliver: the window border or the pointer, not text
            pm = m[:, a:b + 1]
            rws = np.where(pm.sum(1) > 0)[0]
            pm = pm[rws[0]:rws[-1] + 1]
            crop = strip[:, max(0, a - 6):b + 7]
            t = None if full or pieces is None else pieces.find(pm)
            if t is None and not learn:
                return {'ok': False, 'unknown': True, 'scrolled': scrolled}
            if t is None:
                t0 = time.time()
                r, _ = ocr()(cv2.resize(crop, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC), use_det=False, use_cls=False)
                t_read += time.time() - t0
                t = re.sub(r'[^ -~]', '', r[0][0] if r else '').strip()
                if len(re.sub(r'[^A-Za-z0-9]', '', t)) < 3:
                    t = ''                                 # not text: remembered as nothing so it is not read again
                if pieces is not None and not full:
                    pieces.add(pm, t)
            if t:
                parts.append((t, colour_of(strip[rws[0]:rws[-1] + 1, a:b + 1], pm), pm))
        if parts:
            rows.append(' '.join(p[0] for p in parts))
            colours.append([p[1] for p in parts])
            lines.append(parts)
    o = parse(rows)
    if not o:
        return {'ok': False, 'rows': rows, 'scrolled': scrolled}
    sq = [squash(r) for r in rows]
    # the view line by colour as well as by words
    for r, c in zip(sq, colours):
        if 'hardtosee' in r or ('becoming' in r and 'orange' in c):
            o['vis'] = 'hard'
        if 'cantsee' in r or ('whatyouaredoing' in r):
            o['vis'] = 'blind'
    i = next((i for i, r in enumerate(sq) if 'pulse' in r and 'status' in r), None)
    o['awakeBlue'] = None
    if i is not None and o['status'] == 'Awake' and len(colours[i]) >= 2:
        o['awakeBlue'] = colours[i][-1] != 'red'
    head = ''.join(sq[:i]) if i else ''
    o['diag'] = next((d for k, d in DIAG if k in head), None)
    o['undiagnosed'] = 'notbeendiagnosed' in head
    buttons, scores = tools_on_tray(frame, tray, z)
    o['buttons'] = sorted(buttons)
    o['bonesShown'] = any('bones' in r or 'broken' in r and 'shattered' in r for r in sq)
    o['condKnown'] = bool(o['diag']) and 'ultrasound' not in buttons
    o['heartStoppedNow'] = o.pop('heart_stopped_now')
    o['failed'] = o['fail'] is not None or any('skillfa' in r for r in sq)
    o.update(ok=True, scrolled=scrolled, box=(x0, int(max(0, first - 50 * z)), x1, int(top)), rows=rows, click=buttons, busy=scores, rows_seen=tray['rows_seen'], t_read=round(t_read, 3),
             bottom_cut=tray[(0, 2)][1] + 34 * z > frame.shape[0],
             key='|'.join(sq) + '#' + ','.join(sorted(buttons)))
    return o
