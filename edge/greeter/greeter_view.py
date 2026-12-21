# pyright: reportMissingImports=false, reportMissingModuleSource=false, reportAttributeAccessIssue=false
"""The login screen (GTK3). Knows nothing about LightDM or the agent; edge/tools/greeter_preview.py runs it alone.

Colours come from dashboard/DESIGN.md. Decoration (CSS, icons) must never be able to crash the greeter.
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
gi.require_version("Pango", "1.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk, Pango  # noqa: E402
from greeter_state import IDLE, Screen, vietnamese_date  # noqa: E402

ICONS = Path(__file__).resolve().parent / "icons"
FORM_IDLE_SECONDS = 60
TONES = ("neutral", "ok", "warn", "danger")

# __N__ = N pixels on a 1080-pixel-high screen
CSS_SIZES = (8, 10, 12, 20, 22, 24, 28, 32, 40, 52)
CSS = """
* { font-family: "Noto Sans", "DejaVu Sans", sans-serif; }
window { background-color: #F6F7F6; color: #1B2220; }
.title { font-size: __52__; font-weight: 600; }
.title.neutral { color: #1B2220; }
.title.ok { color: #2F7D4F; }
.title.warn { color: #85520C; }
.title.danger { color: #B3362B; }
.hint { font-size: __28__; color: #5A6562; }
.clock { font-size: __40__; font-weight: 600; }
.machine { font-size: __28__; font-weight: 600; }
.corner { font-size: __22__; color: #5A6562; }
.heading { font-size: __32__; font-weight: 600; }
.field { font-size: __20__; color: #5A6562; }
.error { font-size: __20__; color: #B3362B; }
button, entry {
  background-image: none; box-shadow: none; text-shadow: none; -gtk-icon-shadow: none;
  border-radius: 4px; transition: none; outline-style: none;
}
entry {
  font-size: __22__; padding: __8__ __12__; background-color: #FFFFFF; color: #1B2220;
  caret-color: #1B2220; border: 2px solid #7B8782;
}
entry:focus { border-color: #0E5A61; }
entry:disabled { color: #5A6562; background-color: #F6F7F6; }
button { font-size: __20__; padding: __10__ __24__; border: 2px solid transparent; }
button.primary { background-color: #0E5A61; color: #FFFFFF; }
button.primary:hover { background-color: #0A474D; }
button.primary:focus { border-color: #1B2220; }
button.primary:disabled { background-color: #5A6562; color: #FFFFFF; }
button.quiet { background-color: transparent; color: #5A6562; }
button.quiet:hover { color: #1B2220; }
button.quiet:focus { border-color: #0E5A61; }
"""


def _now() -> datetime:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("Asia/Ho_Chi_Minh"))
    except Exception:  # no tz database: the machine's own time is the best available
        return datetime.now()


def _label(css_class: str, **props) -> Gtk.Label:
    label = Gtk.Label(**props)
    label.get_style_context().add_class(css_class)
    return label


def _wrapped(css_class: str) -> Gtk.Label:
    return _label(
        css_class, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR, justify=Gtk.Justification.CENTER, xalign=0.5
    )


class GreeterView(Gtk.Window):
    def __init__(self, on_password: Callable[[str, str], None], on_form_closed: Callable[[], None] | None = None):
        super().__init__(title="Login", decorated=False)
        self._on_password, self._on_form_closed = on_password, on_form_closed
        self._screen: Screen | None = None
        self._scale = 1.0
        self._size: tuple[int, int] | None = None
        self._others: list[Gtk.Window] = []
        self._form_open = False
        self._checking = False
        self._idle_id: int | None = None

        self._css = Gtk.CssProvider()
        Gtk.StyleContext.add_provider_for_screen(
            Gdk.Screen.get_default(), self._css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )
        self._build()
        self.set_screen(IDLE)
        self._tick_clock()
        GLib.timeout_add_seconds(1, self._tick_clock)

        self.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
        self.connect("key-press-event", self._on_key)
        self.connect("button-press-event", self._on_activity)
        self.connect("map-event", self._on_map)
        display_screen = Gdk.Screen.get_default()
        display_screen.connect("monitors-changed", self._fit)
        display_screen.connect("size-changed", self._fit)
        self._fit()

    # ---------------------------------------------------------------- layout
    def _build(self) -> None:
        overlay = Gtk.Overlay()
        # The base child is empty and the content floats over it, so content never forces the window's size.
        overlay.add(Gtk.Box())
        self.add(overlay)

        self._machine = _label("machine", halign=Gtk.Align.START, valign=Gtk.Align.START)
        when = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, halign=Gtk.Align.END, valign=Gtk.Align.START)
        self._clock = _label("clock", xalign=1.0)
        self._date = _label("corner", xalign=1.0)
        when.add(self._clock)
        when.add(self._date)
        self._technician = Gtk.Button(
            label="Đăng nhập kỹ thuật viên (F2)", halign=Gtk.Align.END, valign=Gtk.Align.END, no_show_all=True
        )
        self._technician.get_style_context().add_class("quiet")
        self._technician.set_can_focus(False)  # F2 is the keyboard way in; a stray Enter must not open the form
        self._technician.connect("clicked", lambda _b: self.open_form())
        self._technician.show()
        self._corners = (self._machine, when, self._technician)

        self._message = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self._icon = Gtk.Image()
        self._title, self._hint = _wrapped("title"), _wrapped("hint")
        for widget in (self._icon, self._title, self._hint):
            self._message.pack_start(widget, False, False, 0)

        self._stack = Gtk.Stack(
            transition_type=Gtk.StackTransitionType.NONE, halign=Gtk.Align.FILL, valign=Gtk.Align.CENTER
        )
        self._stack.add_named(self._message, "message")
        self._stack.add_named(self._build_form(), "form")
        for widget in (self._stack, *self._corners):
            overlay.add_overlay(widget)

    def _build_form(self) -> Gtk.Widget:
        self._form = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER)
        self._user = Gtk.Entry()
        self._password = Gtk.Entry(visibility=False, input_purpose=Gtk.InputPurpose.PASSWORD)
        self._user.connect("activate", lambda _e: self._password.grab_focus())
        self._password.connect("activate", self._submit)
        self._error = _label("error", xalign=0.0, wrap=True)
        self._login = Gtk.Button(label="Đăng nhập")
        self._login.get_style_context().add_class("primary")
        self._login.connect("clicked", self._submit)
        back = Gtk.Button(label="Quay lại (Esc)")
        back.get_style_context().add_class("quiet")
        back.connect("clicked", lambda _b: self._leave_form())
        buttons = Gtk.Box()
        buttons.pack_start(self._login, True, True, 0)
        buttons.pack_start(back, False, False, 0)
        for widget in (
            _label("heading", label="Đăng nhập kỹ thuật viên", xalign=0.0),
            _label("field", label="Tài khoản", xalign=0.0, mnemonic_widget=self._user),
            self._user,
            _label("field", label="Mật khẩu", xalign=0.0, mnemonic_widget=self._password),
            self._password,
            self._error,
            buttons,
        ):
            self._form.pack_start(widget, False, False, 0)
        return self._form

    def _px(self, n: float) -> int:
        return max(1, round(n * self._scale))

    def _fit(self, *_args) -> None:
        """LightDM runs no window manager, so fullscreen() has no effect: place the window by hand."""
        display = Gdk.Display.get_default()
        primary = display.get_primary_monitor() or display.get_monitor(0)
        if primary is None:
            return
        area = primary.get_geometry()
        for window in self._others:
            window.destroy()
        self._others = []
        for i in range(display.get_n_monitors()):
            g = display.get_monitor(i).get_geometry()
            if (g.x, g.y) != (area.x, area.y):
                blank = Gtk.Window(type=Gtk.WindowType.POPUP)
                blank.move(g.x, g.y)
                blank.set_size_request(g.width, g.height)
                blank.show()
                self._others.append(blank)
        self.set_size_request(area.width, area.height)
        self.move(area.x, area.y)
        self.resize(area.width, area.height)
        if self._size != (area.width, area.height):
            self._size = (area.width, area.height)
            self._rescale(area.width, area.height)

    def _rescale(self, width: int, height: int) -> None:
        self._scale = max(0.7, min(height / 1080, 2.0))
        css = CSS
        for n in CSS_SIZES:
            css = css.replace(f"__{n}__", f"{self._px(n)}px")
        try:
            self._css.load_from_data(css.encode())
        except GLib.Error as exc:
            print(f"greeter css: {exc}", file=sys.stderr)
        for widget in self._corners:
            widget.set_property("margin", self._px(48))
        self._technician.set_margin_end(max(0, self._px(48) - self._px(24) - 2))  # its text lines up with the clock
        for set_margin in (self._stack.set_margin_start, self._stack.set_margin_end):
            set_margin(width // 10)
        # Fixed height, content from the top: the icon and title stay put whatever the texts are.
        self._message.set_size_request(-1, self._px(440))
        self._message.set_spacing(self._px(20))
        self._icon.set_size_request(-1, self._px(176))
        self._form.set_size_request(self._px(520), -1)
        self._form.set_spacing(self._px(12))
        self._draw_icon()

    def _on_map(self, *_args) -> bool:
        cursor = Gdk.Cursor.new_from_name(Gdk.Display.get_default(), "default")
        self.get_window().set_cursor(cursor)
        Gdk.get_default_root_window().set_cursor(cursor)
        self.get_window().focus(Gdk.CURRENT_TIME)  # nobody else gives us the keyboard
        return False

    # ---------------------------------------------------------------- message
    def set_machine(self, name: str) -> None:
        if self._machine.get_text() != name:
            self._machine.set_text(name)

    def set_screen(self, screen: Screen) -> None:
        if screen == self._screen:
            return
        self._screen = screen
        style = self._title.get_style_context()
        for tone in TONES:
            style.remove_class(tone)
        style.add_class(screen.tone)
        self._title.set_text(screen.title)
        self._hint.set_text(screen.hint)
        self._draw_icon()

    def _draw_icon(self) -> None:
        if self._screen is None:
            return
        size = self._px(160)
        try:
            path = str(ICONS / f"{self._screen.icon}.svg")
            self._icon.set_from_pixbuf(GdkPixbuf.Pixbuf.new_from_file_at_scale(path, size, size, True))
        except GLib.Error as exc:
            self._icon.clear()
            print(f"greeter icon: {exc}", file=sys.stderr)

    def _tick_clock(self) -> bool:
        now = _now()
        for label, text in ((self._clock, now.strftime("%H:%M")), (self._date, vietnamese_date(now))):
            if label.get_text() != text:
                label.set_text(text)
        return True

    # ---------------------------------------------------------------- technician form
    def open_form(self) -> None:
        if self._form_open:
            return
        self._form_open = True
        self._user.set_text("")
        self._password.set_text("")
        self._error.set_text("")
        self._set_checking(False)
        self._technician.hide()
        self._stack.set_visible_child_name("form")
        self._user.grab_focus()
        self._restart_idle()

    def close_form(self) -> None:
        self._form_open = False
        self._password.set_text("")
        self._set_checking(False)
        self._stop_idle()
        self._technician.show()
        self._stack.set_visible_child_name("message")

    def form_failed(self, text: str) -> None:
        if not self._form_open:
            return
        self._set_checking(False)
        self._password.set_text("")
        self._error.set_text(text)
        self._password.grab_focus()
        self._restart_idle()

    def _leave_form(self) -> None:
        self.close_form()
        if self._on_form_closed:
            self._on_form_closed()

    def _submit(self, _widget) -> None:
        if self._checking:
            return
        user = self._user.get_text().strip()
        if not user:
            self._error.set_text("Nhập tài khoản")
            self._user.grab_focus()
            return
        self._error.set_text("")
        self._set_checking(True)
        self._stop_idle()
        self._on_password(user, self._password.get_text())

    def _set_checking(self, checking: bool) -> None:
        self._checking = checking
        for widget in (self._user, self._password, self._login):
            widget.set_sensitive(not checking)
        self._login.set_label("Đang kiểm tra…" if checking else "Đăng nhập")

    def _stop_idle(self) -> None:
        if self._idle_id is not None:
            GLib.source_remove(self._idle_id)
            self._idle_id = None

    def _restart_idle(self) -> None:
        self._stop_idle()
        self._idle_id = GLib.timeout_add_seconds(FORM_IDLE_SECONDS, self._idle_expired)

    def _idle_expired(self) -> bool:
        self._idle_id = None
        self._leave_form()
        return False

    def _on_activity(self, *_args) -> bool:
        if self._form_open and not self._checking:
            self._restart_idle()
        return False

    def _on_key(self, _widget, event) -> bool:
        self._on_activity()
        if event.keyval == Gdk.KEY_F2:
            self.open_form()
            return True
        if event.keyval == Gdk.KEY_Escape and self._form_open:
            self._leave_form()
            return True
        return False
