"""小程序静态检查：JS 语法、JSON、页面/组件文件齐全、事件处理函数存在、WXML 标签闭合、组件已注册、require 路径存在。

用法：python scripts/check_miniprogram_static.py miniprogram
"""
import json, re, subprocess, sys
from pathlib import Path
from html.parser import HTMLParser
root = Path(sys.argv[1])
errors = []
for f in root.rglob("*.js"):
    r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
    if r.returncode: errors.append(f"syntax {f}: {r.stderr.strip()[:200]}")
for f in root.rglob("*.json"):
    try: json.loads(f.read_text(encoding="utf-8"))
    except Exception as e: errors.append(f"json {f}: {e}")
app = json.loads((root/"app.json").read_text(encoding="utf-8"))
targets = [root/p for p in app["pages"]] + [root/c.lstrip("/") for c in app["usingComponents"].values()]
VOID = {"input", "image", "icon", "progress", "switch", "slider", "checkbox", "radio", "textarea"}
class P(HTMLParser):
    def __init__(s): super().__init__(); s.stack=[]; s.errs=[]
    def handle_starttag(s, t, a):
        if t not in VOID: s.stack.append(t)
    def handle_startendtag(s, t, a): pass
    def handle_endtag(s, t):
        if t in VOID: return
        if not s.stack or s.stack[-1] != t: s.errs.append(f"unexpected </{t}> stack={s.stack[-3:]}")
        else: s.stack.pop()
for base in targets:
    for ext in (".js", ".wxml", ".wxss", ".json"):
        if not base.with_suffix(ext).exists(): errors.append(f"missing {base}{ext}")
    wxml = base.with_suffix(".wxml").read_text(encoding="utf-8")
    js = base.with_suffix(".js").read_text(encoding="utf-8")
    handlers = set(re.findall(r'(?:bind|catch)(?::)?\w+="(\w+)"', wxml))
    for h in handlers:
        if not re.search(rf'(^|\n)\s*(async\s+)?{h}\s*\(', js): errors.append(f"handler {h} missing in {base}.js")
    p = P(); p.feed(re.sub(r"\{\{.*?\}\}", "X", wxml, flags=re.S)); p.close()
    if p.errs or p.stack: errors.append(f"tags {base}.wxml: {p.errs[:3]} unclosed={p.stack}")
    # 页面里使用的组件必须已注册
    for tag in set(re.findall(r"<([a-z]+-[a-z-]+)", wxml)):
        if tag not in app["usingComponents"]: errors.append(f"unknown component <{tag}> in {base}")
    # require 路径存在
    for req in re.findall(r"require\('([^']+)'\)", js):
        if not (base.parent / (req + ("" if req.endswith(".js") else ".js"))).resolve().exists():
            errors.append(f"bad require {req} in {base}.js")
print("\n".join(errors) if errors else f"OK: {len(targets)} pages/components, no static errors")
sys.exit(1 if errors else 0)
