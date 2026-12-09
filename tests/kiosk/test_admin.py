"""관리 페이지: 이용실적 기록·합계·CSV, 만들어진 이미지 보기·지우기."""
import datetime
import time
from pathlib import Path

import pytest

import hub
from fakes import FakeRunner, content, wait
from kiosk.jobs import JobQueue
from kiosk.server import create_app
from kiosk.usage import UsageLog, filter_rows, popular, summarize

PROFILE = {"gender": "여자", "age": "9~13세"}   # 방문자는 뽑기 전에 꼭 고른다

TOML = '''
title = "스도쿠"
seed_prefix = "S"
[[mode]]
id = "new"
label = "새 판"
'''


def make_root(tmp_path):
    folder = tmp_path / "root" / "sudoku"
    folder.mkdir(parents=True)
    (folder / "content.toml").write_text(TOML, encoding="utf-8")
    (folder / "sudoku.py").write_text("", encoding="utf-8")
    out = folder / "output"
    out.mkdir()
    for name in ["20261115_101500_SM111111.png", "20261117_090000_SM222222.png", "20261117_093000.png"]:
        (out / name).write_bytes(b"\x89PNG fake")
    (out / "notes.txt").write_text("x", encoding="utf-8")
    return tmp_path / "root"


@pytest.fixture
def admin(tmp_path):
    runner = FakeRunner()
    app = create_app(queue=JobQueue(runner=runner), pin="1234", root=make_root(tmp_path),
                     usage_path=tmp_path / "usage.csv")
    c = app.test_client()
    c.usage_path = tmp_path / "usage.csv"
    return c


def login(c):
    assert c.post("/api/admin/login", json={"pin": "1234"}).status_code == 200


def poll(c, job_id, state):
    deadline = time.time() + 3
    while time.time() < deadline:
        job = c.get(f"/api/jobs/{job_id}").get_json()
        if job["state"] == state:
            return job
        time.sleep(0.01)
    raise AssertionError(job)


def test_admin_page_and_apis_need_staff(admin):
    assert admin.get("/admin").status_code == 200
    assert admin.get("/api/admin/me").get_json()["role"] == "visitor"
    for url in ["/api/admin/stats", "/api/admin/usage.csv", "/api/admin/images",
                "/api/admin/images/sudoku/20261117_090000_SM222222.png"]:
        assert admin.get(url).status_code == 403
    assert admin.delete("/api/admin/images/sudoku/20261117_090000_SM222222.png").status_code == 403
    login(admin)
    assert admin.get("/api/admin/me").get_json()["role"] == "staff"


def test_finished_print_is_recorded_and_summed(admin):
    job = admin.post("/api/print", json={**PROFILE, "content": "sudoku", "mode": "new", "values": {}, "sheets": 2}).get_json()
    poll(admin, job["id"], "done")
    deadline = time.time() + 3
    while not admin.usage_path.exists() and time.time() < deadline:
        time.sleep(0.01)
    login(admin)
    stats = admin.get("/api/admin/stats").get_json()
    assert stats["total"] == {"jobs": 1, "sheets": 2, "requested": 2, "visitor_sheets": 2, "staff_sheets": 0,
                              "failed": 0, "cancelled": 0}
    assert stats["by_content"][0]["name"] == "sudoku" and stats["by_content"][0]["title"] == "스도쿠"
    assert len(stats["by_date"]) == 30 and stats["by_date"][-1]["sheets"] == 2
    csv = admin.get("/api/admin/usage.csv")
    text = csv.data.decode("utf-8")
    assert text.startswith("﻿시각,콘텐츠") and "sudoku,스도쿠,new,visitor,2,2,done" in text
    assert text.splitlines()[0].endswith(",성별,연령대") and text.splitlines()[1].endswith(",여자,9~13세")
    assert "attachment" in csv.headers["Content-Disposition"]


def test_stats_period_is_checked(admin):
    login(admin)
    assert admin.get("/api/admin/stats?from=2026-11-01&to=2026-11-03").get_json()["by_date"][0]["date"] == "2026-11-01"
    for bad in ["from=2026-11-05&to=2026-11-01", "from=어제", "to=2026-13-01", "from=2000-01-01&to=2026-01-01"]:
        assert admin.get("/api/admin/stats?" + bad).status_code == 400


