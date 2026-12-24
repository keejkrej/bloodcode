"""Regression cases for the read oracle. Run with python3 server/schema/oracle/test_compare.py."""
import io, json, unittest
from contextlib import redirect_stdout

if __package__:
    from .compare import compare
else:
    from compare import compare


def record(output, method="orchestration.getThreadProjection", query=None):
    return {"method": method, "input": query or {"threadId": "test"}, "output": output}


def responses(*outputs):
    return "".join(json.dumps({"output": o}) + "\n" for o in outputs)


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.log = io.StringIO()
        redirect = redirect_stdout(self.log)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def test_exact_response_count(self):
        rows = [record({"value": i}) for i in range(147)]
        outputs = [r["output"] for r in rows]
        for n in (0, 146, 148):
            with self.subTest(n=n), self.assertRaisesRegex(SystemExit, f"expected 147, received {n}.*{'extra' if n > 147 else 'truncated'}"):
                compare(rows, responses(*(outputs + [outputs[0]])[:n]))
        self.assertNotIn("answers equal", self.log.getvalue())
        self.assertFalse(compare(rows, responses(*outputs)))
        self.assertIn("147 of 147 answers equal", self.log.getvalue())

    def test_malformed_or_missing_output(self):
        for bad in ("not json", "null", "{}"):
            with self.subTest(bad=bad), self.assertRaisesRegex(SystemExit, "invalid driver answer 0"):
                compare([record({})], bad)

    def test_only_a_permutation_of_tied_search_results_is_known(self):
        a = {"threadId": "a", "quality": 1.25, "hits": 1, "snippet": "first"}
        b = {**a, "threadId": "b"}
        def found(*matches):
            return {"_tag": "Success", "value": {"matches": list(matches)}}
        def different(first, second, query="shell command"):
            row = record(found(first, second), "orchestration.searchThreads", {"query": query})
            return compare([row], responses(found(second, first)))
        self.assertFalse(different(a, b))
        self.assertTrue(different(a, b, "other"))
        self.assertTrue(different(a, {**b, "quality": 1}))
        row = record(found(a, b), "orchestration.searchThreads", {"query": "shell command"})
        for bad in (found(b), found(a, a), found(b, {**a, "snippet": "changed"}), {**found(b, a), "extra": 1}, {"_tag": "Failure"}):
            with self.subTest(bad=bad):
                self.assertTrue(compare([row], responses(bad)))

    def test_only_the_specific_missing_thread_error_is_known(self):
        row = record({"items": [], "exit": {}}, "orchestration.subscribeThread", {"threadId": "missing"})
        failure = {"items": [], "error": "ReadError.NotFound { thread_id: missing }"}
        self.assertFalse(compare([row], responses(failure)))
        for bad in ({**failure, "items": [{}]}, {**failure, "error": "store error"}, {**failure, "exit": {"_tag": "Failure"}}):
            with self.subTest(bad=bad):
                self.assertTrue(compare([row], responses(bad)))

    def test_unrelated_fields_are_significant(self):
        session = {"status": "ready", "updatedAt": "then"}
        old = {"body": {"traceId": "a"}, "value": {"providerSessions": [session]}}
        for field in ("type", "etag", "exit"):
            with self.subTest(field=field):
                self.assertTrue(compare([record(old)], responses({**old, field: None})))
        for field in ("status", "updatedAt"):
            changed = {"providerSessions": [{**session, field: "changed"}]}
            self.assertTrue(compare([record(old)], responses({**old, "value": changed})))
        self.assertTrue(compare([record(old)], responses({**old, "body": {"traceId": "trace"}})))
        self.assertTrue(compare([record({"value": 1})], responses({"value": True})))

    def test_only_the_driver_trace_on_the_missing_thread_is_known(self):
        body = {"reason": "thread_not_found", "traceId": "recorded"}
        row = record({"status": 404, "body": body}, "GET", "/api/orchestration/threads/missing")
        actual = {"status": 404, "body": {**body, "traceId": "trace"}}
        self.assertFalse(compare([row], responses(actual)))
        for wrong in ({"reason": "wrong"}, {"traceId": "wrong"}):
            self.assertTrue(compare([row], responses({**actual, "body": {**actual["body"], **wrong}})))

    def test_only_the_project_list_has_a_request_timestamp(self):
        body = {"projects": [], "updatedAt": "2026-01-01T00:00:00.000Z"}
        row = record({"type": "application/json", "etag": None, "status": 200, "body": body}, "GET", "/api/projects")
        changed = {"status": 200, "body": {**body, "updatedAt": "2026-02-01T00:00:00.000Z"}}
        self.assertFalse(compare([row], responses(changed)))
        self.assertTrue(compare([row], responses({"status": 200, "body": {"projects": []}})))
        self.assertTrue(compare([{**row, "input": "/api/orchestration/shell"}], responses(changed)))


if __name__ == "__main__":
    unittest.main()
