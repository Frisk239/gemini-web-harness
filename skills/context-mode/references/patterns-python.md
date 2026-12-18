# Python Stdlib Patterns for `gwh run`

Write scripts to `.harness/tmp/analyze.py` via `gwh write` and run with `gwh run "python .harness/tmp/analyze.py"`. Uses Python standard library only.

## CSV Summary & Outliers

```python
import csv
from collections import defaultdict

with open('data/transactions.csv', encoding='utf-8-sig', newline='') as f:
    rows = list(csv.DictReader(f))

print(f"Rows: {len(rows)} | Columns: {', '.join(rows[0].keys()) if rows else 'none'}")
amounts = [float(r['amount']) for r in rows if r.get('amount')]
if amounts:
    amounts_sorted = sorted(amounts)
    print(f"Amount min={min(amounts):.2f} median={amounts_sorted[len(amounts)//2]:.2f} max={max(amounts):.2f} sum={sum(amounts):.2f}")

if rows and 'category' in rows[0]:
    by_cat = defaultdict(list)
    for r in rows:
        by_cat[r['category']].append(float(r.get('amount') or 0))
    for cat, vals in sorted(by_cat.items(), key=lambda x: -sum(x[1]))[:15]:
        print(f"  {cat}: {len(vals)} rows, total={sum(vals):.2f}")
```

## Application Log Triage

```python
import re
from collections import Counter

pat = re.compile(r'\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\] (\w+): (.+)')
levels, errors, hourly = Counter(), Counter(), Counter()

with open('app.log', encoding='utf-8', errors='replace') as f:
    for line in f:
        m = pat.match(line.strip())
        if not m:
            continue
        ts, level, msg = m.groups()
        levels[level] += 1
        hourly[ts[:13]] += 1
        if level in ('ERROR', 'FATAL'):
            errors[msg.split(':')[0].strip()] += 1

print('Levels:', dict(levels.most_common()))
print('Top Errors:', errors.most_common(10))
print('Last 12h:', sorted(hourly.items())[-12:])
```

## Unified Diff Stats Between Two Files

```python
import difflib

with open('a.txt', encoding='utf-8') as f1, open('b.txt', encoding='utf-8') as f2:
    diff = list(difflib.unified_diff(f1.readlines(), f2.readlines(), fromfile='a.txt', tofile='b.txt', lineterm=''))

adds = sum(1 for l in diff if l.startswith('+') and not l.startswith('+++'))
dels = sum(1 for l in diff if l.startswith('-') and not l.startswith('---'))
print(f"Changes: +{adds} -{dels}")
for line in diff[:120]:
    print(line)
```
