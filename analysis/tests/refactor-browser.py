"""UI regression against seed-next's isolated synthetic-media database."""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
base = os.environ.get('WORKBENCH_TEST_URL', 'http://127.0.0.1:4180')
out = root / 'test-output/refactor-browser'
out.mkdir(parents=True, exist_ok=True)
checks = []
with sync_playwright() as p:
    browser = p.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 1000})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    videos = page.request.get(base + '/api/videos').json()['items']
    batches = page.request.get(base + '/api/batches').json()['items']
    full = next(job for batch in batches for job in batch['jobs'] if job['mode'] == 'full' and job['status'] == 'completed')
    video_id = full['videoId']
    page.goto(base, wait_until='networkidle')
    page.get_by_role('heading', name='视频库', exact=True).wait_for()
    assert page.locator('.video-card').count() >= 2
    checks.append('library')
    page.goto(base + '/#detail/' + video_id, wait_until='networkidle')
    page.locator('video').wait_for()
    page.locator('.evidence').first.wait_for()
    checks.append('hook report')
    page.goto(base + '/#full/' + video_id + '/' + full['analysisId'], wait_until='networkidle')
    page.locator('.full-segments details').first.wait_for()
    assert page.locator('.full-segments details[open]').count() == 0
    page.locator('.timeline-segment').first.click()
    assert page.locator('.full-segments details[open]').count() == 1
    page.get_by_role('button', name='查看完整文案').click()
    page.locator('video').wait_for()
    page.wait_for_function('() => document.querySelector("video").videoWidth > 0')
    page.locator('video').evaluate('(video) => video.play()')
    page.wait_for_function('() => document.querySelector("video").currentTime > .1')
    page.locator('video').evaluate('(video) => video.pause()')
    checks.extend(['full cards and timeline', 'transcript and decoded video playback'])
    page.get_by_role('button', name='编辑校正版', exact=True).click()
    editor = page.get_by_label('校正文案全文')
    editor.fill(editor.input_value() + '\n这是浏览器校正版。')
    page.get_by_role('button', name='保存校正版', exact=True).click()
    page.get_by_role('heading', name='口播文案', exact=True).wait_for()
    assert '这是浏览器校正版。' in page.locator('.transcript-segments').inner_text()
    checks.append('transcript revision')
    projects = page.request.get(base + '/api/projects').json()['items']
    project = projects[0]
    response = page.request.post(base + '/api/projects/' + project['id'] + '/scripts', data={'content': {'scenes': [
        {'id': 's1', '画面': '合成画面', '台词': '示例第一句', '字幕': '示例', '素材需求': '合成素材'},
        {'id': 's2', '画面': '合成画面', '台词': '保留第二句', '字幕': '', '素材需求': ''}
    ]}})
    assert response.status == 201
    page.goto(base + '/#project/' + project['id'], wait_until='networkidle')
    page.get_by_role('heading', name='对话与执行', exact=True).wait_for()
    page.get_by_label('本轮提示词模板').select_option(label='多视频研究 · v1')
    page.get_by_role('button', name='查看脚本', exact=True).click()
    page.get_by_label('选择分镜s1').check()
    page.locator('.scene-row').first.locator('textarea').nth(1).fill('人工修改第一句')
    page.get_by_role('button', name='保存新版本', exact=True).click()
    page.wait_for_function('() => document.querySelector(".script-meta select").options.length >= 2')
    detail = page.request.get(base + '/api/projects/' + project['id']).json()
    assert detail['scripts'][0]['content']['scenes'][0]['台词'] == '人工修改第一句'
    assert detail['scripts'][0]['content']['scenes'][1]['台词'] == '保留第二句'
    checks.extend(['project and template selector', 'script editor and saved version'])
    for route, heading in [('settings/model', '服务连接'), ('settings/connection', '连接浏览器插件'), ('settings/templates', '提示词模板'), ('evaluation', '评测（内部）'), ('tasks', '分析任务')]:
        page.goto(base + '/#' + route, wait_until='networkidle')
        page.get_by_role('heading', name=heading, exact=True).wait_for()
        checks.append(route)
    page.set_viewport_size({'width': 390, 'height': 844})
    assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
    checks.append('narrow viewport')
    assert not errors, errors
    page.screenshot(path=str(out / 'tasks.jpg'), full_page=True)
    (out / 'result.json').write_text(json.dumps({'checks': checks, 'pageErrors': errors}, ensure_ascii=False, indent=2), encoding='utf-8')
    browser.close()
print('PASS', len(checks), 'UI checks; no uncaught page errors')
