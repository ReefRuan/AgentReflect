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
    files.extend([ROOT / "portable/README.md", ROOT / "README.en.md"])
    zh = (ROOT / "README.md").read_text(encoding="utf-8")
    en = (ROOT / "README.en.md").read_text(encoding="utf-8")
    assert "[English](README.en.md)" in zh and "[简体中文](README.md)" in en
    images = r"assets/readme/(?:en/)?[a-z0-9-]+\.webp"
    zh_images, en_images = re.findall(images, zh), re.findall(images, en)
    assert len(set(zh_images)) == 7 and all("/en/" not in path for path in zh_images)
    assert en_images == [path.replace("readme/", "readme/en/") for path in zh_images]
    assert all((ROOT / path).is_file() for path in zh_images + en_images)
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
        # Installation stays in the guide and README. A running instance needs management.
        registry = (source / "prototype/source-registry.js").read_text(encoding="utf-8")
        prompts = (source / "prototype/agent-prompts.js").read_text(encoding="utf-8")
        assert prompt.strip() not in registry + prompts and "text.value=managePrompt()" in registry
        assert "## 常见问题" in (docs / "CONFIGURATION.md").read_text(encoding="utf-8")
        for entry in ("README.md", "docs/GUIDE.md", "CONFIGURATION.md", "DASHBOARDS.md", "prompts/DASHBOARD.md"):
            assert entry in prompts and (ROOT / entry if entry == "README.md" else docs / entry.removeprefix("docs/")).is_file()
        assert "git rev-parse --show-toplevel" in prompt and "不推送" in prompt
        assert prompt.strip() in (ROOT / "README.md").read_text(encoding="utf-8")
print(f"{len(files)} documents checked, four prompts verified")
