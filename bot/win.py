"""Finds the Growtopia window, grabs its picture and sends it clicks and keys."""
import ctypes, time
from ctypes import wintypes
import numpy as np
import win32con, win32gui, win32ui, win32api

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)      # real pixels on every monitor
except Exception:
    ctypes.windll.user32.SetProcessDPIAware()


def find_window():
    found = []
    def cb(h, _):
        if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h) == 'Growtopia' and win32gui.GetClassName(h) == 'AppClass':
            found.append(h)
    win32gui.EnumWindows(cb, None)
    if not found:
        raise SystemExit('Growtopia window not found')
    return found[0]


def client_rect(h):
    """Left, top, width and height of the game picture, in screen pixels."""
    _, _, w, hh = win32gui.GetClientRect(h)
    x, y = win32gui.ClientToScreen(h, (0, 0))
    return x, y, w, hh


def grab(h):
    """The game picture as a BGR array. Reads the window itself, so other windows on top do not matter."""
    x, y, w, hh = client_rect(h)
    wdc = win32gui.GetWindowDC(h)
    src = win32ui.CreateDCFromHandle(wdc)
    mem = src.CreateCompatibleDC()
    bmp = win32ui.CreateBitmap()
    bmp.CreateCompatibleBitmap(src, w, hh)
    mem.SelectObject(bmp)
    ok = ctypes.windll.user32.PrintWindow(h, mem.GetSafeHdc(), 1 | 2)     # client area only, full content
    a = np.frombuffer(bmp.GetBitmapBits(True), np.uint8).reshape(hh, w, 4)[:, :, :3].copy()
    win32gui.DeleteObject(bmp.GetHandle()); mem.DeleteDC(); src.DeleteDC(); win32gui.ReleaseDC(h, wdc)
    return a if ok else None


_mss = None
def grab_screen(h):
    """The game picture copied from the screen (the window must not be covered)."""
    global _mss
    import mss
    if _mss is None:
        _mss = mss.MSS()
    x, y, w, hh = client_rect(h)
    return np.array(_mss.grab({'left': x, 'top': y, 'width': w, 'height': hh}))[:, :, :3].copy()


def focus(h):
    """Brings the game to the front (needed for real clicks and keys)."""
    if win32gui.GetForegroundWindow() == h:
        return True
    try:
        if win32gui.IsIconic(h):
            win32gui.ShowWindow(h, win32con.SW_RESTORE)
        win32api.keybd_event(win32con.VK_MENU, 0, 0, 0)          # Windows only lets a process take the front after input
        win32gui.SetForegroundWindow(h)
        win32api.keybd_event(win32con.VK_MENU, 0, win32con.KEYEVENTF_KEYUP, 0)
    except Exception:
        pass
    time.sleep(0.15)
    return win32gui.GetForegroundWindow() == h


def click(h, x, y, hold=0.04):
    """Left click at a point of the game picture."""
    cx, cy, _, _ = client_rect(h)
    win32api.SetCursorPos((int(cx + x), int(cy + y)))
    time.sleep(0.03)
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(hold)
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)


def park(h, x=None, y=None):
    """Moves the pointer off the buttons so it never covers what is read next."""
    cx, cy, w, hh = client_rect(h)
    win32api.SetCursorPos((int(cx + (w - 30 if x is None else x)), int(cy + (hh * 0.55 if y is None else y))))


def hold_key(vk, seconds):
    sc = win32api.MapVirtualKey(vk, 0)
    win32api.keybd_event(vk, sc, 0, 0)
    time.sleep(seconds)
    win32api.keybd_event(vk, sc, win32con.KEYEVENTF_KEYUP, 0)


def key_down(vk):
    """True while the user holds this key (used as the stop key)."""
    return bool(win32api.GetAsyncKeyState(vk) & 0x8000)


def _scale(h):
    """Screen pixels per window unit: the game is not DPI aware, so Windows stretches it on a scaled monitor."""
    u = ctypes.windll.user32
    try:
        dx, dy = ctypes.c_uint(), ctypes.c_uint()
        ctypes.windll.shcore.GetDpiForMonitor(u.MonitorFromWindow(h, 2), 0, ctypes.byref(dx), ctypes.byref(dy))
        return dx.value / float(u.GetDpiForWindow(h))
    except Exception:
        return 1.0


def post_click(h, x, y, hold=0.07):
    """Left click sent to the game window as messages: the real pointer does not move and the game need not be in front.
    x, y are in the pixels of the picture grab_screen returns (tested: the game takes them unscaled)."""
    lp = win32api.MAKELONG(int(round(x)), int(round(y)))
    win32gui.PostMessage(h, win32con.WM_MOUSEMOVE, 0, lp)
    time.sleep(0.04)
    win32gui.PostMessage(h, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, lp)
    time.sleep(hold)
    win32gui.PostMessage(h, win32con.WM_LBUTTONUP, 0, lp)


def post_key(h, vk, seconds):
    sc = win32api.MapVirtualKey(vk, 0)
    win32gui.PostMessage(h, win32con.WM_KEYDOWN, vk, 1 | (sc << 16))
    time.sleep(seconds)
    win32gui.PostMessage(h, win32con.WM_KEYUP, vk, 1 | (sc << 16) | (3 << 30))


def post_drag(h, x, y0, y1, steps=8):
    """Drags inside the game window (scrolls a window that is taller than the screen)."""
    win32gui.PostMessage(h, win32con.WM_MOUSEMOVE, 0, win32api.MAKELONG(int(x), int(y0)))
    time.sleep(0.04)
    win32gui.PostMessage(h, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, win32api.MAKELONG(int(x), int(y0)))
    for i in range(1, steps + 1):
        time.sleep(0.03)
        win32gui.PostMessage(h, win32con.WM_MOUSEMOVE, win32con.MK_LBUTTON, win32api.MAKELONG(int(x), int(y0 + (y1 - y0) * i / steps)))
    time.sleep(0.05)
    win32gui.PostMessage(h, win32con.WM_LBUTTONUP, 0, win32api.MAKELONG(int(x), int(y1)))


def covered(h):
    """True when another window hides part of the game picture (the picture is copied off the screen)."""
    if win32gui.IsIconic(h):
        return True
    x, y, w, hh = client_rect(h)
    for fx, fy in ((0.1, 0.1), (0.5, 0.1), (0.9, 0.1), (0.1, 0.5), (0.5, 0.5), (0.9, 0.5), (0.1, 0.9), (0.5, 0.9), (0.9, 0.9)):
        try:
            top = win32gui.WindowFromPoint((int(x + w * fx), int(y + hh * fy)))
        except Exception:
            return True
        if top != h and win32gui.GetAncestor(top, 2) != h:
            return True
    return False
