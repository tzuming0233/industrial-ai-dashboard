"""사업 일정 조회 API — '일정' 탭·대시보드·상단 알림이 쓴다.

일정 추가·수정·삭제는 AI 채팅의 제안(확인 카드)으로만 들어온다(chat.py). 여기는
조회만 노출하는 얇은 라우터이고, 로직은 repository.py의 '사업 일정' 구역에 있다.
"""

import datetime as _dt

from fastapi import APIRouter, Depends, HTTPException

from backend.app import auth, repository as repo

router = APIRouter(dependencies=[Depends(auth.인증_확인)], prefix="/api/schedule")

# 상단 알림·대시보드에서 "다가오는 일정"으로 보는 범위(오늘 포함 며칠 이내).
다가오는_일수 = 7


@router.get("")
def 일정_목록(
    business_id: int | None = None,
    start: str | None = None,
    end: str | None = None,
    open_only: bool = False,
    manager: str | None = None,
):
    try:
        return repo.사업일정_목록(business_id, start, end, open_only, manager)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.get("/alerts")
def 일정_알림(manager: str | None = None):
    """미완료 일정 중 지연된 것과 앞으로 7일 이내인 것."""
    오늘 = repo.오늘_한국()
    끝 = (오늘 + _dt.timedelta(days=다가오는_일수)).isoformat()
    미완료 = repo.사업일정_목록(끝=끝, 미완료만=True, 담당자=manager)
    return {
        "오늘": 오늘.isoformat(),
        "지연": [s for s in 미완료 if s["상태"] == "지연"],
        "다가오는": [s for s in 미완료 if s["상태"] in ("오늘", "예정")],
    }


@router.get("/standard/{business_id}")
def 표준_일정(business_id: int):
    try:
        return repo.표준_일정_계산(business_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
