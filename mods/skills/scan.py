"""Lists Claude Code skills on this computer as JSON: python scan.py <current folder>"""
import hashlib
import json
import os
import re
import sys

SKIP = {"node_modules", ".git", "dist", "build", ".next", "__pycache__", ".venv", "venv", "AppData"}
DOWN = 4  # how many folder levels below a root are searched for .claude/skills


def front_matter(path):
    """name and description from the SKILL.md header (plain, quoted or block values)."""
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            lines = f.read(20000).splitlines()
    except OSError:
        return {}
    if not lines or lines[0].strip() != "---":
        return {}
    data, key = {}, None
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if line[:1] in (" ", "\t") or not line.strip():
            if key:
                data[key] = (data[key] + " " + line.strip()).strip()
            continue
        name, sep, value = line.partition(":")
        if not sep:
            continue
        key = name.strip()
        value = value.strip()
        data[key] = "" if value in (">", "|", ">-", "|-", ">+", "|+") else value
    return {k: v.strip().strip("\"'") for k, v in data.items()}


def skill_files(root):
    """Every SKILL.md under a skills folder."""
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for name in files:
            if name.lower() == "skill.md":
                yield os.path.join(folder, name)


def projects_below(root):
    """`.claude/skills` folders in root and up to DOWN levels under it."""
    base = root.rstrip("\\/").count(os.sep)
    for folder, dirs, _ in os.walk(root):
        if ".claude" in dirs:
            skills = os.path.join(folder, ".claude", "skills")
            if os.path.isdir(skills):
                yield skills
        deep = folder.rstrip("\\/").count(os.sep) - base >= DOWN
        dirs[:] = [] if deep else [d for d in dirs if d not in SKIP and not d.startswith(".")]


STOP = set("this that with from para como cuando usar use when the and que los las una uno por con del sus del not any all are you your what into only also más mas está esta este tipo user claude code skill skills".split())


def words(text):
    return {w for w in re.findall(r"[a-záéíóúñü0-9]+", text.lower()) if len(w) > 3 and w not in STOP}


def check(found):
    """Adds `issues` to each skill: problems in its own header, and clashes with other skills."""
    for s in found:
        s["issues"] = []
        s["_words"] = words(s["_full"])
    live = [s for s in found if s["group"] != "catalog"]

    def add(s, level, text):
        s["issues"].append({"level": level, "text": text})

    for s in live:
        folder = os.path.basename(s["dir"])
        if not s["_meta"]:
            add(s, "warn", "Sin cabecera (---) en SKILL.md: Claude no sabrá cuándo usarla")
            continue
        if not s["_hasname"]:
            add(s, "warn", "La cabecera no tiene name")
        elif s["name"] != folder:
            add(s, "warn", f"name «{s['name']}» no coincide con su carpeta «{folder}»")
        n = len(s["_full"])
        if n == 0:
            add(s, "warn", "Sin descripción: Claude no la activará sola")
        elif n < 40:
            add(s, "warn", f"Descripción muy corta ({n} caracteres): dice poco de cuándo usarla")
        elif n > 1024:
            add(s, "warn", f"Descripción demasiado larga ({n} caracteres; el máximo es 1024)")

    # Same name in several places.
    by_name = {}
    for s in live:
        by_name.setdefault(s["name"].lower(), []).append(s)
    for group in by_name.values():
        if len(group) < 2:
            continue
        for s in group:
            for o in group:
                if o is s:
                    continue
                same = s["_hash"] == o["_hash"]
                add(s, "info" if same else "warn",
                    ("Copia idéntica en " if same else "Mismo nombre y distinto contenido en ") + o["dir"])

    # Descriptions that overlap: two skills would compete to be chosen.
    for i, a in enumerate(live):
        for b in live[i + 1:]:
            if a["name"].lower() == b["name"].lower() or len(a["_words"]) < 8 or len(b["_words"]) < 8:
                continue
            common = len(a["_words"] & b["_words"])
            score = common / min(len(a["_words"]), len(b["_words"]))
            if score >= 0.6:
                pct = round(score * 100)
                add(a, "warn", f"Descripción {pct}% parecida a «{b['name']}»")
                add(b, "warn", f"Descripción {pct}% parecida a «{a['name']}»")

    for s in found:
        for k in ("_full", "_meta", "_hasname", "_hash", "_words"):
            s.pop(k, None)


def main():
    home = os.path.expanduser("~")
    cwd = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1] else home
    claude = os.path.join(home, ".claude")
    found, seen = [], set()

    def add(root, group):
        if not os.path.isdir(root):
            return
        for file in skill_files(root):
            key = os.path.normcase(os.path.realpath(file))
            if key in seen:
                continue
            seen.add(key)
            meta = front_matter(file)
            folder = os.path.dirname(file)
            try:
                with open(file, "rb") as f:
                    digest = hashlib.md5(f.read()).hexdigest()
            except OSError:
                digest = ""
            found.append({
                "group": group,
                "name": meta.get("name") or os.path.basename(folder),
                "description": meta.get("description", "")[:700],
                "_full": meta.get("description", ""),
                "_meta": bool(meta),
                "_hasname": bool(meta.get("name")),
                "_hash": digest,
                "dir": folder.replace("\\", "/"),
                "file": file.replace("\\", "/"),
            })

    # Personal and plugins first, so a scan from the home folder doesn't call them project skills.
    add(os.path.join(claude, "skills"), "personal")
    add(os.path.join(claude, "plugins", "synced"), "plugins")
    add(os.path.join(claude, "plugins", "cache"), "plugins")
    add(os.path.join(claude, "plugins", "marketplaces"), "catalog")

    # Project skills: the current folder and its parents, then folders below it and in Documents.
    folder = cwd
    while True:
        add(os.path.join(folder, ".claude", "skills"), "project")
        parent = os.path.dirname(folder)
        if parent == folder:
            break
        folder = parent
    roots = [os.path.join(home, "Documents")]
    # From the home folder or a drive's top, walking down would take far too long.
    if os.path.normcase(cwd) != os.path.normcase(home) and os.path.dirname(cwd) != cwd:
        roots.insert(0, cwd)
    for root in roots:
        if os.path.isdir(root):
            for skills in projects_below(root):
                add(skills, "project")

    found.sort(key=lambda s: (s["name"].lower(), s["dir"].lower()))
    check(found)
    print(json.dumps({"home": home.replace("\\", "/"), "skills": found}))


main()
