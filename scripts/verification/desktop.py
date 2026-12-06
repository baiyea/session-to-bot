"""Run from the repository root after both builds. Requires Playwright for Python and Chromium."""
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urljoin

from playwright.sync_api import expect, sync_playwright


CREATE_DINGTALK = re.compile(r"^(创建钉钉机器人|创建机器人|继续钉钉授权)$")


def verify_prototype(browser):
    tab = browser.new_page()
    tab.goto(Path("docs/design/workspace.html").resolve().as_uri() + "?demo")
    tab.get_by_role("button", name="添加钉钉机器人").click()
    tab.get_by_text("手动填写 App Key", exact=True).click()
    tab.get_by_label("机器人名称").fill("发布助手")
    tab.get_by_role("button", name="测试连接").click()
    tab.get_by_role("button", name="保存机器人").click()
    names = tab.locator(".entries .item").filter(has_text="发布助手")
    expect(names).to_have_count(2)
    assert "demo-robot-1" in names.first.get_attribute("aria-label")
    assert "demo-robot-5" in names.last.get_attribute("aria-label")
    expect(tab.locator(".joint")).to_have_text("未绑定")
    tab.get_by_role("button", name="Codex", exact=True).click()
    tab.get_by_role("button", name="机器人绑定交互，未绑定").click()
    tab.get_by_role("button", name=CREATE_DINGTALK).click()
    tab.get_by_role("button", name="模拟扫码确认").click()
    expect(tab.locator(".context")).to_contain_text("已绑定 钉钉助手 6")
    expect(tab.locator(".messages")).to_contain_text("暂无消息")
    tab.get_by_role("button", name="机器人", exact=True).click()
    tab.get_by_role("button", name="添加飞书机器人").click()
    tab.get_by_text("手动填写 App ID", exact=True).click()
    tab.get_by_label("机器人名称").fill("飞书示例")
    tab.get_by_label("App ID").fill("demo-app-001")
    tab.get_by_role("button", name="测试连接").click()
    tab.get_by_role("button", name="保存机器人").click()
    expect(tab.locator(".joint")).to_have_text("未绑定")
    expect(tab.locator(".context")).to_contain_text("飞书已连接")
    tab.get_by_role("button", name="编辑").click()
    expect(tab.get_by_label("App Secret")).to_be_empty()
    tab.keyboard.press("Escape")
    tab.get_by_role("button", name="Codex", exact=True).click()
    tab.get_by_role("button", name="Windows 安装包验收，未绑定").click()
    tab.get_by_role("button", name="绑定机器人", exact=True).click()
    tab.get_by_role("radio", name=re.compile("飞书示例")).check()
    dialog = tab.locator("dialog")
    expect(dialog).to_contain_text("群成员可见")
    dialog.get_by_role("button", name="创建飞书机器人").click()
    tab.get_by_text("模拟授权异常").click()
    tab.get_by_role("button", name="模拟目录变更").click()
    tab.get_by_role("button", name="取消").click()
    tab.get_by_role("button", name="继续飞书授权").click()
    expect(dialog).to_contain_text("确认飞书授权")
    tab.get_by_role("button", name="确认绑定到此目录").click()
    expect(tab.locator(".context")).to_contain_text("已绑定 飞书助手")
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

    def aligned():
        assert page.locator(".group + .item").first.evaluate("""row => {
            const group = row.previousElementSibling
            return row.getBoundingClientRect().top - group.getBoundingClientRect().bottom === 8 &&
                row.firstElementChild.getBoundingClientRect().left === group.firstElementChild.getBoundingClientRect().right + 10
        }""")

    item("发布助手")
    aligned()
    expect(work).to_contain_text("版本发布检查")
    images = page.locator(".agents img, .group img, .pair img")
    assert images.count() >= 4
    images.evaluate_all("imgs => Promise.all(imgs.map(img => img.decode()))")
    assert page.request.get(urljoin(page.url, "/_next/image")).status == 404
    reply = subprocess.check_output(
        ["node", "dist/cli/main.js", "execution-mode", "--robot", "r0"],
        env=env, text=True,
    )
    assert "desktop-queue" in reply and "ready" in reply
    click("Codex")
    expect(work).to_contain_text("请从中栏选择会话")
    expect(button("绑定机器人")).to_have_count(0)
    click("机器人")
    verify_connection_retry(page)
    verify_feishu_form(page)
    for width in (1565, 1440, 1024, 900):
        page.set_viewport_size({"width": width, "height": 900})
        assert page.locator(".entries section").evaluate_all("els => els.map(e => e.ariaLabel)") == ["钉钉", "飞书"]
        item("研发值班")
        expect(work).to_contain_text("钉钉正在重连")
        expect(page.locator(".joint small")).to_have_css("color", "rgb(22, 116, 85)")
        item("发布助手")
        fits()
        expect(page.locator(".pair")).to_contain_text("AppID · r0")
        expect(page.locator(".endpoint").last).to_have_css("text-align", "right")
        assert button("编辑").bounding_box()["y"] == button("解除绑定").bounding_box()["y"]
        coords = positions()
        if width == 1024:
            screenshot("robots")
        click("查看会话")
        aligned()
        assert button("会话详情").bounding_box()["width"] == 44
        assert button("会话详情").locator("svg").bounding_box()["width"] == 16
        expect(page.locator(".session-messages")).to_contain_text("系统提示")
        expect(page.locator(".outgoing strong").last).to_have_text("Codex")
        assert coords == positions(), (coords, positions())
        if width == 1024:
            screenshot("conversation")
        click("查看更早消息")
        expect(page.locator(".outgoing strong").first).to_have_text("机器人发出")
        expect(work).to_contain_text("旧版记录")
        expect(page.locator(".outgoing small").first).to_contain_text("经发布助手回复")
        button("会话详情").hover()
        card.hover()
        expect(card).to_contain_text("桌面共享")
        expect(page.locator("dialog[open]")).to_have_count(0)
        if width == 1024:
            screenshot("hover")
        page.mouse.move(150, 140)
        expect(card).to_be_hidden()
        button("会话详情").focus()
        expect(card).to_contain_text("Desktop 当前权限")
        page.keyboard.press("Escape")
        expect(card).to_be_hidden()
        expect(button("会话详情")).to_be_focused()
        fits()
        click("Claude Code")
        item("Claude 测试")
        expect(page.locator(".context")).to_contain_text("未绑定机器人")
        expect(page.locator(".session-messages")).to_have_count(0)
        click("Codex")
        item("版本发布检查")
        click("已绑定 发布助手")
        expect(button("更换会话")).to_have_count(0)
        item("测试机器人")
        expect(button("选择会话")).to_have_count(0)
        click("Codex")
        item("机器人绑定交互")
        click("绑定机器人")
        expect(dialog.get_by_role("radio").first).to_be_disabled()
        dialog.get_by_text("测试机器人", exact=False).click()
        fits()
        if width == 1024:
            screenshot("assign")
        page.keyboard.press("Escape")
        expect(button("绑定机器人")).to_be_focused()
        click("机器人")
        item("发布助手")
        print(width, "layout, history, keyboard OK")

    # Long paths should not change the group height. Also check 200% CSS zoom.
    click("Codex")
    item("项目名称")
    assert page.locator(".group").last.bounding_box()["height"] == 44
    button("会话详情").hover()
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
    button("会话详情").hover()
    expect(card).to_contain_text("就绪")
    expect(button("启用项目会话")).to_have_count(0)
    expect(page.locator(".context")).not_to_contain_text("桌面共享")
    fits()
    page.keyboard.press("Escape")
    click("已绑定 发布助手")

    backend.stdin.write("open\n")
    backend.stdin.flush()
    second = login()
    button("查看会话", second).click()
    expect(second.locator(".session-messages")).to_contain_text("系统提示")
    page.get_by_label("搜索机器人").fill("发布")
    aligned()
    click("Codex")
    click("机器人")
    expect(page.get_by_label("搜索机器人")).to_have_value("发布")
    page.get_by_label("搜索机器人").fill("")
    click("解除绑定")
    expect(button("取消")).to_be_focused()
    click("确认解绑")
    expect(page.locator(".pair")).to_contain_text("未绑定")
    expect(page.locator(".joint small")).to_have_css("color", "rgb(164, 43, 41)")
    expect(second.locator(".session-messages")).to_have_count(0, timeout=8000)
    expect(second.locator(".work")).to_contain_text("请从中栏选中")
    second.locator(".item").filter(has_text="版本发布检查").click()
    button("绑定机器人", second).click()
    second.locator(".option").filter(has_text="发布助手").click()
    click("Codex")
    item("机器人绑定交互")
    click("绑定机器人")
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
    click("绑定机器人")
    dialog.get_by_text("测试机器人", exact=False).click()
    page.route("**/api/control", remove_selected)
    expect(button("确认绑定")).to_be_disabled(timeout=11000)
    assert "消息回执整理" in dialog.inner_text() and "/Projects/report-studio" in dialog.inner_text()
    page.unroute("**/api/control", remove_selected)
    click("取消")

    item("Windows")
    expect(work).to_contain_text("暂无消息")
    click("会话详情")
    expect(card).to_contain_text("未绑定")
    page.keyboard.press("Escape")
    expect(card).to_be_hidden()
    screenshot("empty")

    def busy_detail(route):
        if route.request.post_data_json["command"] != "getSessionWorkspace":
            return route.continue_()
        response = route.fetch()
        data = response.json()
        data["data"]["agentStatus"] = "busy"
        route.fulfill(response=response, json=data)

    page.route("**/api/control", busy_detail)
    expect(button(CREATE_DINGTALK)).to_be_disabled(timeout=6500)
    page.unroute("**/api/control", busy_detail)
    expect(button(CREATE_DINGTALK)).to_be_enabled(timeout=6500)
    click(CREATE_DINGTALK)
    qr = page.get_by_alt_text("钉钉扫码创建机器人的二维码")
    expect(qr).to_be_visible()
    expect(dialog.get_by_role("link")).to_have_attribute("href", re.compile(r"^https://example[.]org/[0-9]+$"))
    expect(page.get_by_label("App Secret")).to_be_hidden()
    screenshot("create")
    qr.evaluate("img => img.decode()")
    backend.stdin.write("open\n")
    backend.stdin.flush()
    second = login()
    button("Codex", second).click()
    second.locator(".item").filter(has_text="Windows").click()
    button(CREATE_DINGTALK, second).click()
    expect(second.get_by_role("link")).to_be_visible()
    second.keyboard.press("Escape")
    expect(second.locator("dialog")).to_have_count(0)
    expect(dialog).to_contain_text("扫码已取消")
    expect(qr).to_have_count(0)
    click("获取钉钉二维码")
    expect(qr).to_be_visible()
    second.close()
    click("取消")
    click("绑定机器人")
    dialog.get_by_role("button", name=CREATE_DINGTALK).click()
    expect(dialog).to_contain_text("Windows 安装包验收")
    page.get_by_text("手动填写 App Key").click()
    for field, value in [("机器人名称", "示例"), ("App Key", "fixture"), ("App Secret", "example")]:
        page.get_by_label(field, exact=True).fill(value)
    click("测试连接")
    expect(button("保存并绑定")).to_be_enabled()
    page.get_by_label("机器人名称", exact=True).fill("新机器人")
    expect(button("保存并绑定")).to_be_disabled()
    click("测试连接")
    click("保存并绑定")
    expect(dialog).to_have_count(0)
    click("已绑定 新机器人")
    expect(page.locator(".pair")).to_contain_text("Windows")
    expect(page.locator(".pair")).to_contain_text("AppID · fixture")
    click("编辑")
    expect(page.get_by_label("App Secret")).to_have_value("")
    click("取消")

    command = ["node", "dist/cli/main.js", "bind", "--robot", "r3", "--session"]
    subprocess.run(command + ["demo-session-006"], env=env, check=True)
    assert subprocess.run(command + ["demo-session-007"], env=env, capture_output=True).returncode != 0
    item("测试机器人")
    expect(page.locator(".pair")).to_contain_text("工作区权限检查", timeout=8000)
    click("添加钉钉机器人")
    expect(qr).to_be_visible()
    expect(dialog).to_contain_text("仅保存机器人")
    backend.stdin.write("confirm ding-list\n")
    backend.stdin.flush()
    expect(dialog).to_have_count(0)
    expect(page.locator("main h1")).to_have_text("列表助手")
    expect(page.locator(".item").filter(has_text="列表助手")).to_have_count(1)
    expect(page.locator(".pair")).to_contain_text("列表助手")
    expect(page.locator(".pair")).to_contain_text("AppID · ding-list")
    expect(page.locator(".joint")).to_have_text("未绑定")
    click("编辑")
    page.get_by_label("机器人名称").fill("新机器人")
    page.get_by_label("App Key").fill("ding-list")
    page.get_by_label("App Secret").fill("example")
    click("测试连接")
    click("保存机器人")
    expect(page.locator(".item").filter(has_text="新机器人")).to_have_count(2)
    expect(page.locator(".pair")).to_contain_text("AppID · ding-list")
    click("Codex")
    item("消息回执整理")
    click(CREATE_DINGTALK)
    expect(qr).to_be_visible()
    backend.stdin.write("confirm ding-session\n")
    backend.stdin.flush()
    expect(dialog).to_have_count(0)
    expect(page.locator(".context")).to_contain_text("已绑定 会话助手")
    expect(button(CREATE_DINGTALK)).to_have_count(0)
    item("项目名称")
    click(CREATE_DINGTALK)
    expect(qr).to_be_visible()
    backend.stdin.write("confirm ding-unknown\n")
    backend.stdin.flush()
    expect(dialog).to_have_count(0)
    click("已绑定 钉钉机器人（名称待确认）")
    expect(page.locator(".pair")).to_contain_text("名称待确认")
    expect(page.locator(".pair")).to_contain_text("AppID · ding-unknown")
    verify_registrations(page, backend, login)
    assert not errors, errors
    print("Modes, concurrent windows, QR, credentials and CLI OK")


