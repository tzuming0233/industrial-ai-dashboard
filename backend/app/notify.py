"""일정 알림 메일 — 평일 아침 지연·7일 이내 일정을 담당자에게 요약해 보낸다.

서버 환경변수에 SMTP 설정(SMTP_HOST 등)이 없으면 발송 기능은 꺼진 채로 두고, 계정별
메일 주소·범위 설정만 저장된다. 같은 날 같은 계정에 두 번 보내지 않도록 발송 전에
repository의 메일발송로그에 자리를 먼저 잡는다(서버 재시작·여러 프로세스 대비).

환경변수
- SMTP_HOST, SMTP_PORT(기본 587), SMTP_USER, SMTP_PASSWORD
- SMTP_FROM(기본 SMTP_USER), SMTP_SECURITY: starttls(기본) | ssl | none
- DIGEST_HOUR: 한국시간 몇 시 이후에 보낼지(기본 8)
- APP_URL: 메일 본문에 넣을 앱 주소(선택)
"""

import asyncio
import datetime as _dt
import html
import logging
import os
import smtplib
from email.message import EmailMessage

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend.app import auth, repository as repo

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/notify")

다가오는_일수 = 7
_점검_간격초 = 10 * 60
_일일_요약 = "일정요약"


def SMTP_설정() -> dict | None:
    호스트 = os.environ.get("SMTP_HOST", "").strip()
    if not 호스트:
        return None
    사용자 = os.environ.get("SMTP_USER", "").strip()
    return {
        "호스트": 호스트,
        "포트": int(os.environ.get("SMTP_PORT", "587")),
        "사용자": 사용자,
        "비밀번호": os.environ.get("SMTP_PASSWORD", ""),
        "보내는이": os.environ.get("SMTP_FROM", "").strip() or 사용자,
        "보안": os.environ.get("SMTP_SECURITY", "starttls").strip().lower(),
    }


def 발송_시각() -> int:
    try:
        return min(max(int(os.environ.get("DIGEST_HOUR", "8")), 0), 23)
    except ValueError:
        return 8


def 메일_보내기(받는이: str, 제목: str, 본문: str, html_본문: str | None = None) -> None:
    설정 = SMTP_설정()
    if 설정 is None:
        raise RuntimeError("서버에 메일 발송 설정(SMTP)이 없습니다.")
    메시지 = EmailMessage()
    메시지["Subject"] = 제목
    메시지["From"] = 설정["보내는이"]
    메시지["To"] = 받는이
    메시지.set_content(본문)
    if html_본문:
        메시지.add_alternative(html_본문, subtype="html")
    if 설정["보안"] == "ssl":
        서버 = smtplib.SMTP_SSL(설정["호스트"], 설정["포트"], timeout=20)
    else:
        서버 = smtplib.SMTP(설정["호스트"], 설정["포트"], timeout=20)
    with 서버:
        if 설정["보안"] == "starttls":
            서버.starttls()
        if 설정["사용자"]:
            서버.login(설정["사용자"], 설정["비밀번호"])
        서버.send_message(메시지)


def _디데이(s: dict) -> str:
    d = s["D_day"]
    return "오늘" if d == 0 else (f"D-{d}" if d > 0 else f"{-d}일 지남")


def 일정_요약_만들기(계정: dict, 오늘: _dt.date) -> tuple[str, str, str] | None:
    """(제목, 텍스트 본문, HTML 본문). 알릴 일정이 없으면 None — 빈 메일은 보내지 않는다."""
    끝 = (오늘 + _dt.timedelta(days=다가오는_일수)).isoformat()
    담당자 = None if 계정.get("일정알림_범위") == "팀 전체" else 계정["이름"]
    미완료 = repo.사업일정_목록(끝=끝, 미완료만=True, 담당자=담당자)
    지연 = [s for s in 미완료 if s["상태"] == "지연"]
    다가오는 = [s for s in 미완료 if s["상태"] != "지연"]
    if not 지연 and not 다가오는:
        return None

    범위_설명 = "팀 전체" if 담당자 is None else f"{계정['이름']}님 담당"
    제목 = f"[사업 일정] 지연 {len(지연)}건 · 7일 이내 {len(다가오는)}건 ({오늘.month}/{오늘.day})"
    앱_주소 = os.environ.get("APP_URL", "").strip()

    줄들 = [f"{오늘.isoformat()} 기준 {범위_설명} 일정입니다.", ""]
    for 제목_구역, 목록 in (("지연", 지연), ("7일 이내", 다가오는)):
        if not 목록:
            continue
        줄들.append(f"■ {제목_구역} {len(목록)}건")
        for s in 목록:
            줄들.append(f"  - {s['예정일']} ({_디데이(s)}) {s['일정명']} · {s['사업명']} · {s['담당자'] or '-'}")
        줄들.append("")
    줄들.append("완료 처리나 일정 변경은 앱의 AI 채팅에 말하면 확인 후 반영됩니다.")
    if 앱_주소:
        줄들.append(앱_주소)
    텍스트 = "\n".join(줄들)

    def 표(목록: list[dict], 색: str) -> str:
        행 = "".join(
            f"<tr><td style='padding:4px 10px;white-space:nowrap'>{html.escape(s['예정일'])}</td>"
            f"<td style='padding:4px 10px;color:{색};font-weight:600;white-space:nowrap'>{_디데이(s)}</td>"
            f"<td style='padding:4px 10px;font-weight:600'>{html.escape(s['일정명'])}</td>"
            f"<td style='padding:4px 10px'>{html.escape(s['사업명'])}</td>"
            f"<td style='padding:4px 10px;white-space:nowrap'>{html.escape(s['담당자'] or '-')}</td></tr>"
            for s in 목록
        )
        return f"<table style='border-collapse:collapse;font-size:13px'>{행}</table>"

    구역들 = []
    if 지연:
        구역들.append(f"<h3 style='color:#d93b3e;margin:16px 0 6px'>지연 {len(지연)}건</h3>{표(지연, '#d93b3e')}")
    if 다가오는:
        구역들.append(f"<h3 style='color:#1478d6;margin:16px 0 6px'>7일 이내 {len(다가오는)}건</h3>{표(다가오는, '#1478d6')}")
    링크 = f"<p><a href='{html.escape(앱_주소)}'>사업 통합관리 열기</a></p>" if 앱_주소 else ""
    html_본문 = (
        "<div style='font-family:Pretendard,\"Malgun Gothic\",sans-serif;color:#1d2129'>"
        f"<p>{오늘.isoformat()} 기준 {html.escape(범위_설명)} 일정입니다.</p>"
        + "".join(구역들)
        + "<p style='color:#8c8c8c;font-size:12px;margin-top:18px'>완료 처리나 일정 변경은 앱의 AI 채팅에 말하면 확인 후 반영됩니다.</p>"
        + 링크
        + "</div>"
    )
    return 제목, 텍스트, html_본문


