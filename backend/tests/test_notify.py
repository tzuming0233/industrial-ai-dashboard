import datetime as _dt

import pytest

from backend.app import notify, repository as repo


def _사업(담당자="김담당"):
    return repo.사업현황_행_추가(
        {"업체명": "알림기업", "용역명": "알림용역", "시작일": "2026-01-01", "종료일": "2026-12-31", "담당자": 담당자},
        작성자="테스트",
    )


def _계정(이름, 이메일="", 범위="내 담당"):
    계정_id = repo.계정_생성(이름, "해시")
    if 이메일:
        repo.계정_알림설정_저장(계정_id, 이메일, 범위)
    return 계정_id


@pytest.fixture()
def 보낸메일(monkeypatch):
    목록 = []
    monkeypatch.setattr(notify, "메일_보내기", lambda 받는이, 제목, 본문, html_본문=None: 목록.append((받는이, 제목, 본문)))
    monkeypatch.setattr(repo, "오늘_한국", lambda: _dt.date(2026, 4, 10))
    return 목록


def test_알림설정_검증(temp_db):
    계정_id = _계정("설정A")
    with pytest.raises(ValueError):
        repo.계정_알림설정_저장(계정_id, "메일아님", "내 담당")
    with pytest.raises(ValueError):
        repo.계정_알림설정_저장(계정_id, "a@b.com", "아무나")
    repo.계정_알림설정_저장(계정_id, " a@b.com ", "팀 전체")
    assert repo.계정_단건조회(계정_id)["이메일"] == "a@b.com"
    assert [a["id"] for a in repo.메일받는_계정_목록()] == [계정_id]
    repo.계정_알림설정_저장(계정_id, "", "내 담당")
    assert repo.메일받는_계정_목록() == []


def test_일일_요약_담당자별_발송과_중복방지(temp_db, 보낸메일):
    사업_id = _사업(담당자="김담당")
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "지연건", "예정일": "2026-04-01"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "다가오는건", "예정일": "2026-04-14"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "먼건", "예정일": "2026-06-01"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "남의건", "예정일": "2026-04-12", "담당자": "박다른"})
    _계정("김담당", "kim@example.com")
    _계정("팀장", "lead@example.com", "팀 전체")
    _계정("한가함", "free@example.com")  # 담당 일정이 없으면 빈 메일을 보내지 않는다
    _계정("메일없음")

    결과 = notify.일일_요약_발송()
    assert 결과 == {"발송": 2, "건너뜀": 1, "실패": 0}  # 메일없음 계정은 대상에서 아예 빠진다
    받은 = {받는이: 본문 for 받는이, _, 본문 in 보낸메일}
    assert set(받은) == {"kim@example.com", "lead@example.com"}
    assert "지연건" in 받은["kim@example.com"] and "다가오는건" in 받은["kim@example.com"]
    assert "먼건" not in 받은["kim@example.com"] and "남의건" not in 받은["kim@example.com"]
    assert "남의건" in 받은["lead@example.com"]
    제목 = next(t for 받는이, t, _ in 보낸메일 if 받는이 == "kim@example.com")
    assert "지연 1건" in 제목 and "7일 이내 1건" in 제목

    # 같은 날 다시 돌아도 또 보내지 않는다
    assert notify.일일_요약_발송()["발송"] == 0
    assert len(보낸메일) == 2


def test_발송_실패는_기록되고_다른_계정은_계속(temp_db, monkeypatch):
    monkeypatch.setattr(repo, "오늘_한국", lambda: _dt.date(2026, 4, 10))
    사업_id = _사업(담당자="팀원")
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "지연건", "예정일": "2026-04-01"})
    _계정("팀원", "bad@example.com")
    _계정("팀장", "lead@example.com", "팀 전체")
    보낸 = []

    def 가짜(받는이, *a, **k):
        if 받는이 == "bad@example.com":
            raise OSError("연결 거부")
        보낸.append(받는이)

    monkeypatch.setattr(notify, "메일_보내기", 가짜)
    assert notify.일일_요약_발송() == {"발송": 1, "건너뜀": 0, "실패": 1}
    assert 보낸 == ["lead@example.com"]


def test_보낼_때_판단(monkeypatch):
    monkeypatch.setenv("DIGEST_HOUR", "8")
    assert notify.지금_보낼_때인가(_dt.datetime(2026, 4, 10, 8, 5))  # 금요일
    assert not notify.지금_보낼_때인가(_dt.datetime(2026, 4, 10, 7, 59))
    assert not notify.지금_보낼_때인가(_dt.datetime(2026, 4, 11, 9, 0))  # 토요일


def _로그인(client, 이름="알림테스터"):
    client.post("/api/signup", json={"이름": 이름, "비밀번호": "pw-12345678"})


def test_API_알림설정(client, monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    _로그인(client)
    r = client.get("/api/notify/settings")
    assert r.status_code == 200
    assert r.json()["이메일"] == "" and r.json()["발송_가능"] is False
    r = client.put("/api/notify/settings", json={"이메일": "me@example.com", "범위": "팀 전체"})
    assert r.status_code == 200 and r.json()["범위"] == "팀 전체"
    assert client.put("/api/notify/settings", json={"이메일": "x", "범위": "내 담당"}).status_code == 422
    # SMTP가 없으면 테스트 메일은 사유와 함께 거절
    r = client.post("/api/notify/test")
    assert r.status_code == 422 and "SMTP" in r.json()["detail"]


def test_API_테스트메일(client, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "smtp.example.com")
    보낸 = []
    monkeypatch.setattr(notify, "메일_보내기", lambda 받는이, 제목, 본문, html_본문=None: 보낸.append((받는이, 제목)))
    _로그인(client, "메일테스터")
    assert client.post("/api/notify/test").status_code == 422  # 주소 미등록
    client.put("/api/notify/settings", json={"이메일": "me@example.com", "범위": "내 담당"})
    r = client.post("/api/notify/test")
    assert r.status_code == 200
    assert 보낸 == [("me@example.com", "[사업 일정] 테스트 메일")]


def test_API_알림설정_인증_필요(client):
    assert client.get("/api/notify/settings").status_code == 401
