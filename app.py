# -*- coding: utf-8 -*-
"""
Calories Card｜AI 飲食熱量營養辨識系統（第六組期末專題）

流程：鏡頭即時辨識 → 穩定辨識到的食物自動記入當天飲食日記 → 日記／歷史回顧／健康警示全部用同一份紀錄計算

資料一致性的做法：
- 紀錄（data/meals.json）只存「哪一天、哪一餐、哪種食物、幾個、確認狀態」，不存任何算好的數字。
- 熱量與營養素每次都由 foods.json（每單位營養值）× 數量即時算出，所以日記、回顧、圖表、警示的數字一定一致。
- 「待確認」的品項（AI 信心不足）不算進任何總計，只列出來讓使用者確認或刪除。
"""
import hashlib
import json
import os
import random
import re
import threading
import uuid
from datetime import date as Date, datetime, timedelta

import requests
from flask import Flask, jsonify, request, send_file, send_from_directory

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__, static_folder=None)
app.json.sort_keys = False   # 保持 foods.json 的食物順序

# ==================== Roboflow 設定 ====================
# ⚠️ 這裡直接寫了 API 金鑰：含金鑰的 app.py 不要上傳到 GitHub 或公開分享。
# 網址列的格式是 app.roboflow.com/<WORKSPACE>/<PROJECT_ID>/<VERSION>
# 想切回「示範模式」（模擬結果）：把 API_KEY 改成 ""。
API_KEY = "QwXiUY76hODOjFegKZtp"
WORKSPACE = "yys-workspace-qlgau"
PROJECT_ID = "calories-card"
VERSION = "4"

# 也可以用環境變數覆蓋上面的設定（ROBOFLOW_API_KEY、ROBOFLOW_MODEL=專案ID/版本）
API_KEY = os.environ.get("ROBOFLOW_API_KEY", API_KEY).strip()
MODEL = os.environ.get("ROBOFLOW_MODEL", f"{PROJECT_ID}/{VERSION}").strip()
CONFIDENCE = float(os.environ.get("ROBOFLOW_CONFIDENCE", "0.45"))   # 全部食物的基本信心門檻

# 個別食物的信心門檻：模型容易誤判成某種食物時，把那種的門檻調高。
CLASS_MIN_CONF = {
    "chicken_nuggets": 0.70,
}
LOW_CONF = min(0.25, CONFIDENCE)   # 介於這個值和基本門檻之間：只提示「信心不足」，不顯示也不記錄
# 自動記錄的信心門檻：高於這個值直接記入；低於這個值記成「待確認」，不算進總計
AUTO_RECORD_CONF = 0.60
DEMO_MODE = not (API_KEY and PROJECT_ID and VERSION)
DETECT_URL = f"https://serverless.roboflow.com/{MODEL}"

# ==================== 營養資料（唯一來源）====================
with open(os.path.join(BASE_DIR, "foods.json"), encoding="utf-8") as f:
    DB = json.load(f)
FOODS = DB["foods"]
ALIASES = DB.get("aliases", {})
NUTRIENTS = ["kcal", "carb", "protein", "fat", "sugar", "sodium", "potassium", "phosphorus"]
NUTRIENT_LABEL = {"kcal": "熱量", "carb": "碳水化合物", "protein": "蛋白質", "fat": "脂肪", "sugar": "糖",
                  "sodium": "鈉", "potassium": "鉀", "phosphorus": "磷"}
NUTRIENT_UNIT = {"kcal": "kcal", "sodium": "mg", "potassium": "mg", "phosphorus": "mg"}
MEAL_TYPES = ["早餐", "午餐", "晚餐", "點心"]
HIGH_SUGAR_G = 10        # 一個單位含糖 ≥ 10 g 視為高糖食物

# ==================== 紀錄與個人設定（本機 JSON，不保存照片）====================
DATA_DIR = os.path.join(BASE_DIR, "data")
MEALS_FILE = os.path.join(DATA_DIR, "meals.json")
PROFILE_FILE = os.path.join(DATA_DIR, "profile.json")
os.makedirs(DATA_DIR, exist_ok=True)
LOCK = threading.Lock()

DEFAULT_PROFILE = {
    "user": {"name": "王小美", "gender": "", "age": None, "height": None, "weight": None, "avatar": ""},   # 可在「我的」頁面修改
    "kcal_target": 1800,          # 每日熱量目標（可在「個人目標」修改）
    "sodium_max": 2400,           # mg／天（衛福部建議上限）
    "sugar_pct_max": 10,          # 糖占熱量 % 上限（衛福部建議精製糖 < 10%）
    "carb_pct": [50, 60], "protein_pct": [10, 20], "fat_pct": [20, 30],
    "diabetes": {"enabled": False, "carb_per_meal": None, "carb_per_day": None, "sugar_per_day": None},
    "kidney": {"enabled": False, "protein_per_day": None, "sodium_per_day": None,
               "potassium_per_day": None, "phosphorus_per_day": None},
}


def _read_json(path, default):
    if not os.path.exists(path):
        return default
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def load_meals():
    meals = _read_json(MEALS_FILE, [])
    return [m for m in (_upgrade_meal(x) for x in meals) if m]


def save_meals(meals):
    _write_json(MEALS_FILE, meals)


def _upgrade_meal(m):
    """舊版紀錄（time=YYYY-MM-DDTHH:MM、portion 份量）轉成新格式，舊資料不會遺失。"""
    if "date" in m and all("count" in it for it in m.get("items", [])):
        return m
    t = m.get("time", "")
    out = {"id": m.get("id") or uuid.uuid4().hex[:10],
           "date": m.get("date") or t[:10], "time": t[11:16] if "T" in t else m.get("time", "12:00"),
           "meal_type": m.get("meal_type", "午餐"), "source": m.get("source", "manual"), "items": []}
    for it in m.get("items", []):
        if it.get("food") not in FOODS:
            continue
        out["items"].append({"food": it["food"], "count": max(1, round(float(it.get("count", it.get("portion", 1))))),
                             "status": it.get("status", "ok"), "conf": it.get("conf", it.get("confidence"))})
    return out if out["date"] else None