def test_images_list_view_filter_and_delete(admin):
    login(admin)
    d = admin.get("/api/admin/images").get_json()
    assert d["total"] == 3 and [i["file"] for i in d["images"]][0] == "20261117_093000.png"
    assert d["images"][1]["tag"] == "SM222222" and d["images"][1]["time"] == "2026-11-17 09:00:00"
    assert {"name": "sudoku", "title": "스도쿠", "count": 3} in d["contents"]
    assert admin.get("/api/admin/images?date=2026-11-15").get_json()["total"] == 1
    assert admin.get("/api/admin/images?content=nope").get_json()["total"] == 0
    assert admin.get("/api/admin/images?offset=2").get_json()["images"][0]["file"] == "20261115_101500_SM111111.png"
    r = admin.get("/api/admin/images/sudoku/20261117_090000_SM222222.png")
    assert r.status_code == 200 and r.data.startswith(b"\x89PNG")
    r.close()   # Windows에서는 열린 파일을 지울 수 없다
    for bad in ["sudoku/notes.txt", "nope/20261117_090000_SM222222.png", "sudoku/..%2Fsudoku.py"]:
        assert admin.get("/api/admin/images/" + bad).status_code == 404
    assert admin.delete("/api/admin/images/sudoku/20261117_090000_SM222222.png").status_code == 200
    assert admin.get("/api/admin/images").get_json()["total"] == 2
    assert admin.delete("/api/admin/images/sudoku/20261117_090000_SM222222.png").status_code == 404


def test_queue_records_failures_and_cancelled_jobs(tmp_path):
    log = UsageLog(tmp_path / "u.csv")
    runner = FakeRunner(results=[(False, "프린터 연결을 확인해 주세요.")], gate=True)
    q = JobQueue(runner=runner, on_finish=log.record)
    first = q.submit(content(), [], 1, hub.STAFF, mode="new")
    second = q.submit(content(), [], 3, hub.STAFF, mode="new")
    deadline = time.time() + 3
    while first.state != "running" and time.time() < deadline:
        time.sleep(0.01)
    q.cancel_all()
    runner.gate.set()
    wait(first, "failed")
    deadline = time.time() + 3
    while len(log.rows()) < 2 and time.time() < deadline:
        time.sleep(0.01)
    rows = log.rows()
    assert sorted(r["state"] for r in rows) == ["cancelled", "failed"]
    assert all(r["role"] == "staff" and r["mode"] == "new" for r in rows)
    assert second.state == "cancelled"


def test_a_broken_log_does_not_stop_the_queue():
    def boom(job):
        raise OSError("disk full")
    q = JobQueue(runner=FakeRunner(), on_finish=boom)
    wait(q.submit(content(), [], 1, hub.VISITOR), "done")
    wait(q.submit(content(), [], 1, hub.VISITOR), "done")


def test_summarize_fills_empty_days_and_skips_broken_lines(tmp_path):
    path = tmp_path / "u.csv"
    path.write_text("﻿머리\n2026-11-02 10:00:00,a,가,new,visitor,2,2,done,,\n깨진 줄\n"
                    "2026-11-02 11:00:00,a,가,new,staff,5,1,failed,,오류\n", encoding="utf-8")
    rows = UsageLog(path).rows()
    s = summarize(rows, datetime.date(2026, 11, 1), datetime.date(2026, 11, 3))
    assert s["total"] == {"jobs": 2, "sheets": 3, "requested": 7, "visitor_sheets": 2, "staff_sheets": 1,
                          "failed": 1, "cancelled": 0}
    assert [d["sheets"] for d in s["by_date"]] == [0, 3, 0]


def test_old_log_without_gender_and_age_keeps_working(tmp_path):
    """성별·연령대 열이 생기기 전 파일: 옛 줄은 빈칸으로 읽고, 머리줄만 새 것으로 바꾼 뒤 덧붙인다."""
    path = tmp_path / "u.csv"
    old_head = "시각,콘텐츠,제목,모드,역할,요청 장수,인쇄 장수,상태,같은 문제,메시지"
    path.write_bytes(("﻿" + old_head + "\r\n2026-11-02 10:00:00,a,가,new,visitor,2,2,done,,\r\n").encode("utf-8"))
    log = UsageLog(path)
    job = wait(JobQueue(runner=FakeRunner()).submit(content(), [], 1, hub.VISITOR, gender="남자", age="25세 이상"),
               "done")
    log.record(job, datetime.datetime(2026, 11, 3, 9, 0, 0))
    rows = log.rows()
    assert [(r["gender"], r["age"]) for r in rows] == [("", ""), ("남자", "25세 이상")]
    lines = path.read_bytes().decode("utf-8-sig").split("\r\n")
    assert lines[0] == old_head + ",성별,연령대"
    assert lines[1] == "2026-11-02 10:00:00,a,가,new,visitor,2,2,done,,"


# ------------------------------------------------------------ 대시보드: 나눠 보기, 필터, 지난 기간

