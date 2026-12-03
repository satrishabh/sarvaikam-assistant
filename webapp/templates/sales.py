# Python data script: totals, averages and a text bar chart from CSV data.
# Paste your own CSV below (or ask the AI to "read the numbers from ...").
import csv, io
from collections import defaultdict
from statistics import mean

DATA = """date,category,amount
2026-11-01,Groceries,1850
2026-11-03,Transport,420
2026-11-05,Rent,18000
2026-11-08,Groceries,2240
2026-11-12,Eating out,960
2026-11-15,Transport,380
2026-11-20,Groceries,1710
2026-11-24,Eating out,1340
"""

rows = list(csv.DictReader(io.StringIO(DATA)))
by_cat = defaultdict(list)
for r in rows:
    by_cat[r["category"]].append(float(r["amount"]))

total = sum(sum(v) for v in by_cat.values())
print(f"{len(rows)} expenses, total ₹{total:,.0f}\n")
width = max(len(c) for c in by_cat)
for cat, amounts in sorted(by_cat.items(), key=lambda kv: -sum(kv[1])):
    s = sum(amounts)
    bar = "█" * round(30 * s / total)
    print(f"{cat:<{width}}  ₹{s:>8,.0f}  {s / total:5.1%}  {bar}  (avg ₹{mean(amounts):,.0f})")
