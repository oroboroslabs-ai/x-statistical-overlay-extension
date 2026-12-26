"""Run the overlay fixture in Firefox Developer Edition, Chrome, and Edge."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.chrome.options import Options as ChromeOptions
from selenium.webdriver.edge.options import Options as EdgeOptions
from selenium.webdriver.firefox.options import Options as FirefoxOptions

ROOT = Path(__file__).resolve().parent
PAGE = (ROOT / "test-overlay.html").resolve().as_uri()
SHOTS = ROOT / "test-results"

BROWSERS = [
    {
        "name": "firefox",
        "type": "firefox",
        "exe": r"C:\Program Files\Firefox Developer Edition\firefox.exe",
    },
    {
        "name": "chrome",
        "type": "chrome",
        "exe": r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    },
    {
        "name": "edge",
        "type": "edge",
        "exe": r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    },
]


def make_driver(spec):
    exe = spec["exe"]
    if not Path(exe).exists():
        raise FileNotFoundError(exe)
    kind = spec["type"]
    if kind == "firefox":
        opts = FirefoxOptions()
        opts.binary_location = exe
        opts.add_argument("-headless")
        opts.add_argument("--width=1280")
        opts.add_argument("--height=1400")
        opts.set_preference("xpinstall.signatures.required", False)
        return webdriver.Firefox(options=opts)
    if kind == "chrome":
        opts = ChromeOptions()
        opts.binary_location = exe
        opts.add_argument("--headless=new")
        opts.add_argument("--disable-gpu")
        opts.add_argument("--window-size=1280,900")
        opts.add_argument("--allow-file-access-from-files")
        return webdriver.Chrome(options=opts)
    opts = EdgeOptions()
    opts.binary_location = exe
    opts.add_argument("--headless=new")
    opts.add_argument("--disable-gpu")
    opts.add_argument("--window-size=1280,900")
    opts.add_argument("--allow-file-access-from-files")
    return webdriver.Edge(options=opts)


def wait_result(driver, timeout=12):
    end = time.time() + timeout
    last = ""
    while time.time() < end:
        last = driver.execute_script(
            "return document.documentElement.getAttribute('data-xso-test') || ''"
        )
        if last in ("pass", "fail"):
            return last
        time.sleep(0.2)
    return last or "timeout"


def run_one(spec):
    driver = None
    try:
        driver = make_driver(spec)
        driver.set_window_size(1280, 900)
        driver.get(PAGE)
        attr = wait_result(driver)
        title = driver.title
        report = driver.execute_script(
            "var el = document.getElementById('report'); return el ? el.textContent : ''"
        )
        layers = driver.execute_script(
            "return (window.__xsoDebug && window.__xsoDebug.layers && window.__xsoDebug.layers()) || []"
        )
        feed = driver.execute_script(
            "return (window.__xsoDebug && window.__xsoDebug.feed && window.__xsoDebug.feed()) || []"
        )
        nodes = driver.execute_script(
            "return document.querySelectorAll('[data-xso-layer]').length"
        )
        SHOTS.mkdir(exist_ok=True)
        shot = SHOTS / (spec["name"] + ".png")
        driver.save_screenshot(str(shot))
        return {
            "name": spec["name"],
            "ok": attr == "pass" and str(title).startswith("XSOTEST:PASS"),
            "attr": attr,
            "title": title,
            "nodes": nodes,
            "feed": len(feed) if feed is not None else 0,
            "layers": layers,
            "report": report,
            "shot": str(shot),
        }
    except Exception as e:
        return {"name": spec["name"], "ok": False, "error": repr(e)}
    finally:
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                pass


def main():
    results = [run_one(spec) for spec in BROWSERS]
    print(json.dumps(results, indent=2))
    return 1 if any(not r.get("ok") for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