LOG_HEAD = "시각,콘텐츠,제목,모드,역할,요청 장수,인쇄 장수,상태,같은 문제,메시지,성별,연령대"
LOG_LINES = [
    "2026-11-02 10:15:00,sudoku,스도쿠,new,visitor,2,2,done,,,여자,9~13세",      # 월요일 10시
    "2026-11-02 10:40:00,sudoku,스도쿠,hard,visitor,3,3,done,Y,,남자,9~13세",
    "2026-11-03 14:05:00,tarot,타로,one,visitor,1,0,failed,,종이가 없어요,여자,20~24세",   # 화요일 14시
    "2026-11-03 15:00:00,sudoku,스도쿠,new,staff,5,1,cancelled,,,,",
    "2026-10-30 11:00:00,sudoku,스도쿠,new,visitor,4,4,done,,,여자,9~13세",      # 지난 기간
]


def write_log(path):
    path.write_text("﻿" + LOG_HEAD + "\n" + "\n".join(LOG_LINES) + "\n", encoding="utf-8")


def test_summarize_breaks_down_by_hour_weekday_profile_and_mode(tmp_path):
    path = tmp_path / "u.csv"
    write_log(path)
    rows = UsageLog(path).rows(datetime.date(2026, 11, 1), datetime.date(2026, 11, 7))
    s = summarize(rows, datetime.date(2026, 11, 1), datetime.date(2026, 11, 7),
                  genders=["남자", "여자"], ages=["9~13세", "20~24세"])
    assert s["days"] == 7
    assert s["total"]["cancelled"] == 1 and s["total"]["requested"] == 11
    assert s["by_hour"][10]["sheets"] == 5 and s["by_hour"][10]["jobs"] == 2 and len(s["by_hour"]) == 24
    assert [w["label"] for w in s["by_weekday"]][:2] == ["월", "화"]
    assert s["by_weekday"][0]["sheets"] == 5 and s["by_weekday"][1]["jobs"] == 2
    assert s["heat"][0][10] == {"jobs": 2, "sheets": 5} and s["heat"][1][14] == {"jobs": 1, "sheets": 0}
    assert [(g["key"], g["sheets"]) for g in s["by_gender"]] == [("남자", 3), ("여자", 2), ("", 1)]
    assert [(a["key"], a["jobs"]) for a in s["by_age"]] == [("9~13세", 2), ("20~24세", 1), ("", 1)]
    assert s["age_gender"][0] == {"age": "9~13세", "genders": {"남자": {"jobs": 1, "sheets": 3},
                                                              "여자": {"jobs": 1, "sheets": 2}}}
    sudoku = next(c for c in s["by_content"] if c["name"] == "sudoku")
    assert [(m["mode"], m["sheets"]) for m in sudoku["modes"]] == [("new", 3), ("hard", 3)]   # 장수가 같으면 작업 많은 순
    assert s["failures"] == [{"time": "2026-11-03 14:05:00", "content": "tarot", "title": "타로", "mode": "one",
                              "message": "종이가 없어요"}]


def test_filter_rows_by_content_role_gender_and_age(tmp_path):
    path = tmp_path / "u.csv"
    write_log(path)
    rows = UsageLog(path).rows()
    assert len(filter_rows(rows, contents={"tarot"})) == 1
    assert len(filter_rows(rows, role="staff")) == 1
    assert len(filter_rows(rows, gender="여자")) == 3
    assert len(filter_rows(rows, gender="")) == 1           # 기록 없음
    assert len(filter_rows(rows, gender="여자", age="9~13세")) == 2
    assert len(filter_rows(rows)) == 5


GROUPED = {"games/group.toml": 'title = "고전게임"\n', "games/sudoku/content.toml": TOML,
           "games/sudoku/sudoku.py": "",
           "tarot/content.toml": 'title = "타로"\nseed_prefix = "T"\n[[mode]]\nid = "one"\nlabel = "한 장"\n',
           "tarot/tarot.py": ""}


@pytest.fixture
def grouped(tmp_path):
    root = tmp_path / "root"
    for name, text in GROUPED.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    write_log(tmp_path / "usage.csv")
    app = create_app(queue=JobQueue(runner=FakeRunner()), pin="1234", root=root, usage_path=tmp_path / "usage.csv")
    c = app.test_client()
    login(c)
    return c


