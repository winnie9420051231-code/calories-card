# -*- coding: utf-8 -*-
"""
AI 飲食熱量營養辨識系統：終端機鏡頭版
在終端機執行就會打開鏡頭視窗，按空白鍵拍照，AI 辨識後在終端機確認數量並記錄到飲食日記。
和網頁版共用同一套辨識設定（app.py 最上方）、營養資料與飲食紀錄。

用法：
    python camera_cli.py                 開啟預設鏡頭（0 號）
    python camera_cli.py --camera 1      改用 1 號鏡頭（外接 USB 攝影機通常是 1）
    python camera_cli.py --list          列出可以用的鏡頭編號
    python camera_cli.py --image 照片.jpg  不開鏡頭，直接辨識一張照片

鏡頭視窗：空白鍵＝拍照辨識　Q 或 Esc＝離開
"""
import argparse
import os
import sys

import cv2
import numpy as np

import app as core  # 共用辨識、營養估算、紀錄儲存

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

MEAL_TYPES = {"1": "早餐", "2": "午餐", "3": "晚餐", "4": "點心"}
WINDOW = "AI Food Recognition"


# ---------- 中文字型（OpenCV 本身畫不出中文，改用 Pillow 畫）----------
def load_font(size):
    try:
        from PIL import ImageFont
    except ImportError:
        return None
    for path in (r"C:\Windows\Fonts\msjh.ttc", r"C:\Windows\Fonts\msjh.ttf", r"C:\Windows\Fonts\mingliu.ttc",
                 "/System/Library/Fonts/PingFang.ttc",
                 "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"):
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return None


FONT = load_font(22)


def draw_text(img, text, xy, color=(255, 255, 255), bg=(47, 125, 79)):
    """在畫面上寫字：有中文字型就寫中文，沒有就改寫英文。"""
    x, y = int(xy[0]), int(xy[1])
    if FONT is not None:
        from PIL import Image, ImageDraw
        pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
        d = ImageDraw.Draw(pil)
        l, t, r, b = d.textbbox((x, y), text, font=FONT)
        d.rectangle([l - 6, t - 4, r + 6, b + 4], fill=bg[::-1])
        d.text((x, y), text, font=FONT, fill=color[::-1])
        img[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    else:
        (w, h), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.6, 2)
        cv2.rectangle(img, (x - 4, y - 4), (x + w + 4, y + h + 6), bg, -1)
        cv2.putText(img, text, (x, y + h), cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2)


def label_of(item, i):
    f = core.FOODS[item["food"]]
    name = f["name"] if FONT is not None else f.get("en", item["food"])
    return f"{i}. {name} {f['kcal']} kcal"


def draw_result(frame, items):
    img = frame.copy()
    for i, it in enumerate(items, 1):
        b = it.get("box")
        if not b:
            continue
        x1, y1 = int(b["x"] - b["width"] / 2), int(b["y"] - b["height"] / 2)
        x2, y2 = int(b["x"] + b["width"] / 2), int(b["y"] + b["height"] / 2)
        color = (79, 125, 47) if it["confidence"] >= core.AUTO_RECORD_CONF else (18, 138, 201)
        cv2.rectangle(img, (x1, y1), (x2, y2), color, 3)
        draw_text(img, label_of(it, i), (x1 + 4, max(4, y1 + 4)), bg=color)
    return img


# ---------- 終端機互動 ----------
def group_items(items):
    """把一張照片的辨識框整理成「食物 × 數量」，和網頁版自動記錄的規則一樣。"""
    out = {}
    for it in items:
        g = out.setdefault(it["food"], {"food": it["food"], "count": 0, "conf": 0.0})
        g["count"] += 1
        g["conf"] += it["confidence"]
    for g in out.values():
        g["conf"] = round(g["conf"] / g["count"], 2)
        g["status"] = "ok" if g["conf"] >= core.AUTO_RECORD_CONF else "pending"
    return list(out.values())


def print_items(items):
    print("\n  辨識結果：")
    if not items:
        print("    （沒有辨識到食物）")
    for i, it in enumerate(items, 1):
        f = core.FOODS[it["food"]]
        n = core.item_nutrition(it["food"], it["count"])
        mark = "✓" if it["status"] == "ok" else "?"
        print(f"   [{mark}] {i}. {f['name']} × {it['count']}{f['unit']}  {n['kcal']} kcal"
              f"  碳水 {n['carb']}g 蛋白質 {n['protein']}g 脂肪 {n['fat']}g 糖 {n['sugar']}g"
              f"  {'' if it['status'] == 'ok' else '（信心不足，待確認，不計入）'}")
    total, _ = core.sum_nutrition(items)
    if items:
        print(f"   已確認合計：{total['kcal']} kcal")


def print_help():
    keys = "、".join(f"{k}={v['name']}" for k, v in core.FOODS.items())
    print(f"""
  修改指令（Enter＝記錄）：
    ok 2           第 2 項確認（待確認 → 計入）
    n 2 3          第 2 項數量改成 3
    d 2            刪除第 2 項
    f 2 croissant  第 2 項改成另一種食物
    a shrimp       補上漏掉的食物
    q              放棄這張，回到鏡頭
  食物代號：{keys}""")