def load_profile():
    p = json.loads(json.dumps(DEFAULT_PROFILE))
    saved = _read_json(PROFILE_FILE, {})
    for k, v in saved.items():
        if isinstance(v, dict) and isinstance(p.get(k), dict):
            p[k].update(v)
        else:
            p[k] = v
    return p


def default_meal_type(now=None):
    now = now or datetime.now()
    m = now.hour * 60 + now.minute
    if 4 * 60 <= m < 10 * 60 + 30:
        return "早餐"
    if m < 14 * 60 + 30 and m >= 10 * 60 + 30:
        return "午餐"
    if 17 * 60 <= m < 21 * 60 + 30:
        return "晚餐"
    return "點心"


def _compact(text):
    return "".join(ch for ch in str(text).lower() if ch not in " _-")


def resolve_class(raw):
    """把模型輸出的類別名稱對應到 foods.json 的八種食物（英文、代號、中文都可以）。"""
    key = _compact(raw)
    for k, v in FOODS.items():
        if key in (_compact(k), _compact(v.get("en", "")), _compact(v["name"])):
            return k
    for alias, k in ALIASES.items():
        if key == _compact(alias):
            return k
    return None


# ==================== 營養計算（所有頁面共用）====================
def item_nutrition(food, count):
    """一個品項 = 每單位營養 × 數量。沒有資料的營養素回傳 None（不補數字）。"""
    f = FOODS[food]
    out = {}
    for n in NUTRIENTS:
        v = f.get(n)
        out[n] = None if v is None else round(v * count, 1)
    out["kcal"] = round(f["kcal"] * count)
    return out


def sum_nutrition(items):
    """加總已確認的品項；同時記錄哪些營養素有食物缺資料。"""
    total = {n: 0.0 for n in NUTRIENTS}
    missing = {n: [] for n in NUTRIENTS}
    for it in items:
        if it.get("status") != "ok":
            continue
        nut = item_nutrition(it["food"], it["count"])
        for n in NUTRIENTS:
            if nut[n] is None:
                missing[n].append(FOODS[it["food"]]["name"])
            else:
                total[n] += nut[n]
    total = {n: (round(v) if n in ("kcal", "sodium", "potassium", "phosphorus") else round(v, 1)) for n, v in total.items()}
    return total, {n: sorted(set(v)) for n, v in missing.items() if v}


def meal_view(m):
    items = []
    for it in m["items"]:
        f = FOODS[it["food"]]
        items.append({**it, "name": f["name"], "icon": f["icon"], "unit": f["unit"], "weight_g": f["weight_g"],
                      "nutrition": item_nutrition(it["food"], it["count"])})
    total, missing = sum_nutrition(m["items"])
    return {"id": m["id"], "date": m["date"], "time": m["time"], "meal_type": m["meal_type"],
            "source": m.get("source", "camera"), "items": items, "total": total, "missing": missing,
            "pending": sum(1 for it in m["items"] if it.get("status") != "ok")}


def macro_pct(t):
    """三大營養素占熱量的比例（碳水、蛋白質 4 kcal/g，脂肪 9 kcal/g）。"""
    e = {"carb": t["carb"] * 4, "protein": t["protein"] * 4, "fat": t["fat"] * 9}
    s = sum(e.values())
    return {k: (round(v / s * 100) if s else 0) for k, v in e.items()}


def targets_g(p):
    """把百分比目標換成克數，給畫面與警示使用。"""
    k = p["kcal_target"]
    return {
        "kcal": k,
        "carb": [round(k * p["carb_pct"][0] / 100 / 4), round(k * p["carb_pct"][1] / 100 / 4)],
        "protein": [round(k * p["protein_pct"][0] / 100 / 4), round(k * p["protein_pct"][1] / 100 / 4)],
        "fat": [round(k * p["fat_pct"][0] / 100 / 9), round(k * p["fat_pct"][1] / 100 / 9)],
        "sugar": round(k * p["sugar_pct_max"] / 100 / 4),
        "sodium": p["sodium_max"],
    }


# ==================== 健康警示（正常／注意／警示）====================
def _alert(level, area, title, text, advice=""):
    return {"level": level, "area": area, "title": title, "text": text, "advice": advice}


