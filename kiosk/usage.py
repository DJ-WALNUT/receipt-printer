"""이용실적 기록. 인쇄 작업이 끝날 때마다(성공·실패·취소 모두) CSV 파일에 한 줄씩 덧붙인다.

파일은 엑셀에서 바로 열리도록 UTF-8(BOM)로 쓴다. 지우거나 고치지 않고 덧붙이기만 한다.
(성별·연령대 열이 생기기 전 파일은 머리줄만 새 것으로 바꾸고, 옛 줄은 그 두 칸을 빈칸으로 읽는다.)
관리 페이지(/admin)가 이 파일을 읽어 기간별·콘텐츠별·날짜별로 합계를 낸다.
"""
import csv
import datetime
import io
import threading
from pathlib import Path

COLUMNS = ["시각", "콘텐츠", "제목", "모드", "역할", "요청 장수", "인쇄 장수", "상태", "같은 문제", "메시지",
           "성별", "연령대"]
KEYS = ["time", "content", "title", "mode", "role", "sheets", "done", "state", "same", "message", "gender", "age"]
OLD_LENGTH = 10   # 성별·연령대 열이 생기기 전의 열 수
TIME_FORMAT = "%Y-%m-%d %H:%M:%S"


class UsageLog:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._header_checked = False

    def record(self, job, when: datetime.datetime | None = None):
        """끝난 작업 하나를 기록한다. 실패하면 예외가 나고, 삼킬지는 부른 쪽(대기열)이 정한다."""
        when = when or datetime.datetime.now()
        content = job.content
        row = [when.strftime(TIME_FORMAT), getattr(content, "name", ""), job.title, job.mode, job.role,
               job.sheets, job.done, job.state, "Y" if job.same else "", job.message,
               getattr(job, "gender", ""), getattr(job, "age", "")]
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self._upgrade_header()
            new = not self.path.exists() or self.path.stat().st_size == 0
            with self.path.open("a", encoding="utf-8-sig" if new else "utf-8", newline="") as f:
                writer = csv.writer(f)
                if new:
                    writer.writerow(COLUMNS)
                writer.writerow(row)

    def _upgrade_header(self):
        """옛 머리줄(성별·연령대 없음)이면 새 머리줄로 바꾼다. 줄 내용은 건드리지 않는다. 처음 한 번만 본다."""
        if self._header_checked:
            return
        self._header_checked = True
        try:
            data = self.path.read_bytes()
        except FileNotFoundError:
            return
        old = ("\ufeff" + ",".join(COLUMNS[:OLD_LENGTH])).encode("utf-8")
        if data.startswith(old + b"\r\n") or data.startswith(old + b"\n"):
            self.path.write_bytes(("\ufeff" + ",".join(COLUMNS)).encode("utf-8") + data[len(old):])

    def rows(self, start: datetime.date | None = None, end: datetime.date | None = None) -> list:
        """start~end(둘 다 포함) 날짜의 기록을 dict 목록으로. 깨진 줄은 건너뛴다."""
        with self._lock:
            try:
                text = self.path.read_text(encoding="utf-8-sig")
            except FileNotFoundError:
                return []
        out = []
        reader = csv.reader(io.StringIO(text))
        next(reader, None)   # 머리줄
        for raw in reader:
            if len(raw) == OLD_LENGTH:
                raw = raw + [""] * (len(KEYS) - OLD_LENGTH)
            if len(raw) != len(KEYS):
                continue
            row = dict(zip(KEYS, raw))
            try:
                day = datetime.datetime.strptime(row["time"], TIME_FORMAT).date()
                row["sheets"], row["done"] = int(row["sheets"]), int(row["done"])
            except ValueError:
                continue
            if (start and day < start) or (end and day > end):
                continue
            row["date"] = day.isoformat()
            out.append(row)
        return out

    def csv_text(self, start=None, end=None) -> str:
        """기간 안의 기록을 엑셀용 CSV 문자열(BOM 포함)로."""
        return to_csv(self.rows(start, end))


def to_csv(rows: list) -> str:
    """기록(dict 목록)을 엑셀용 CSV 문자열(BOM 포함)로."""
    buf = io.StringIO()
    buf.write("﻿")
    writer = csv.writer(buf)
    writer.writerow(COLUMNS)
    for row in rows:
        writer.writerow([row[k] for k in KEYS])
    return buf.getvalue()


WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"]   # date.weekday() 순서
FAILURE_LIST = 20   # 최근 실패 목록에 보여 줄 개수
BUCKET_KEYS = ["jobs", "sheets", "requested", "visitor_sheets", "staff_sheets", "failed", "cancelled"]


def filter_rows(rows: list, contents=None, role=None, gender=None, age=None) -> list:
    """조건에 맞는 기록만. None인 조건은 보지 않는다. gender/age 가 ""이면 '기록 없음'(운영자, 옛 기록)만."""
    return [r for r in rows
            if (contents is None or r["content"] in contents)
            and (role is None or r["role"] == role)
            and (gender is None or r["gender"] == gender)
            and (age is None or r["age"] == age)]


