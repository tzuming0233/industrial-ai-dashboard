import datetime as _dt

import pytest

import ai_agent
from backend.app import chat, repository as repo


def _사업(업체명="일정기업", 시작일="2026-03-01", 종료일="2026-11-30", 담당자="김담당"):
    return repo.사업현황_행_추가(
        {"업체명": 업체명, "용역명": "일정용역", "시작일": 시작일, "종료일": 종료일, "담당자": 담당자},
        작성자="테스트",
    )


def _오늘_고정(monkeypatch, 날짜: str):
    monkeypatch.setattr(repo, "오늘_한국", lambda: _dt.date.fromisoformat(날짜))


def test_날짜_정규화_여러_형식():
    assert repo._날짜_정규화("2026.3.5") == "2026-03-05"
    assert repo._날짜_정규화("2026/03/05") == "2026-03-05"
    assert repo._날짜_정규화("2026년 3월 5일") == "2026-03-05"
    assert repo._날짜_정규화("") is None
    with pytest.raises(ValueError):
        repo._날짜_정규화("다음주쯤")


def test_일정_추가_조회_상태와_담당자_대체(temp_db, monkeypatch):
    _오늘_고정(monkeypatch, "2026-04-10")
    사업_id = _사업()
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "착수보고", "분류": "계약·착수", "예정일": "2026-04-01"}, "테스트")
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "오늘 일정", "분류": "기타", "예정일": "2026-04-10"}, "테스트")
    repo.사업일정_추가(
        {"사업_id": 사업_id, "일정명": "정산 서류 제출", "분류": "정산·종료", "예정일": "2026-12-14", "담당자": "박정산"},
        "테스트",
    )
    목록 = repo.사업일정_목록()
    assert [s["일정명"] for s in 목록] == ["착수보고", "오늘 일정", "정산 서류 제출"]
    assert [s["상태"] for s in 목록] == ["지연", "오늘", "예정"]
    assert 목록[0]["D_day"] == -9
    # 일정 담당자가 비어 있으면 사업 담당자로 본다
    assert 목록[0]["담당자"] == "김담당"
    assert 목록[2]["담당자"] == "박정산"
    assert 목록[0]["사업명"] == "일정기업 · 일정용역"
    # 담당자 필터는 대체된 담당자 기준
    assert {s["일정명"] for s in repo.사업일정_목록(담당자="김담당")} == {"착수보고", "오늘 일정"}


def test_일정_수정_완료처리와_이력(temp_db, monkeypatch):
    _오늘_고정(monkeypatch, "2026-04-10")
    사업_id = _사업()
    일정_id = repo.사업일정_추가({"사업_id": 사업_id, "일정명": "착수보고", "예정일": "2026-04-01"}, "테스트")
    repo.사업일정_수정(일정_id, {"완료일": "2026.4.2"}, "테스트")
    항목 = repo.사업일정_목록()[0]
    assert 항목["완료일"] == "2026-04-02"
    assert 항목["상태"] == "완료"
    # 완료 취소
    repo.사업일정_수정(일정_id, {"완료일": ""}, "테스트")
    assert repo.사업일정_목록()[0]["상태"] == "지연"
    이력 = repo.전체_이력_불러오기()
    assert (이력["유형"] == "일정").sum() == 3  # 추가 1 + 수정 2


def test_일정_추가_검증(temp_db):
    사업_id = _사업()
    with pytest.raises(ValueError):
        repo.사업일정_추가({"사업_id": 9999, "일정명": "x", "예정일": "2026-01-01"})
    with pytest.raises(ValueError):
        repo.사업일정_추가({"사업_id": 사업_id, "일정명": "x", "예정일": "언젠가"})
    일정_id = repo.사업일정_추가({"사업_id": 사업_id, "일정명": "x", "분류": "엉뚱한분류", "예정일": "2026-01-01"})
    assert repo.사업일정_단건조회(일정_id)["분류"] == "기타"
    with pytest.raises(ValueError):
        repo.사업일정_수정(일정_id, {"예정일": ""})


def test_표준_일정_계산_중복_제외(temp_db):
    사업_id = _사업(시작일="2026-03-02", 종료일="2026-11-30")
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "착수보고", "예정일": "2026-03-20"})
    결과 = repo.표준_일정_계산(사업_id)
    이름별 = {s["일정명"]: s["예정일"] for s in 결과["제안_일정"]}
    assert "착수보고" not in 이름별
    assert 이름별["착수계 제출"] == "2026-03-09"
    assert 이름별["정산 서류 제출"] == "2026-12-14"
    assert any("착수보고" in x for x in 결과["건너뜀"])


def test_표준_일정_날짜_없으면_건너뜀(temp_db):
    사업_id = _사업(시작일=None, 종료일="2026-11-30")
    결과 = repo.표준_일정_계산(사업_id)
    assert {s["분류"] for s in 결과["제안_일정"]} == {"정산·종료"}


def test_제안_요약과_반영_일정_추가(temp_db):
    사업_id = _사업()
    제안 = {
        "유형": "propose_add_schedule",
        "인자": {"일정목록": [
            {"사업_id": 사업_id, "일정명": "제안서 제출 마감", "분류": "제안·입찰", "예정일": "2026-02-20", "근거": "공고문 5쪽"},
        ]},
    }
    요약 = chat._제안_요약(제안, repo.사업현황_불러오기())
    assert 요약["행"][0]["사업"].startswith("일정기업")
    assert 요약["행"][0]["근거"] == "공고문 5쪽"
    chat._제안_반영(제안, repo.사업현황_불러오기(), 작성자="테스트")
    assert repo.사업일정_목록()[0]["일정명"] == "제안서 제출 마감"