def day_alerts(day, meals, total, missing, profile):
    """依當天已確認的紀錄與個人目標產生警示；每一條都寫清楚原因與建議。"""
    alerts = []
    tg = targets_g(profile)
    if not any(m["items"] for m in meals):
        return [_alert("normal", "一般", "尚無紀錄", "這天還沒有已確認的飲食紀錄，鏡頭辨識成功後會自動更新。")]
    is_past = day < Date.today().isoformat()

    # 熱量
    k, kt = total["kcal"], tg["kcal"]
    if k > kt * 1.1:
        alerts.append(_alert("warn", "一般", "熱量超過目標",
                             f"今日熱量約 {k} kcal，超過每日目標 {kt} kcal 約 {k - kt} kcal。",
                             "後續餐點可以選擇蔬菜與瘦肉蛋白，減少油炸與甜點。"))
    elif k > kt:
        alerts.append(_alert("caution", "一般", "熱量略高於目標", f"今日熱量約 {k} kcal，比目標 {kt} kcal 多 {k - kt} kcal。",
                             "今天剩下的餐點以清淡、份量小為主。"))
    elif k > kt * 0.9:
        alerts.append(_alert("caution", "一般", "熱量接近目標", f"今日熱量約 {k} kcal，已達目標的 {round(k / kt * 100)}%。",
                             "今天剩下的餐點以清淡、份量小為主。"))
    elif is_past and k < kt * 0.5:
        alerts.append(_alert("caution", "一般", "熱量偏低",
                             f"這天只記錄到約 {k} kcal（目標 {kt} kcal），可能有餐點沒有記錄到。",
                             "確認是否漏記；若真的吃得很少，要注意三餐規律。"))
    else:
        alerts.append(_alert("normal", "一般", "熱量在範圍內", f"今日熱量約 {k} kcal，目標 {kt} kcal。"))

    # 糖、鈉
    for n, limit, adv in (("sugar", tg["sugar"], "飲料選無糖，甜麵包與甜點留到下次。"),
                          ("sodium", tg["sodium"], "少沾醬、少喝湯，下一餐選原味食物。")):
        v = total[n]
        name, unit = NUTRIENT_LABEL[n], NUTRIENT_UNIT.get(n, "g")
        note = f"（{'、'.join(missing[n])}缺{name}資料，實際可能更高）" if missing.get(n) else ""
        if v > limit:
            alerts.append(_alert("warn", "一般", f"{name}超過建議上限",
                                 f"今日{name}約 {v} {unit}，超過建議上限 {limit} {unit}。{note}", adv))
        elif v > limit * 0.8:
            alerts.append(_alert("caution", "一般", f"{name}攝取偏高",
                                 f"今日{name}約 {v} {unit}，已達建議上限 {limit} {unit} 的 {round(v / limit * 100)}%。{note}", adv))

    # 三大營養素比例（熱量夠多時才判斷，避免只吃一餐就被判定不均衡）
    if k >= 400:
        pct = macro_pct(total)
        for n, rng, hi_adv, lo_adv in (
                ("carb", profile["carb_pct"], "下一餐主食減量，換成蔬菜或蛋白質。", "可以補一份全穀主食。"),
                ("protein", profile["protein_pct"], "蛋白質已足夠，下一餐以蔬菜為主。", "下一餐加一顆蛋、一份豆腐或魚肉。"),
                ("fat", profile["fat_pct"], "避免油炸與酥皮類，選蒸、煮、烤。", "")):
            if pct[n] > rng[1]:
                alerts.append(_alert("caution", "一般", f"{NUTRIENT_LABEL[n]}比例偏高",
                                     f"{NUTRIENT_LABEL[n]}占今日熱量 {pct[n]}%，高於建議的 {rng[0]}–{rng[1]}%。", hi_adv))
            elif pct[n] < rng[0] and lo_adv:
                alerts.append(_alert("caution", "一般", f"{NUTRIENT_LABEL[n]}比例偏低",
                                     f"{NUTRIENT_LABEL[n]}只占今日熱量 {pct[n]}%，低於建議的 {rng[0]}–{rng[1]}%。", lo_adv))

    # 糖尿病飲食管理
    dm = profile["diabetes"]
    if dm.get("enabled"):
        set_any = False
        if dm.get("carb_per_meal"):
            set_any = True
            for m in meals:
                t, _ = sum_nutrition(m["items"])
                if t["carb"] > dm["carb_per_meal"]:
                    alerts.append(_alert("warn", "糖尿病", f"{m['meal_type']}碳水化合物超過目標",
                                         f"{m['meal_type']}（{m['time']}）碳水化合物約 {t['carb']} g，超過每餐目標 {dm['carb_per_meal']} g。",
                                         "下一餐主食減半，先吃蔬菜和蛋白質，餐後可以散步 15 分鐘。"))
        for key, n, label in (("carb_per_day", "carb", "碳水化合物"), ("sugar_per_day", "sugar", "糖")):
            lim = dm.get(key)
            if not lim:
                continue
            set_any = True
            v = total[n]
            if v > lim:
                alerts.append(_alert("warn", "糖尿病", f"今日{label}超過目標", f"今日{label}約 {v} g，超過您設定的 {lim} g。",
                                     "接下來避免含糖飲料與甜點，若有血糖機可以測一次餐後血糖。"))
            elif v > lim * 0.8:
                alerts.append(_alert("caution", "糖尿病", f"今日{label}接近目標", f"今日{label}約 {v} g，已達目標 {lim} g 的 {round(v / lim * 100)}%。",
                                     "後續餐點以蔬菜、蛋白質為主。"))
        sweet = {}
        for m in meals:
            for it in m["items"]:
                f = FOODS[it["food"]]
                if it.get("status") == "ok" and (f.get("sugar") or 0) >= HIGH_SUGAR_G:
                    sweet[it["food"]] = sweet.get(it["food"], 0) + it["count"]
        for food, c in sweet.items():
            f = FOODS[food]
            alerts.append(_alert("caution", "糖尿病", f"高糖食物：{f['name']}",
                                 f"{f['name']} 每{f['unit']}含糖約 {f['sugar']} g、碳水化合物 {f['carb']} g，今天吃了 {c} {f['unit']}。",
                                 f"可以改成：{f['alternative']}。" if f.get("alternative") else ""))
        if not set_any:
            alerts.append(_alert("caution", "糖尿病", "尚未設定糖尿病目標",
                                 "已開啟糖尿病飲食管理，但還沒有輸入醫師或營養師訂的碳水化合物／糖目標，所以只標示高糖食物。",
                                 "到「個人目標」輸入每餐或每日的目標。"))
        elif not any(a["area"] == "糖尿病" and a["level"] != "normal" for a in alerts):
            alerts.append(_alert("normal", "糖尿病", "碳水化合物與糖在目標內", "今天的碳水化合物與糖都在您設定的範圍內。"))

    # 腎臟病飲食管理（只依個人設定的目標判斷）
    ck = profile["kidney"]
    if ck.get("enabled"):
        checks = [("protein_per_day", "protein"), ("sodium_per_day", "sodium"),
                  ("potassium_per_day", "potassium"), ("phosphorus_per_day", "phosphorus")]
        set_any = False
        for key, n in checks:
            lim = ck.get(key)
            if not lim:
                continue
            set_any = True
            v = total[n]
            name, unit = NUTRIENT_LABEL[n], NUTRIENT_UNIT.get(n, "g")
            gap = f"（{'、'.join(missing[n])}沒有{name}資料，沒有算進去，實際可能更高）" if missing.get(n) else ""
            if v > lim:
                alerts.append(_alert("warn", "腎臟病", f"{name}超過個人目標", f"今日{name}約 {v} {unit}，超過您設定的 {lim} {unit}。{gap}",
                                     KIDNEY_ADVICE[n]))
            elif v > lim * 0.8:
                alerts.append(_alert("caution", "腎臟病", f"{name}接近個人目標",
                                     f"今日{name}約 {v} {unit}，已達目標 {lim} {unit} 的 {round(v / lim * 100)}%。{gap}", KIDNEY_ADVICE[n]))
            elif gap:
                alerts.append(_alert("caution", "腎臟病", f"{name}資料不足", f"目前算到{name}約 {v} {unit}。{gap}",
                                     "可以查看產品包裝標示，或詢問營養師。"))
        if not set_any:
            alerts.append(_alert("caution", "腎臟病", "尚未設定腎臟病目標",
                                 "腎臟病的蛋白質、鈉、鉀、磷目標因人而異，必須依醫療人員的建議設定，系統不會用一般標準判斷。",
                                 "到「個人目標」輸入醫師或營養師給的每日目標。"))
        elif not any(a["area"] == "腎臟病" and a["level"] != "normal" for a in alerts):
            alerts.append(_alert("normal", "腎臟病", "在個人目標內", "今天的蛋白質、鈉、鉀、磷都在您設定的範圍內。"))

    order = {"warn": 0, "caution": 1, "normal": 2}
    return sorted(alerts, key=lambda a: order[a["level"]])


