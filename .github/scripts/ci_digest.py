"""Summarize failed GitHub Actions runs for Telegram (twice a day) and e-mail (daily).

Replaces one Telegram message per failed run. Times follow Europe/Bratislava:
the workflow has one cron pair for winter (UTC+1) and one for summer (UTC+2);
only the pair that matches the current offset continues.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
import html
import json
import os
import smtplib
import sys
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("Europe/Bratislava")
FAILED = {"failure", "startup_failure", "timed_out"}
MAIN_BRANCHES = {"dev", "main"}
SELF_WORKFLOW = "CI digest"
MAX_GROUPS = 25
# Runs are attributed to the window in which they finished; long runs start earlier.
LOOKBACK = timedelta(hours=6)
# Cron hour field in telegram digest schedules -> UTC offset it is meant for.
CRON_OFFSETS = {"7,17": 1, "6,16": 2}


@dataclass(frozen=True)
class Group:
    workflow: str
    branch: str
    failures: int
    fixed: bool
    url: str


def schedule_slot(schedule: str, now: datetime) -> datetime | None:
    """Local slot time (8:00 or 18:00) for a cron string, or None if it is the other season's cron."""
    parts = schedule.split()
    offset = CRON_OFFSETS.get(parts[1]) if len(parts) > 1 else None
    local = now.astimezone(ZONE)
    if offset is None or local.utcoffset() != timedelta(hours=offset):
        return None
    slot_hour = 8 if local.hour < 13 else 18
    return local.replace(hour=slot_hour, minute=0, second=0, microsecond=0)


def windows(slot: datetime) -> tuple[datetime, datetime | None]:
    """Telegram window start and, for the morning slot, the 24 h e-mail window start."""
    if slot.hour == 8:
        evening = (slot - timedelta(days=1)).replace(hour=18)
        return evening, slot - timedelta(days=1)
    return slot.replace(hour=8), None


def fetch_runs(repository: str, token: str, start: datetime, end: datetime) -> list[dict]:
    created = f"{start.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}..{end.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}"
    runs: list[dict] = []
    for page in range(1, 11):
        query = urlencode({"created": created, "per_page": 100, "page": page})
        request = Request(
            f"https://api.github.com/repos/{repository}/actions/runs?{query}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
        )
        with urlopen(request, timeout=30) as response:
            batch = json.load(response)["workflow_runs"]
        runs.extend(batch)
        if len(batch) < 100:
            break
    return runs


def finished(run: dict) -> datetime:
    return datetime.fromisoformat(run["updated_at"].replace("Z", "+00:00"))


def summarize(runs: list[dict]) -> tuple[list[Group], int]:
    """Group failed runs by workflow and branch; a group is fixed when its latest completed run succeeded."""
    latest: dict[tuple[str, str], dict] = {}
    failures: dict[tuple[str, str], list[dict]] = {}
    completed = [r for r in runs if r.get("status") == "completed" and r.get("name") != SELF_WORKFLOW]
    for run in sorted(completed, key=lambda r: r["updated_at"]):
        key = (run["name"], run.get("head_branch") or "?")
        latest[key] = run
        if run.get("conclusion") in FAILED:
            failures.setdefault(key, []).append(run)
    groups = [
        Group(
            workflow=key[0],
            branch=key[1],
            failures=len(failed),
            fixed=latest[key].get("conclusion") == "success",
            url=failed[-1]["html_url"],
        )
        for key, failed in failures.items()
    ]
    groups.sort(key=lambda g: (g.branch not in MAIN_BRANCHES, g.fixed, -g.failures, g.workflow))
    return groups, len(completed)


def period(start: datetime, end: datetime) -> str:
    return f"{start:%d. %m. %H:%M} až {end:%d. %m. %H:%M}"


