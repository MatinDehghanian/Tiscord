import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import node_agent as agent


class AgentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.job = dict(source_role="standalone", target_role="primary", component="all",
                        id="11111111-2222-3333-4444-555555555555", source_rev="a"*40, target_rev="b"*40)
        ctx = patch.multiple(agent, STATE=self.root, ROOT=self.root, DEPLOY=self.root)
        ctx.start()
        self.addCleanup(ctx.stop)

    def test_denies_unsafe_requests(self):
        self.assertFalse(agent.allowed("replica", "primary", "all"))
        self.assertFalse(agent.allowed("edge", "hybrid", "all"))
        self.assertFalse(agent.allowed("primary", "primary", "server"))
        self.assertFalse(agent.allowed("edge", "edge", "web"))
        self.assertTrue(agent.allowed("edge", "edge", "all"))
        self.assertEqual(agent.execute(self.job), "preflight")
        with self.assertRaises(ValueError):
            agent.poll({"origin":"http://example.org"}, {}, "secret")

    def test_approved_upgrade_and_replay(self):
        # No Docker, network or real installer in this test.
        def git(*args):
            if args[0] == "rev-parse":
                return self.job["target_rev" if (self.root / "installed").exists() else "source_rev"]
            if args[0] == "show":
                return 'test "$TISCORD_APPROVED_COMMIT" = "' + "b"*40 + '" && touch installed'
            return "main" if args[0] == "symbolic-ref" else ""

        with patch.object(agent, "approved", return_value="b"*40), patch.object(agent, "git", side_effect=git), \
             patch.object(agent, "role", side_effect=lambda: "primary" if (self.root / "installed").exists() else "standalone"), \
             patch.object(agent, "settings", return_value={"LIVEKIT_API_KEY":"test"}), \
             patch.object(agent, "backup") as backup, patch.object(agent, "check") as check, \
             patch.object(agent.shutil, "disk_usage") as disk:
            disk.return_value.free = 1
            self.assertEqual(agent.execute(self.job), "disk")
            backup.assert_not_called()
            disk.return_value.free = 10**10
            self.job["id"] = "33333333-2222-3333-4444-555555555555"
            self.assertEqual(agent.execute(self.job), "verified")
            self.assertEqual([x.args[0] for x in check.call_args_list], ["before", "after"])
            self.assertEqual(agent.execute(self.job), "preflight")
            backup.assert_called_once()

    def test_reports_survive_disconnect(self):
        path = self.root / "agent.json"
        agent.store(path, {"key":"credential"})
        with patch.object(agent, "role", return_value="edge"), patch.object(agent, "git", return_value="a"*40), \
             patch.object(agent, "execute", return_value="health") as execute, \
             patch.object(agent, "poll", side_effect=[self.job, ConnectionError(), None]) as poll:
            self.assertTrue(agent.tick())
            with self.assertRaises(ConnectionError):
                agent.tick()
            self.assertFalse(agent.tick())
            self.assertEqual(poll.call_args.args[1]["report"]["status"], "health")
            execute.assert_called_once()

    def test_telemetry_collection_sanitizes_and_survives_missing_docker(self):
        (self.root / "replica.json").write_text('{"mode":"standby","epoch":4,"db_age_secs":42,"files_checked_at":1700000000}')
        with patch.object(agent, "run", side_effect=FileNotFoundError("no docker")):
            tel = agent.collect_telemetry("replica")
            self.assertGreater(tel.get("disk_total_bytes", 0), 0)
            self.assertEqual(tel["replica"]["mode"], "standby")
            self.assertEqual(tel["replica"]["epoch"], 4)
            self.assertEqual(tel["replica"]["db_age_secs"], 42)

    def test_approved_handles_missing_commit(self):
        import subprocess
        (self.root / "release").write_text("c" * 40)
        with patch.object(agent, "git", side_effect=subprocess.CalledProcessError(128, "git")):
            self.assertEqual(agent.approved(), "")
