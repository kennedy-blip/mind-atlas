"""
MIND-ATLAS Python reference implementation of the deterministic structural graph audit.

This is the CI verification reference. The production browser runtime mirrors these
exact rules in src/lib/graph/GraphEngineMirror.js (pure ES2024 JavaScript).

Both implementations must produce byte-identical normalized JSON for every golden
vector: same rule names, severities, field order, messages, and sort order.

Field order of a finding: rule_id, severity, subject_id, related_id, message
Sort order: rule_id, subject_id, related_id, then message (plain code-point order).
"""

from __future__ import annotations

import json
import sys
from typing import Any

SCHEMA_VERSION = 1

SUPPORTED_EDGE_TYPES = (
    "parent",
    "reference",
    "supports",
    "contradicts",
    "derived_from",
    "related",
)

VALID_ID_CHARS = set(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
)

SEVERITY_MISSING_ROOT = "ERROR"
SEVERITY_DANGLING_EDGE = "ERROR"
SEVERITY_UNKNOWN_EDGE_TYPE = "ERROR"
SEVERITY_SELF_LINK = "ERROR"
SEVERITY_DUPLICATE_EDGE = "WARNING"
SEVERITY_MULTIPLE_PARENTS = "ERROR"
SEVERITY_PARENT_CYCLE = "ERROR"
SEVERITY_ORPHAN_NODE = "WARNING"
SEVERITY_UNREACHABLE_NODE = "WARNING"


def _is_valid_id(value: Any) -> bool:
    if not isinstance(value, str) or value == "":
        return False
    for ch in value:
        if ch not in VALID_ID_CHARS:
            return False
    return True


def _finding(rule_id: str, severity: str, subject_id: str, related_id: str, message: str) -> dict:
    # Field order is part of the parity contract.
    return {
        "rule_id": rule_id,
        "severity": severity,
        "subject_id": subject_id,
        "related_id": related_id,
        "message": message,
    }


def _sort_key(finding: dict) -> tuple:
    return (
        finding["rule_id"],
        finding["subject_id"],
        finding["related_id"],
        finding["message"],
    )


