"""Run against built assets with synthetic channels, isolated storage and a real browser."""
import os
import json
import tempfile
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect


def verify(browser, urls, env):
    assert urls[0] != urls[1] and urls[0].split("#")[0] == urls[1].split("#")[0]
    context = browser.new_context()
    errors = []
    page = context.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(urls[0])
    expect(page.get_by_text("桥接已停止")).to_be_visible()
    assert "#" not in page.url
    other = context.new_page()
    other.goto(urls[1])
    expect(other.get_by_text("桥接已停止")).to_be_visible()

    def cli(*args):
        return json.loads(subprocess.check_output(["node", "dist/cli/main.js", *args, "--json"], env=env, encoding="utf-8"))

    def click(text):
        page.get_by_role("button", name=text, exact=True).click()

    def bind(session):
        click("绑定会话")
        page.get_by_text("项目 " + session, exact=True).click()
        click("确认绑定")

    config = Path(env["SESSION_TO_BOT_HOME"]) / "demo.json"
    config.write_text('{"name":"first"}')
    r = cli("channel", "robot", "add", "--platform", "demo", "--config", str(config))
    cli("channel", "bind", "--robot", r["id"], "--agent", "demo", "--session", "A")
    assert not cli("status")["running"]
    page.reload()
    expect(page.get_by_text("已绑定原会话")).to_be_visible()
    click("添加模拟机器人")
    page.get_by_label("名称").fill("回归助手")
    click("验证并保存")
    expect(page.get_by_text("尚未绑定会话")).to_be_visible()
    bind("A")
    expect(page.get_by_role("alert")).to_contain_text("已有其他绑定")
    click("关闭")
    assert len(cli("channel", "robot", "list")) == 2
    bind("B")
    expect(page.get_by_text("已绑定原会话")).to_be_visible()
    click("启动桥接")
    expect(page.get_by_text("桥接运行中")).to_be_visible()
    page.reload()
    page.locator("aside").get_by_text("回归助手").click()
    for text in ("hello", "第一段", "第二段"):
        expect(page.get_by_text(text, exact=True)).to_be_visible()
    click("解绑")
    expect(page.get_by_text("尚未绑定会话")).to_be_visible()
    expect(page.get_by_text("第二段")).to_be_visible()
    click("停止桥接")
    expect(page.get_by_text("桥接已停止")).to_be_visible()
    bind("B")
    expect(page.get_by_text("已绑定原会话")).to_be_visible()
    for width in (390, 900, 1440):
        page.set_viewport_size({"width": width, "height": 850})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expect(page.get_by_text("第二段")).to_be_visible()
        if folder := env.get("STB_SCREENSHOTS"):
            page.screenshot(path=str(Path(folder) / f"workspace-{width}.png"), full_page=True)
    click("添加扫码测试机器人")
    click("获取二维码")
    expect(page.get_by_role("img")).to_be_visible()
    click("取消授权")
    click("添加扫码测试机器人")
    click("获取二维码")
    page.get_by_label("验证码").fill("0000")
    click("验证")
    expect(page.get_by_role("alert")).to_be_visible()
    page.get_by_label("验证码").fill("0234")
    click("验证")
    expect(page.get_by_role("heading", name="扫码助手")).to_be_visible()
    assert len(cli("channel", "robot", "list")) == 3
    assert "0234" not in (Path(env["SESSION_TO_BOT_HOME"]) / ".session-to-bot.config.json").read_text(encoding="utf-8")
    assert not errors, errors
    assert "never-return" not in page.content()
    print("Two windows, CLI and Web setup, binding conflict, two parts, history, QR cancellation, PIN and layouts OK")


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
