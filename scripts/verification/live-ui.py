"""Check the real admin page without logging its one-time URL or unrelated messages."""
import json
import sys

from playwright.sync_api import expect, sync_playwright


def check(data):
    assert data["url"].startswith("http://127.0.0.1:")
    with sync_playwright() as pw, pw.chromium.launch() as browser:
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.goto(data["url"])
        page.get_by_role("button", name="Codex", exact=True).click()
        page.get_by_label("搜索会话").fill(data["original"])
        row = page.locator(".entries .item")
        expect(row).to_have_count(1, timeout=25000)
        row.click()
        page.get_by_role("button", name="详情", exact=True).hover()
        expect(page.locator("#session-info")).to_contain_text(data["original"])
        expect(page.locator("#session-info")).to_contain_text("项目会话已启用")
        page.keyboard.press("Escape")
        assert not page.locator(".work textarea, .work [contenteditable=true]").count()
        for probe in data["probes"]:
            entries = page.locator(".session-messages")
            expect(entries.locator(".incoming").get_by_text(probe["prompt"], exact=True)).to_have_count(1)
            reply = entries.locator(".outgoing").filter(has_text=probe["marker"])
            expect(reply.locator("strong")).to_have_text("Codex")
            expect(reply.locator("p")).to_have_text(probe["marker"])
    print("Admin UI: both requests and Codex replies verified")


if __name__ == "__main__":
    try:
        check(json.load(sys.stdin))
    except Exception:
        sys.exit("Admin UI verification failed. Check the target session and recent messages.")
