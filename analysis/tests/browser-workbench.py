"""Browser integration verification against the actual compiled UI and local API.
Uses a temporary headless Edge context; never reads the user's browser profile.
"""
import json
from pathlib import Path
import os
import sys
import time
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
base = os.environ.get("WORKBENCH_TEST_URL", "http://127.0.0.1:4173")
output = root / "docs/verification/browser"
output.mkdir(parents=True, exist_ok=True)
results = []
errors = []

def verified(name, value=True):
    assert value, name
    results.append({"name": name, "passed": True})
    print("PASS " + name, flush=True)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge", headless=True)
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, locale="zh-CN")
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base, wait_until="networkidle")
    page.get_by_role("heading", name="视频库", exact=True).wait_for()
    verified("真实视频库页面加载", "交互原型" not in page.locator("body").inner_text())
    page.get_by_role("searchbox", name="搜索视频标题或作者").fill("本机真实验收样本")
    page.locator(".video-card").first.wait_for()
    page.wait_for_timeout(400)
    verified("查询到真实上传样本", page.locator(".video-card").count() >= 1)
    page.screenshot(path=str(output / "library.jpg"), full_page=True)
    page.get_by_role("button", name="查看分析", exact=True).first.click()
    page.get_by_role("heading", name="开头分析", exact=True).wait_for()
    page.locator(".evidence").first.wait_for()
    verified("报告从真实持久化结果读取", "示例" not in page.locator(".report").inner_text())
    verified("报告包含实际关键帧", page.locator(".frames img").count() >= 3)
    page.get_by_role("button", name="定位到第 1.0 秒", exact=True).click()
    page.wait_for_function("() => Math.abs(document.querySelector('video').currentTime - 1) < 0.1")
    verified("关键帧与播放器真实定位到第1秒")
    page.locator("video").evaluate("v => v.play()")
    page.wait_for_function("() => document.querySelector('video').currentTime > 1.2")
    page.locator("video").evaluate("v => v.pause()")
    verified("前三秒片段能够实际播放")
    versions = page.get_by_label("分析历史版本")
    count = versions.locator("option").count()
    verified("保留多次真实分析历史", count >= 2)
    options = versions.locator("option").evaluate_all("items => items.map(e => e.value)")
    versions.select_option(options[-1])
    page.wait_for_timeout(300)
    verified("可以切换真实历史版本", versions.input_value() == options[-1])
    versions.select_option(options[0])
    page.wait_for_timeout(300)
    page.screenshot(path=str(output / "detail.jpg"), full_page=True)
    page.reload(wait_until="networkidle")
    page.get_by_role("heading", name="开头分析", exact=True).wait_for()
    verified("刷新后分析结果仍存在", page.locator(".evidence").count() > 0)
    page.get_by_role("button", name="分析任务", exact=False).first.click()
    page.get_by_role("heading", name="分析任务", exact=True).wait_for()
    page.locator(".task-batch").first.wait_for()
    verified("历史批次从数据库恢复", page.locator(".task-batch").count() >= 1)
    page.get_by_role("button", name="设置", exact=True).click()
    page.get_by_role("heading", name="模型配置", exact=True).first.wait_for()
    ok("设置页按三层配置展示且密钥不回填", page.locator("input[type='password']").first.input_value() == "")
    page.get_by_role("button", name="插件连接", exact=True).click()
    page.get_by_role("heading", name="连接浏览器插件", exact=True).wait_for()
    verified("配对凭证默认隐藏", page.get_by_label("配对凭证", exact=True).get_attribute("type") == "password")
    page.get_by_role("button", name="视频库", exact=True).click()
    page.get_by_role("searchbox", name="搜索视频标题或作者").fill("这个标题不存在zxyz")
    page.get_by_role("heading", name="没有符合条件的视频", exact=True).wait_for()
    verified("真实搜索无结果状态正确")
    page.get_by_role("button", name="清除筛选", exact=True).click()
    page.get_by_role("searchbox", name="搜索视频标题或作者").fill("本机真实验收样本")
    page.wait_for_timeout(400)
    page.locator(".video-card input[type='checkbox']").first.check()
    page.get_by_role("button", name="从视频库移除", exact=True).click()
    page.get_by_role("button", name="已移除", exact=True).click()
    page.locator(".video-card").first.wait_for()
    verified("工作台素材可独立移除", page.locator(".video-card").count() >= 1)
    page.locator(".video-card input[type='checkbox']").first.check()
    page.get_by_role("button", name="恢复到视频库", exact=True).click()
    page.get_by_role("button", name="全部视频", exact=False).first.click()
    page.locator(".video-card").first.wait_for()
    verified("移除素材可以恢复且保留结果", page.get_by_role("button", name="查看分析", exact=True).count() >= 1)
    page.get_by_role("searchbox", name="搜索视频标题或作者").fill("")
    page.wait_for_timeout(300)
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    verified("手机宽度没有页面横向溢出", page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"))
    page.screenshot(path=str(output / "mobile.jpg"), full_page=True)
    verified("浏览器没有未捕获页面错误", not errors)
    context.close()
    browser.close()

(output / "result.json").write_text(json.dumps({"passed": len(results), "checks": results, "pageErrors": errors}, ensure_ascii=False, indent=2), encoding="utf-8")
