# -*- coding: utf-8 -*-
"""產生 4 週「示範用」飲食紀錄，方便報告時展示飲食日記與歷史回顧（非真實個人數據）。
用法：python seed_demo.py        → 寫入 data/meals.json（會覆蓋原紀錄）
"""
import random
import uuid
from datetime import date, datetime, timedelta

import app as core

random.seed(6)
BREAKFAST = [[("croissant", 1), ("fried_egg", 1)], [("pineapple_bun", 1)], [("rice_ball", 1), ("fried_egg", 1)],
             [("chocolate_donut", 1)], [("egg_yolk_pastry", 1), ("fried_egg", 1)], [("rice_ball", 2)]]
LUNCH = [[("rice_ball", 2), ("fried_egg", 1)], [("rice_ball", 1), ("chicken_nuggets", 4), ("shrimp", 6)],
         [("chicken_nuggets", 6), ("croissant", 1)], [("rice_ball", 2), ("shrimp", 8)],
         [("pineapple_bun", 1), ("fried_egg", 2)]]
DINNER = [[("rice_ball", 2), ("shrimp", 10), ("fried_egg", 1)], [("chicken_nuggets", 8), ("rice_ball", 1)],
          [("rice_ball", 3), ("fried_egg", 1)], [("croissant", 2), ("shrimp", 6)]]
SNACK = [[("chocolate_donut", 1)], [("egg_yolk_pastry", 1)], [("pineapple_bun", 1)]]

meals = []
today = date.today()
now = datetime.now()
for d in range(27, -1, -1):
    day = today - timedelta(days=d)
    if d > 0 and random.random() < 0.12:        # 偶爾有一天沒記錄
        continue
    plan = [("早餐", "08:1", BREAKFAST), ("午餐", "12:3", LUNCH), ("晚餐", "18:5", DINNER)]
    if random.random() < 0.45:
        plan.append(("點心", "15:2", SNACK))
    for meal_type, hm, pool in plan:
        if d == 0 and int(hm[:2]) > now.hour:
            continue
        items = [{"food": f, "count": c, "status": "ok", "conf": None} for f, c in random.choice(pool)]
        meals.append({"id": uuid.uuid4().hex[:10], "date": day.isoformat(), "time": hm + str(random.randint(0, 9)),
                      "meal_type": meal_type, "source": "demo", "items": items})
core.save_meals(meals)
print(f"已寫入 {len(meals)} 筆示範紀錄 → {core.MEALS_FILE}")