def test_stats_endpoint_filters_compares_and_lists_options(grouped):
    s = grouped.get("/api/admin/stats?from=2026-11-01&to=2026-11-07").get_json()
    assert s["total"]["jobs"] == 4
    assert s["previous"] == {"from": "2026-10-25", "to": "2026-10-31", "total": {
        "jobs": 1, "sheets": 4, "requested": 4, "visitor_sheets": 4, "staff_sheets": 0, "failed": 0, "cancelled": 0}}
    sudoku = next(c for c in s["by_content"] if c["name"] == "sudoku")
    assert sudoku["group"] == "games" and sudoku["group_title"] == "고전게임"
    assert {"mode": "new", "label": "새 판"}.items() <= next(m for m in sudoku["modes"] if m["mode"] == "new").items()
    assert [(g["name"], g["title"], g["sheets"]) for g in s["by_group"]] == [("games", "고전게임", 6), ("", "묶음 없음", 0)]
    opts = s["options"]
    assert {"name": "tarot", "title": "타로", "group": ""} in opts["contents"]
    assert opts["groups"] == [{"name": "games", "title": "고전게임"}]
    assert opts["genders"] == ["남자", "여자"] and "9~13세" in opts["ages"]

    def total(query):
        return grouped.get("/api/admin/stats?from=2026-11-01&to=2026-11-07&" + query).get_json()["total"]["jobs"]
    assert total("content=tarot") == 1
    assert total("group=games") == 3
    assert total("group=none") == 1
    assert total("role=staff") == 1
    assert total("gender=none") == 1
    assert total("gender=여자&age=9~13세") == 1
    for bad in ["role=boss", "gender=외계인", "age=100세", "group=nope"]:
        assert grouped.get("/api/admin/stats?" + bad).status_code == 400


def test_csv_follows_the_same_filters(grouped):
    text = grouped.get("/api/admin/usage.csv?from=2026-11-01&to=2026-11-07&content=tarot").data.decode("utf-8")
    lines = text.strip().splitlines()
    assert len(lines) == 2 and ",tarot,타로," in lines[1]


def test_popular_ranks_printed_sheets_then_jobs_then_menu_order():
    rows = [{"content": "b", "done": 2}, {"content": "c", "done": 1}, {"content": "c", "done": 1},
            {"content": "a", "done": 0}, {"content": "x", "done": 9}]
    assert popular(rows, ["a", "b", "c", "d"], 3) == [
        {"name": "c", "sheets": 2}, {"name": "b", "sheets": 2}, {"name": "a", "sheets": 0}]   # 같은 장수면 작업 많은 c 먼저
    assert popular([], ["a", "b"], 3) == [{"name": "a", "sheets": 0}, {"name": "b", "sheets": 0}]


def mode_toml(title, prefix, audience="all"):
    return (f'title = "{title}"\nseed_prefix = "{prefix}"\n'
            f'[[mode]]\nid = "new"\nlabel = "새 판"\naudience = "{audience}"\n')


def test_catalog_lists_recent_visitor_favourites_for_popular_groups(tmp_path):
    root = tmp_path / "root"
    files = {"games/group.toml": 'title = "고전게임"\norder = 20\npopular = 2\n',
             "games/sudoku/content.toml": mode_toml("스도쿠", "S"), "games/maze/content.toml": mode_toml("미로", "Z"),
             "games/secret/content.toml": mode_toml("비밀", "X", "staff"),
             "fortune/group.toml": 'title = "운세"\norder = 30\npopular = 3\n',
             "fortune/tarot/content.toml": mode_toml("타로", "T"),
             "rhythm/group.toml": 'title = "리듬게임"\norder = 40\n',
             "rhythm/maimai/content.toml": mode_toml("maimai", "M")}
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
        (root / name).with_name(Path(name).parent.name + ".py").write_text("", encoding="utf-8")
    today = datetime.date.today()

    def line(days_ago, name, role, done):
        when = (today - datetime.timedelta(days=days_ago)).isoformat()
        return f"{when} 12:00:00,{name},{name},new,{role},{done},{done},done,,,,"
    log = tmp_path / "usage.csv"
    log.write_text("﻿" + LOG_HEAD + "\n" + "\n".join([
        line(0, "maze", "visitor", 2), line(14, "maze", "visitor", 1),
        line(15, "sudoku", "visitor", 9),      # 15일보다 오래됐다
        line(1, "sudoku", "staff", 9),         # 관리자 인쇄는 세지 않는다
        line(1, "secret", "visitor", 9),       # 방문자 메뉴에 없는 콘텐츠
        line(2, "maimai", "visitor", 5)]) + "\n", encoding="utf-8")
    app = create_app(queue=JobQueue(runner=FakeRunner()), pin="1234", root=root, usage_path=log)
    data = app.test_client().get("/api/catalog").get_json()["popular"]
    assert data == {"days": 15, "groups": [
        {"name": "games", "title": "고전게임", "items": [{"name": "maze", "sheets": 3}, {"name": "sudoku", "sheets": 0}]},
        {"name": "fortune", "title": "운세", "items": [{"name": "tarot", "sheets": 0}]}]}


def test_group_popular_must_be_a_small_number(tmp_path):
    (tmp_path / "games").mkdir()
    (tmp_path / "games/group.toml").write_text('title = "고전게임"\npopular = 99', encoding="utf-8")
    assert hub.load(tmp_path).errors and "popular" in hub.load(tmp_path).errors[0]