def audit_graph(
    root_node_id: Any,
    nodes: list[dict],
    edges: list[dict],
) -> list[dict]:
    """Run the deterministic structural audit. Never mutates the inputs."""
    node_list = list(nodes) if isinstance(nodes, list) else []
    edge_list = list(edges) if isinstance(edges, list) else []

    node_ids: list[str] = []
    node_set: set[str] = set()
    for node in node_list:
        if isinstance(node, dict):
            nid = node.get("id")
            if _is_valid_id(nid) and nid not in node_set:
                node_set.add(nid)
                node_ids.append(nid)

    root_id = root_node_id if _is_valid_id(root_node_id) else ""
    findings: list[dict] = []

    # --- Rule: MISSING_ROOT -------------------------------------------------
    if root_id == "" or root_id not in node_set:
        findings.append(
            _finding(
                "MISSING_ROOT",
                SEVERITY_MISSING_ROOT,
                root_id if isinstance(root_id, str) else "",
                "",
                "Workspace root node is missing.",
            )
        )

    # Normalize edges (keep only dict-like entries with usable fields).
    norm_edges: list[dict] = []
    for edge in edge_list:
        if not isinstance(edge, dict):
            continue
        eid = edge.get("id")
        if not _is_valid_id(eid):
            continue
        norm_edges.append(
            {
                "id": eid,
                "fromId": edge.get("fromId") if isinstance(edge.get("fromId"), str) else "",
                "toId": edge.get("toId") if isinstance(edge.get("toId"), str) else "",
                "type": edge.get("type") if isinstance(edge.get("type"), str) else "",
            }
        )

    # --- Rule: DANGLING_EDGE ------------------------------------------------
    for edge in norm_edges:
        for endpoint in (edge["fromId"], edge["toId"]):
            if endpoint not in node_set:
                findings.append(
                    _finding(
                        "DANGLING_EDGE",
                        SEVERITY_DANGLING_EDGE,
                        edge["id"],
                        endpoint,
                        f"Edge {edge['id']} references missing node {endpoint}.",
                    )
                )

    # --- Rule: UNKNOWN_EDGE_TYPE -------------------------------------------
    for edge in norm_edges:
        if edge["type"] not in SUPPORTED_EDGE_TYPES:
            findings.append(
                _finding(
                    "UNKNOWN_EDGE_TYPE",
                    SEVERITY_UNKNOWN_EDGE_TYPE,
                    edge["id"],
                    "",
                    f"Edge {edge['id']} has unsupported type '{edge['type']}'.",
                )
            )

    # --- Rule: SELF_LINK ----------------------------------------------------
    for edge in norm_edges:
        if edge["fromId"] != "" and edge["fromId"] == edge["toId"]:
            findings.append(
                _finding(
                    "SELF_LINK",
                    SEVERITY_SELF_LINK,
                    edge["id"],
                    edge["fromId"],
                    f"Edge {edge['id']} connects node {edge['fromId']} to itself.",
                )
            )

    # --- Rule: DUPLICATE_EDGE ----------------------------------------------
    groups: dict[tuple, list[str]] = {}
    for edge in norm_edges:
        key = (edge["fromId"], edge["toId"], edge["type"])
        groups.setdefault(key, []).append(edge["id"])
    for key in groups:
        ids = sorted(groups[key])
        first = ids[0]
        for dup in ids[1:]:
            findings.append(
                _finding(
                    "DUPLICATE_EDGE",
                    SEVERITY_DUPLICATE_EDGE,
                    dup,
                    first,
                    f"Edge {dup} duplicates edge {first}.",
                )
            )

    # Valid edges: both endpoints exist, known type, not a self-link.
    valid_edges: list[dict] = [
        e
        for e in norm_edges
        if e["fromId"] in node_set
        and e["toId"] in node_set
        and e["type"] in SUPPORTED_EDGE_TYPES
        and e["fromId"] != e["toId"]
    ]

    # --- Rule: MULTIPLE_PARENTS --------------------------------------------
    incoming_parents: dict[str, list[dict]] = {}
    for edge in valid_edges:
        if edge["type"] == "parent":
            incoming_parents.setdefault(edge["toId"], []).append(edge)
    for nid in sorted(incoming_parents.keys()):
        inc = incoming_parents[nid]
        parent_ids = sorted({e["fromId"] for e in inc})
        if len(parent_ids) > 1:
            edge_ids = sorted(e["id"] for e in inc)
            findings.append(
                _finding(
                    "MULTIPLE_PARENTS",
                    SEVERITY_MULTIPLE_PARENTS,
                    nid,
                    "",
                    f"Node {nid} has multiple incoming parent edges: {', '.join(edge_ids)}.",
                )
            )

    # --- Rule: PARENT_CYCLE -------------------------------------------------
    parent_out: dict[str, list[str]] = {}
    for edge in valid_edges:
        if edge["type"] == "parent":
            parent_out.setdefault(edge["fromId"], []).append(edge["toId"])

    def _reachable_from(start: str) -> set[str]:
        seen: set[str] = set()
        stack = list(parent_out.get(start, []))
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            for nxt in parent_out.get(cur, []):
                if nxt not in seen:
                    stack.append(nxt)
        return seen

    cycle_candidates = sorted(
        nid for nid in node_set if nid in _reachable_from(nid)
    )
    assigned: set[str] = set()
    for cand in cycle_candidates:
        if cand in assigned:
            continue
        cand_reach = _reachable_from(cand)
        group = sorted(
            other
            for other in cycle_candidates
            if other not in assigned
            and other in cand_reach
            and cand in _reachable_from(other)
        )
        if not group:
            group = [cand]
        for member in group:
            assigned.add(member)
        findings.append(
            _finding(
                "PARENT_CYCLE",
                SEVERITY_PARENT_CYCLE,
                group[0],
                "",
                f"Parent cycle detected among nodes: {', '.join(group)}.",
            )
        )

    # --- Rule: ORPHAN_NODE --------------------------------------------------
    incident: dict[str, int] = {nid: 0 for nid in node_set}
    for edge in valid_edges:
        incident[edge["fromId"]] += 1
        incident[edge["toId"]] += 1
    for nid in sorted(node_set):
        if nid == root_id:
            continue
        if incident.get(nid, 0) == 0:
            findings.append(
                _finding(
                    "ORPHAN_NODE",
                    SEVERITY_ORPHAN_NODE,
                    nid,
                    "",
                    f"Node {nid} has no valid incident edges.",
                )
            )

    # --- Rule: UNREACHABLE_NODE --------------------------------------------
    if root_id in node_set:
        reachable: set[str] = {root_id}
        stack = list(parent_out.get(root_id, []))
        while stack:
            cur = stack.pop()
            if cur in reachable:
                continue
            reachable.add(cur)
            for nxt in parent_out.get(cur, []):
                if nxt not in reachable:
                    stack.append(nxt)
        for nid in sorted(node_set):
            if nid not in reachable:
                findings.append(
                    _finding(
                        "UNREACHABLE_NODE",
                        SEVERITY_UNREACHABLE_NODE,
                        nid,
                        "",
                        f"Node {nid} is not reachable from the root through parent edges.",
                    )
                )

    findings.sort(key=_sort_key)
    return findings


def run_vectors(vectors: dict) -> list[dict]:
    """Run every golden vector and return [{name, findings}]."""
    results = []
    for vector in vectors.get("vectors", []):
        inp = vector.get("input", {})
        findings = audit_graph(
            inp.get("rootNodeId", ""),
            inp.get("nodes", []),
            inp.get("edges", []),
        )
        results.append({"name": vector.get("name", ""), "findings": findings})
    return results


def _main(argv: list[str]) -> int:
    vectors_path = None
    i = 0
    while i < len(argv):
        if argv[i] == "--vectors" and i + 1 < len(argv):
            vectors_path = argv[i + 1]
            i += 2
            continue
        i += 1
    if vectors_path is None:
        print("usage: mind_graph.py --vectors <path>", file=sys.stderr)
        return 2
    with open(vectors_path, "r", encoding="utf-8") as fh:
        vectors = json.load(fh)
    results = run_vectors(vectors)
    print(json.dumps(results, ensure_ascii=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