def verify_connection_retry(page):
    def mixed(route):
        if route.request.post_data_json["command"] != "status":
            return route.continue_()
        response = route.fetch()
        data = response.json()
        data["data"]["robots"][-1]["status"] = "error"
        route.fulfill(response=response, json=data)

    page.route("**/api/control", mixed)
    try:
        page.get_by_role("button", name="桥接运行中").click()
        dialog = page.locator("dialog")
        expect(dialog.get_by_role("button", name="停止桥接")).to_be_visible()
        retry = dialog.get_by_role("button", name="重试失败的连接")
        expect(retry).to_be_visible(timeout=8000)
    finally:
        page.unroute("**/api/control", mixed)
    with page.expect_request(lambda request: request.url.endswith("/api/control")
                             and request.post_data_json["command"] == "start"):
        retry.click()
    expect(dialog).to_have_count(0)
    page.get_by_role("button", name="桥接运行中").click()
    expect(retry).to_have_count(0)
    page.keyboard.press("Escape")


def verify_feishu_form(page):
    # Inspect the real UI's requests without contacting Feishu or creating an app.
    requests = []

    def offline(route):
        data = route.request.post_data_json
        if data["command"] not in {"startProvisioning", "testRobot"}:
            return route.continue_()
        requests.append(data)
        route.fulfill(json={"ok": False, "message": "测试环境离线"})

    page.route("**/api/control", offline)
    try:
        dialog = page.locator("dialog")
        page.get_by_role("button", name="添加飞书机器人").click()
        expect(dialog).to_contain_text("测试环境离线")
        expect(dialog).to_contain_text("仅保存机器人")
        assert requests[-1]["key"] is None and requests[-1]["newOnly"]
        assert requests[-1]["channel"] == "feishu"
        dialog.get_by_text("手动填写 App ID").click()
        for field, value in [("机器人名称", "示例"), ("App ID", "example"), ("App Secret", "example")]:
            dialog.get_by_label(field, exact=True).fill(value)
        dialog.get_by_role("button", name="测试连接").click()
        expect(dialog).to_contain_text("测试环境离线")
        assert requests[-1]["robot"]["channelId"] == "feishu"
        expect(dialog.get_by_role("button", name="保存机器人")).to_be_disabled()
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Codex", exact=True).click()
        page.locator(".entries .item").filter(has_text="机器人绑定交互").click()
        page.get_by_role("button", name="绑定机器人", exact=True).click()
        dialog.get_by_role("button", name="创建飞书机器人").click()
        expect(dialog).to_contain_text("测试环境离线")
        expect(dialog).to_contain_text("群成员可见")
        assert requests[-1]["channel"] == "feishu" and requests[-1]["newOnly"]
        assert requests[-1]["key"] == {"agent": "codex", "sessionId": "demo-session-003"}
        dialog.get_by_text("手动填写 App ID").click()
        expect(dialog.get_by_label("App Secret")).to_be_empty()
        page.keyboard.press("Escape")
        page.get_by_role("button", name="机器人", exact=True).click()
    finally:
        page.unroute("**/api/control", offline)
    print("Feishu list, session and credential routing with simulated offline response OK")


