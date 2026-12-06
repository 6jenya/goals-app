"""Курʼєр реєструється і вписує зміни; власник бачить усіх, ставку 25% від 20 000 і оплати."""
import hmac, hashlib, json, time, urllib.parse, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8790"
APP = BASE + "/?api=" + urllib.parse.quote(BASE + "/exec")
BOT = "TEST:TOKEN"
FONTS = Path("/home/claude/fonts")
SHOTS = Path("/tmp/cshots"); SHOTS.mkdir(exist_ok=True)
ok = lambda c, m: print(("PASS " if c else "FAIL ") + m)


def init_data(uid, first, username="", bad=False):
    user = json.dumps({"id": uid, "first_name": first, "username": username}, ensure_ascii=False, separators=(",", ":"))
    p = {"query_id": "AAH" + str(uid), "user": user, "auth_date": str(int(time.time()))}
    dcs = "\n".join(f"{k}={p[k]}" for k in sorted(p))
    secret = hmac.new(b"WebAppData", BOT.encode(), hashlib.sha256).digest()
    p["hash"] = hmac.new(secret, dcs.encode(), hashlib.sha256).hexdigest() if not bad else "0" * 64
    return urllib.parse.urlencode(p, quote_via=urllib.parse.quote)


def page_for(b, data, w=390, start=''):
    ctx = b.new_context(viewport={"width": w, "height": 844}, device_scale_factor=2, timezone_id="Europe/Kyiv")
    ctx.add_init_script("window.Telegram={WebApp:{initDataUnsafe:{start_param:%s},initData:%s,ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},openLink(u){window.__link=u},HapticFeedback:{impactOccurred(){},notificationOccurred(){}},BackButton:{show(){},hide(){},onClick(){}}}};" % (json.dumps(start), json.dumps(data)))
    ctx.route("**/telegram.org/js/**", lambda r: r.fulfill(body="", content_type="text/javascript"))
    css = "@font-face{font-family:'Onest';src:url(https://fonts.local/Onest.ttf);font-weight:100 900}@font-face{font-family:'Unbounded';src:url(https://fonts.local/Unbounded.ttf);font-weight:100 900}"
    ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(body=css, content_type="text/css"))
    ctx.route("https://fonts.local/**", lambda r: r.fulfill(body=(FONTS / r.request.url.rsplit('/', 1)[1]).read_bytes(), content_type="font/ttf", headers={"Access-Control-Allow-Origin": "*"}))
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(APP); pg.wait_for_timeout(700)
    return pg, errs


