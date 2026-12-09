"""Offline fixtures for the CI digest: season-aware slots, windows and grouping."""

from datetime import datetime, timezone
import unittest

from ci_digest import render_telegram, schedule_slot, summarize, windows

REPOSITORY = "Omni-Legal-Products/lawoss"


def run(name: str, branch: str, conclusion: str, updated: str, number: int) -> dict:
    return {
        "name": name,
        "head_branch": branch,
        "status": "completed",
        "conclusion": conclusion,
        "updated_at": updated,
        "html_url": f"https://github.com/{REPOSITORY}/actions/runs/{number}",
    }


class ScheduleTest(unittest.TestCase):
    def test_winter_cron_runs_at_local_eight(self):
        slot = schedule_slot("5 7,17 * * *", datetime(2026, 12, 10, 7, 40, tzinfo=timezone.utc))
        self.assertEqual((slot.hour, slot.day), (8, 10))

    def test_summer_cron_is_ignored_in_winter(self):
        self.assertIsNone(schedule_slot("5 6,16 * * *", datetime(2026, 12, 10, 6, 5, tzinfo=timezone.utc)))

    def test_summer_cron_runs_at_local_eighteen(self):
        slot = schedule_slot("5 6,16 * * *", datetime(2026, 7, 1, 16, 20, tzinfo=timezone.utc))
        self.assertEqual(slot.hour, 18)

    def test_delayed_run_keeps_its_slot(self):
        slot = schedule_slot("5 7,17 * * *", datetime(2026, 12, 10, 10, 30, tzinfo=timezone.utc))
        self.assertEqual(slot.hour, 8)

    def test_morning_slot_adds_daily_email_window(self):
        slot = schedule_slot("5 7,17 * * *", datetime(2026, 12, 10, 7, 5, tzinfo=timezone.utc))
        telegram, email = windows(slot)
        self.assertEqual((telegram.day, telegram.hour), (9, 18))
        self.assertEqual((email.day, email.hour), (9, 8))
        self.assertIsNone(windows(slot.replace(hour=18))[1])


class SummaryTest(unittest.TestCase):
    def test_groups_failures_and_marks_fixed(self):
        runs = [
            run("LegalWork Tests", "feat/x", "failure", "2026-12-09T10:00:00Z", 1),
            run("LegalWork Tests", "feat/x", "failure", "2026-12-09T11:00:00Z", 2),
            run("LegalWork Tests", "feat/x", "success", "2026-12-09T12:00:00Z", 3),
            run("Desktop Package Smoke Tests", "dev", "failure", "2026-12-09T13:00:00Z", 4),
            run("CI digest", "dev", "failure", "2026-12-09T13:00:00Z", 5),
        ]
        groups, total = summarize(runs)
        self.assertEqual(total, 4)
        self.assertEqual([(g.workflow, g.branch, g.failures, g.fixed) for g in groups], [
            ("Desktop Package Smoke Tests", "dev", 1, False),
            ("LegalWork Tests", "feat/x", 2, True),
        ])
        self.assertTrue(groups[1].url.endswith("/2"))

    def test_render_escapes_html_and_reports_quiet_period(self):
        start = datetime(2026, 12, 9, 8, tzinfo=timezone.utc)
        end = datetime(2026, 12, 9, 18, tzinfo=timezone.utc)
        self.assertIn("Žiadne zlyhanie", render_telegram(REPOSITORY, [], 3, start, end))
        groups, total = summarize([run("A<b>", "x&y", "failure", "2026-12-09T10:00:00Z", 9)])
        text = render_telegram(REPOSITORY, groups, total, start, end)
        self.assertIn("A&lt;b&gt;", text)
        self.assertIn("x&amp;y", text)


if __name__ == "__main__":
    unittest.main()
