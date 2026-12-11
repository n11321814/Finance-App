#!/usr/bin/env python3
"""Stamp every app file with one build id before uploading.

- index.html loads each script and the stylesheet with ?v=<build>, so a new
  page never picks up an old cached copy of a script.
- Each app script records the build it belongs to; index.html checks they
  all match before the app starts (see the check near the end of index.html).
Run from the app folder: python3 tools/stamp.py
"""
import re, sys, time, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
build = sys.argv[1] if len(sys.argv) > 1 else time.strftime('%Y%m%d-%H%M%S')
skip = {'firebase-config.js'}           # your own settings file stays untouched

# Scripts that take part in the check: every app script loaded by index.html
index = (root / 'index.html').read_text()
scripts = [m for m in re.findall(r'<script src="js/([\w\-]+\.js)(?:\?v=[^"]*)?"', index) if m not in skip]

header = re.compile(r"^\(globalThis\.APP_FILES = globalThis\.APP_FILES \|\| \{\}\)\['[^']+'\] = '[^']*';\n")
for name in scripts:
    p = root / 'js' / name
    text = header.sub('', p.read_text())
    p.write_text(f"(globalThis.APP_FILES = globalThis.APP_FILES || {{}})['{name}'] = '{build}';\n" + text)

# Versioned URLs for local scripts and the stylesheet
index = re.sub(r'(<script src="js/[\w\-/]+\.js)(?:\?v=[^"]*)?"', rf'\1?v={build}"', index)
index = re.sub(r'(href="css/style\.css)(?:\?v=[^"]*)?"', rf'\1?v={build}"', index)
index = re.sub(r"window\.APP_BUILD = '[^']*';", f"window.APP_BUILD = '{build}';", index)
index = re.sub(r"window\.APP_SCRIPTS = \[[^\]]*\];", 'window.APP_SCRIPTS = [' + ', '.join(f"'{s}'" for s in scripts) + '];', index)
(root / 'index.html').write_text(index)
print(f'build {build}: {len(scripts)} scripts stamped')