def 일일_요약_발송(오늘: _dt.date | None = None) -> dict:
    """메일 주소가 있는 모든 계정에 오늘 치 요약을 (아직 안 보냈다면) 보낸다."""
    오늘 = 오늘 or repo.오늘_한국()
    결과 = {"발송": 0, "건너뜀": 0, "실패": 0}
    for 계정 in repo.메일받는_계정_목록():
        내용 = 일정_요약_만들기(계정, 오늘)
        if 내용 is None or not repo.메일발송_선점(계정["id"], 오늘.isoformat(), _일일_요약):
            결과["건너뜀"] += 1
            continue
        try:
            메일_보내기(계정["이메일"], *내용)
            repo.메일발송_결과_기록(계정["id"], 오늘.isoformat(), _일일_요약, "성공")
            결과["발송"] += 1
        except Exception as e:  # noqa: BLE001 — 한 사람 실패가 나머지 발송을 막지 않게
            logger.exception("일정 요약 메일 발송 실패: 계정 %s", 계정["id"])
            repo.메일발송_결과_기록(계정["id"], 오늘.isoformat(), _일일_요약, f"실패: {e}"[:300])
            결과["실패"] += 1
    return 결과


def 지금_보낼_때인가(지금: _dt.datetime) -> bool:
    """평일, 발송 시각 이후."""
    return 지금.weekday() < 5 and 지금.hour >= 발송_시각()


async def 알림_루프() -> None:
    """서버가 떠 있는 동안 10분마다 '보낼 때인가'를 확인한다. 실제 중복 방지는 발송 로그가 한다."""
    while True:
        try:
            if SMTP_설정() and 지금_보낼_때인가(_dt.datetime.now(repo._한국시간)):
                결과 = await asyncio.to_thread(일일_요약_발송)
                if 결과["발송"] or 결과["실패"]:
                    logger.info("일정 요약 메일: %s", 결과)
        except Exception:  # noqa: BLE001 — 루프가 죽으면 이후 알림이 전부 멈춘다
            logger.exception("일정 알림 루프 오류")
        await asyncio.sleep(_점검_간격초)


# ---------------- 내 알림 설정 API ----------------


class 알림설정_요청(BaseModel):
    이메일: str = ""
    범위: str = "내 담당"


def _설정_응답(계정: dict) -> dict:
    return {
        "이메일": 계정.get("이메일") or "",
        "범위": 계정.get("일정알림_범위") or "내 담당",
        "범위_옵션": repo.일정알림_범위_옵션,
        "발송_가능": SMTP_설정() is not None,
        "발송_시각": 발송_시각(),
    }


@router.get("/settings")
def 내_알림설정(사용자: dict = Depends(auth.현재_사용자)):
    계정 = repo.계정_단건조회(사용자["id"])
    if 계정 is None:
        raise HTTPException(status_code=404, detail="계정을 찾을 수 없습니다.")
    return _설정_응답(계정)


@router.put("/settings")
def 내_알림설정_저장(요청: 알림설정_요청, 사용자: dict = Depends(auth.현재_사용자)):
    try:
        repo.계정_알림설정_저장(사용자["id"], 요청.이메일, 요청.범위)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return _설정_응답(repo.계정_단건조회(사용자["id"]))


@router.post("/test")
def 테스트_메일(사용자: dict = Depends(auth.현재_사용자)):
    """지금 내 설정대로 요약 메일을 한 통 보낸다(발송 기록에는 남기지 않음 — 아침 메일은 그대로 간다)."""
    if SMTP_설정() is None:
        raise HTTPException(status_code=422, detail="서버에 메일 발송 설정(SMTP)이 아직 없습니다.")
    계정 = repo.계정_단건조회(사용자["id"])
    if not 계정 or not 계정.get("이메일"):
        raise HTTPException(status_code=422, detail="먼저 받을 이메일 주소를 저장해 주세요.")
    내용 = 일정_요약_만들기(계정, repo.오늘_한국())
    if 내용 is None:
        내용 = (
            "[사업 일정] 테스트 메일",
            "지금은 지연되었거나 7일 안에 다가오는 일정이 없습니다. 알림 메일 설정이 정상입니다.",
            None,
        )
    try:
        메일_보내기(계정["이메일"], *내용)
    except Exception as e:  # noqa: BLE001
        logger.exception("테스트 메일 발송 실패")
        raise HTTPException(status_code=502, detail=f"메일을 보내지 못했습니다: {e}")
    return {"ok": True, "받는이": 계정["이메일"]}
