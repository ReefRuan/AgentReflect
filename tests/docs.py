"""Check local documentation links and the copyable installation instructions."""
from pathlib import Path
import json
import re
import sys

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else Path(__file__).resolve().parents[1]
portable = (ROOT / "app/server").is_dir()
docs = ROOT / ("app/docs" if portable else "docs")
source = ROOT / ("app/server" if portable else "source")
files = [ROOT / "README.md", *docs.rglob("*.md")]
if not portable:
    files.append(ROOT / "portable/README.md")
for file in files:
    text = file.read_text(encoding="utf-8")
    assert text.count("```") % 2 == 0, file
    for sample in re.findall(r"^```json\n(.*?)^```$", text, re.M | re.S):
        json.loads(sample)
    for link in re.findall(r"\]\(([^)]+)\)", text):
        if link.startswith("https://"):
            continue
        path, _, anchor = link.partition("#")
        dest = (file.parent / path).resolve() if path else file
        assert dest.is_relative_to(ROOT) and dest.is_file(), (file, link)
        if anchor:
            titles = re.findall(r"^#+ (.+)$", dest.read_text(encoding="utf-8"), re.M)
            assert anchor in [re.sub(r"[^\w -]", "", t).lower().replace(" ", "-") for t in titles], (file, link)
guide = (docs / "GUIDE.md").read_text(encoding="utf-8")
for name in ("INSTALL", "SOURCES", "DASHBOARD", "HANDOFF"):
    page = (docs / "prompts" / (name + ".md")).read_text(encoding="utf-8")
    prompt, = re.findall(r"^```text\n(.*?)^```$", page, re.M | re.S)
    assert prompt.strip() and f"prompts/{name}.md" in guide
    if name in ("INSTALL", "DASHBOARD"):
        assert prompt.strip() in guide
    if name == "INSTALL":
        assert prompt.strip() in (source / "prototype/source-registry.js").read_text(encoding="utf-8")
        assert "git rev-parse --show-toplevel" in prompt and "不推送" in prompt
        assert prompt.strip() in (ROOT / "README.md").read_text(encoding="utf-8")
print(f"{len(files)} documents checked, four prompts verified")
