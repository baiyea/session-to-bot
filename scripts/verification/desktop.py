"""Exercise the built Web UI and CLI against an isolated daemon. Never contact a provider."""
import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def verify(browser, urls, env):
    base = urls[0].split("#")[0]
    assert urls[0] != urls[1] and base == urls[1].split("#")[0] and base.startswith("http://127.0.0.1:")
    home = Path(env["SESSION_TO_BOT_HOME"])
    context = browser.new_context(viewport={"width": 1360, "height": 840})
    errors = []

    def local_only(route):
        if route.request.url.startswith(base):
            return route.continue_()
        if route.request.url == "https://example.invalid/fixture":
            return route.fulfill(body="Local authorization fixture", content_type="text/plain")
        errors.append("unexpected external request")
        route.abort()

    context.route("**/*", local_only)
    page = context.new_page()
    page.set_default_timeout(6000)
    other = context.new_page()
    for tab, url in zip((page, other), urls):
        tab.on("pageerror", lambda error: errors.append(str(error)))
        tab.goto(url)
        expect(tab.get_by_role("button", name="桥接已停止")).to_be_visible()
        expect(tab.locator("main")).to_contain_text("还未添加机器人")
        assert "#" not in tab.url

    locate = page.locator
    dialog = page.get_by_role("dialog")
    heading = locate("main h1")
    directory = locate("#directory")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def menu(trigger, name):
        button(trigger).click()
        page.get_by_role("menuitem", name=name, exact=True).click()

    def choose(name):
        locate(".entries .item").filter(has_text=name).click()
        expect(heading).to_contain_text(name)

    def resize(width, height):
        page.set_viewport_size({"width": width, "height": height})

    def screenshot(name):
        if folder := env.get("STB_SCREENSHOTS"):
            page.screenshot(path=str(Path(folder) / (name + ".png")), animations="disabled")

    def cli(*args):
        return json.loads(subprocess.check_output(
            ["node", "dist/cli/main.js", *args, "--json"], env=env, encoding="utf-8", timeout=10,
        ))

    def bindings():
        return cli("channel", "binding", "list")

    def robots():
        return cli("channel", "robot", "list")

    def add(name, key):
        config = home / "fixture.json"
        config.write_text(json.dumps({"name": name, "appKey": key, "appSecret": "fixture"}), encoding="utf-8")
        robot = cli("channel", "robot", "add", "--platform", "dingtalk", "--config", str(config))
        assert robot["appId"] == key and robot["name"] == name
        return robot["id"]

    def bind(robot, session, agent="codex"):
        return cli("channel", "bind", "--robot", robot, "--agent", agent, "--session", session)

    def history(robot, expected):
        deadline = time.monotonic() + 5
        while True:
            rows = cli("channel", "message", "list", "--robot", robot, "--limit", "500")["items"]
            if len(rows) >= expected or time.monotonic() >= deadline:
                assert len(rows) == expected, len(rows)
                return list(reversed(rows))
            time.sleep(0.05)

    release = add("发布助手", "release")
    old = bind(release, "release")
    reconnecting = add("研发值班", "reconnect")
    failed = add("告警助手", "error")
    bind(reconnecting, "reconnect")
    bind(failed, "error")
    spare = add("备用助手", "spare")
    page.reload()
    choose("发布助手")
    expect(locate(".joint")).to_have_text("已绑定")
    expect(locate(".pair")).to_contain_text("release")
    expect(locate(".connection")).to_contain_text("连接已停止")
    assert not cli("status")["running"]
    button("桥接已停止").click()
    retry = page.get_by_role("menuitem", name="重试所有失败的连接")
    expect(retry).to_have_count(0)
    page.keyboard.press("Escape")
    menu("桥接已停止", "启动桥接")
    expect(button("桥接运行中")).to_be_visible()
    assert cli("status")["running"]
    rows = history(release, 54)
    assert all(row["bindingId"] == old["id"] for row in rows)
    assert {row["type"] for row in rows} == {"in", "out"}
    texts = [row["text"] for row in rows]
    assert "第一段 发布检查 18" in texts and "第二段 发布检查 18" in texts
    # The second bootstrap must leave both windows able to read the same daemon.
    other.reload()
    expect(other.get_by_role("button", name="桥接运行中")).to_be_visible()
    page.reload()
    for name, tone in (("研发值班", "warning"), ("告警助手", "error")):
        choose(name)
        expect(locate(".connection")).to_have_attribute("data-tone", tone)
        expect(locate("main [role=alert]")).to_have_attribute("data-tone", tone)
        expect(locate(".joint")).to_have_text("已绑定")
        expect(button("重新连接")).to_have_count(0)
    choose("研发值班")
    previous_bindings = bindings()
    menu("桥接运行中", "重试所有失败的连接")
    choose("告警助手")
    expect(locate(".connection")).to_have_text("钉钉已连接")
    choose("研发值班")
    expect(locate(".connection")).to_have_text("钉钉正在重连")
    statuses = {r["id"]: r["status"] for r in robots()}
    assert statuses[reconnecting] == "disconnected" and statuses[failed] == "connected"
    assert bindings() == previous_bindings
    button("桥接运行中").click()
    expect(retry).to_have_count(0)
    expect(page.get_by_role("menuitem", name="停止桥接")).to_be_visible()
    page.keyboard.press("Escape")
    choose("发布助手")
    expect(locate(".connection")).to_have_attribute("data-tone", "success")
    expect(locate(".event span")).to_have_text(texts[-4:])
    page.evaluate("document.fonts.ready")

    previous = [0] * 4
    for width in (800, 900, 975, 976, 1024, 1078, 1079, 1130, 1131, 1360, 1440):
        resize(width, 850)
        assert page.evaluate("document.documentElement.scrollWidth") == max(900, width)
        ends = locate(".endpoint").evaluate_all("es => es.map(e => e.getBoundingClientRect().width)")
        message = locate(".event span").first
        expect(message).to_have_css("font-size", "14px")
        widths = [locate(".paper").bounding_box()["width"], *ends, message.bounding_box()["width"]]
        assert len(widths) == 4 and all(a + .1 >= b for a, b in zip(widths, previous)), (width, widths)
        previous = widths
        if width == 1078:
            compact = locate(".binding").bounding_box()["height"]
        if width == 1079:
            assert abs(locate(".binding").bounding_box()["height"] - compact) < 1
        for selector in ("main", ".entries"):
            assert locate(selector).evaluate("e => e.scrollWidth <= e.clientWidth + 1"), (width, selector)
        assert locate(".item").first.bounding_box()["height"] == 32
        if width in (900, 1079, 1440):
            screenshot(f"workspace-{width}")

    resize(900, 620)
    search = page.get_by_label("搜索机器人")
    search.fill("发布")
    before = locate("main").bounding_box()["width"]
    button("收起目录").click()
    expect(directory).to_be_hidden()
    assert locate("main").bounding_box()["width"] > before
    page.keyboard.press("Control+b")
    expect(search).to_have_value("发布")
    search.press("Control+b")
    expect(directory).to_be_visible()
    search.press("Escape")
    expect(locate(".entries .item")).to_have_count(4)
    locate(".item").first.press("Meta+b")
    expect(button("展开目录")).to_be_focused()
    button("机器人").click()
    expect(directory).to_be_visible()
    expect(heading).to_have_text("发布助手")
    button("钉钉").click()
    expect(locate(".entries .item")).to_have_count(0)
    search.fill("无法命中")
    expect(heading).to_have_text("发布助手")

    # Inject failures before the request reaches IPC. Each retry uses the real daemon.
    def fail_once(command, message, code="control_failed"):
        injected = False
        def intercept(route):
            nonlocal injected
            request = route.request.post_data_json
            if injected or request["command"] != command or request.get("data", {}).get("limit") == 4:
                return route.fallback()
            injected = True
            route.fulfill(json={"ok": False, "code": code, "message": message})

        page.route("**/api/control", intercept)

    fail_once("channel.message.list", "读取失败")
    button("查看会话").press("Enter")
    expect(heading).to_have_text("版本发布检查")
    expect(heading).to_be_focused()
    button("重新加载").click()
    expect(locate(".history")).to_be_focused()
    expect(locate("article p")).to_have_text(texts[-50:])
    fail_once("channel.message.list", "翻页失败")
    button("查看更早消息").click()
    expect(locate("main [role=alert]")).to_contain_text("翻页失败")
    expect(locate("article p")).to_have_text(texts[-50:])
    button("重试加载更早消息").click()
    expect(locate("article p")).to_have_text(texts)
    expect(locate("article strong").last).to_have_text("机器人发出")
    expect(locate("main")).to_contain_text("只读")
    expect(locate("main input, main textarea, main [contenteditable=true]")).to_have_count(0)
    expect(button("发送")).to_have_count(0)
    resize(1360, 840)
    button("返回最新消息").click()
    expect(locate("article")).to_have_count(50)
    locate("article").filter(has_text="收到").last.evaluate("e => e.scrollIntoView({block:'start'})")
    screenshot("session")
    button("会话详情").focus()
    expect(locate("#session-info")).to_contain_text("release")
    expect(locate("#session-info")).to_contain_text("桌面端")
    desktop_hint = "可先绑定。收发前请在官方 Desktop 中保持原会话打开。"
    expect(locate("#session-info")).to_contain_text(desktop_hint)
    # Keep the system clipboard intact.
    page.evaluate("""Object.defineProperty(navigator, 'clipboard', {
        value:{writeText: async value => {window.copied = value}}
    })""")
    button("复制会话 ID").click()
    expect(locate("[data-sonner-toast]").first).to_contain_text("已复制会话 ID")
    assert page.evaluate("window.copied") == "release"
    page.keyboard.press("Escape")
    expect(locate("#session-info")).to_be_hidden()
    claude = page.get_by_role("button", name=re.compile("^Claude( Code)?$"))
    fail_once("agents.session.list", "模拟首次读取失败")
    claude.click()
    expect(locate("main [role=alert]")).to_contain_text("模拟首次读取失败")
    expect(directory.locator('[data-slot="badge"]')).to_have_count(0)
    expect(directory.get_by_text("暂无可选会话")).to_have_count(0)
    expect(locate("main").get_by_text("请从中栏选择会话")).to_have_count(0)
    expect(locate(".entries .item")).to_have_count(0)
    button("重试").click()
    expect(locate("main [role=alert]")).to_have_count(0)
    choose("独立项目审阅")  # Same session ID as Codex, different agent.
    expect(locate("article")).to_have_count(0)
    expect(locate(".context")).to_contain_text("未绑定")
    button("会话详情").focus()
    expect(locate("#session-info")).not_to_contain_text(desktop_hint)
    page.keyboard.press("Escape")

    session_search = page.get_by_label("搜索会话")
    session_search.fill("独立项目")
    fail_once("agents.session.list", "模拟刷新失败")
    button("刷新会话").click()
    expect(locate("main [role=alert]")).to_contain_text("上次成功读取的会话")
    expect(session_search).to_have_value("独立项目")
    expect(locate(".entries .item[aria-current=true]")).to_have_text("独立项目审阅")
    expect(heading).to_have_text("独立项目审阅")
    button("重试").click()
    expect(locate("main [role=alert]")).to_have_count(0)
    expect(heading).to_have_text("独立项目审阅")
    session_search.fill("不存在的会话")
    expect(directory.get_by_text("没有匹配的会话")).to_be_visible()
    button("清除搜索").click()

    def empty_claude(route):
        request = route.request.post_data_json
        if request["command"] != "agents.session.list" or request["data"]["agent"] != "claude":
            return route.fallback()
        route.fulfill(json={"ok": True, "data": []})

    page.route("**/api/control", empty_claude)
    button("刷新会话").click()
    expect(directory.get_by_text("暂无可选会话")).to_be_visible()
    expect(locate("main [role=alert]")).to_have_count(0)
    page.unroute("**/api/control", empty_claude)
    button("Codex").click()
    expect(heading).to_have_text("版本发布检查")
    page.get_by_label("搜索会话").fill("revision")
    expect(locate(".entries .item")).to_have_count(1)
    locate(".context button").press("Enter")
    expect(heading).to_be_focused()
    expect(heading).to_have_text("发布助手")
    expect(search).to_have_value("")
    expect(locate(".item[aria-current=true]")).to_contain_text("发布助手")
    button("查看全部").click()
    expect(page.get_by_label("搜索会话")).to_have_value("")
    expect(locate(".item[aria-current=true]")).to_contain_text("版本发布检查")
    for name in ("占用中的任务", "暂不可用的任务"):
        choose(name)
        expect(button("绑定已有机器人")).to_be_disabled()
        expect(button("创建钉钉机器人")).to_be_disabled()
        button("会话详情").focus()
        expect(locate("#session-info")).to_contain_text("收发前请在官方 Desktop 中保持原会话打开。")
        expect(locate("#session-info")).not_to_contain_text("可先绑定")
        page.keyboard.press("Escape")
    button("机器人").click()

    # Exercise QR + manual as a combined capability. The real provider determines its own modes.
    resize(900, 620)
    opener = button("添加钉钉机器人")
    opener.press("Enter")
    qr = dialog.locator(".authorization img")
    expect(qr).to_be_visible()
    expect(qr).to_have_attribute("src", re.compile("^data:image/png;base64,"))
    dialog.evaluate("d => Promise.all(d.getAnimations().map(a => a.finished))")
    expect(button("手动填写 App Key")).to_be_in_viewport(ratio=1)
    link = dialog.get_by_role("link", name="打开钉钉授权页")
    screenshot("authorization-900x620")
    for height in (620, 760, 761, 844):
        resize(900, height)
        box = qr.bounding_box()
        assert box["x"] + box["width"] < link.bounding_box()["x"]
        scan_height = dialog.locator(".scan-options").evaluate("e => e.offsetHeight")
        if height == 760:
            at_breakpoint = scan_height
        if height == 761:
            assert abs(scan_height - at_breakpoint) <= 1
    resize(900, 620)
    page.keyboard.press("Control+b")
    for _ in range(4):
        page.keyboard.press("Tab")
        assert dialog.evaluate("""d => {
            const e = document.activeElement, r = e.getBoundingClientRect()
            return d.contains(e) && r.width > 1 && r.height > 1 &&
              e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }""")
    button("取消授权").click()
    expect(opener).to_be_focused()
    expect(directory).to_be_visible()
    assert len(robots()) == 4

    key = dialog.get_by_label("App Key", exact=True)
    secret = dialog.get_by_label("App Secret", exact=True)
    name = dialog.locator('input[name="name"]')
    alert = dialog.get_by_role("alert")
    test = button("测试连接")
    manual = button("手动填写 App Key")

    opener.click()
    manual.click()
    key.fill("review")
    secret.fill("reject")
    expect(secret).to_have_attribute("type", "password")
    name.fill("回归助手")
    test.press("Enter")
    expect(alert).to_contain_text("连接测试失败")
    expect(key).to_be_focused()
    for field in (key, secret):
        expect(field).to_have_attribute("aria-invalid", "true")
        expect(field).to_have_accessible_description(re.compile("连接测试失败"))
    save = button("保存机器人")
    expect(save).to_be_disabled()
    secret.fill("fixture")
    test.press("Enter")
    expect(save).to_be_focused()
    name.fill("回归助手改名")
    expect(save).to_be_disabled()
    test.press("Enter")
    expect(save).to_be_focused()
    assert len(robots()) == 4
    fail_once("channel.robot.add", "保存失败，请重试")
    page.keyboard.press("Enter")
    expect(alert).to_contain_text("保存失败")
    expect(name).to_have_value("回归助手改名")
    save.click()
    expect(heading).to_have_text("回归助手改名")
    expect(locate(".joint")).to_have_text("未绑定")
    toast = locate("[data-sonner-toast]").first
    expect(toast).to_have_css("border-radius", "10px")
    assert toast.evaluate("e => getComputedStyle(e).fontFamily === getComputedStyle(document.body).fontFamily")
    assert len(robots()) == 5 and len(bindings()) == 3
    button("编辑").click()
    manual.click()
    expect(secret).to_have_value("")
    key.fill("review")
    secret.fill("fixture")
    name.fill("回归助手")
    test.press("Enter")
    expect(save).to_be_focused()
    save.click()
    expect(heading).to_have_text("回归助手")
    assert len(robots()) == 5

    # A CLI writer occupies the chosen robot between selection and confirmation.
    button("Codex").click()
    choose("机器人绑定交互")
    expect(locate("main")).to_contain_text("状态未知")
    button("会话详情").focus()
    expect(locate("#session-info")).to_contain_text("状态未知")
    page.keyboard.press("Escape")
    button("绑定已有机器人").click()
    expect(dialog).to_contain_text(desktop_hint)
    confirm = button("确认绑定")
    expect(confirm).to_be_disabled()
    radios = dialog.get_by_role("radio")
    expect(radios.last).to_be_disabled()
    dialog.get_by_role("radio", name=re.compile("备用助手")).click()
    expect(dialog.get_by_text("能使用机器人的成员", exact=False)).to_be_in_viewport(ratio=1)
    expect(dialog.locator(".choice").first).to_be_in_viewport(ratio=1)
    expect(confirm).to_be_in_viewport(ratio=1)
    screenshot("binding-900x620")
    def take_spare(route):
        if route.request.post_data_json["command"] == "channel.bind":
            bind(spare, "review", "claude")
        route.fallback()

    page.route("**/api/control", take_spare)
    confirm.click()
    expect(alert).to_be_visible()
    page.unroute("**/api/control", take_spare)
    expect(button("刷新列表")).to_be_focused()
    button("刷新列表").click()
    expect(radios.first).to_be_focused()
    expect(radios.first).to_have_accessible_name(re.compile("回归助手"))
    expect(confirm).to_be_disabled()
    radios.first.click()
    confirm.click()
    expect(locate(".context")).to_contain_text("已绑定 回归助手")
    review = next(r["id"] for r in robots() if r["name"] == "回归助手")
    assert any(b["robotId"] == review and b["sessionId"] == "revision" for b in bindings())

    # Duplicate applications require a different public ID and a fresh test.
    choose("正式管理页回归测试")
    button("创建钉钉机器人").click()
    expect(dialog).to_contain_text(desktop_hint)
    expect(button("获取二维码")).to_be_disabled()
    permission = dialog.get_by_role("checkbox", name="我已核对会话目录和使用权限")
    permission.click()
    manual.click()
    key.fill("release")
    secret.fill("fixture")
    name.fill("重复测试")
    test.press("Enter")
    expect(alert).to_contain_text("已经添加")
    expect(key).to_be_focused()
    expect(key).to_have_accessible_description(re.compile("已经添加"))
    save_bind = button("保存并绑定")
    for position in (0, 10000):
        dialog.locator(".modal-body").evaluate("(el, y) => el.scrollTop = y", position)
        expect(alert).to_be_in_viewport(ratio=1)
        expect(save_bind).to_be_in_viewport(ratio=1)
        expect(dialog.locator('[data-slot="dialog-title"]')).to_be_in_viewport(ratio=1)
        assert alert.bounding_box()["y"] < save_bind.bounding_box()["y"]
    expect(locate("[data-sonner-toast]:visible")).to_have_count(0, timeout=500)
    screenshot("duplicate-900x620")
    long_name = "SessionToBotEnterpriseReleaseNotificationAssistant" * 2
    long_key = "application-" + "abcdefgh" * 12
    name.fill(long_name)
    key.fill(" release ")
    expect(test).to_be_disabled()
    expect(save_bind).to_be_disabled()
    key.fill(long_key)
    expect(alert).to_have_count(0)
    expect(save_bind).to_be_disabled()
    test.press("Enter")
    expect(save_bind).to_be_focused()
    page.keyboard.press("Enter")
    expect(heading).to_be_focused()
    expect(locate(".context")).to_contain_text(long_name)
    locate(".context button").click()
    expect(heading).to_have_text(long_name)
    expect(locate(".pair")).to_contain_text(long_key)
    for selector in ("main", ".endpoint", ".titlebar", ".entries"):
        assert locate(selector).evaluate_all("els => els.length && els.every(e => e.scrollWidth <= e.clientWidth + 1)"), selector
    screenshot("long-name-900x620")
    assert len(robots()) == 6 and len(bindings()) == 6

    # Expiry, local-only web authorization, cancellation, wrong PIN and retry.
    choose("发布助手")
    button("添加飞书机器人").click()
    auth_link = dialog.get_by_role("link", name="打开飞书授权页")
    expect(auth_link).to_have_attribute("href", "https://example.invalid/fixture")
    expect(qr).to_be_visible()
    screenshot("feishu-900x620")
    expect(alert).to_contain_text("过期")
    fail_once("auth.status", "保存本机配置失败", "config_write_failed")
    button("获取二维码").click()
    with context.expect_page() as opened:
        auth_link.click()
    popup = opened.value
    expect(popup.locator("body")).to_have_text("Local authorization fixture")
    popup.close()
    expect(alert).to_contain_text("保存本机配置失败")
    expect(dialog).to_contain_text("无需再次扫码")
    button("重试保存").click()
    expect(heading).to_have_text("飞书助手")
    expect(locate(".joint")).to_have_text("未绑定")
    expect(locate(".pair")).to_contain_text("AppID · cli_0123456789abcdef")
    edit = button("编辑")
    reason = "飞书仅支持新建应用，暂不支持重新授权。"
    expect(edit).to_be_disabled()
    expect(edit).to_have_accessible_description(reason)
    expect(locate("main")).to_contain_text(reason)
    expect(dialog).to_have_count(0)
    button("添加微信机器人").click()
    expect(qr).to_be_visible()
    expect(dialog.get_by_role("link")).to_have_count(0)
    button("取消授权").click()
    expect(dialog).to_be_hidden()
    button("添加微信机器人").click()
    pin = dialog.get_by_label("验证码", exact=True)
    pin.fill("0000")
    button("验证").click()
    expect(alert).to_be_visible()
    expect(pin).to_have_value("")
    expect(pin).to_be_focused()
    pin.fill("0234")
    button("验证").click()
    expect(heading).to_have_text("扫码助手")
    expect(locate(".pair")).not_to_contain_text("AppID")
    assert len(robots()) == 8 and len(bindings()) == 6
    assert '"0234"' not in (home / ".session-to-bot.config.json").read_text(encoding="utf-8")

    # Rebind the very same robot to the same session. Only the binding ID changes.
    resize(1360, 840)
    choose("发布助手")
    menu("桥接运行中", "停止桥接")
    expect(button("桥接已停止")).to_be_visible()
    expect(locate(".joint")).to_have_text("已绑定")
    expect(locate(".event span")).to_have_text(texts[-4:])
    unbind = button("解除绑定")
    unbind.click()
    expect(button("取消")).to_be_focused()
    page.keyboard.press("Escape")
    expect(unbind).to_be_focused()
    unbind.click()
    button("确认解绑").click()
    expect(locate(".joint")).to_have_text("未绑定")
    expect(locate(".event")).to_have_count(0)
    assert all(b["robotId"] != release for b in bindings())
    menu("更多操作", "机器人历史")
    expect(dialog.locator("article p")).to_have_text(texts[-50:])
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    button("Codex").click()
    choose("版本发布检查")
    button("绑定已有机器人").click()
    dialog.get_by_role("radio", name=re.compile("发布助手")).click()
    confirm.click()
    expect(locate(".context")).to_contain_text("已绑定 发布助手")
    expect(locate(".history")).to_contain_text("暂无对话记录")
    expect(locate("article")).to_have_count(0)
    current = next(b for b in bindings() if b["robotId"] == release)
    assert current["id"] != old["id"] and current["sessionId"] == old["sessionId"]
    locate(".context button").click()
    expect(locate("main")).to_contain_text("暂无机器人收发记录")
    expect(locate(".event")).to_have_count(0)
    assert history(release, 54) == rows

    # Mirror the real manual-only descriptor, then interrupt just the second write.
    def manual_only(route):
        if route.request.post_data_json["command"] != "channel.list":
            return route.fallback()
        response = route.fetch()
        payload = response.json()
        channel = next(c for c in payload["data"] if c["id"] == "dingtalk")
        channel.update(setup="manual", webAuth=False)
        route.fulfill(response=response, json=payload)

    page.route("**/api/control", manual_only)
    page.reload()
    claude.click()
    choose("独立项目审阅")
    button("创建钉钉机器人").click()
    expect(qr).to_have_count(0)
    expect(dialog.get_by_role("link")).to_have_count(0)
    expect(key).to_be_visible()
    permission.click()
    name.fill("分步保存助手")
    key.fill("two-step")
    secret.fill("fixture")
    test.click()
    fail_once("channel.bind", "绑定未完成")
    save_bind.click()
    expect(alert).to_contain_text("机器人已保存")
    assert len(robots()) == 9 and len(bindings()) == 6
    button("刷新列表").click()
    dialog.get_by_role("radio", name=re.compile("分步保存助手")).click()
    confirm.click()
    expect(locate(".context")).to_contain_text("已绑定 分步保存助手")
    assert len(robots()) == 9 and len(bindings()) == 7

    # A competing binding detected by polling must block confirmation before submission.
    choose("另一窗口操作")
    weixin_hint = "仅扫码本人可通过微信文字单聊使用此会话，沿用原会话上下文和本机执行权限。"
    group_hint = "群聊回复对群成员可见。"
    button("创建微信机器人").click()
    expect(dialog).to_contain_text(weixin_hint)
    expect(dialog).not_to_contain_text(group_hint)
    expect(dialog).not_to_contain_text(desktop_hint)
    button("取消").click()
    button("绑定已有机器人").click()
    feishu = dialog.get_by_role("radio", name=re.compile("飞书助手"))
    feishu.click()
    expect(dialog).to_contain_text(group_hint)
    dialog.get_by_role("radio", name=re.compile("扫码助手")).click()
    expect(dialog).to_contain_text(weixin_hint)
    expect(dialog).not_to_contain_text(group_hint)
    feishu.click()
    expect(dialog).to_contain_text(group_hint)
    expect(dialog).not_to_contain_text(weixin_hint)
    expect(confirm).to_be_enabled()
    external = next(r["id"] for r in robots() if r["name"] == "扫码助手")
    bind(external, "concurrent", "claude")
    expect(alert).to_contain_text("会话已有绑定", timeout=10000)
    expect(confirm).to_have_count(0)
    button("刷新列表").click()
    expect(dialog).to_be_hidden()
    expect(locate(".context")).to_contain_text("已绑定 扫码助手")
    button("会话详情").focus()
    expect(locate("#session-info")).to_contain_text(weixin_hint)
    expect(locate("#session-info")).not_to_contain_text(group_hint)
    expect(locate("#session-info")).not_to_contain_text(desktop_hint)
    page.keyboard.press("Escape")

    button("机器人").click()
    choose("飞书助手")
    search.fill("飞书助手")
    expect(heading).to_have_text("飞书助手")
    removed = next(r["id"] for r in robots() if r["name"] == "飞书助手")
    cli("channel", "robot", "remove", "--robot", removed)
    expect(locate("main")).to_contain_text("机器人已移除，请重新选择机器人", timeout=10000)
    expect(search).to_have_value("飞书助手")
    expect(heading).to_have_count(0)
    expect(button("编辑")).to_have_count(0)
    expect(button("更多操作")).to_have_count(0)
    expect(directory.get_by_text("没有匹配的机器人")).to_be_visible()
    button("清除搜索").click()
    expect(search).to_have_value("")
    expect(heading).to_have_count(0)
    choose("发布助手")
    expect(button("编辑")).to_be_enabled()
    assert not errors, errors
    assert "never-return" not in page.content()
    print("Desktop Web, CLI, synthetic authorization, capabilities, selection, list recovery and history OK")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="stb-") as home, sync_playwright() as pw:
        env = {**os.environ, "SESSION_TO_BOT_HOME": home}
        backend = subprocess.Popen(["node", "scripts/verification/desktop-fixture.mjs"], env=env,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            with pw.chromium.launch() as browser:
                verify(browser, [backend.stdout.readline().strip() for _ in range(2)], env)
        finally:
            backend.stdin.close()
            assert backend.wait(timeout=15) == 0
