"""Recompute the published intent-evaluation counts from sanitized trial records."""

import json
from collections import Counter
from pathlib import Path


directory = Path(__file__).resolve().parent
dataset = json.loads((directory / "cases.json").read_text())
cases = {case["id"]: case for case in dataset["cases"]}
rows = [json.loads(line) for line in (directory / "trials.ndjson").read_text().splitlines()]
by_key = {(row["phase"], row["case"], row["variant"]): row for row in rows}

assert len(cases) == len(dataset["cases"]) == 31
assert len(by_key) == len(rows) == 100
assert sum(row["requests"] for row in rows) == 103
assert sum(not row["httpStatuses"] for row in rows) == 13
assert Counter(row["phase"] for row in rows) == {
    "pilot": 24, "broad": 36, "holdout": 6, "repeat": 12,
    "grounded": 11, "transport-retry": 8, "grounded-retry": 3,
}

combined = {key: row for key, row in by_key.items() if "retryOf" not in row}
for row in rows:
    assert row["case"] in cases and row["variant"] in dataset["variants"]
    assert row["slots"] == cases[row["case"]]["slots"]
    assert 0 <= row["slots"] <= row["maxPartitions"]
    assert 0 <= row["shards"] <= row["maxPartitions"]
    assert row["protocolValid"] == bool(row["mode"])
    if "retryOf" in row:
        key = row["retryOf"], row["case"], row["variant"]
        original = combined[key]
        assert not original["protocolValid"] and not original["httpStatuses"]
        if row["protocolValid"]:
            combined[key] = row


def compare(variants):
    primary = {key for key in combined if key[0] != "grounded"}
    samples = {(phase, case) for phase, case, _ in primary}
    matched = [
        (phase, case) for phase, case in samples
        if all(combined.get((phase, case, variant), {}).get("protocolValid") for variant in variants)
    ]
    counts = {
        variant: sum(
            combined[phase, case, variant]["mode"] == cases[case]["expectedMode"]
            for phase, case in matched
        )
        for variant in variants
    }
    return {"paired": len(matched), "correct": counts}


three = compare(("baseline", "capacity", "readiness"))
broad = compare(("baseline", "readiness"))
assert three == {"paired": 12, "correct": {"baseline": 8, "capacity": 10, "readiness": 12}}
assert broad == {"paired": 31, "correct": {"baseline": 27, "readiness": 31}}
grounded = [
    row for (phase, _, variant), row in combined.items() if phase == variant == "grounded"
]
assert len(grounded) == 9
for row in grounded:
    selected = [index for part in row.get("selectedSourceIndices", []) for index in part]
    assert row["protocolValid"] and row["sourceCount"] == cases[row["case"]]["expectedSources"]
    assert sorted(selected) == list(range(1, row["sourceCount"] + 1))
assert sum(row["mode"] == cases[row["case"]]["expectedMode"] for row in grounded) == 8
assert by_key["pilot", "travel-4", "capacity"]["selectedSourceIndices"] == [[1]] * 4
assert by_key["broad", "travel-explicit-group", "readiness"]["selectedSourceIndices"] == [[1]] * 4
print(json.dumps({"cases": len(cases), "trials": len(rows), "requests": 103,
    "threeWay": three, "broad": broad, "grounded": {"correct": 8, "sourceBindings": 9}},
    ensure_ascii=False, indent=2))