KIDNEY_ADVICE = {
    "protein": "依醫囑控制蛋白質份量，下一餐的肉、蛋、海鮮減量。",
    "sodium": "少用醬料與加工食品，選原味食物。",
    "potassium": "避免高鉀食物，蔬菜可先燙過再吃，並與營養師確認。",
    "phosphorus": "減少加工食品與含磷添加物，依醫囑使用磷結合劑。",
}


def day_summary(day, meals_all=None, profile=None):
    profile = profile or load_profile()
    meals = sorted((m for m in (meals_all if meals_all is not None else load_meals()) if m["date"] == day),
                   key=lambda m: m["time"])
    all_items = [it for m in meals for it in m["items"]]
    total, missing = sum_nutrition(all_items)
    return {
        "date": day,
        "meals": [meal_view(m) for m in meals],
        "total": total,
        "missing": missing,
        "pending": sum(1 for it in all_items if it.get("status") != "ok"),
        "macro_pct": macro_pct(total),
        "targets": targets_g(profile),
        "alerts": day_alerts(day, meals, total, missing, profile),
    }


# ==================== AI 辨識 ====================
def demo_detect(image_bytes, width, height):
    """示範模式：依照片內容的雜湊值產生穩定的模擬結果（同一張照片結果相同）。"""
    seed = int(hashlib.md5(image_bytes).hexdigest()[:8], 16)
    rng = random.Random(seed)
    combos = [
        ["pineapple_bun", "egg_yolk_pastry", "croissant", "chocolate_donut",
         "rice_ball", "chicken_nuggets", "shrimp", "fried_egg"],
        ["rice_ball", "chicken_nuggets", "shrimp", "fried_egg"],
        ["pineapple_bun", "egg_yolk_pastry", "croissant", "chocolate_donut"],
        ["rice_ball", "fried_egg"],
        ["croissant", "fried_egg"],
    ]
    fixed = os.environ.get("DEMO_MENU", "")
    picks = combos[int(fixed) % len(combos)] if fixed.isdigit() else combos[seed % len(combos)]
    cols = min(4, len(picks))
    rows = -(-len(picks) // cols)
    cw, ch = width / cols, height / rows
    conf_rng = random.Random(42)            # 每種食物的信心度固定，示範時結果穩定
    base = {k: round(conf_rng.uniform(0.5, 0.95), 2) for k in FOODS}
    dets = []
    for i, key in enumerate(picks):
        cx = cw * (i % cols) + cw / 2 + rng.uniform(-cw * .03, cw * .03)
        cy = ch * (i // cols) + ch / 2 + rng.uniform(-ch * .03, ch * .03)
        dets.append({"class": key, "confidence": base[key],
                     "x": cx, "y": cy, "width": cw * rng.uniform(.78, .9), "height": ch * rng.uniform(.78, .9)})
    return dets


class DetectError(Exception):
    pass


def roboflow_detect(image_bytes):
    try:
        resp = requests.post(
            DETECT_URL,
            params={"api_key": API_KEY, "confidence": LOW_CONF, "overlap": 0.3},
            files={"file": ("frame.jpg", image_bytes, "image/jpeg")},
            timeout=30,
        )
    except requests.RequestException:
        raise DetectError("連不到 Roboflow，請檢查網路連線")
    if resp.status_code in (401, 403):
        raise DetectError("API 金鑰無效或沒有這個專案的權限（請檢查 API_KEY）")
    if resp.status_code == 404:
        raise DetectError(f"找不到模型「{MODEL}」：請確認 PROJECT_ID 是專案代號、VERSION 是已訓練的版本")
    if resp.status_code >= 400:
        raise DetectError(f"Roboflow 回傳錯誤（狀態碼 {resp.status_code}）")
    data = resp.json()
    preds = data.get("predictions", [])
    if isinstance(preds, dict):
        preds = [{"class": k, "confidence": v.get("confidence", 0)} for k, v in preds.items()]
        preds.sort(key=lambda p: -p["confidence"])
        preds = preds[:1]
    elif data.get("top"):
        preds = [{"class": data["top"], "confidence": data.get("confidence", 0)}]
    return preds


def detect_items(image_bytes, width, height, info=None):
    """網頁與終端機共用：辨識一張照片，回傳（品項清單, 對不到營養資料的類別）。失敗時丟出 DetectError。"""
    try:
        raw = demo_detect(image_bytes, width, height) if DEMO_MODE else roboflow_detect(image_bytes)
    except DetectError:
        raise
    except Exception:
        raise DetectError("回傳格式無法解讀")
    items, unknown, skipped, low = [], [], [], []
    for p in raw:
        key = resolve_class(p["class"])
        if not key:
            unknown.append(p["class"])
            continue
        conf = float(p.get("confidence", 0))
        need = 0 if DEMO_MODE else max(CONFIDENCE, CLASS_MIN_CONF.get(key, 0))
        if conf < need:
            low.append({"food": key, "confidence": round(conf, 2), "box": {k: p[k] for k in ("x", "y", "width", "height")} if "x" in p else None})
            skipped.append(f"{FOODS[key]['name']} {round(conf * 100)}%（門檻 {round(need * 100)}%）")
            continue
        items.append({
            "id": uuid.uuid4().hex[:8], "food": key, "name": FOODS[key]["name"],
            "confidence": round(conf, 2),
            "status": "ok" if conf >= AUTO_RECORD_CONF else "pending",
            "box": {k: p[k] for k in ("x", "y", "width", "height")} if "x" in p else None,
        })
    if skipped:
        print(f"    略過信心不足的結果：{'、'.join(skipped)}", flush=True)
    items = remove_duplicate_boxes(items)
    uncertain = 0
    for d in low:      # 沒過門檻的結果不顯示，但和已採用的框重疊時，代表模型有猶豫，要納入判斷
        hit = next((k for k in items if d["box"] and k.get("box") and _overlap(d["box"], k["box"])[0] > 0.55), None)
        if hit is None:
            uncertain += 1
        elif hit["food"] != d["food"] and d["confidence"] > hit.get("altConfidence", 0):
            hit["alt"], hit["altConfidence"] = d["food"], d["confidence"]
    if info is not None:
        info["uncertain"] = uncertain
    return items, unknown


def _overlap(a, b):
    ax1, ay1, ax2, ay2 = a["x"] - a["width"] / 2, a["y"] - a["height"] / 2, a["x"] + a["width"] / 2, a["y"] + a["height"] / 2
    bx1, by1, bx2, by2 = b["x"] - b["width"] / 2, b["y"] - b["height"] / 2, b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
    iw = max(0, min(ax2, bx2) - max(ax1, bx1))
    ih = max(0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    area_a, area_b = a["width"] * a["height"], b["width"] * b["height"]
    union = area_a + area_b - inter
    return (inter / union if union else 0), (inter / min(area_a, area_b) if min(area_a, area_b) else 0)


def remove_duplicate_boxes(items):
    """同一種食物框幾乎重疊只留一個；不同食物的框大幅重疊時視為同一個東西，保留信心高的。"""
    kept = []
    for it in sorted(items, key=lambda i: -i["confidence"]):
        b = it.get("box")
        dup = False
        for k in kept:
            if not (b and k.get("box")):
                continue
            iou, cover = _overlap(b, k["box"])
            if it["food"] != k["food"] and iou > 0.55:
                # 同一個位置被認成兩種食物（例如牛角麵包／菠蘿麵包）：保留信心高的，另一種交給前端投票判斷
                if it["confidence"] > k.get("altConfidence", 0):
                    k["alt"], k["altConfidence"] = it["food"], it["confidence"]
                dup = True
                break
            if it["food"] == k["food"] and (iou > 0.45 or cover > 0.8):
                dup = True
                break
        if not dup:
            kept.append(it)
    return kept


def log_detection(live, items=None, error=None):
    stamp = datetime.now().strftime("%H:%M:%S")
    kind = "即時" if live else "照片"
    if error:
        print(f"[{stamp}] {kind}辨識失敗：{error}", flush=True)
    elif items:
        found = "、".join(f"{it['name']}（信心{round(it['confidence'] * 100)}%）" for it in items)
        print(f"[{stamp}] {kind}辨識：{found}", flush=True)


# ==================== 網頁與 API ====================
@app.route("/")
def index():
    return send_file(os.path.join(BASE_DIR, "index.html"))


@app.route("/<path:name>")
def static_files(name):
    if name in ("style.css", "script.js"):
        return send_from_directory(BASE_DIR, name)
    if name.startswith("img/") and name.count("/") == 1 and name.endswith(".png"):
        return send_from_directory(os.path.join(BASE_DIR, "img"), name[4:])
    return ("Not found", 404)


@app.route("/api/status")
def status():
    return jsonify({"mode": "demo" if DEMO_MODE else "roboflow", "model": MODEL or None,
                    "auto_conf": AUTO_RECORD_CONF, "today": Date.today().isoformat()})


@app.route("/api/foods")
def foods():
    return jsonify({"foods": {k: {**v, "img": f"/img/{k}.png"} for k, v in FOODS.items()},
                    "targets_source": DB.get("targets_source", "")})


@app.route("/api/detect", methods=["POST"])
def detect():
    if "image" not in request.files:
        return jsonify({"success": False, "error": "沒有收到影像"}), 400
    image_bytes = request.files["image"].read()   # 只在記憶體處理，不寫入硬碟
    if not image_bytes:
        return jsonify({"success": False, "error": "影像是空的"}), 400
    width = float(request.form.get("width", 1280))
    height = float(request.form.get("height", 720))
    live = request.form.get("live") == "1"
    try:
        info = {}
        items, unknown = detect_items(image_bytes, width, height, info)
    except DetectError as e:
        log_detection(live, error=str(e))
        return jsonify({"success": False, "error": f"AI 辨識失敗：{e}"}), 502
    log_detection(live, items=items)
    return jsonify({"success": True, "mode": "demo" if DEMO_MODE else "roboflow",
                    "items": items, "uncertain": info.get("uncertain", 0), "unmapped_classes": unknown})


def _clean_items(raw):
    out = {}
    for it in raw or []:
        food = it.get("food")
        if food not in FOODS:
            continue
        try:
            count = int(it.get("count", 1))
        except (TypeError, ValueError):
            continue
        if count < 1:
            continue
        status = "ok" if it.get("status") == "ok" else "pending"
        prev = out.get(food)
        if prev:
            prev["count"] = max(prev["count"], count)
            prev["status"] = "ok" if "ok" in (prev["status"], status) else "pending"
        else:
            out[food] = {"food": food, "count": min(count, 30), "status": status,
                         "conf": round(float(it["conf"]), 2) if it.get("conf") is not None else None}
    return list(out.values())


@app.route("/api/meals/auto", methods=["POST"])
def auto_record():
    """鏡頭辨識成功後自動記錄：同一次辨識（meal_id 相同）只更新那一餐，數量取看過的最大值，不會一秒加一次。"""
    body = request.get_json(silent=True) or {}
    items = _clean_items(body.get("items"))
    if not items:
        return jsonify({"success": False, "error": "沒有可記錄的食物"}), 400
    day = body.get("date") or Date.today().isoformat()
    if day > Date.today().isoformat():
        day = Date.today().isoformat()
    with LOCK:
        meals = load_meals()
        meal = next((m for m in meals if m["id"] == body.get("meal_id")), None)
        if meal is None:
            meal = {"id": uuid.uuid4().hex[:10], "date": day, "time": datetime.now().strftime("%H:%M"),
                    "meal_type": body.get("meal_type") if body.get("meal_type") in MEAL_TYPES else default_meal_type(),
                    "source": body.get("source", "camera"), "items": []}
            meals.append(meal)
        for new in items:
            old = next((it for it in meal["items"] if it["food"] == new["food"]), None)
            if old is None:
                meal["items"].append(new)
            else:
                old["count"] = max(old["count"], new["count"])
                if new["status"] == "ok":
                    old["status"] = "ok"
                if new.get("conf") is not None:
                    old["conf"] = max(old.get("conf") or 0, new["conf"])
        save_meals(meals)
    print(f"[{datetime.now().strftime('%H:%M:%S')}] ✓ 自動記錄到 {meal['date']} {meal['meal_type']}：" +
          "、".join(f"{FOODS[it['food']]['name']}×{it['count']}{'' if it['status'] == 'ok' else '（待確認）'}" for it in meal["items"]),
          flush=True)
    return jsonify({"success": True, "meal": meal_view(meal), "day": day_summary(meal["date"])})


@app.route("/api/meals", methods=["POST"])
def add_meal_api():
    """手動補記一項（飲食日記的「補記」）。"""
    body = request.get_json(silent=True) or {}
    items = [{**it, "status": "ok"} for it in _clean_items(body.get("items"))]
    if not items:
        return jsonify({"success": False, "error": "這一餐沒有任何品項"}), 400
    if (body.get("date") or "") > Date.today().isoformat():
        return jsonify({"success": False, "error": "不能記錄到未來的日期"}), 400
    meal = add_meal(items, body.get("meal_type"), body.get("date"), source="manual")
    return jsonify({"success": True, "meal": meal_view(meal), "day": day_summary(meal["date"])})


def add_meal(items, meal_type=None, day=None, source="manual"):
    """網頁手動補記與終端機版共用。items: [{food, count, status}]"""
    items = _clean_items(items)
    with LOCK:
        meals = load_meals()
        meal = {"id": uuid.uuid4().hex[:10], "date": day or Date.today().isoformat(),
                "time": datetime.now().strftime("%H:%M"),
                "meal_type": meal_type if meal_type in MEAL_TYPES else default_meal_type(),
                "source": source, "items": items}
        meals.append(meal)
        save_meals(meals)
    return meal


@app.route("/api/meals/<meal_id>", methods=["PATCH", "DELETE"])
def edit_meal(meal_id):
    with LOCK:
        meals = load_meals()
        meal = next((m for m in meals if m["id"] == meal_id), None)
        if meal is None:
            return jsonify({"success": False, "error": "找不到這一餐"}), 404
        if request.method == "DELETE":
            meals.remove(meal)
        else:
            body = request.get_json(silent=True) or {}
            if body.get("meal_type") in MEAL_TYPES:
                meal["meal_type"] = body["meal_type"]
            food = body.get("food")
            if food in FOODS:
                it = next((i for i in meal["items"] if i["food"] == food), None)
                if it is None and body.get("count"):
                    it = {"food": food, "count": 1, "status": "ok", "conf": None}
                    meal["items"].append(it)
                if it is not None:
                    if "count" in body:
                        c = int(body["count"])
                        if c <= 0:
                            meal["items"].remove(it)
                        else:
                            it["count"] = min(c, 30)
                    if body.get("status") in ("ok", "pending"):
                        it["status"] = body["status"]
            if not meal["items"]:
                meals.remove(meal)
        save_meals(meals)
    return jsonify({"success": True, "day": day_summary(meal["date"])})


@app.route("/api/day")
def day():
    return jsonify(day_summary(request.args.get("date") or Date.today().isoformat()))


@app.route("/api/profile", methods=["GET", "POST"])
def profile():
    if request.method == "GET":
        return jsonify(load_profile())
    body = request.get_json(silent=True) or {}
    p = load_profile()

    def num(v, lo, hi):
        try:
            v = float(v)
        except (TypeError, ValueError):
            return None
        return round(v) if lo <= v <= hi else None

    if num(body.get("kcal_target"), 800, 5000):
        p["kcal_target"] = num(body["kcal_target"], 800, 5000)
    for sect, fields in (("diabetes", {"carb_per_meal": (5, 300), "carb_per_day": (20, 800), "sugar_per_day": (0, 300)}),
                         ("kidney", {"protein_per_day": (5, 300), "sodium_per_day": (100, 6000),
                                     "potassium_per_day": (100, 8000), "phosphorus_per_day": (100, 3000)})):
        src = body.get(sect) or {}
        p[sect]["enabled"] = bool(src.get("enabled"))
        for k, (lo, hi) in fields.items():
            p[sect][k] = num(src.get(k), lo, hi)
    _write_json(PROFILE_FILE, p)
    return jsonify({"success": True, "profile": p})


@app.route("/api/user", methods=["POST"])
def user():
    """更新個人資料：姓名、性別、年齡、身高、體重、頭像（縮圖以 data URL 存在本機 data/profile.json）。"""
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()[:20]
    if not name:
        return jsonify({"success": False, "error": "請輸入姓名"}), 400
    avatar = str(body.get("avatar") or "")
    if avatar and not (re.fullmatch(r"data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+", avatar) and len(avatar) < 300_000):
        return jsonify({"success": False, "error": "頭像格式不支援"}), 400
    p = load_profile()
    info = {}
    for key, (label, lo, hi, digits) in {"age": ("年齡", 1, 120, 0), "height": ("身高", 50, 250, 1), "weight": ("體重", 10, 400, 1)}.items():
        v = body.get(key)
        if v in (None, ""):
            info[key] = None
            continue
        try:
            v = float(v)
        except (TypeError, ValueError):
            v = -1
        if not lo <= v <= hi:
            return jsonify({"success": False, "error": f"{label}請輸入 {lo}～{hi} 之間的數字"}), 400
        info[key] = round(v) if not digits or v == int(v) else round(v, digits)
    gender = body.get("gender") if body.get("gender") in ("女", "男", "其他") else ""
    p["user"] = {"name": name, "gender": gender, **info, "avatar": avatar}
    _write_json(PROFILE_FILE, p)
    return jsonify({"success": True, "profile": p})


# ==================== 飲食歷史回顧（長期趨勢與分析）====================
@app.route("/api/review")
def review():
    try:
        end = datetime.strptime(request.args.get("end", ""), "%Y-%m-%d").date()
    except ValueError:
        end = Date.today()
    meals = load_meals()
    p = load_profile()
    tg = targets_g(p)
    by_day = {}
    for m in meals:
        by_day.setdefault(m["date"], []).append(m)

    def totals(d):
        items = [it for m in by_day.get(d, []) for it in m["items"]]
        t, miss = sum_nutrition(items)
        return t, miss, items

    week, trend = [], []
    for i in range(27, -1, -1):
        d = (end - timedelta(days=i)).isoformat()
        t, miss, items = totals(d)
        recorded = any(it.get("status") == "ok" for it in items)
        row = {"date": d, "weekday": "一二三四五六日"[(end - timedelta(days=i)).weekday()],
               "kcal": t["kcal"] if recorded else None, "partial": d == Date.today().isoformat()}
        trend.append(row)
        if i < 7:
            week.append({**row, "total": t, "missing": miss, "meals": len(by_day.get(d, [])), "recorded": recorded})

    # 統計只用「已結束的日子」：今天還沒過完，熱量一定偏低，列入平均、最高最低會失真。
    # （如果這週只有今天有紀錄，才暫時用今天。）圖表仍會畫出今天，並標示「進行中」。
    today_s = Date.today().isoformat()
    for d in week:
        d["partial"] = d["date"] == today_s
    rec_all = [d for d in week if d["recorded"]]
    rec = [d for d in rec_all if not d["partial"]] or rec_all
    n = len(rec)
    out = {"end": end.isoformat(), "start": week[0]["date"], "targets": tg, "week": week, "trend": trend,
           "recorded_days": n,
           "today_excluded": bool(n and any(d["partial"] and d["recorded"] for d in week) and not any(d["partial"] for d in rec)), "profile": {"diabetes": p["diabetes"]["enabled"], "kidney": p["kidney"]["enabled"]}}
    if not n:
        out.update({"empty": True, "insights": [{"level": "normal", "title": "尚無紀錄", "text": "這 7 天還沒有已確認的紀錄。開啟鏡頭辨識後，資料會自動累積在這裡。"}]})
        return jsonify(out)

    wk_total = {k: sum(d["total"][k] for d in rec) for k in NUTRIENTS}
    avg = {k: round(v / n, 1) for k, v in wk_total.items()}
    avg["kcal"] = round(wk_total["kcal"] / n)
    hi = max(rec, key=lambda d: d["kcal"])
    lo = min(rec, key=lambda d: d["kcal"])
    over_days = [d for d in rec if d["kcal"] > tg["kcal"] * 1.1]
    pct = macro_pct(wk_total)

    # 營養素與目標比較（每日平均）
    nutrients = []
    for k, label in (("carb", "碳水化合物"), ("protein", "蛋白質"), ("fat", "脂肪"), ("sugar", "糖"), ("sodium", "鈉")):
        target = tg[k]
        lo_t, hi_t = (target if isinstance(target, list) else [None, target])
        v = avg[k]
        state = "high" if hi_t and v > hi_t else ("low" if lo_t and v < lo_t else "ok")
        nutrients.append({"key": k, "label": label, "avg": v, "unit": NUTRIENT_UNIT.get(k, "g"),
                          "min": lo_t, "max": hi_t, "state": state,
                          "missing_days": sum(1 for d in rec if k in d["missing"])})

    # 飲食習慣：最常出現的食物與類別
    # 「最常出現」以出現在幾餐計算（不用個數，避免蝦仁一次 8 隻被高估）；類別組成以熱量占比計算
    food_count, food_pieces, group_count = {}, {}, {}
    for d in rec:
        for m in by_day.get(d["date"], []):
            for it in m["items"]:
                if it.get("status") != "ok":
                    continue
                food_count[it["food"]] = food_count.get(it["food"], 0) + 1
                food_pieces[it["food"]] = food_pieces.get(it["food"], 0) + it["count"]
                g = FOODS[it["food"]]["group"]
                group_count[g] = group_count.get(g, 0) + FOODS[it["food"]]["kcal"] * it["count"]
    top_foods = sorted(food_count.items(), key=lambda x: (-x[1], -food_pieces[x[0]]))[:4]
    groups = sorted(group_count.items(), key=lambda x: -x[1])

    # 均衡判斷
    issues = [x for x in nutrients if x["state"] != "ok"]
    macro_off = [k for k, r in (("carb", p["carb_pct"]), ("protein", p["protein_pct"]), ("fat", p["fat_pct"]))
                 if not (r[0] <= pct[k] <= r[1])]
    if not issues and not macro_off:
        balance = {"level": "normal", "label": "大致均衡", "text": "三大營養素比例與糖、鈉都在建議範圍內。"}
    elif len(issues) + len(macro_off) <= 2:
        balance = {"level": "caution", "label": "略不均衡",
                   "text": "、".join([f"{x['label']}{'偏高' if x['state'] == 'high' else '偏低'}" for x in issues] +
                                    [f"{NUTRIENT_LABEL[k]}比例 {pct[k]}%" for k in macro_off if not any(x['key'] == k for x in issues)])}
    else:
        balance = {"level": "warn", "label": "不均衡",
                   "text": "、".join([f"{x['label']}{'偏高' if x['state'] == 'high' else '偏低'}" for x in issues]) or "三大營養素比例偏離建議"}

    # 趨勢：前半週 vs 後半週
    first = [d["kcal"] for d in rec if d["date"] < week[4]["date"]]
    last = [d["kcal"] for d in rec if d["date"] >= week[4]["date"]]
    trend_text = "再多記錄幾天就能看出變化。"
    if first and last:
        a, b = sum(first) / len(first), sum(last) / len(last)
        diff = round(b - a)
        trend_text = (f"後半週比前半週平均多 {diff} kcal。" if diff > 150 else
                      f"後半週比前半週平均少 {-diff} kcal。" if diff < -150 else
                      "前後半週的熱量差不多。")

    # 依實際紀錄產生的建議（每次內容隨數據改變）
    insights = []
    gap = avg["kcal"] - tg["kcal"]

    def tip(level, title, text):
        insights.append({"level": level, "title": title, "text": text})

    if over_days:
        tip("warn", f"{len(over_days)} 天熱量偏高",
            "超過目標 10% 以上，留意甜點與油炸。")
    near = abs(gap) <= tg["kcal"] * 0.1
    tip("normal" if near else "caution", "平均熱量接近目標" if near else "平均熱量偏高" if gap > 0 else "平均熱量偏低",
        f"每日 {avg['kcal']:,} kcal，比目標{'多' if gap > 0 else '少'} {abs(gap):,} kcal。" if gap else f"每日 {avg['kcal']:,} kcal，與目標相同。")
    high_tip = {"sugar": "甜麵包、甜甜圈換成全麥麵包或水果。", "sodium": "搭配無調味的食物，少沾醬。",
                "carb": "主食減量，多補蔬菜。", "fat": "減少油炸與酥皮類。", "protein": "已足夠，不需要再加量。"}
    low_tip = {"protein": "早餐加一顆蛋或無糖豆漿。", "carb": "可以補一份全穀主食。", "fat": ""}
    for x in issues:
        high = x["state"] == "high"
        tip("caution", f"{x['label']}{'偏高' if high else '偏低'}",
            f"每日 {x['avg']:,} {x['unit']}，{'上限' if high else '建議至少'} {x['max'] if high else x['min']:,} {x['unit']}。"
            + (high_tip if high else low_tip).get(x["key"], ""))
    if top_foods:
        f0, c0 = top_foods[0]
        bread = round(group_count.get("麵包甜點", 0) / (sum(group_count.values()) or 1) * 100)
        tip("caution" if bread >= 40 else "normal", f"最常吃{FOODS[f0]['name']}",
            f"共 {c0} 餐；麵包甜點占 {bread}% 熱量" + ("，可改選飯糰、蛋或蝦仁。" if bread >= 40 else "。"))
    trend_title = "趨勢資料不足" if not (first and last) else "熱量上升" if diff > 150 else "熱量下降" if diff < -150 else "攝取量穩定"
    tip("normal", trend_title, trend_text)
    missing_kp = sum(1 for d in rec if "potassium" in d["missing"] or "phosphorus" in d["missing"])
    if p["kidney"]["enabled"] and missing_kp:
        tip("caution", "鉀、磷可能低估", f"有 {missing_kp} 天吃到缺鉀／磷資料的蛋黃酥或三角飯糰。")

    out.update({
        "avg": avg, "max_day": {"date": hi["date"], "kcal": hi["kcal"]}, "min_day": {"date": lo["date"], "kcal": lo["kcal"]},
        "over_days": [{"date": d["date"], "kcal": d["kcal"]} for d in over_days], "kcal_gap": gap,
        "macro_pct": pct, "nutrients": nutrients, "balance": balance,
        "top_foods": [{"food": k, "name": FOODS[k]["name"], "count": c, "pieces": food_pieces[k], "unit": FOODS[k]["unit"]} for k, c in top_foods],
        "groups": [{"group": g, "count": c} for g, c in groups], "trend_text": trend_text, "insights": insights,
    })
    return jsonify(out)


def lan_ip():
    import socket
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("8.8.8.8", 80))
            return sk.getsockname()[0]
    except OSError:
        return None


if __name__ == "__main__":
    import argparse
    import webbrowser
    ap = argparse.ArgumentParser(description="Calories Card｜AI 飲食熱量營養辨識系統（網頁版）")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", 5000)))
    ap.add_argument("--no-browser", action="store_true", help="啟動後不要自動打開瀏覽器")
    ap.add_argument("--https", action="store_true",
                    help="用 HTTPS 啟動，讓手機能透過區網開鏡頭（需先 pip install cryptography）")
    args = ap.parse_args()

    scheme = "https" if args.https else "http"
    local_url = f"{scheme}://127.0.0.1:{args.port}"
    ip = lan_ip()
    print("=" * 60)
    print("🍱 Calories Card｜AI 飲食熱量營養辨識系統")
    print("   模式：" + ("示範模式（未設定 Roboflow，使用模擬辨識結果）" if DEMO_MODE else f"Roboflow 模型 {WORKSPACE} / {MODEL}"))
    print(f"   營養資料：{len(FOODS)} 種食物（每單位數值，來源見 foods.json）")
    print(f"💻 這台電腦：{local_url}")
    if ip:
        print(f"📱 同一個 Wi-Fi 的手機：{scheme}://{ip}:{args.port}")
        if not args.https:
            print("   （手機瀏覽器只允許 HTTPS 網頁開鏡頭；要用手機請改用 --https 啟動）")
    print("   關閉伺服器：在這個視窗按 Ctrl + C")
    print("=" * 60)
    if not args.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(local_url)).start()
    ssl_context = None
    if args.https:
        try:
            import cryptography  # noqa: F401
            ssl_context = "adhoc"
            print("⚠️ HTTPS 使用臨時憑證：瀏覽器出現「不安全」警告時，選「進階 → 繼續前往」。")
        except ImportError:
            print("⚠️ 尚未安裝 cryptography，改用 HTTP 啟動。安裝：pip install cryptography")
    import logging
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    app.run(host="0.0.0.0", debug=False, threaded=True, port=args.port, ssl_context=ssl_context)
