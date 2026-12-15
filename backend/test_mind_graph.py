"""Unit tests for the MIND-ATLAS Python reference graph audit."""

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mind_graph import SUPPORTED_EDGE_TYPES, audit_graph, run_vectors

GOLDEN_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "golden_vectors.json")


def load_vectors():
    with open(GOLDEN_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


class GoldenVectorTests(unittest.TestCase):
    def test_all_vectors_match_static_expectations(self):
        vectors = load_vectors()
        self.assertGreaterEqual(len(vectors["vectors"]), 7)
        results = {r["name"]: r["findings"] for r in run_vectors(vectors)}
        for vector in vectors["vectors"]:
            with self.subTest(vector=vector["name"]):
                self.assertEqual(results[vector["name"]], vector["expected"])

    def test_vector_coverage_minimums(self):
        names = {v["name"] for v in load_vectors()["vectors"]}
        required = {
            "valid_tree",
            "one_orphan",
            "dangling_edge",
            "self_link_and_duplicate",
            "two_node_parent_cycle",
            "multiple_parents",
            "crosslink_reachability_gap",
        }
        self.assertTrue(required.issubset(names), names)


class RuleTests(unittest.TestCase):
    def test_valid_tree_has_zero_issues(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}, {"id": "b"}],
            [
                {"id": "e1", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e2", "fromId": "root", "toId": "b", "type": "parent"},
            ],
        )
        self.assertEqual(findings, [])

    def test_missing_root_empty(self):
        findings = audit_graph("", [{"id": "a"}], [])
        rules = [f["rule_id"] for f in findings]
        self.assertIn("MISSING_ROOT", rules)
        # node a is exempt from nothing: with no root it is an orphan
        self.assertIn("ORPHAN_NODE", rules)
        missing = next(f for f in findings if f["rule_id"] == "MISSING_ROOT")
        self.assertEqual(missing["subject_id"], "")
        # reachability is skipped when the root does not exist
        self.assertNotIn("UNREACHABLE_NODE", rules)

    def test_missing_root_nonexistent_id(self):
        findings = audit_graph("nope", [{"id": "a"}], [])
        self.assertEqual(findings[0]["rule_id"], "MISSING_ROOT")
        self.assertEqual(findings[0]["subject_id"], "nope")

    def test_dangling_edge_both_endpoints(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}],
            [{"id": "e1", "fromId": "ghost1", "toId": "ghost2", "type": "parent"}],
        )
        rules = [(f["rule_id"], f["related_id"]) for f in findings]
        self.assertIn(("DANGLING_EDGE", "ghost1"), rules)
        self.assertIn(("DANGLING_EDGE", "ghost2"), rules)

    def test_self_link_reported_and_excluded_from_valid(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}],
            [{"id": "e1", "fromId": "a", "toId": "a", "type": "parent"}],
        )
        rules = [f["rule_id"] for f in findings]
        self.assertIn("SELF_LINK", rules)
        # self-link does not count as incident: a becomes orphan + unreachable
        self.assertIn("ORPHAN_NODE", rules)
        self.assertIn("UNREACHABLE_NODE", rules)
        # self-link is excluded from cycle detection
        self.assertNotIn("PARENT_CYCLE", rules)

    def test_duplicate_edge_sorted_by_id(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}],
            [
                {"id": "e9", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e2", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e5", "fromId": "root", "toId": "a", "type": "parent"},
            ],
        )
        dups = [f for f in findings if f["rule_id"] == "DUPLICATE_EDGE"]
        self.assertEqual(len(dups), 2)
        # sorted(["e9","e2","e5"]) == ["e2","e5","e9"]; first id is e2
        self.assertEqual(dups[0]["subject_id"], "e5")
        self.assertEqual(dups[0]["related_id"], "e2")
        self.assertEqual(dups[1]["subject_id"], "e9")
        self.assertEqual(dups[1]["related_id"], "e2")

    def test_duplicate_parent_edges_do_not_trigger_multiple_parents(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}],
            [
                {"id": "e1", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e2", "fromId": "root", "toId": "a", "type": "parent"},
            ],
        )
        rules = [f["rule_id"] for f in findings]
        self.assertIn("DUPLICATE_EDGE", rules)
        self.assertNotIn("MULTIPLE_PARENTS", rules)

    def test_parent_cycle_three_nodes(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}, {"id": "b"}, {"id": "c"}],
            [
                {"id": "e1", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e2", "fromId": "a", "toId": "b", "type": "parent"},
                {"id": "e3", "fromId": "b", "toId": "c", "type": "parent"},
                {"id": "e4", "fromId": "c", "toId": "a", "type": "parent"},
            ],
        )
        cycles = [f for f in findings if f["rule_id"] == "PARENT_CYCLE"]
        self.assertEqual(len(cycles), 1)
        self.assertEqual(cycles[0]["message"], "Parent cycle detected among nodes: a, b, c.")

    def test_crosslinks_do_not_satisfy_reachability(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}, {"id": "x"}, {"id": "y"}],
            [
                {"id": "e1", "fromId": "root", "toId": "a", "type": "parent"},
                {"id": "e2", "fromId": "x", "toId": "y", "type": "related"},
            ],
        )
        rules = [f["rule_id"] for f in findings]
        self.assertIn("UNREACHABLE_NODE", rules)
        self.assertNotIn("ORPHAN_NODE", rules)

    def test_orphan_with_only_dangling_edge(self):
        findings = audit_graph(
            "root",
            [{"id": "root"}, {"id": "a"}],
            [{"id": "e1", "fromId": "a", "toId": "ghost", "type": "related"}],
        )
        orphans = [f for f in findings if f["rule_id"] == "ORPHAN_NODE"]
        self.assertEqual([f["subject_id"] for f in orphans], ["a"])

    def test_deterministic_sort_order(self):
        nodes = [{"id": n} for n in ["root", "a", "b", "m", "z", "q"]]
        edges = [
            {"id": "e1", "fromId": "root", "toId": "a", "type": "parent"},
            {"id": "e2", "fromId": "a", "toId": "b", "type": "parent"},
            {"id": "e3", "fromId": "b", "toId": "a", "type": "parent"},
            {"id": "e4", "fromId": "m", "toId": "zz", "type": "nope"},
            {"id": "e5", "fromId": "z", "toId": "q", "type": "parent"},
        ]
        f1 = audit_graph("root", nodes, edges)
        f2 = audit_graph("root", list(reversed(nodes)), list(reversed(edges)))
        self.assertEqual(f1, f2)
        keys = [(f["rule_id"], f["subject_id"], f["related_id"], f["message"]) for f in f1]
        self.assertEqual(keys, sorted(keys))

    def test_does_not_mutate_inputs(self):
        nodes = [{"id": "root"}, {"id": "a"}]
        edges = [{"id": "e1", "fromId": "root", "toId": "a", "type": "parent"}]
        nodes_before = json.dumps(nodes, sort_keys=True)
        edges_before = json.dumps(edges, sort_keys=True)
        audit_graph("root", nodes, edges)
        self.assertEqual(json.dumps(nodes, sort_keys=True), nodes_before)
        self.assertEqual(json.dumps(edges, sort_keys=True), edges_before)

    def test_supported_edge_types_list(self):
        self.assertEqual(
            list(SUPPORTED_EDGE_TYPES),
            ["parent", "reference", "supports", "contradicts", "derived_from", "related"],
        )

    def test_deep_chain_terminates(self):
        # Long parent chain plus a far cycle: must terminate without recursion errors.
        nodes = [{"id": "root"}]
        edges = []
        prev = "root"
        for i in range(3000):
            nid = f"n{i}"
            nodes.append({"id": nid})
            edges.append({"id": f"e{i}", "fromId": prev, "toId": nid, "type": "parent"})
            prev = nid
        # close a cycle at the end
        edges.append({"id": "ecycle", "fromId": prev, "toId": "n0", "type": "parent"})
        findings = audit_graph("root", nodes, edges)
        rules = {f["rule_id"] for f in findings}
        self.assertIn("PARENT_CYCLE", rules)
        self.assertIn("MULTIPLE_PARENTS", rules)  # n0 gets root-edge and cycle-edge


if __name__ == "__main__":
    unittest.main()