def render_telegram(repository: str, groups: list[Group], total: int, start: datetime, end: datetime) -> str:
    esc = html.escape
    head = f"🧾 <b>CI súhrn</b> {esc(repository)}\n{period(start, end)}, behov: {total}"
    if not groups:
        return f"{head}\n\n✅ Žiadne zlyhanie."
    lines = [head, f"Zlyhania: {sum(g.failures for g in groups)} v {len(groups)} skupinách", ""]
    for group in groups[:MAX_GROUPS]:
        mark = "✅ opravené" if group.fixed else ("❗" if group.branch in MAIN_BRANCHES else "❌")
        lines.append(
            f'{mark} <a href="{esc(group.url)}">{esc(group.workflow)}</a> · '
            f"<code>{esc(group.branch)}</code> ×{group.failures}"
        )
    if len(groups) > MAX_GROUPS:
        lines.append(f"… a ďalších {len(groups) - MAX_GROUPS}")
    return "\n".join(lines)


def render_email(repository: str, groups: list[Group], total: int, start: datetime, end: datetime) -> tuple[str, str]:
    failed = sum(g.failures for g in groups)
    subject = f"[{repository}] CI súhrn {end:%d. %m.}: {failed} zlyhaní"
    lines = [f"CI súhrn {repository}", f"{period(start, end)}, behov: {total}, zlyhaní: {failed}", ""]
    if not groups:
        lines.append("Žiadne zlyhanie.")
    for group in groups:
        state = "opravené" if group.fixed else "stále červené"
        lines.append(f"- {group.workflow} · {group.branch} · {group.failures}x · {state}\n  {group.url}")
    return subject, "\n".join(lines) + "\n"


def send_telegram(text: str) -> None:
    data = urlencode({
        "chat_id": os.environ["TG_CHAT"],
        "message_thread_id": os.environ["TG_TOPIC"],
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": "true",
    }).encode()
    url = f"https://api.telegram.org/bot{os.environ['TG_TOKEN']}/sendMessage"
    with urlopen(Request(url, data=data), timeout=30) as response:
        if not json.load(response).get("ok"):
            raise RuntimeError("Telegram API refused the digest")


def send_email(subject: str, body: str) -> None:
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = os.environ.get("DIGEST_EMAIL_FROM") or os.environ["SMTP_USER"]
    message["To"] = os.environ["DIGEST_EMAIL_TO"]
    message.set_content(body)
    with smtplib.SMTP(os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT") or 587), timeout=30) as smtp:
        smtp.starttls()
        smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        smtp.send_message(message)


def configured(*names: str) -> bool:
    return all(os.environ.get(name) for name in names)


def main() -> int:
    repository = os.environ["GITHUB_REPOSITORY"]
    now = datetime.now(timezone.utc)
    dry_run = os.environ.get("DRY_RUN") == "true"
    if os.environ.get("GITHUB_EVENT_NAME") == "schedule":
        slot = schedule_slot(os.environ.get("SCHEDULE", ""), now)
        if slot is None:
            print("Cron belongs to the other season. Nothing to do.")
            return 0
    else:
        local = now.astimezone(ZONE)
        slot = local.replace(hour=8 if local.hour < 13 else 18, minute=0, second=0, microsecond=0)
    tg_start, mail_start = windows(slot)
    if os.environ.get("GITHUB_EVENT_NAME") != "schedule" and os.environ.get("SEND_EMAIL") == "true":
        mail_start = slot - timedelta(days=1)

    fetched = fetch_runs(repository, os.environ["GH_TOKEN"], (mail_start or tg_start) - LOOKBACK, slot)
    runs = [r for r in fetched if (mail_start or tg_start) <= finished(r) < slot]
    groups, total = summarize([r for r in runs if finished(r) >= tg_start])
    text = render_telegram(repository, groups, total, tg_start, slot)
    print(text)
    if not dry_run and configured("TG_TOKEN", "TG_CHAT", "TG_TOPIC"):
        send_telegram(text)

    if mail_start is not None:
        subject, body = render_email(repository, *summarize(runs), mail_start, slot)
        print(f"\n{subject}\n{body}")
        if dry_run:
            pass
        elif configured("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "DIGEST_EMAIL_TO"):
            send_email(subject, body)
        else:
            print("E-mail digest skipped: SMTP secrets or DIGEST_EMAIL_TO are not configured.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
