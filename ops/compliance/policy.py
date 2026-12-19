"""Check both lockfiles, the text index, and the reviewed license decisions."""
import hashlib
import json
import re
from pathlib import Path

from inventory import ROOT, graph
from npm_inventory import require

BASIC = {"MIT", "Apache-2.0", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "ISC", "PostgreSQL", "Zlib"}
CONDITIONAL = {"OFL-1.1", "CC0-1.0", "Unlicense", "MPL-2.0", "CC-BY-4.0", "PSF-2.0",
               "BlueOak-1.0.0", "MIT-0", "Unicode-3.0", "Apache-2.0 WITH LLVM-exception"}


def evaluate(expression, reviewed=False):
    """Accept a license choice only when one complete branch is permitted."""
    tokens = re.findall(r"[^\s()]+|[()]", expression)
    i = 0

    def take(t):
        nonlocal i
        if i < len(tokens) and tokens[i] == t:
            i += 1
            return True
        return False

    def atom():
        nonlocal i
        if take("("):
            result = alternatives()
            require(take(")"), "Unbalanced license expression")
            return result
        require(i < len(tokens) and tokens[i] not in {"OR", "AND", ")", "WITH"}, "Missing license")
        term = tokens[i]
        i += 1
        if take("WITH"):
            require(i < len(tokens), "Missing license exception")
            term += " WITH " + tokens[i]
            i += 1
        return term in BASIC or (reviewed and term in CONDITIONAL)

    def conjunction():
        result = atom()
        while take("AND"):
            result = atom() and result
        return result

    def alternatives():
        result = conjunction()
        while take("OR"):
            result = conjunction() or result
        return result

    result = alternatives()
    require(i == len(tokens), "Unexpected license tokens")
    return result


def review_id(kind, row):
    return f"{kind}:{row['name']}@{row['version']}"


def main():
    reviewed = json.loads((ROOT/"ops/compliance/reviewed.json").read_text())
    locks = {(kind, name, version): (digest, scope, url) for
             kind, name, version, url, scope, digest, _ in graph()}
    seen = set()
    for kind in ["npm", "cargo"]:
        directory = ROOT / "licenses" / kind
        rows = json.loads((directory / "components.json").read_bytes())
        index = (directory / "notices.txt").read_text().split("\n------ [")
        pool = {}
        for entry in index[1:]:
            label, body = entry.split("] ------\n", 1)
            require(hashlib.sha256(body.strip().encode()).hexdigest()[:20] == label, "Damaged license text")
            pool[label] = body
        for row in rows:
            name, version, expr = row["name"], row["version"], row["license"]
            rid = review_id(kind,row)
            checksum,scope,source = locks.pop((kind,name,version))
            require(checksum == row["lockDigest"] and row["source"] == source, f"Stale source: {rid}")
            require(row["scope"] in ("runtime", "development", "optional"), f"Unknown scope: {rid}")
            require(kind != "npm" or row["scope"] == scope, f"Stale dependency scope: {rid}")
            require(row["notices"] and all(key in pool for key in row["notices"].values()),f"Missing notices: {rid}")
            require(f"{name} {version} ({expr}, {row['scope']})" in index[0], f"Stale notice: {rid}")
            special = expr not in BASIC
            if special:
                require(reviewed.get(rid) == [expr, checksum], f"License review required: {rid} {expr}")
                seen.add(rid)
            require(evaluate(expr,special),f"No approved license choice: {rid} {expr}")
        print(kind, len(rows), "verified dependency notices")
    require(not locks, f"New dependencies without notices: {list(locks)[:5]}")
    require(seen == set(reviewed), "Stale license decisions")
    print(len(seen), "version-specific decisions checked")


if __name__ == "__main__":
    main()