def test_제안_반영_일정_추가는_하나라도_틀리면_아무것도_안_넣음(temp_db):
    사업_id = _사업()
    제안 = {
        "유형": "propose_add_schedule",
        "인자": {"일정목록": [
            {"사업_id": 사업_id, "일정명": "정상", "예정일": "2026-02-20"},
            {"사업_id": 사업_id, "일정명": "잘못된 날짜", "예정일": "모름"},
        ]},
    }
    with pytest.raises(ValueError):
        chat._제안_반영(제안, repo.사업현황_불러오기(), 작성자="테스트")
    assert repo.사업일정_목록() == []


def test_제안_요약과_반영_일정_수정_삭제(temp_db):
    사업_id = _사업()
    일정_id = repo.사업일정_추가({"사업_id": 사업_id, "일정명": "착수보고", "예정일": "2026-04-01"})
    수정 = {"유형": "propose_update_schedule", "인자": {"변경목록": [{"일정_id": 일정_id, "예정일": "2026-04-15"}]}}
    요약 = chat._제안_요약(수정, repo.사업현황_불러오기())
    assert "2026-04-01 → 2026-04-15" in 요약["행"][0]["변경"]
    chat._제안_반영(수정, repo.사업현황_불러오기(), 작성자="테스트")
    assert repo.사업일정_단건조회(일정_id)["예정일"] == "2026-04-15"

    삭제 = {"유형": "propose_delete_schedule", "인자": {"일정_id_목록": [일정_id]}}
    assert chat._제안_요약(삭제, repo.사업현황_불러오기())["행"][0]["일정명"] == "착수보고"
    chat._제안_반영(삭제, repo.사업현황_불러오기(), 작성자="테스트")
    assert repo.사업일정_목록() == []


def test_제안_요약_없는_사업_오류(temp_db):
    제안 = {"유형": "propose_add_schedule", "인자": {"일정목록": [{"사업_id": 777, "일정명": "x", "예정일": "2026-01-01"}]}}
    assert "오류" in chat._제안_요약(제안, repo.사업현황_불러오기())


def test_AI_도구_인자_변환과_검증(temp_db):
    사업_id = _사업()
    인자 = ai_agent._도구_인자_한글화(
        "propose_add_schedule",
        {"items": [{"business_id": 사업_id, "name": "착수보고", "category": "계약·착수", "due_date": "2026-04-01"}]},
    )
    assert 인자 == {"일정목록": [{"사업_id": 사업_id, "일정명": "착수보고", "분류": "계약·착수", "예정일": "2026-04-01"}]}
    결과, 실패 = ai_agent._도구_실행_안전("propose_add_schedule", 인자)
    assert not 실패
    # 잘못된 날짜는 모델에게 오류로 돌려준다
    _, 실패 = ai_agent._도구_실행_안전(
        "propose_add_schedule", {"일정목록": [{"사업_id": 사업_id, "일정명": "x", "예정일": "다음주"}]}
    )
    assert 실패
    # 없는 일정 수정 제안도 오류
    _, 실패 = ai_agent._도구_실행_안전("propose_update_schedule", {"변경목록": [{"일정_id": 999, "예정일": "2026-01-01"}]})
    assert 실패
    assert "propose_add_schedule" in ai_agent.제안_도구명들


def test_AI_query_schedule(temp_db):
    사업_id = _사업()
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "착수보고", "예정일": "2026-04-01"})
    인자 = ai_agent._도구_인자_한글화("query_schedule", {"business_id": 사업_id, "open_only": True})
    결과 = ai_agent._도구_실행("query_schedule", 인자)
    assert 결과[0]["일정명"] == "착수보고"
    assert "상태" in 결과[0] and "D_day" in 결과[0]


def test_시스템_프롬프트에_오늘_날짜(temp_db):
    블록들 = ai_agent._시스템_프롬프트_구성()
    assert 블록들[-1]["text"].startswith("[오늘은 ")


def _로그인(client):
    client.post("/api/signup", json={"이름": "일정테스터", "비밀번호": "pw-12345678"})
    r = client.post("/api/login", json={"이름": "일정테스터", "비밀번호": "pw-12345678"})
    assert r.status_code == 200, r.text


def test_API_일정_목록과_알림(client, monkeypatch):
    _오늘_고정(monkeypatch, "2026-04-10")
    _로그인(client)
    사업_id = _사업()
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "지연건", "예정일": "2026-04-01"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "다가오는건", "예정일": "2026-04-15"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "먼건", "예정일": "2026-06-01"})
    repo.사업일정_추가({"사업_id": 사업_id, "일정명": "완료건", "예정일": "2026-04-05", "완료일": "2026-04-05"})

    r = client.get("/api/schedule")
    assert r.status_code == 200
    assert len(r.json()) == 4

    r = client.get("/api/schedule/alerts")
    본문 = r.json()
    assert [s["일정명"] for s in 본문["지연"]] == ["지연건"]
    assert [s["일정명"] for s in 본문["다가오는"]] == ["다가오는건"]

    r = client.get(f"/api/schedule/standard/{사업_id}")
    assert r.status_code == 200 and r.json()["제안_일정"]
    assert client.get("/api/schedule/standard/9999").status_code == 404
    assert client.get("/api/schedule?start=엉뚱").status_code == 422


def test_API_일정_인증_필요(client):
    assert client.get("/api/schedule").status_code == 401
