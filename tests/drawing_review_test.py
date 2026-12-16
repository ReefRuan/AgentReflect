"""Synthetic-only tests for local session evidence."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "source"))
import drawing_review as review


class DrawingTest(unittest.TestCase):
    def test_parallel_calls_are_paired_by_id_not_order(self):
        def entry(kind, key, ms):
            return json.dumps(dict(type="response_item",
                                   timestamp=f"2026-01-01T00:00:00.{ms:03}Z",
                                   payload=dict(type=kind, call_id=key, name="exec_command",
                                                arguments="private input", output="private result")))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "timeline.jsonl"
            path.write_text("\n".join([
                entry("function_call", "a", 10), entry("custom_tool_call", "b", 20),
                entry("custom_tool_call_output", "b", 53), entry("function_call_output", "a", 210),
                entry("function_call", "c", 300), entry("function_call_output", "other", 400)
            ]))
            rows, partial = review.scan(path)
            self.assertFalse(partial)
            self.assertEqual([row.get("endLine") for row in rows], [4, 3, None])
            self.assertEqual(rows[0]["end"], "2026-01-01T00:00:00.210+00:00")
            self.assertEqual(rows[1]["kinds"], [])
            self.assertNotIn("private", json.dumps(rows))

    def test_scope_and_evidence(self):
        with tempfile.TemporaryDirectory() as root:
            server = SimpleNamespace(codex_home=root, drawing_library=root)
            args = dict(session="a"*32, project="b"*32, archived=False)
            path = Path(root) / "test.jsonl"
            payload = dict(type="function_call", name="krita", arguments="send('draft')")
            path.write_text("\n".join(json.dumps(dict(type=t, payload=payload, timestamp="2026-01-01T00:00:00Z"))
                                      for t in ["event_msg", "response_item"])+'\n{"function_call":')
            self.assertEqual(review.query(server,None,dict(args,path="x"))[0],400)
            with patch.object(review, "_authorized_path", side_effect=KeyError):
                self.assertEqual(review.query(server,None,args)[0],404)
            packet = Path(root) / (args["project"]+"-"+args["session"]+".json")
            with patch.object(review, "_authorized_path", return_value=path):
                packet.write_text(json.dumps(dict(args,schema="drawing.v1",works=[],session="c"*32)))
                code,result = review.query(server,None,args)
                self.assertEqual(code,200)
                self.assertTrue(result["packetError"])
                self.assertNotIn("works",result)
                self.assertTrue(result["partial"])
                self.assertEqual([e["line"] for e in result["events"]],[2])
                self.assertNotIn("draft",json.dumps(result))
                packet.write_text(json.dumps(dict(args,schema="drawing.v1",works=[])))
                self.assertEqual(review.query(server,None,args)[1]["works"],[])


if __name__=="__main__":
    unittest.main()