def verify_registrations(page, backend, login):
    def send(line):
        backend.stdin.write(line + "\n")
        backend.stdin.flush()

    def click(tab, label):
        tab.get_by_role("button", name=label, exact=True).click()

    def ticket(tab):
        link = tab.get_by_role("link", name="打开钉钉授权页")
        expect(link).to_be_visible()
        return link.get_attribute("href").rsplit("/", 1)[1]

    def start(tab):
        click(tab, "添加钉钉机器人")
        return ticket(tab)

    def saved(tab, key):
        expect(tab.locator("dialog")).to_have_count(0)
        expect(tab.locator(".pair")).to_contain_text("AppID · " + key)

    def draft(tab, name):
        tab.get_by_text("手动填写 App Key", exact=True).click()
        for field, value in [("机器人名称", name), ("App Key", name), ("App Secret", "example")]:
            tab.get_by_label(field, exact=True).fill(value)
        click(tab, "测试连接")
        expect(tab.get_by_role("button", name="保存机器人")).to_be_enabled()

    def window_id(tab):
        cdp = tab.context.new_cdp_session(tab)
        try:
            return cdp.send("Browser.getWindowForTarget")["windowId"]
        finally:
            cdp.detach()

    send("open")
    other = login()
    windows = [window_id(page), window_id(other)]
    assert len(set(windows)) == 2, windows
    a, b = start(page), start(other)
    assert a != b
    assert page.locator("dialog img").get_attribute("src") != other.locator("dialog img").get_attribute("src")
    click(page, "取消")
    expect(page.locator("dialog")).to_have_count(0)
    assert ticket(other) == b
    a = start(page)
    draft(page, "manual-A")
    click(page, "保存机器人")
    saved(page, "manual-A")
    assert ticket(other) == b
    send(f"confirm scan-B {b}")
    saved(other, "scan-B")

    a, b = start(page), start(other)
    draft(other, "draft-B")
    send(f"confirm scan-A {a}")
    saved(page, "scan-A")
    assert ticket(other) == b
    expect(other.get_by_label("机器人名称", exact=True)).to_have_value("draft-B")
    expect(other.get_by_label("App Key", exact=True)).to_have_value("draft-B")
    expect(other.get_by_label("App Secret", exact=True)).to_have_value("example")
    expect(other.get_by_role("button", name="保存机器人")).to_be_enabled()
    if folder := os.environ.get("STB_SCREENSHOTS"):
        for tab, name in [(page, "window-A-saved"), (other, "window-B-draft")]:
            tab.screenshot(path=str(Path(folder) / (name + ".png")))
    send(f"confirm scan-B2 {b}")
    saved(other, "scan-B2")
    saved(page, "scan-A")

    a, b = start(page), start(other)
    assert a != b
    send(f"confirm simultaneous-B {b}\nconfirm simultaneous-A {a}")
    saved(page, "simultaneous-A")
    saved(other, "simultaneous-B")
    other.close()
    print("Chromium windows", windows, "distinct tickets, cancellation, manual save, draft and simultaneous QR completion OK")

    a = start(page)
    send(f"confirm manual-A {a} updated-example")
    dialog = page.locator("dialog")
    expect(dialog).to_contain_text("manual-A")
    expect(dialog).to_contain_text("会话绑定保持不变")
    expect(dialog).not_to_contain_text("updated-example")
    if folder := os.environ.get("STB_SCREENSHOTS"):
        dialog.screenshot(path=str(Path(folder) / "confirm-secret.png"))
    click(page, "确认更新密钥")
    saved(page, "manual-A")

    send("new-target")
    click(page, "Codex")
    click(page, "刷新会话")
    page.locator(".entries .item").filter(has_text="目录变更验证").click()
    click(page, CREATE_DINGTALK)
    a = ticket(page)
    send("move-target")
    send(f"confirm moved-app {a}")
    expect(dialog).to_contain_text("moved-app")
    click(page, "取消")
    click(page, "刷新会话")
    expect(page.locator(".entries")).to_contain_text("after")
    click(page, CREATE_DINGTALK)
    for text in ("确认钉钉授权", "目录已变更", "moved-app", "/before", "/after"):
        expect(dialog).to_contain_text(text)
    expect(page.locator(".context")).to_contain_text("未绑定机器人")
    if folder := os.environ.get("STB_SCREENSHOTS"):
        dialog.screenshot(path=str(Path(folder) / "confirm-directory.png"))
    click(page, "确认绑定到此目录")
    expect(dialog).to_have_count(0)
    expect(page.locator(".context")).to_contain_text("已绑定")
    print("Credential update and moved directory require explicit confirmation OK")
    click(page, "Claude Code")
    click(page, "刷新会话")
    click(page, "Codex")
    expect(page.locator(".entries")).to_contain_text("版本发布检查")
    page.wait_for_timeout(500)
    expect(page.locator(".entries")).not_to_contain_text("Claude 测试")
    click(page, "Claude Code")
    page.locator(".entries .item").filter(has_text="Claude 测试").click()
    click(page, CREATE_DINGTALK)
    a = ticket(page)
    expect(dialog).to_contain_text("Claude Code 原会话")
    expect(dialog).to_contain_text("demo-session-001")
    send(f"confirm claude-example {a}")
    expect(dialog).to_have_count(0)
    expect(page.locator(".context")).to_contain_text("已绑定")
    send("claude-history")
    history = page.locator(".session-messages")
    expect(history).to_contain_text("Claude synthetic answer", timeout=12000)
    expect(history).to_contain_text("Claude Code")
    expect(history.locator('img[src*="claude"]').first).to_be_visible()
    click(page, "Codex")
    page.locator(".entries .item").filter(has_text="版本发布检查").click()
    expect(page.locator(".work")).not_to_contain_text("Claude synthetic answer")
    print("Claude identity, QR, late responses and history isolation OK")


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
