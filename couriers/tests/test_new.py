"""Нове: налаштування, скріни, набір, інвентар, витрати, сповіщення. Запускати після test_app.py на тому ж сервері."""
import json, sys, urllib.request, base64, io
from pathlib import Path
sys.path.insert(0, '/tmp')
from tahelp import init_data, page_for, BASE
from playwright.sync_api import sync_playwright
from PIL import Image
res = []
def ok(c, m): res.append(c); print(('PASS ' if c else 'FAIL ') + m)
get = lambda u: json.loads(urllib.request.urlopen(BASE + u).read())
out = Path('/tmp/cdemo'); out.mkdir(exist_ok=True)
img = Image.new('RGB', (1170, 2532), (30, 30, 40)); buf = io.BytesIO(); img.save(buf, 'PNG'); Path('/tmp/shot.png').write_bytes(buf.getvalue())
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    o, eo = page_for(b, init_data(111, "Женя"))
    o.wait_for_timeout(800)
    # налаштування
    o.click("[data-a=view][data-v=more]"); o.wait_for_timeout(300)
    o.screenshot(path=str(out / 'n_more.png'), full_page=True)
    o.check("[data-f=settings] [name=proofRequired]"); o.fill("[data-f=settings] [name=weekBonus]", "300")
    o.click("[data-f=settings] [type=submit]"); o.wait_for_timeout(500)
    cfg = o.evaluate("D.config"); ok(cfg['proofRequired'] and cfg['weekBonus'] == 300 and cfg['flow'] == 'team', f"налаштування {cfg}")
    # витрата
    o.fill("[data-f=expense] [name=amount]", "400"); o.fill("[data-f=expense] [name=note]", "OLX топ")
    o.click("[data-f=expense] [type=submit]"); o.wait_for_timeout(500)
    ok(len(o.evaluate("D.expenses")) == 1 and "OLX топ" in o.inner_text('#app'), "витрата додана")
    # інвентар
    o.click("[data-a=gearOpen][data-gid='']"); o.wait_for_timeout(300)
    o.fill("[data-f=gear] [name=num]", "2"); o.select_option("[data-f=gear] [name=holder]", "222")
    o.click("[data-f=gear] [type=submit]"); o.wait_for_timeout(500)
    ok(o.evaluate("D.gear.length") == 1 and "№2" in o.inner_text('#app'), "велосипед видано")
    o.click("[data-a=testMsg]"); o.wait_for_timeout(400); ok(any(x['chat_id'] == '111' for x in get('/sent')), "тестове повідомлення")
    # набір
    o.click("[data-a=view][data-v=hire]"); o.wait_for_timeout(300)
    o.fill("[data-f=cand] [name=name]", "Олег"); o.fill("[data-f=cand] [name=contact]", "@oleg_k"); o.click("[data-f=cand] .chip >> nth=1")
    o.click("[data-f=cand] [type=submit]"); o.wait_for_timeout(500)
    o.fill("[data-f=cand] [name=name]", "Ігор"); o.click("[data-f=cand] [type=submit]"); o.wait_for_timeout(500)
    cid = o.evaluate("D.candidates.find(c=>c.name==='Олег').cid")
    o.click(f"[data-a=candOpen][data-cid='{cid}']"); o.wait_for_timeout(300)
    o.screenshot(path=str(out / 'n_cand.png'))
    o.click(f"[data-a=candSt][data-st=working]"); o.wait_for_timeout(500)
    ok(o.evaluate(f"D.candidates.find(c=>c.cid==='{cid}').status") == 'working', "етап кандидата змінено")
    o.screenshot(path=str(out / 'n_hire.png'), full_page=True)
    # курʼєр: скрін обовʼязковий
    c, ec = page_for(b, init_data(222, "Макс")); c.wait_for_timeout(800)
    c.fill("[data-f=entry] [name=earned]", "900"); c.fill("[data-f=entry] [name=hours]", "5")
    import datetime
    t = datetime.date.today().isoformat()
    has = c.evaluate(f"!!(D.entries.find(e=>e.id==='222'&&e.date==='{t}')||{{}}).proof")
    c.click("[data-f=entry] [type=submit]"); c.wait_for_timeout(400)
    ok(has or 'скрін' in c.inner_text('#toast'), "без скріна не дає зберегти")
    c.set_input_files("[data-f=entry] [name=proof]", "/tmp/shot.png"); c.wait_for_timeout(800)
    ok(c.evaluate("pendingProof.length") > 1000, f"скрін стиснуто ({c.evaluate('pendingProof.length')} симв.)")
    c.click("[data-f=entry] [type=submit]"); c.wait_for_timeout(800)
    ok(c.evaluate(f"D.entries.find(e=>e.id==='222'&&e.date==='{t}').proof"), "скрін збережено")
    c.screenshot(path=str(out / 'n_courier.png'), full_page=True)
    ok("№2" in c.inner_text('#app') and "300" in c.inner_text('#app'), "курʼєр бачить велосипед і бонус")
    # власник бачить скрін
    o.reload(); o.wait_for_timeout(900)
    o.click("[data-a=courier][data-id='222']"); o.wait_for_timeout(400)
    o.click(f"[data-a=seeProof][data-d='{t}']"); o.wait_for_timeout(600)
    ok(o.locator('.proofimg img').count() == 1, "власник відкрив скрін")
    o.keyboard.press('Escape'); o.evaluate("closeSheet()")
    # виплата одним натиском
    o.click("[data-a=view][data-v=money]"); o.wait_for_timeout(300)
    btn = o.locator("[data-a=quickPay]").first
    if btn.count():
        btn.click(); btn.click(); o.wait_for_timeout(600)
        ok(any('виплачено' in x['text'] for x in get('/sent')), "виплата + повідомлення курʼєру")
    o.screenshot(path=str(out / 'n_money.png'), full_page=True)
    # тригер
    r = get('/setup'); ok(r['trig'] == 1 and len(r['sent']) == 2, "setup створив тригер і написав власникам")
    ok(not eo and not ec, f"помилки {eo} {ec}")
    b.close()
print('ALL OK' if all(res) else 'SOME FAIL')
