import logging
from threading import Event, Lock, Thread
import time
import unicodedata


log = logging.getLogger(__name__)


def lcd_line(text):
    return unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode()[:16].ljust(16)


class Feedback:
    def __init__(self, settings):
        self.settings = settings
        self.lock = Lock()
        self.enabled = settings.mode == "raspberry_pi" and settings.section("lcd").get("enabled", True)
        status = "dashboard"
        if settings.mode == "raspberry_pi":
            status = "pending" if self.enabled else "disabled"
        self.state = {"lines": [lcd_line("Attendance"), lcd_line("Ready")], "lcd_status": status, "warning": None}
        self.lcd = None
        self.retry_at = 0
        self.changed = Event()
        self.closed = False
        self.worker = None

    def _open(self):
        if self.lcd is not None or time.monotonic() < self.retry_at:
            return
        options = self.settings.section("lcd")
        try:
            from RPLCD.i2c import CharLCD
            self.lcd = CharLCD(i2c_expander=options.get("expander", "PCF8574"), address=options.get("address", 0x27),
                               port=options.get("bus", 1), cols=16, rows=2, auto_linebreaks=False)
        except Exception as exc:
            self._lcd_failed(exc)

    def show(self, first, second=""):
        lines = [lcd_line(first), lcd_line(second)]
        with self.lock:
            self.state["lines"] = lines
            if self.enabled and not self.closed:
                if self.worker is None:
                    self.worker = Thread(target=self._run, name="attendance-lcd", daemon=True)
                    self.worker.start()
                self.changed.set()

    def _run(self):
        # Only this thread touches the optional display. Keep the latest prompt
        # when the hardware is slower than the dashboard.
        try:
            while True:
                self.changed.wait()
                with self.lock:
                    if self.closed:
                        break
                    self.changed.clear()
                    lines = self.state["lines"]
                self._write(lines)
        finally:
            self._close_lcd(clear=True)

    def _write(self, lines):
        self._open()
        if self.lcd is not None:
            try:
                for row, text in enumerate(lines):
                    self.lcd.cursor_pos = (row, 0)
                    self.lcd.write_string(text)
            except Exception as exc:
                self._lcd_failed(exc)
            else:
                with self.lock:
                    self.state.update(lcd_status="connected", warning=None)

    def _lcd_failed(self, exc):
        # Avoid opening a missing I2C device on every face-capture frame.
        self.retry_at = time.monotonic() + 5
        warning = f"LCD unavailable. Using dashboard feedback. {exc}"
        with self.lock:
            previous = self.state["warning"]
            self.state.update(lcd_status="unavailable", warning=warning)
        if warning != previous:
            log.warning(warning)
        self._close_lcd(clear=False)

    def result(self, accepted, message):
        self.show("Attendance saved" if accepted else "Not marked", message)

    def snapshot(self):
        with self.lock:
            return {**self.state, "lines": list(self.state["lines"])}

    def close(self):
        with self.lock:
            self.closed = True
            self.changed.set()
        if self.worker is not None:
            self.worker.join(timeout=1)

    def _close_lcd(self, *, clear):
        lcd, self.lcd = self.lcd, None
        if lcd is not None:
            try:
                lcd.close(clear=clear)
            except Exception as exc:
                log.warning("Could not close LCD: %s", exc)
