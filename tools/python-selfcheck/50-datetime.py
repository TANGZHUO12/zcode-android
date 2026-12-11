# 50 日期时间：datetime、time、calendar、时区。

import calendar
import zoneinfo

section("日期时间")


@check("日期和时间的计算、格式化")
def datetime_basic():
    moment = datetime.datetime(2026, 1, 2, 3, 4, 5)
    eq(moment.isoformat(), "2026-01-02T03:04:05")
    eq(str(moment.date()), "2026-01-02")
    eq(str(moment.time()), "03:04:05")
    eq((moment + datetime.timedelta(days=1, hours=2)).isoformat(), "2026-01-03T05:04:05")
    eq(datetime.datetime.fromisoformat("2026-01-02T03:04:05+08:00").utcoffset(), datetime.timedelta(hours=8))
    eq(datetime.datetime.fromisoformat("2026-01-02"), datetime.datetime(2026, 1, 2))
    eq(datetime.date(2026, 1, 1).weekday(), 3)            # 星期四
    eq(datetime.date(1970, 1, 1).weekday(), 3)
    eq(str(datetime.timedelta(days=1, seconds=3661)), "1 day, 1:01:01")
    eq(datetime.timedelta(days=1, seconds=3661).total_seconds(), 90061)
    eq(datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc).timestamp(), 0.0)
    eq(datetime.datetime.fromtimestamp(0, datetime.timezone.utc), datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc))
    eq(datetime.datetime.fromtimestamp(1_800_000_000, datetime.timezone.utc).isoformat(), "2027-01-15T08:00:00+00:00")
    eq(moment.strftime("%Y-%m-%d %H:%M:%S"), "2026-01-02 03:04:05")
    eq(datetime.datetime.strptime("2026-01-02 03:04:05", "%Y-%m-%d %H:%M:%S"), moment)
    eq(datetime.datetime.strptime("2026-01-02T03:04:05+0800", "%Y-%m-%dT%H:%M:%S%z").utcoffset(), datetime.timedelta(hours=8))
    eq(tuple(datetime.date(2026, 1, 5).isocalendar()), (2026, 2, 1))   # 2026-01-05 是周一，第 2 周
    eq(moment.replace(month=3).month, 3)
    eq(datetime.date(2024, 2, 28) + datetime.timedelta(days=1), datetime.date(2024, 2, 29))
    eq(datetime.UTC.utcoffset(None), datetime.timedelta(0))
    ok(datetime.datetime.now(datetime.UTC).year >= 2026)


@check("时区")
def datetime_zones():
    shanghai = zoneinfo.ZoneInfo("Asia/Shanghai")
    new_york = zoneinfo.ZoneInfo("America/New_York")
    eq(datetime.datetime(2026, 1, 1, tzinfo=shanghai).utcoffset(), datetime.timedelta(hours=8))
    eq(datetime.datetime(2026, 1, 1, tzinfo=new_york).utcoffset(), datetime.timedelta(hours=-5))
    eq(datetime.datetime(2026, 7, 1, tzinfo=new_york).utcoffset(), datetime.timedelta(hours=-4))   # 夏令时
    moved = datetime.datetime(2026, 1, 1, 12, tzinfo=shanghai).astimezone(new_york)
    eq(moved.isoformat(), "2025-12-31T23:00:00-05:00")
    ok(len(zoneinfo.available_timezones()) > 100)
    eq(zoneinfo.ZoneInfo("UTC").key, "UTC")


@check("日历和时间模块")
def datetime_calendar():
    eq(calendar.isleap(2024), True)
    eq(calendar.isleap(2023), False)
    eq(calendar.monthrange(2026, 2), (calendar.SUNDAY, 28))
    eq(calendar.leapdays(2020, 2024), 1)
    eq(calendar.weekday(2026, 12, 11), 4)                 # 星期五
    eq(calendar.timegm((2026, 1, 1, 0, 0, 0, 3, 1, 0)), 1767225600)
    eq(time.gmtime(0).tm_year, 1970)
    eq(time.strftime("%Y-%m-%d", time.gmtime(0)), "1970-01-01")
    eq(time.strptime("2026-01-02", "%Y-%m-%d").tm_yday, 2)
    raises(ValueError, lambda: time.strptime("x", "%Y"))
    ok(time.perf_counter() > 0 and time.monotonic_ns() > 0)
    ok(time.clock_gettime(time.CLOCK_MONOTONIC) > 0)
    began = time.monotonic()
    time.sleep(0.02)
    ok(time.monotonic() - began >= 0.02)
    ok(time.get_clock_info("monotonic").monotonic)
