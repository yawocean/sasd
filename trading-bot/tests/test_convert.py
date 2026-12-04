from sweep_shift.bars import load_csv
from sweep_shift.convert import convert, sniff


def _duka_rows(start_utc_hour=13, n=10, fmt="{:02d}.03.2025 {:02d}:{:02d}:00.000", suffix=""):
    rows = []
    for k in range(n):
        p = 20100 + k
        rows.append(f"{fmt.format(4, start_utc_hour, k)}{suffix},{p},{p + 2},{p - 1},{p + 1},5.5")
    return rows


def test_dukascopy_gmt_export_to_5m(tmp_path):
    f = tmp_path / "duka.csv"
    filler = "04.03.2025 13:10:00.000,20111,20111,20111,20111,0"
    f.write_text("Gmt time,Open,High,Low,Close,Volume\n" + "\n".join(_duka_rows() + [filler]) + "\n")
    assert sniff(f) == "dukascopy"
    out = tmp_path / "out.csv"
    n_in, n_out = convert([f], out)
    assert (n_in, n_out) == (10, 2)                 # filler candle dropped
    bars = load_csv(out)
    assert bars[0].ts.strftime("%Y-%m-%d %H:%M %z") == "2025-03-04 08:00 -0500"   # 13:00 GMT = 08:00 EST
    assert (bars[0].open, bars[0].high, bars[0].low, bars[0].close) == (20100, 20106, 20099, 20105)
    assert bars[1].ts.minute == 5 and bars[1].close == 20110


def test_dukascopy_local_time_with_offset(tmp_path):
    f = tmp_path / "duka_local.csv"
    f.write_text("Local time,Open,High,Low,Close,Volume\n"
                 + "\n".join(_duka_rows(start_utc_hour=14, n=5, suffix=" GMT+0100")) + "\n")
    out = tmp_path / "out.csv"
    convert([f], out)
    assert load_csv(out)[0].ts.strftime("%H:%M") == "08:00"


def test_histdata_fixed_est_and_merge(tmp_path):
    winter = tmp_path / "jan.csv"
    summer = tmp_path / "jul.csv"
    winter.write_text("20250304 080000;100;101;99;100.5;0\n20250304 080100;100.5;102;100;101;0\n")
    summer.write_text("20250701 080000;200;201;199;200.5;0\n")
    assert sniff(winter) == "histdata"
    out = tmp_path / "out.csv"
    n_in, n_out = convert([winter, summer, winter], out)    # duplicates collapse
    assert (n_in, n_out) == (3, 2)
    bars = load_csv(out)
    assert bars[0].ts.strftime("%m-%d %H:%M") == "03-04 08:00" and bars[0].high == 102
    # default: file clock is New York time with daylight saving
    assert bars[1].ts.strftime("%m-%d %H:%M %z") == "07-01 08:00 -0400"
    convert([summer], out, histdata_tz="EST")          # fixed UTC-5 clock option
    assert load_csv(out)[0].ts.strftime("%m-%d %H:%M %z") == "07-01 09:00 -0400"
