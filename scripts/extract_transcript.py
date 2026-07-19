import json
import sys

path = r"C:\Users\pawna\.cursor\projects\c-Users-pawna-OneDrive-Desktop-Mesh\agent-transcripts\9c1ed741-3e86-45a9-8715-090427badfd5\9c1ed741-3e86-45a9-8715-090427badfd5.jsonl"
lines = [668, 669, 671, 673, 674, 696, 773, 778]
out_dir = r"C:\Users\pawna\OneDrive\Desktop\Mesh\scripts\transcript_extract"

import os
os.makedirs(out_dir, exist_ok=True)

with open(path, "r", encoding="utf-8") as f:
    for lineno, line in enumerate(f, 1):
        if lineno not in lines:
            continue
        obj = json.loads(line)
        content = obj.get("message", {}).get("content", [])
        for idx, item in enumerate(content):
            if item.get("type") != "tool_use":
                continue
            inp = item.get("input", {})
            name = item.get("name", "")
            fpath = inp.get("path", f"line{lineno}_{idx}")
            safe = os.path.basename(str(fpath)).replace(":", "_")
            out = os.path.join(out_dir, f"L{lineno}_{name}_{safe}.txt")
            with open(out, "w", encoding="utf-8") as o:
                o.write(f"TOOL: {name}\nPATH: {fpath}\n\n")
                if "old_string" in inp:
                    o.write("=== OLD ===\n")
                    o.write(inp["old_string"])
                    o.write("\n\n")
                if "new_string" in inp:
                    o.write("=== NEW ===\n")
                    o.write(inp["new_string"])
                    o.write("\n\n")
                if "contents" in inp:
                    o.write("=== CONTENTS ===\n")
                    o.write(inp["contents"])
            print(f"Wrote {out}")
