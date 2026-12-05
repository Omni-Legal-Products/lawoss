"""Click the Czech production composer. All fixture data is synthetic and requests are local."""
import os
import re
import sys
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

WORKSPACE = "synthetic-office"
MATTER = "pripady/ukazkovy-pripad"
FOLDER = MATTER + "/podklady"
FILE = FOLDER + "/pruvodni-dopis.pdf"
ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
RECEIPT = "9800000042"
OPEN = "Odeslat datovou zprávu"
SEND = "Zkontrolovat a odeslat…"
SUBJECT = "Průvodní dopis k ukázkovému případu"


@contextmanager
def assets(directory):
    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=directory))
    thread = Thread(target=server.serve_forever)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def capture(page, dialog, destination):
    page.evaluate("document.fonts.ready.then(() => true)")
    rect = dialog.bounding_box()
    clip = dict(x=rect["x"]-24, y=rect["y"]-24, width=rect["width"]+48, height=rect["height"]+48)
    page.screenshot(path=destination, clip=clip, animations="disabled")


def scenario(browser, origin, mode, evidence):
    posts, rechecks, files, pending, failures = [], [], [], [], []
    expected = dict(spis=MATTER, prijemce="test002", vec=SUBJECT, prilohy=[FILE], doVlastnichRukou=True, naseSpisovaZnacka="VZOR/2026")

    def intercept(route):
        req = route.request
        path = urlparse(req.url)
        try:
            assert req.url.startswith(origin + "/"), "external request"
            if req.method == "GET" and (path.path in {"/", "/favicon.ico"} or path.path.startswith("/assets/")):
                return route.continue_()
            if path.path == "/fixture/revalidate" and req.method == "POST":
                rechecks.append(True)
                return route.fulfill(status=409 if mode == "case-changed" else 200, json={})
            assert req.headers.get("x-legalwork-host-token") == "fixture-local-owner", "missing synthetic host credential"
            assert req.headers.get("authorization") == "Bearer fixture-local-session", "missing synthetic session"
            if path.path == "/lawoss/datove-schranky" and req.method == "GET":
                account = dict(id=ACCOUNT, label="Ukázková kancelář", environment="test", username="fixture-user", ownDbId="test001",
                               ownName="Ukázková kancelář", allowSend=mode != "disabled", credentialState="ok", passwordSavedAt="2026-12-05T07:00:00Z")
                return route.fulfill(json={"accounts":[account]})
            if path.path == f"/workspace/{WORKSPACE}/files/list" and req.method == "GET":
                q = parse_qs(path.query)
                assert q["within"] == [MATTER] and q["path"] in ([MATTER], [FOLDER]), "wrong attachment scope"
                selected, = q["path"]
                files.append(selected)
                item = dict(kind="dir", path=FOLDER, name="podklady") if selected == MATTER else dict(kind="file", path=FILE, name="pruvodni-dopis.pdf")
                return route.fulfill(json=dict(path=selected, enforcedWithin=MATTER, entries=[item], truncated=False))
            assert path.path == f"/workspace/{WORKSPACE}/datove-schranky/{ACCOUNT}/odeslat" and req.method == "POST", "unexpected route"
            assert rechecks == [True] and mode in {"sent", "uncertain"}, "unexpected send"
            posts.append(req.post_data_json)
            pending.append(route)
        except Exception as err:
            failures.append(str(err))
            route.abort()

    with browser.new_context(locale="cs-CZ", timezone_id="Europe/Prague", color_scheme="light", reduced_motion="reduce",
                             viewport={"width":1040, "height":920}, service_workers="block") as context:
        context.route("**/*", intercept)
        page = context.new_page()
        page.on("pageerror", lambda err: failures.append(str(err)))
        page.goto(origin)
        launch = page.get_by_role("button", name=OPEN)
        launch.click()
        d = page.get_by_role("dialog", name=OPEN)
        expect(d).to_have_accessible_description(f"Případ · Ukázkový případ · {MATTER}")
        expect(d.get_by_role("heading", name="Přílohy z případu")).to_be_visible()
        button = d.get_by_role("button", name=SEND)
        account = d.get_by_role("combobox")
        expect(button).to_be_disabled()
        if mode == "disabled":
            expect(d.get_by_role("status")).to_contain_text("Povolte odesílání")
            expect(account.get_by_role("option")).to_have_count(1)
            assert not (posts or rechecks or files or failures)
            return
        account.select_option(ACCOUNT)
        d.get_by_role("textbox", name=re.compile("ID schránky")).fill(expected["prijemce"])
        subject = d.get_by_role("textbox", name="Předmět")
        subject.fill(SUBJECT)
        subject.press("Enter")
        expect(button).to_be_disabled()
        picker = d.get_by_role("button", name="Vybrat soubory")
        picker.click()
        d.get_by_role("button", name="podklady").click()
        d.get_by_role("checkbox", name="pruvodni-dopis.pdf").check()
        picker.click()
        details = d.get_by_text("Údaje pro doručení (nepovinné)", exact=True)
        details.click()
        d.get_by_role("textbox", name="Naše spisová značka").fill("VZOR/2026")
        d.get_by_role("checkbox", name="Do vlastních rukou").check()
        details.click()
        expect(button).to_be_enabled()
        assert set(files) == {FOLDER, MATTER} and not (posts or rechecks or failures)
        if mode == "case-changed":
            button.click()
            expect(d.get_by_role("alert")).to_contain_text("Zpráva nebyla odeslána.")
            assert rechecks == [True] and not (posts or failures)
            return
        if mode == "sent":
            capture(page, d, evidence / "lawyer-send-cs.png")
        with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/odeslat")):
            button.dblclick()
        expect(button).to_be_disabled()
        page.keyboard.press("Escape")
        expect(d).to_be_visible()
        assert len(pending) == 1 and posts == [expected] and not failures
        if mode == "sent":
            pending[0].fulfill(json=dict(state="sent", messageId=RECEIPT, record=dict(note=None, signedCopy=None, problem=None)))
            expect(d.get_by_role("status")).to_have_text("Zpráva byla odeslána. ID zprávy ISDS: " + RECEIPT)
            next_action = "Připravit další zprávu"
        else:
            pending[0].fulfill(status=503, json={"code":"data_box_network","message":"Synthetic uncertain response","details":{"delivery":"unknown"}})
            expect(d.get_by_role("alert")).to_contain_text("Odeslání není potvrzeno.")
            expect(d.get_by_role("alert")).to_contain_text("zkontrolujte Odeslané zprávy")
            next_action = "Zkontroloval/a jsem Odeslané zprávy. Připravit novou zprávu."
        capture(page, d, evidence / f"lawyer-send-{mode}-cs.png")
        page.keyboard.press("Escape")
        expect(d).to_have_count(0)
        launch.click()
        expect(button).to_have_count(0)
        d.get_by_role("button", name=next_action).click()
        expect(subject).to_have_value("")
        expect(account).to_have_value("")
        expect(button).to_be_disabled()
        assert posts == [expected] and rechecks == [True] and not failures


if __name__ == "__main__":
    dist, evidence = map(Path, sys.argv[1:])
    evidence.mkdir(parents=True, exist_ok=True)
    with assets(dist) as origin, sync_playwright() as pw:
        with pw.chromium.launch(executable_path=os.environ.get("CHROME_EXECUTABLE"), headless=True,
                                args=["--disable-background-networking", "--disable-sync", "--disable-extensions"]) as browser:
            print("Product", os.environ.get("PRODUCT_SHA", "local"), "Chromium", browser.version, flush=True)
            for mode in ("sent", "uncertain", "disabled", "case-changed"):
                scenario(browser, origin, mode, evidence)
                print("PASS:", mode, flush=True)