def empty_bucket() -> dict:
    return dict.fromkeys(BUCKET_KEYS, 0)


def add_to(bucket: dict, row: dict):
    bucket["jobs"] += 1
    bucket["sheets"] += row["done"]
    bucket["requested"] += row["sheets"]
    bucket["staff_sheets" if row["role"] == "staff" else "visitor_sheets"] += row["done"]
    if row["state"] == "failed":
        bucket["failed"] += 1
    elif row["state"] == "cancelled":
        bucket["cancelled"] += 1


def summarize(rows: list, start: datetime.date, end: datetime.date, genders=(), ages=()) -> dict:
    """대시보드에 쓰는 합계 전부.

    전체, 콘텐츠별(장수 많은 순, 모드별 내역 포함), 날짜별(빈 날도 0), 시간대별(0~23시), 요일별(월~일),
    요일×시간 칸(작업 수·장수), 성별·연령대별(genders/ages 순서, 기록 없음은 key ""로 맨 뒤),
    연령대별 성별, 최근 실패 목록.
    """
    total, contents, days = empty_bucket(), {}, {}
    day = start
    while day <= end:
        days[day.isoformat()] = empty_bucket()
        day += datetime.timedelta(days=1)
    hours = [empty_bucket() for _ in range(24)]
    weekdays = [empty_bucket() for _ in range(7)]
    heat = [[{"jobs": 0, "sheets": 0} for _ in range(24)] for _ in range(7)]
    by_gender = {g: empty_bucket() for g in genders}
    by_age = {a: empty_bucket() for a in ages}
    age_gender = {a: {g: {"jobs": 0, "sheets": 0} for g in genders} for a in ages}

    for row in rows:
        add_to(total, row)
        key = row["content"] or row["title"]
        if key not in contents:
            contents[key] = {"name": row["content"], "title": row["title"], **empty_bucket(), "modes": {}}
        content = contents[key]
        add_to(content, row)
        add_to(content["modes"].setdefault(row["mode"], empty_bucket()), row)
        if row["date"] in days:
            add_to(days[row["date"]], row)
        hour = int(row["time"][11:13])
        weekday = datetime.date.fromisoformat(row["date"]).weekday()
        add_to(hours[hour], row)
        add_to(weekdays[weekday], row)
        heat[weekday][hour]["jobs"] += 1
        heat[weekday][hour]["sheets"] += row["done"]
        add_to(by_gender.setdefault(row["gender"], empty_bucket()), row)
        add_to(by_age.setdefault(row["age"], empty_bucket()), row)
        cell = age_gender.get(row["age"], {}).get(row["gender"])
        if cell is not None:
            cell["jobs"] += 1
            cell["sheets"] += row["done"]

    def ordered(table, order):   # 정해진 순서대로, 그 밖의 값은 뒤에, 기록 없음("")은 맨 뒤
        keys = [k for k in order if k in table]
        keys += sorted(k for k in table if k not in keys and k != "") + ([""] if "" in table else [])
        return [{"key": k, **table[k]} for k in keys]

    for content in contents.values():
        content["modes"] = sorted(({"mode": m, **b} for m, b in content["modes"].items()),
                                  key=lambda m: (-m["sheets"], -m["jobs"], m["mode"]))
    failures = [{"time": r["time"], "content": r["content"], "title": r["title"], "mode": r["mode"],
                 "message": r["message"]} for r in rows if r["state"] == "failed"]
    failures.sort(key=lambda f: f["time"], reverse=True)
    return {
        "from": start.isoformat(), "to": end.isoformat(), "days": (end - start).days + 1, "total": total,
        "by_content": sorted(contents.values(), key=lambda c: (-c["sheets"], -c["jobs"], c["title"])),
        "by_date": [{"date": d, **v} for d, v in days.items()],
        "by_hour": [{"hour": h, **b} for h, b in enumerate(hours)],
        "by_weekday": [{"weekday": w, "label": WEEKDAYS[w], **b} for w, b in enumerate(weekdays)],
        "heat": heat,
        "by_gender": ordered(by_gender, genders),
        "by_age": ordered(by_age, ages),
        "age_gender": [{"age": a, "genders": age_gender[a]} for a in ages],
        "failures": failures[:FAILURE_LIST],
    }


def popular(rows, names, top: int) -> list:
    """names(메뉴 순서) 중 rows 에서 인쇄된 장수가 많은 것 top 개를 [{name, sheets}] 로.
    장수가 같으면 작업 수, 그다음 메뉴 순서. 뽑힌 적 없는 것도 메뉴 순서로 채워 늘 top 개를 낸다."""
    sheets, jobs = dict.fromkeys(names, 0), dict.fromkeys(names, 0)
    for row in rows:
        if row["content"] in sheets and row["done"] > 0:
            sheets[row["content"]] += row["done"]
            jobs[row["content"]] += 1
    order = {name: index for index, name in enumerate(names)}
    ranked = sorted(names, key=lambda name: (-sheets[name], -jobs[name], order[name]))
    return [{"name": name, "sheets": sheets[name]} for name in ranked[:top]]
