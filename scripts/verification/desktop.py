"""Run from the repository root after both builds. Requires Playwright for Python and Chromium."""
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urljoin

from playwright.sync_api import expect, sync_playwright


def verify_prototype(browser):
    tab = browser.new_page()
    tab.goto(Path("docs/design/workspace.html").resolve().as_uri())
    tab.get_by_role("button", name="添加钉钉机器人").click()
    tab.get_by_label("机器人名称").fill("发布助手")
    tab.get_by_role("button", name="测试连接").click()
    tab.get_by_role("button", name="保存机器人").click()
    names = tab.locator(".entries .item").filter(has_text="发布助手")
    expect(names).to_have_count(2)
    assert "demo-robot-1" in names.first.get_attribute("aria-label")
    assert "demo-robot-5" in names.last.get_attribute("aria-label")
    tab.close()


def verify(browser, backend, env):
    errors = []

    def login():
        url = backend.stdout.readline().strip()
        assert url.startswith("http://127.0.0.1:")
        tab = browser.new_page(viewport={"width": 1440, "height": 900})
        tab.on("pageerror", lambda error: errors.append(str(error)))
        tab.set_default_timeout(8000)
        tab.goto(url)
        return tab

    page = login()
    work = page.locator(".work")
    dialog = page.locator("dialog")
    card = page.locator("#session-info")

    def button(name, tab=page):
        return tab.get_by_role("button", name=name, exact=True)

    def click(name):
        button(name).click()

    def item(name):
        page.locator(".entries .item").filter(has_text=name).click()

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.locator(".work, .entries, dialog[open], .detail-card:visible").evaluate_all(
            "els => els.every(e => e.scrollWidth <= e.clientWidth + 1)"
        )
        assert not work.locator("textarea, [contenteditable=true], input").count()

    def positions():
        return page.evaluate("""() =>
            ['.group', '.item', '.detail-heading h1', '.context button', '.detail-body > :first-child']
            .map(selector => {
                const {x, y, height} = document.querySelector(selector).getBoundingClientRect()
                return [x, y, height]
            })""")

    def screenshot(name):
        if folder := os.environ.get("STB_SCREENSHOTS"):
            page.screenshot(path=str(Path(folder) / (name + ".png")))

    item("发布助手")
    expect(work).to_contain_text("版本发布检查")
    images = page.locator(".agents img, .group img, .pair img")
    assert images.count() >= 4
    images.evaluate_all("imgs => Promise.all(imgs.map(img => img.decode()))")
    assert page.request.get(urljoin(page.url, "/_next/image")).status == 404
    reply = subprocess.check_output(
        ["node", "dist/cli/main.js", "project-send", "--session", "demo-session-001", "--text", "test"],
        env=env, text=True,
    )
    assert "fixture reply" in reply
    click("Codex")
    expect(work).to_contain_text("请从中栏选择会话")
    expect(button("绑定已有机器人")).to_have_count(0)
    click("机器人")
    for width in (1565, 1440, 1024, 900):
        page.set_viewport_size({"width": width, "height": 900})
        assert page.locator(".entries section").evaluate_all("els => els.map(e => e.ariaLabel)") == ["钉钉", "飞书"]
        item("研发值班")
        expect(work).to_contain_text("正在重连")
        item("发布助手")
        fits()
        coords = positions()
        if width == 1024:
            screenshot("robots")
        click("查看会话")
        expect(page.locator(".session-messages")).to_contain_text("系统提示")
        expect(page.locator(".outgoing strong").last).to_have_text("Codex")
        assert coords == positions()
        if width == 1024:
            screenshot("conversation")
        click("查看更早消息")
        expect(page.locator(".outgoing strong").first).to_have_text("机器人发出")
        expect(work).to_contain_text("旧版记录")
        button("详情").hover()
        card.hover()
        expect(card).to_contain_text("项目会话已启用")
        expect(page.locator("dialog[open]")).to_have_count(0)
        if width == 1024:
            screenshot("hover")
        page.mouse.move(150, 140)
        expect(card).to_be_hidden()
        button("详情").focus()
        page.keyboard.press("Tab")
        expect(button("恢复直接续接")).to_be_focused()
        page.keyboard.press("Escape")
        expect(card).to_be_hidden()
        expect(button("详情")).to_be_focused()
        fits()
        click("Claude Code，尚未接入")
        expect(page.locator(".session-messages")).to_have_count(0)
        click("返回 Codex")
        click("已绑定 发布助手")
        expect(button("更换会话")).to_have_count(0)
        item("测试机器人")
        expect(button("选择会话")).to_have_count(0)
        click("Codex")
        item("机器人绑定交互")
        click("绑定已有机器人")
        expect(dialog.get_by_role("radio").first).to_be_disabled()
        dialog.get_by_text("测试机器人", exact=False).click()
        fits()
        if width == 1024:
            screenshot("assign")
        page.keyboard.press("Escape")
        expect(button("绑定已有机器人")).to_be_focused()
        click("机器人")
        item("发布助手")
        print(width, "layout, history, keyboard OK")

    # Long paths should not change the group height. Also check 200% CSS zoom.
    click("Codex")
    item("项目名称")
    assert page.locator(".group").last.bounding_box()["height"] == 44
    button("详情").hover()
    expect(card).to_contain_text("x" * 120)
    fits()
    page.keyboard.press("Escape")
    page.set_viewport_size({"width": 1800, "height": 1200})
    page.evaluate("document.documentElement.style.zoom='2'")
    fits()
    page.evaluate("document.documentElement.style.zoom=''")
    page.set_viewport_size({"width": 1440, "height": 900})
    click("机器人")
    click("查看会话")
    button("详情").hover()
    click("恢复直接续接")
    expect(page.locator(".context")).to_contain_text("直接续接")
    fits()
    button("详情").hover()
    click("启用桌面共享")
    expect(card).to_contain_text("共享这段历史")
    click("确认启用桌面共享")
    expect(page.locator(".context")).to_contain_text("桌面共享")
    fits()
    page.keyboard.press("Escape")
    click("已绑定 发布助手")

    backend.stdin.write("open\n")
    backend.stdin.flush()
    second = login()
    button("查看会话", second).click()
    expect(second.locator(".session-messages")).to_contain_text("系统提示")
    page.get_by_label("搜索机器人").fill("发布")
    click("Codex")
    click("机器人")
    expect(page.get_by_label("搜索机器人")).to_have_value("发布")
    page.get_by_label("搜索机器人").fill("")
    click("解除绑定")
    expect(button("取消")).to_be_focused()
    click("确认解绑")
    expect(page.locator(".pair")).to_contain_text("未绑定")
    expect(second.locator(".session-messages")).to_have_count(0, timeout=8000)
    expect(second.locator(".work")).to_contain_text("请从中栏选中")
    second.locator(".item").filter(has_text="版本发布检查").click()
    button("绑定已有机器人", second).click()
    second.locator(".option").filter(has_text="发布助手").click()
    click("Codex")
    item("机器人绑定交互")
    click("绑定已有机器人")
    page.locator(".option").filter(has_text="发布助手").click()
    click("确认绑定")
    expect(work).to_contain_text("暂无机器人消息")
    expect(button("确认绑定", second)).to_be_disabled(timeout=8000)
    expect(second.locator("dialog")).to_contain_text("所选机器人已被占用")
    second.close()

    # Simulate the selected entry disappearing during the eight-second directory poll.
    def remove_selected(route):
        if route.request.post_data_json["command"] != "listWorkspaceSessions":
            return route.continue_()
        response = route.fetch()
        data = response.json()
        data["data"]["items"] = [s for s in data["data"]["items"] if s["sessionId"] != "demo-session-007"]
        route.fulfill(response=response, json=data)

    item("消息回执整理")
    click("绑定已有机器人")
    dialog.get_by_text("测试机器人", exact=False).click()
    page.route("**/api/control", remove_selected)
    expect(button("确认绑定")).to_be_disabled(timeout=11000)
    assert "消息回执整理" in dialog.inner_text() and "/Projects/report-studio" in dialog.inner_text()
    page.unroute("**/api/control", remove_selected)
    click("取消")

    item("Windows")
    click("钉钉扫码创建")

    def busy_detail(route):
        if route.request.post_data_json["command"] != "getSessionWorkspace":
            return route.continue_()
        response = route.fetch()
        data = response.json()
        data["data"]["agentStatus"] = "busy"
        route.fulfill(response=response, json=data)

    page.route("**/api/control", busy_detail)
    expect(button("获取钉钉二维码")).to_be_disabled(timeout=6500)
    page.unroute("**/api/control", busy_detail)
    expect(button("获取钉钉二维码")).to_be_enabled(timeout=6500)
    click("获取钉钉二维码")
    qr = page.get_by_alt_text("钉钉扫码创建机器人的二维码")
    expect(qr).to_be_visible()
    qr.evaluate("img => img.decode()")
    backend.stdin.write("open\n")
    backend.stdin.flush()
    second = login()
    button("Codex", second).click()
    second.locator(".item").filter(has_text="Windows").click()
    button("返回绑定选项", second).click()
    button("钉钉扫码创建", second).click()
    button("获取钉钉二维码", second).click()
    expect(work).to_contain_text("二维码已过期")
    expect(qr).to_have_count(0)
    click("获取钉钉二维码")
    expect(qr).to_be_visible()
    second.close()
    click("返回绑定选项")
    click("绑定已有机器人")
    click("添加钉钉机器人")
    for field, value in [("机器人名称", "示例"), ("App Key", "fixture"), ("App Secret", "example")]:
        page.get_by_label(field, exact=True).fill(value)
    click("测试连接")
    expect(button("保存机器人")).to_be_enabled()
    page.get_by_label("机器人名称", exact=True).fill("新机器人")
    expect(button("保存机器人")).to_be_disabled()
    click("测试连接")
    click("保存机器人")
    expect(dialog).to_contain_text("Windows 安装包验收")
    expect(dialog.locator(".option").filter(has_text="新机器人").locator("input")).to_be_checked()
    click("确认绑定")
    click("已绑定 新机器人")
    expect(page.locator(".pair")).to_contain_text("Windows")
    click("编辑机器人")
    expect(page.get_by_label("App Secret")).to_have_value("")
    click("取消")

    command = ["node", "dist/cli/main.js", "bind", "--robot", "r3", "--session"]
    subprocess.run(command + ["demo-session-006"], env=env, check=True)
    assert subprocess.run(command + ["demo-session-007"], env=env, capture_output=True).returncode != 0
    item("测试机器人")
    expect(page.locator(".pair")).to_contain_text("工作区权限检查", timeout=8000)
    assert not errors, errors
    print("Modes, concurrent windows, QR, credentials and CLI OK")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="stb-") as home, sync_playwright() as playwright:
        env = {**os.environ, "SESSION_TO_BOT_HOME": home}
        backend = subprocess.Popen(
            ["node", "scripts/verification/desktop-fixture.mjs"], env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        )
        try:
            with playwright.chromium.launch() as browser:
                verify_prototype(browser)
                verify(browser, backend, env)
        finally:
            backend.stdin.close()
            assert backend.wait(timeout=15) == 0
