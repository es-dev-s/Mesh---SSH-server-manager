import json
import os

path = r"C:\Users\pawna\.cursor\projects\c-Users-pawna-OneDrive-Desktop-Mesh\agent-transcripts\9c1ed741-3e86-45a9-8715-090427badfd5\9c1ed741-3e86-45a9-8715-090427badfd5.jsonl"
targets = {
    "deploy.rs", "manager.rs", "mod.rs", "lib.rs", "allow-mesh-commands.toml"
}
out_dir = r"C:\Users\pawna\OneDrive\Desktop\Mesh\scripts\transcript_extract"
os.makedirs(out_dir, exist_ok=True)
count = 0

with open(path, "r", encoding="utf-8") as f:
    for lineno, line in enumerate(f, 1):
        if lineno < 667:
            continue
        obj = json.loads(line)
        content = obj.get("message", {}).get("content", [])
        for idx, item in enumerate(content):
            if item.get("type") != "tool_use":
                continue
            inp = item.get("input", {})
            fpath = inp.get("path", "")
            if not any(t in fpath.replace("\\", "/") for t in targets):
                continue
            name = item.get("name", "")
            count += 1
            base = os.path.basename(fpath)
            out = os.path.join(out_dir, f"{count:03d}_L{lineno}_{name}_{base}.txt")
            with open(out, "w", encoding="utf-8") as o:
                o.write(f"LINE: {lineno}\nTOOL: {name}\nPATH: {fpath}\n\n")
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
            print(out)

print(f"Total: {count}")
