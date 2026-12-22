#!/usr/bin/env python3
"""Build the deployable 'Okayama comparison simulator .1' page (sim1/index.html) from index.html.

Same engine and file; the edition flag on <html> switches the app to the simulator-only UI
(GR86 / Model 3 / a tuned version of each, Okayama only). Run after editing index.html:
    python3 tools/build_sim1.py
"""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src = (root / 'index.html').read_text(encoding='utf-8')
title = '<title>クルマの動き講座</title>'
assert title in src, 'title not found in index.html'
out = ('<!doctype html>\n<html lang="ja" data-edition="sim1">\n'
       + src.replace(title, '<title>比較シミュレータ.1（岡国・暗峠）</title>', 1))
(root / 'sim1').mkdir(exist_ok=True)
(root / 'sim1' / 'index.html').write_text(out, encoding='utf-8')
print('wrote sim1/index.html', len(out.encode('utf-8')), 'bytes')