def dump():
    return json.loads(urllib.request.urlopen(BASE + "/dump").read())


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    # чужий підпис
    pg, _ = page_for(b, init_data(999, "Хакер", bad=True))
    ok("Не вдалося підтвердити" in pg.inner_text("#app"), "підроблений вхід відхилено")

    # курʼєр 1 реєструється
    pg, errs = page_for(b, init_data(222, "Макс", "max_k"))
    ok("Вітаю в команді" in pg.inner_text("#app"), "екран реєстрації")
    for d in ("1", "3", "5", "6"):
        pg.click(f"[data-a=regDay][data-d='{d}']")
    pg.screenshot(path=str(SHOTS / "1_register.png"))
    pg.click("[data-f=register] [type=submit]"); pg.wait_for_timeout(600)
    ok("Привіт, Макс" in pg.inner_text("#app"), "зареєстровано")
    # кілька змін, останні дні
    today = pg.evaluate("D.today")
    def add(days_back, hours, earned):
        d = pg.evaluate(f"addD(D.today, -{days_back})")
        if d[:7] != today[:7]:
            return
        pg.fill("[data-f=entry] [name=date]", d); pg.dispatch_event("[data-f=entry] [name=date]", "change"); pg.wait_for_timeout(100)
        pg.fill("[data-f=entry] [name=hours]", str(hours)); pg.fill("[data-f=entry] [name=earned]", str(earned))
        pg.click("[data-f=entry] [type=submit]"); pg.wait_for_timeout(500)
    for i, (h, e) in enumerate([(4, 800), (8, 1700), (4, 760), (6, 1250)]):
        add(i, h, e)
    s = pg.evaluate("stat(D.courier.id, month)")
    ok(s["rate"] == 30 and s["cut"] == round(s["gross"] * 0.3), f"ставка 30%: {s['gross']} → {s['cut']}")
    # редагування сьогоднішньої
    pg.fill("[data-f=entry] [name=earned]", "900"); pg.click("[data-f=entry] [type=submit]"); pg.wait_for_timeout(500)
    rows = [r for r in dump()["Entries"][1:] if r[0] == "222" and r[2] == today]
    ok(len(rows) == 1 and rows[0][4] == 900, "оновлення без дубля")
    pg.screenshot(path=str(SHOTS / "2_courier.png"), full_page=True)
    ok(not errs, f"помилки: {errs}")

    # реферали: 444 вказує друга вручну, 555 приходить за посиланням друга 222
    pg4, _ = page_for(b, init_data(444, "Дмитро"))
    pg4.click("[data-a=regDay][data-d='2']"); pg4.click(".srcch label:nth-child(1)"); pg4.wait_for_timeout(100)
    pg4.fill("[name=refName]", "Макс"); pg4.fill("[name=phone]", "+380501112233")
    pg4.click("[data-f=register] [type=submit]"); pg4.wait_for_timeout(600)
    me4 = pg4.evaluate("D.courier"); ok(me4 and me4["source"] == "friend" and me4["refName"] == "Макс" and me4["phone"] == "+380501112233", f"реєстрація від друга: {me4}")
    ok("Підтримка" in pg4.inner_text("#app") and "Запроси друга" in pg4.inner_text("#app"), "підтримка і запрошення в курʼєра")
    pg5, _ = page_for(b, init_data(555, "Віка"), start="ref_222")
    ok("Тебе запросив друг" in pg5.inner_text("#app"), "посилання-запрошення розпізнано")
    pg5.click("[data-a=regDay][data-d='3']"); pg5.click("[data-f=register] [type=submit]"); pg5.wait_for_timeout(600)
    pg.reload(); pg.wait_for_timeout(700)
    refs = pg.evaluate("D.myRefs"); ok(len(refs) == 1 and refs[0]["name"] == "Віка", f"Макс бачить свого реферала: {refs}")
    pg.screenshot(path=str(SHOTS / "7_courier_invite.png"), full_page=True)
    # курʼєр 2 з великим заробітком → 25%
    pg2, _ = page_for(b, init_data(333, "Ярослав"))
    pg2.click("[data-a=regDay][data-d='2']"); pg2.click("[data-a=regDay][data-d='6']")
    pg2.fill("[data-f=register] [name=hours]", "8"); pg2.click("[data-f=register] [type=submit]"); pg2.wait_for_timeout(600)
    pg2.fill("[data-f=entry] [name=hours]", "8"); pg2.fill("[data-f=entry] [name=earned]", "21000")
    pg2.click("[data-f=entry] [type=submit]"); pg2.wait_for_timeout(600)
    s2 = pg2.evaluate("stat(D.courier.id, month)")
    ok(s2["rate"] == 25 and s2["cut"] == 5250, f"від 20 000 ставка 25%: {s2['cut']}")
    ok("75%" in pg2.inner_text(".hero") and "собі ще" not in pg2.inner_text(".hero"), "показано 75% курʼєру")
    # курʼєр не бачить чужих даних
    ok(pg2.evaluate("D.entries.every(e => e.id === '333') && !D.couriers"), "курʼєр бачить лише себе")

    # власник
    pgo, errs_o = page_for(b, init_data(111, "Женя", "zhenya"))
    txt = pgo.inner_text("#app")
    ok("Команда" in txt and "Макс" in txt and "Ярослав" in txt, "власник бачить усіх")
    pgo.screenshot(path=str(SHOTS / "3_owner.png"), full_page=True)
    pgo.click("[data-a=courier][data-id='222']"); pgo.wait_for_timeout(400)
    pgo.fill("[data-f=pay] [name=amount]", "500"); pgo.fill("[data-f=pay] [name=note]", "готівкою")
    pgo.click("[data-f=pay] [type=submit]"); pgo.wait_for_timeout(600)
    s = pgo.evaluate("stat('222', month)")
    ok(s["paid"] == 500 and s["owed"] == s["keep"] - 500, f"виплата врахована (ми платимо курʼєру), лишилось {s['owed']}")
    pgo.click("[data-a=courier][data-id='222']"); pgo.wait_for_timeout(400)
    pgo.screenshot(path=str(SHOTS / "4_courier_card.png"), full_page=True)
    pgo.fill("#sheet [data-f=info] [name=note]", "велосипед №2"); pgo.click("#sheet [data-f=info] [type=submit]"); pgo.wait_for_timeout(700)
    ok(pgo.evaluate("D.couriers.find(c => c.id === '222').note") == "велосипед №2", "нотатка власника збережена")
    pg2.reload(); pg2.wait_for_timeout(600); ok(pg2.evaluate("D.courier.note === undefined"), "курʼєр не бачить нотатку")
    pgo.click("#sheet [data-a=close]"); pgo.wait_for_timeout(300)
    pgo.click("[data-a=view][data-v=plan]"); pgo.wait_for_timeout(300)
    pgo.screenshot(path=str(SHOTS / "5_plan.png"), full_page=True)
    ok("Макс" in pgo.inner_text(".grid7"), "графік команди")
    pgo.click("[data-a=view][data-v=money]"); pgo.wait_for_timeout(300)
    ok("готівкою" in pgo.inner_text("#app"), "список оплат")
    # прибрати з команди → курʼєр бачить заглушку
    pgo.click("[data-a=view][data-v=team]"); pgo.click("[data-a=courier][data-id='333']"); pgo.wait_for_timeout(400)
    pgo.click("#sheet [data-a=active]"); pgo.wait_for_timeout(600)
    pg2.reload(); pg2.wait_for_timeout(700)
    ok("прибрано з команди" in pg2.inner_text("#app"), "неактивний курʼєр не може вписувати")
    ok(not errs_o, f"помилки власника: {errs_o}")
    # 360 px
    pg3, _ = page_for(b, init_data(222, "Макс"), w=360)
    pg3.screenshot(path=str(SHOTS / "6_courier_360.png"))
    print("SHEET:", json.dumps(dump(), ensure_ascii=False)[:600])
    b.close()
