"""Tests for liveness, readiness, and cached health endpoints."""

import asyncio
import unittest
from unittest.mock import patch

from app import main


class HealthEndpointTests(unittest.TestCase):
    def setUp(self):
        main.clear_health_cache()

    def tearDown(self):
        main.clear_health_cache()

    def test_health_live_does_not_touch_database(self):
        with patch.object(main, "_ping_database", side_effect=AssertionError("DB must not be called")):
            payload = asyncio.run(main.health_live())
        self.assertEqual(payload["success"], True)
        self.assertEqual(payload["status"], "alive")

    def test_health_ready_checks_database_and_storage(self):
        with patch.object(main, "_ping_database") as ping, patch(
            "app.services.storage.storage_status", return_value=(True, "r2")
        ):
            response = asyncio.run(main.health_ready())
        self.assertEqual(response["success"], True)
        self.assertEqual(response["status"], "ready")
        self.assertEqual(response["checks"], {"database": "ok", "storage": "ok"})
        ping.assert_called_once()

    def test_health_ready_returns_503_when_storage_misconfigured(self):
        with patch.object(main, "_ping_database"), patch(
            "app.services.storage.storage_status", return_value=(False, "misconfigured")
        ):
            response = asyncio.run(main.health_ready())
        self.assertEqual(response.status_code, 503)

    def test_health_ready_returns_503_when_database_unavailable(self):
        with patch.object(main, "_ping_database", side_effect=RuntimeError("db down")), patch(
            "app.services.storage.storage_status", return_value=(True, "r2")
        ):
            response = asyncio.run(main.health_ready())
        self.assertEqual(response.status_code, 503)

    def test_health_endpoint_caches_successful_db_ping(self):
        with patch.object(main, "_ping_database") as ping:
            first = asyncio.run(main.health_check())
            second = asyncio.run(main.health_check())
        self.assertEqual(first["status"], "healthy")
        self.assertEqual(second["status"], "healthy")
        self.assertEqual(ping.call_count, 1)

    def test_health_endpoint_returns_503_and_does_not_cache_failure(self):
        with patch.object(main, "_ping_database", side_effect=RuntimeError("db down")):
            response = asyncio.run(main.health_check())
        self.assertEqual(response.status_code, 503)
        with patch.object(main, "_ping_database") as ping:
            ok = asyncio.run(main.health_check())
        self.assertEqual(ok["status"], "healthy")
        self.assertEqual(ping.call_count, 1)

    def test_concurrent_health_checks_prevent_cache_stampede(self):
        import time

        calls = 0

        def slow_ping():
            nonlocal calls
            calls += 1
            time.sleep(0.05)

        async def run_concurrent():
            return await asyncio.gather(*[main.health_check() for _ in range(5)])

        with patch.object(main, "_ping_database", side_effect=slow_ping):
            results = asyncio.run(run_concurrent())
        self.assertTrue(all(r["status"] == "healthy" for r in results))
        self.assertEqual(calls, 1)

    def test_health_cache_expires_and_recovers_after_failure(self):
        with patch.object(main, "_HEALTH_CACHE_TTL_SECONDS", 0.01):
            with patch.object(main, "_ping_database") as ping:
                first = asyncio.run(main.health_check())
                self.assertEqual(first["status"], "healthy")
                self.assertEqual(ping.call_count, 1)

            # Force cache expiry.
            with main._health_cache_lock:
                main._health_cache["health"] = (0.0, True)

            with patch.object(main, "_ping_database", side_effect=RuntimeError("db down")):
                failed = asyncio.run(main.health_check())
                self.assertEqual(failed.status_code, 503)

            with patch.object(main, "_ping_database") as ping:
                recovered = asyncio.run(main.health_check())
                self.assertEqual(recovered["status"], "healthy")
                self.assertEqual(ping.call_count, 1)

    def test_active_ping_guard_blocks_overlapping_stuck_worker(self):
        with main._health_cache_lock:
            main._health_active_pings.add("health")
        with patch.object(main, "_ping_database") as ping:
            response = asyncio.run(main.health_check())
        self.assertEqual(response.status_code, 503)
        ping.assert_not_called()

    def test_health_inflight_locks_uses_weak_references(self):
        import gc
        import weakref

        async def touch_lock():
            return main._get_health_inflight_lock("health")

        self.assertIsInstance(main._health_inflight_locks, weakref.WeakKeyDictionary)
        asyncio.run(touch_lock())
        gc.collect()
        self.assertEqual(len(main._health_inflight_locks), 0)


if __name__ == "__main__":
    unittest.main()
