import atexit
import json
import os
import sys
import tempfile
from pathlib import Path

from backend.core.agent import skills

options = json.load(sys.stdin)
probe = tempfile.TemporaryDirectory(prefix="antares-skills-probe-")
atexit.register(probe.cleanup)
root = Path(probe.name).resolve()
os.environ["SKILLS_HOME"] = str(root / "base-skills")
os.environ["SKILLS_EXTERNAL_HOMES"] = str(root / "external-skills")
library = root / "probe-library"
ids = {}
for item in options.get("catalog", []):
    file = library / item["name"] / "SKILL.md"
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(f"---\nname: {item['name']}\ndescription: {item['description']}\n---\nContenido de biblioteca", encoding="utf-8")
    ids[str(file)] = item["id"]
original_id = skills._skill_id
skills._skill_id = lambda file: ids.get(str(file), original_id(file))
for file in ids:
    skills.approve_path(Path(file), library)
for item in options["profile_skills"]:
    skills.approve_path(Path(item["location"]), library)
pages = []
while True:
    result = skills.run("skills_read" if options["name"] == "skills_pages" else options["name"],
                        options["params"], {}, root / "workspace", library, profile_skills=options["profile_skills"])
    if options["name"] != "skills_pages":
        break
    pages.append(result)
    if result["next_offset"] is None:
        break
    options["params"]["offset"] = result["next_offset"]
print(json.dumps(pages if options["name"] == "skills_pages" else result))