def confirm_items(items):
    print_help()
    while True:
        print_items(items)
        cmd = input("\n  輸入修改指令，或直接按 Enter 記錄：").strip()
        if cmd == "":
            if not items:
                print("  沒有任何品項，請用 a 加入，或輸入 q 放棄。")
                continue
            return items
        if cmd.lower() == "q":
            return None
        parts = cmd.split()
        op = parts[0].lower()
        try:
            if op == "a" and len(parts) == 2 and parts[1] in core.FOODS:
                items.append({"food": parts[1], "count": 1, "conf": None, "status": "ok"})
                continue
            idx = int(parts[1]) - 1
            it = items[idx]
            if op == "d":
                items.pop(idx)
            elif op == "ok":
                it["status"] = "ok"
            elif op == "n":
                it["count"] = max(1, min(30, int(parts[2])))
            elif op == "f" and parts[2] in core.FOODS:
                it.update(food=parts[2], status="ok")
            else:
                raise ValueError
        except (ValueError, IndexError):
            print("  ⚠️ 看不懂這個指令，請參考上面的格式。")


def handle_photo(frame):
    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 90])
    if not ok:
        print("  ⚠️ 照片編碼失敗")
        return
    h, w = frame.shape[:2]
    print("\n  AI 辨識中…")
    try:
        found, unknown = core.detect_items(buf.tobytes(), w, h)
    except core.DetectError as e:
        print(f"  ⚠️ AI 辨識失敗：{e}")
        found, unknown = [], []
    if unknown:
        print(f"  ⚠️ 這些類別不在營養資料庫：{'、'.join(unknown)}")
    cv2.imshow(WINDOW, draw_result(frame, found))
    cv2.waitKey(1)
    print("  （鏡頭視窗顯示辨識框；請回到這個終端機確認）")

    items = confirm_items(group_items(found))
    if items is None:
        print("  已放棄這張照片。")
        return
    choice = input("\n  記到哪一餐？ 1 早餐　2 午餐　3 晚餐　4 點心　（Enter＝依目前時間）：").strip()
    meal = core.add_meal(items, MEAL_TYPES.get(choice), source="camera")
    day = core.day_summary(meal["date"])
    print(f"  ✓ 已記錄到 {meal['date']} {meal['meal_type']}（網頁版的飲食日記同步看得到）")
    print(f"  今日累計：{day['total']['kcal']} kcal／目標 {day['targets']['kcal']} kcal")
    for a in day["alerts"]:
        if a["level"] != "normal":
            print(f"  {'⚠ 警示' if a['level'] == 'warn' else '! 注意'}｜{a['title']}：{a['text']} {a['advice']}")


def open_camera(index):
    backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY   # Windows 用 DirectShow 開啟較快
    cap = cv2.VideoCapture(index, backend)
    if not cap.isOpened():
        cap = cv2.VideoCapture(index)
    if cap.isOpened():
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 960)
    return cap


def list_cameras():
    found = []
    for i in range(5):
        cap = open_camera(i)
        if cap.isOpened() and cap.read()[0]:
            found.append(i)
        cap.release()
    print("可以使用的鏡頭編號：" + ("、".join(map(str, found)) if found else "沒有找到"))


def run_camera(index):
    cap = open_camera(index)
    if not cap.isOpened():
        print(f"⚠️ 打不開 {index} 號鏡頭。請確認攝影機已連接、沒有被其他程式（瀏覽器、LINE、Teams）占用，"
              "或用 --list 查可用的鏡頭編號。")
        return
    print("鏡頭已開啟：在鏡頭視窗按【空白鍵】拍照辨識，按【Q】或【Esc】離開。")
    while True:
        ok, frame = cap.read()
        if not ok:
            print("⚠️ 讀不到鏡頭畫面")
            break
        view = frame.copy()
        draw_text(view, "空白鍵：拍照辨識　Q：離開" if FONT is not None else "SPACE: capture   Q: quit", (16, 16))
        cv2.imshow(WINDOW, view)
        key = cv2.waitKey(1) & 0xFF
        if key in (27, ord("q"), ord("Q")):
            break
        if key == 32:
            handle_photo(frame)
            print("\n回到鏡頭：按空白鍵再拍一張，Q 離開。")
        if cv2.getWindowProperty(WINDOW, cv2.WND_PROP_VISIBLE) < 1:   # 使用者按了視窗的 X
            break
    cap.release()
    cv2.destroyAllWindows()


def main():
    ap = argparse.ArgumentParser(description="AI 飲食熱量營養辨識系統：終端機鏡頭版")
    ap.add_argument("--camera", type=int, default=0, help="鏡頭編號（預設 0）")
    ap.add_argument("--list", action="store_true", help="列出可以使用的鏡頭")
    ap.add_argument("--image", help="不開鏡頭，直接辨識這張照片")
    args = ap.parse_args()

    print("=" * 60)
    print("AI 飲食熱量營養辨識系統｜終端機鏡頭版")
    print("   模式：" + ("示範模式（模擬辨識結果）" if core.DEMO_MODE else f"Roboflow 模型 {core.WORKSPACE} / {core.MODEL}"))
    print("=" * 60)
    if args.list:
        return list_cameras()
    if args.image:
        frame = cv2.imdecode(np.fromfile(args.image, dtype=np.uint8), cv2.IMREAD_COLOR)   # 支援中文路徑
        if frame is None:
            return print(f"⚠️ 讀不到照片：{args.image}")
        handle_photo(frame)
        cv2.destroyAllWindows()
        return
    run_camera(args.camera)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n已離開。")
