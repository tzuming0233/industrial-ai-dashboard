"""AI 채팅 — 대화 CRUD + SSE 스트리밍 + 제안(추가/수정/삭제) 적용·취소.

app.py(Streamlit)의 AI 채팅 탭과 완전히 같은 ai_agent/repository 로직을 쓴다. 다만 여기서는:
- 블로킹 질의하기() 대신 스트리밍 질의하기_스트림()을 쓰고,
- 확인 대기 중인 제안(pending_action)을 Streamlit의 session_state 대신 프로세스 메모리
  (_대기중_제안)에 대화_id로 키를 걸어 보관한다. 서버가 --workers 1로 단일 프로세스라
  세션별 상태가 섞이지 않는다(session_state와 동등한 보장 수준). 서버 재시작 시 미확인
  제안이 사라지는 것도 기존 Streamlit이 앱 재시작 시 session_state를 잃는 것과 동일한 특성.
- 더블클릭/재연결에도 안전하도록 제안마다 action_token(uuid4)을 발급해, 이미 처리된
  토큰으로 다시 적용/취소를 눌러도 에러 없이 무시한다(idempotent).
"""

import datetime as _dt
import io
import json
import shutil
import uuid

import numpy as np
import pandas as pd
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

import ai_agent
from backend.app import auth, projects, repository as repo
from backend.app.files import (
    _업로드_원본_읽기, _docx_텍스트_추출, _hwp_텍스트_추출, _hwpx_텍스트_추출,
    _pptx_텍스트_추출, _LLM_매핑_적용, _제안_추가행들, _파일버퍼,
)

router = APIRouter(dependencies=[Depends(auth.인증_확인)])

# 대화_id -> {"제안": {...}, "token": "..."} — 확인 대기 중인 제안(서버 메모리, session_state 대체).
_대기중_제안: dict[int, dict] = {}


def _df_레코드(df: pd.DataFrame) -> list[dict]:
    # astype(object) 없이 .where(notna, None)만 쓰면 NULL 섞인 정수 컬럼(float64로 읽힘)에서
    # 대입한 None이 다시 NaN으로 되돌아가 json.dumps가 500을 낸다.
    return df.astype(object).where(df.notna(), None).to_dict("records")


def _사업_라벨_맵(전체_df: pd.DataFrame) -> dict[int, str]:
    라벨_맵: dict[int, str] = {}
    if "id" not in 전체_df.columns:
        return 라벨_맵
    for _, 행 in 전체_df.iterrows():
        try:
            sid = int(행["id"])
        except (TypeError, ValueError):
            continue
        라벨_맵[sid] = f"{행.get('업체명', '') or ''} · {행.get('용역명', '') or ''}".strip(" ·")
    return 라벨_맵


def _프로젝트_컨텍스트(연결된_사업_id: int | None, 전체_df: pd.DataFrame) -> str:
    if not 연결된_사업_id or "id" not in 전체_df.columns:
        return ""
    행목록 = 전체_df[전체_df["id"] == 연결된_사업_id]
    if 행목록.empty:
        return ""
    r = 행목록.iloc[0]
    return (
        "[이 대화는 다음 사업에 연결되어 있습니다 — "
        f"업체명: {r.get('업체명', '')}, 용역명: {r.get('용역명', '')}, "
        f"사업구분: {r.get('사업구분', '')}, 기간: {r.get('시작일', '')}~{r.get('종료일', '')}, "
        f"계약금액: {r.get('계약금액', '')}, 진행률: {r.get('진행률', '')}%, "
        f"담당자: {r.get('담당자', '')}, 사업단계: {r.get('사업단계', '')}. "
        "질문에 사업 이름이 없어도 이 사업을 가리키는 것으로 우선 해석하세요.]\n\n"
    )


def _대화_문맥(현재_대화: dict | None, 전체_df: pd.DataFrame) -> tuple[str, str]:
    """(사업 현황 컨텍스트 문자열, 프로젝트 시스템 텍스트)를 돌려준다.

    프로젝트에 사업이 걸려있으면 그 사업이 우선이고, 없으면 프로젝트 도입 이전 방식의
    대화 자체 사업 연결(사업_id)을 그대로 따른다."""
    if not 현재_대화:
        return "", ""
    프로젝트 = repo.프로젝트_조회(현재_대화["프로젝트_id"]) if 현재_대화.get("프로젝트_id") else None
    사업_id = (프로젝트 or {}).get("사업_id") or 현재_대화.get("사업_id")
    return _프로젝트_컨텍스트(사업_id, 전체_df), projects.프로젝트_시스템_텍스트(프로젝트)


def _API용_기록_구성(대화_id: int, 이전_기록: list[dict]) -> list[dict]:
    """최근 20개는 그대로 보내고, 그보다 오래된 부분은 요약해 하나의 문맥 메시지로 압축한다.

    예전에는 20개보다 오래된 메시지를 그냥 잘라버려서 대화가 길어지면 초반 맥락이
    통째로 사라졌다. 이제는 잘리는 부분을 요약으로 남겨 계속 참조되게 한다. 매번 오래된
    부분 전체를 다시 요약하지 않고, 이미 요약에 반영된 개수(요약_메시지수)를 커서로 써서
    새로 "오래된" 취급을 받게 된 메시지만 기존 요약에 델타로 덧붙인다 — 대화가 아무리
    길어져도 이 요약 작업의 비용은 매 턴 일정하게 유지된다.
    """
    최근 = 이전_기록[-20:]
    오래된 = 이전_기록[:-20]
    if not 오래된:
        return [{"role": m["role"], "content": m["content"]} for m in 최근]

    기존_요약, 요약_메시지수 = repo.대화_요약_불러오기(대화_id)
    if 요약_메시지수 < len(오래된):
        새로_요약할_부분 = 오래된[요약_메시지수:]
        기존_요약 = ai_agent.대화_요약_생성(기존_요약, 새로_요약할_부분)
        repo.대화_요약_저장(대화_id, 기존_요약, len(오래된))

    return [
        {"role": "user", "content": f"[이전 대화 요약 — 화면에는 안 보이지만 참고할 맥락]\n{기존_요약}"},
        {"role": "assistant", "content": "확인했습니다. 이어서 답변하겠습니다."},
    ] + [{"role": m["role"], "content": m["content"]} for m in 최근]


def _수준_이름(레이어코드: str, 수준: int) -> str:
    """AI수준진단 제안 미리보기에서 0/1/2/3을 '미착수'/'P1 통합'/... 이름으로 바꾼다."""
    if not 수준:
        return "미착수"
    레이어 = repo.제조AI진단_레이어_조회(레이어코드)
    if not 레이어:
        return str(수준)
    for lv in 레이어.get("수준들", []):
        if lv.get("수준") == 수준:
            return lv.get("이름", str(수준))
    return str(수준)


def _제안_요약(제안: dict, 전체_df: pd.DataFrame) -> dict:
    """대기 중인 제안을 프론트가 그대로 렌더링할 수 있는 JSON으로 요약한다."""
    유형 = 제안.get("유형")
    인자 = 제안.get("인자", {})

    if 유형 == "업로드":
        return {
            "유형": 유형,
            "경고": 제안.get("경고") or [],
            "행": _df_레코드(제안["결과_df"].drop(columns=["id"])),
        }
    if 유형 == "propose_add_business":
        return {
            "유형": 유형,
            "행": _df_레코드(_제안_추가행들(인자.get("사업목록", [])).drop(columns=["id"])),
        }
    if 유형 == "propose_update_business":
        대상id = 인자.get("id")
        변경필드 = 인자.get("변경필드", {})
        기존행 = 전체_df[전체_df["id"] == 대상id] if "id" in 전체_df.columns else 전체_df.iloc[0:0]
        if 기존행.empty:
            return {"유형": 유형, "오류": f"id={대상id} 건을 찾을 수 없습니다."}
        기존 = 기존행.iloc[0]
        return {
            "유형": 유형,
            "대상id": 대상id,
            "제목": f"{기존.get('업체명', '')} · {기존.get('용역명', '')} (id={대상id})",
            "변경": [
                {
                    "필드": 필드,
                    "이전값": None if 필드 not in 기존 or pd.isna(기존[필드]) else 기존[필드],
                    "새값": 새값,
                }
                for 필드, 새값 in 변경필드.items()
            ],
        }
    if 유형 == "propose_delete_business":
        ids = 인자.get("ids", [])
        대상_df = 전체_df[전체_df["id"].isin(ids)] if "id" in 전체_df.columns else 전체_df.iloc[0:0]
        return {"유형": 유형, "행": _df_레코드(대상_df.drop(columns=["id"]))}
    if 유형 == "propose_add_relations":
        관계목록 = [
            {
                "노드1": 관계.get("노드1_이름") or (f"사업#{관계.get('노드1_사업_id')}" if 관계.get("노드1_사업_id") else "?"),
                "노드2": 관계.get("노드2_이름") or (f"사업#{관계.get('노드2_사업_id')}" if 관계.get("노드2_사업_id") else "?"),
                "관계유형": 관계.get("관계유형", ""),
                "설명": 관계.get("설명", ""),
            }
            for 관계 in 인자.get("관계목록", [])
        ]
        return {"유형": 유형, "관계": 관계목록}
    if 유형 == "propose_delete_relations":
        관계_id_목록 = 인자.get("관계_id_목록", [])
        노드_df = repo.온톨로지_노드_불러오기()
        관계_df = repo.온톨로지_관계_불러오기()
        대상_df = 관계_df[관계_df["id"].isin(관계_id_목록)]
        if 대상_df.empty:
            return {"유형": 유형, "오류": "삭제할 관계를 찾을 수 없습니다."}
        노드_이름표 = 노드_df[["id", "이름"]]
        표시용_df = (
            대상_df.merge(노드_이름표.rename(columns={"id": "출발_노드_id", "이름": "출발"}), on="출발_노드_id", how="left")
            .merge(노드_이름표.rename(columns={"id": "도착_노드_id", "이름": "도착"}), on="도착_노드_id", how="left")
        )
        return {
            "유형": 유형,
            "관계": [
                {"노드1": 행["출발"], "노드2": 행["도착"], "관계유형": 행["관계유형"], "설명": ""}
                for _, 행 in 표시용_df.iterrows()
            ],
        }
    if 유형 == "propose_update_relations":
        변경목록 = 인자.get("변경목록", [])
        변경_맵 = {항목.get("관계_id"): 항목 for 항목 in 변경목록}
        노드_df = repo.온톨로지_노드_불러오기()
        관계_df = repo.온톨로지_관계_불러오기()
        대상_df = 관계_df[관계_df["id"].isin(변경_맵.keys())]
        if 대상_df.empty:
            return {"유형": 유형, "오류": "수정할 관계를 찾을 수 없습니다."}
        노드_이름표 = 노드_df[["id", "이름"]]
        표시용_df = (
            대상_df.merge(노드_이름표.rename(columns={"id": "출발_노드_id", "이름": "출발"}), on="출발_노드_id", how="left")
            .merge(노드_이름표.rename(columns={"id": "도착_노드_id", "이름": "도착"}), on="도착_노드_id", how="left")
        )
        관계_목록 = []
        for _, 행 in 표시용_df.iterrows():
            변경 = 변경_맵.get(행["id"], {})
            관계_목록.append({
                "노드1": 행["출발"],
                "노드2": 행["도착"],
                "관계유형": 변경.get("관계유형") or 행["관계유형"],
                "설명": 변경.get("설명") if 변경.get("설명") is not None else "",
            })
        return {"유형": 유형, "관계": 관계_목록}
    if 유형 == "propose_delete_note":
        노트_id_목록 = 인자.get("노트_id_목록", [])
        대상_노트들 = [n for n in (repo.노트_불러오기(nid) for nid in 노트_id_목록) if n]
        if not 대상_노트들:
            return {"유형": 유형, "오류": "삭제할 노트를 찾을 수 없습니다."}
        return {"유형": 유형, "행": [{"id": n["id"], "제목": n["제목"]} for n in 대상_노트들]}
    if 유형 in ("propose_add_note", "propose_update_note"):
        # propose_update_business와 같은 모양({유형, 대상id, 제목, 변경:[...]})으로 요약을 만들면
        # ProposalCard.tsx가 새 렌더 분기 없이 그대로 그려준다 — "추가"는 이전값=None인 diff로 표현.
        if 유형 == "propose_update_note":
            대상id = 인자.get("id")
            기존 = repo.노트_불러오기(대상id)
            if not 기존:
                return {"유형": 유형, "오류": f"id={대상id} 노트를 찾을 수 없습니다."}
            변경필드 = 인자.get("변경필드", {})
            return {
                "유형": 유형,
                "대상id": 대상id,
                "제목": f"{기존.get('제목', '')} (id={대상id})",
                "변경": [
                    {"필드": 필드, "이전값": 기존.get(필드), "새값": 새값}
                    for 필드, 새값 in 변경필드.items()
                ],
            }
        return {
            "유형": 유형,
            "대상id": None,
            "제목": 인자.get("제목", ""),
            "변경": [
                {"필드": 필드, "이전값": None, "새값": 인자.get(필드)}
                for 필드 in ("내용", "태그")
                if 인자.get(필드) is not None
            ],
        }
    if 유형 == "propose_add_staffing":
        사업_id = 인자.get("사업_id")
        라벨 = _사업_라벨_맵(전체_df).get(사업_id, f"사업#{사업_id}")
        인력목록 = 인자.get("인력목록", [])
        return {
            "유형": 유형,
            "대상id": None,
            "제목": f"{라벨}에 인력 추가",
            "변경": [
                {"필드": p.get("이름", ""), "이전값": None, "새값": p.get("역할", "")}
                for p in 인력목록
            ],
        }
    if 유형 == "propose_delete_staffing":
        인력_id_목록 = 인자.get("인력_id_목록", [])
        대상들 = [r for r in (repo.투입인력_단건조회(i) for i in 인력_id_목록) if r]
        if not 대상들:
            return {"유형": 유형, "오류": "삭제할 인력을 찾을 수 없습니다."}
        return {"유형": 유형, "행": [{"이름": r["이름"], "역할": r["역할"]} for r in 대상들]}
    if 유형 == "propose_set_target":
        연도 = 인자.get("연도")
        목표_df = repo.연간목표_불러오기()
        기존행 = 목표_df[목표_df["연도"] == 연도] if "연도" in 목표_df.columns else 목표_df.iloc[0:0]
        기존 = 기존행.iloc[0] if not 기존행.empty else None
        return {
            "유형": 유형,
            "대상id": None,
            "제목": f"{연도}년 목표",
            "변경": [
                {
                    "필드": "목표매출",
                    "이전값": None if 기존 is None else int(기존["목표매출"]),
                    "새값": 인자.get("목표매출"),
                },
                {
                    "필드": "목표손익",
                    "이전값": None if 기존 is None else int(기존["목표손익"]),
                    "새값": 인자.get("목표손익"),
                },
            ],
        }
    if 유형 in ("propose_add_diagnosis", "propose_update_diagnosis"):
        평가목록 = 인자.get("평가목록", [])
        레이어_이름_맵 = {l["코드"]: l["이름"] for l in repo.제조AI진단_레이어_목록()}
        if 유형 == "propose_add_diagnosis":
            대상명 = 인자.get("대상명", "")
            return {
                "유형": 유형,
                "대상id": None,
                "제목": f"새 진단: {대상명}",
                "변경": [
                    {
                        "필드": f"{a.get('레이어코드')} · {레이어_이름_맵.get(a.get('레이어코드'), '')}",
                        "이전값": None,
                        "새값": _수준_이름(a.get("레이어코드"), a.get("수준")),
                    }
                    for a in 평가목록
                ],
            }
        세션_id = 인자.get("세션_id")
        세션 = repo.제조AI진단_세션_조회(세션_id)
        if not 세션:
            return {"유형": 유형, "오류": f"진단 세션#{세션_id}을 찾을 수 없습니다."}
        기존_맵 = {r["레이어코드"]: r["수준"] for r in 세션.get("응답", [])}
        return {
            "유형": 유형,
            "대상id": 세션_id,
            "제목": f"{세션['대상명']} (진단#{세션_id})",
            "변경": [
                {
                    "필드": f"{a.get('레이어코드')} · {레이어_이름_맵.get(a.get('레이어코드'), '')}",
                    "이전값": _수준_이름(a.get("레이어코드"), 기존_맵.get(a.get("레이어코드"), 0)),
                    "새값": _수준_이름(a.get("레이어코드"), a.get("수준")),
                }
                for a in 평가목록
            ],
        }
    if 유형 == "propose_add_diagnosis_layer":
        return {
            "유형": 유형,
            "대상id": None,
            "제목": f"새 레이어: {인자.get('코드')} {인자.get('이름', '')}",
            "변경": [
                {"필드": 필드, "이전값": None, "새값": 인자.get(필드)}
                for 필드 in ("이름", "설명", "ai개입지점", "수준들")
                if 인자.get(필드) is not None
            ],
        }
    if 유형 == "propose_update_diagnosis_layer":
        코드 = 인자.get("코드")
        기존 = repo.제조AI진단_레이어_조회(코드)
        if not 기존:
            return {"유형": 유형, "오류": f"'{코드}' 레이어를 찾을 수 없습니다."}
        변경필드 = 인자.get("변경필드", {})
        return {
            "유형": 유형,
            "대상id": None,
            "제목": f"{코드} {기존.get('이름', '')}",
            "변경": [
                {"필드": 필드, "이전값": 기존.get(필드), "새값": 새값}
                for 필드, 새값 in 변경필드.items()
            ],
        }
    if 유형 == "propose_delete_diagnosis_layer":
        코드 = 인자.get("코드")
        기존 = repo.제조AI진단_레이어_조회(코드)
        if not 기존:
            return {"유형": 유형, "오류": f"'{코드}' 레이어를 찾을 수 없습니다."}
        return {"유형": 유형, "행": [{"코드": 코드, "이름": 기존.get("이름", "")}]}
    if 유형 == "propose_restore_diagnosis_layer":
        버전_id = 인자.get("버전_id")
        버전 = repo.제조AI진단_레이어_버전_조회(버전_id)
        if not 버전:
            return {"유형": 유형, "오류": f"버전#{버전_id}을 찾을 수 없습니다."}
        코드 = 버전["코드"]
        현재 = repo.제조AI진단_레이어_조회(코드)
        if not 현재:
            return {"유형": 유형, "오류": f"'{코드}' 레이어를 찾을 수 없습니다."}
        return {
            "유형": 유형,
            "대상id": None,
            "제목": f"{코드} {현재.get('이름', '')} — 버전#{버전_id}으로 되돌리기",
            "변경": [
                {"필드": 필드, "이전값": 현재.get(필드), "새값": 버전.get(필드)}
                for 필드 in ("이름", "설명", "ai개입지점", "수준들")
            ],
        }
    if 유형 == "propose_add_schedule":
        라벨_맵 = _사업_라벨_맵(전체_df)
        행들 = []
        for 항목 in 인자.get("일정목록", []):
            사업_id = 항목.get("사업_id")
            if 사업_id not in 라벨_맵:
                return {"유형": 유형, "오류": f"사업#{사업_id}을(를) 찾을 수 없습니다."}
            # 채팅 패널이 좁아 오른쪽 열이 잘리기 쉽다 — 판단에 필요한 날짜·일정명을 앞에, 긴 사업명은 맨 뒤에.
            행들.append({
                "예정일": 항목.get("예정일", ""),
                "일정명": 항목.get("일정명", ""),
                "분류": 항목.get("분류", ""),
                "담당자": 항목.get("담당자") or "(사업 담당자)",
                "근거": 항목.get("근거", ""),
                "사업": 라벨_맵[사업_id],
            })
        return {"유형": 유형, "행": 행들}
    if 유형 == "propose_update_schedule":
        행들 = []
        for 항목 in 인자.get("변경목록", []):
            기존 = repo.사업일정_단건조회(항목.get("일정_id", -1))
            if 기존 is None:
                return {"유형": 유형, "오류": f"일정 id {항목.get('일정_id')}을(를) 찾을 수 없습니다."}
            변경 = []
            for 필드 in ("일정명", "분류", "예정일", "완료일", "담당자", "메모", "근거"):
                if 필드 in 항목 and 항목[필드] is not None and (항목[필드] or None) != (기존.get(필드) or None):
                    새값 = 항목[필드] or "(비움)"
                    변경.append(f"{필드}: {기존.get(필드) or '-'} → {새값}")
            행들.append({
                "일정명": 기존["일정명"],
                "변경": "; ".join(변경) or "(변경 없음)",
                "사업": f"{기존.get('업체명') or ''} · {기존.get('용역명') or ''}".strip(" ·"),
            })
        return {"유형": 유형, "행": 행들}
    if 유형 == "propose_delete_schedule":
        대상들 = [r for r in (repo.사업일정_단건조회(i) for i in 인자.get("일정_id_목록", [])) if r]
        if not 대상들:
            return {"유형": 유형, "오류": "삭제할 일정을 찾을 수 없습니다."}
        return {
            "유형": 유형,
            "행": [
                {
                    "예정일": r["예정일"],
                    "일정명": r["일정명"],
                    "사업": f"{r.get('업체명') or ''} · {r.get('용역명') or ''}".strip(" ·"),
                }
                for r in 대상들
            ],
        }
    return {"유형": 유형, "오류": "알 수 없는 제안 유형"}


def _노트_재임베딩(note_id: int, 제목: str, 내용: str) -> None:
    """의미검색용 벡터를 갱신한다. Voyage 키가 없거나 호출이 실패해도 노트 저장
    자체는 이미 끝난 뒤이므로 여기서는 그냥 조용히 넘어간다."""
    try:
        벡터 = ai_agent.노트_임베딩_생성(f"{제목}\n{내용}".strip())
        if 벡터:
            repo.노트_임베딩_저장(note_id, np.asarray(벡터, dtype="float32").tobytes())
    except Exception:
        pass


def _제안_반영(제안: dict, 전체_df: pd.DataFrame, 작성자: str = "AI채팅") -> None:
    유형 = 제안.get("유형")
    인자 = 제안.get("인자", {})

    if 유형 == "업로드":
        반영대상_df = pd.concat([전체_df, 제안["결과_df"]], ignore_index=True)
        repo.사업현황_저장(반영대상_df, 전체_df, 작성자)
    elif 유형 == "propose_add_business":
        # 전체_df를 이어붙여 사업현황_저장(전체 diff)을 태우는 대신, 새로 추가되는
        # 행만 경량 함수로 하나씩 INSERT한다 — _제안_추가행들은 기본값 채우기만 재사용.
        추가_df = _제안_추가행들(인자.get("사업목록", []))
        for 행 in 추가_df.to_dict("records"):
            repo.사업현황_행_추가(행, 작성자)
    elif 유형 == "propose_update_business":
        대상id = 인자.get("id")
        변경필드 = 인자.get("변경필드", {})
        if 대상id is not None:
            repo.사업현황_행_수정(대상id, 변경필드, 작성자)
    elif 유형 == "propose_delete_business":
        for id_ in 인자.get("ids", []):
            repo.사업현황_행_삭제(id_, 작성자)
    elif 유형 == "propose_add_relations":
        repo.온톨로지_관계_추가(인자.get("관계목록", []), 전체_df, 작성자)
    elif 유형 == "propose_delete_relations":
        for 관계_id in 인자.get("관계_id_목록", []):
            repo.온톨로지_관계_삭제(관계_id)
    elif 유형 == "propose_update_relations":
        for 항목 in 인자.get("변경목록", []):
            관계_id = 항목.get("관계_id")
            변경필드 = {k: v for k, v in 항목.items() if k != "관계_id" and v is not None}
            if 관계_id is not None and 변경필드:
                repo.온톨로지_관계_수정(관계_id, 변경필드)
    elif 유형 == "propose_delete_note":
        for 노트_id in 인자.get("노트_id_목록", []):
            repo.노트_삭제(노트_id)
    elif 유형 == "propose_add_note":
        제목, 내용 = 인자.get("제목", ""), 인자.get("내용", "")
        새_id = repo.노트_생성(제목, 내용, 인자.get("태그", ""), 작성자=작성자)
        _노트_재임베딩(새_id, 제목, 내용)
    elif 유형 == "propose_update_note":
        대상id = 인자.get("id")
        repo.노트_수정(대상id, 인자.get("변경필드", {}), 작성자=작성자)
        최신 = repo.노트_불러오기(대상id)
        if 최신:
            _노트_재임베딩(대상id, 최신.get("제목", ""), 최신.get("내용", "") or "")
    elif 유형 == "propose_add_schedule":
        일정목록 = 인자.get("일정목록", [])
        # 중간에 하나가 잘못돼 일부만 들어가는 일이 없도록 날짜부터 전부 확인한 뒤 저장한다.
        for 항목 in 일정목록:
            repo._날짜_정규화(항목.get("예정일"))
            repo._날짜_정규화(항목.get("완료일"))
        for 항목 in 일정목록:
            repo.사업일정_추가(항목, 작성자)
    elif 유형 == "propose_update_schedule":
        for 항목 in 인자.get("변경목록", []):
            변경필드 = {k: v for k, v in 항목.items() if k != "일정_id" and v is not None}
            repo.사업일정_수정(항목.get("일정_id"), 변경필드, 작성자)
    elif 유형 == "propose_delete_schedule":
        for 일정_id in 인자.get("일정_id_목록", []):
            repo.사업일정_삭제(일정_id, 작성자)
    elif 유형 == "propose_add_staffing":
        사업_id = 인자.get("사업_id")
        for p in 인자.get("인력목록", []):
            repo.투입인력_저장(사업_id, p.get("이름", ""), p.get("역할", ""))
    elif 유형 == "propose_delete_staffing":
        for 인력_id in 인자.get("인력_id_목록", []):
            repo.투입인력_삭제(인력_id)
    elif 유형 == "propose_set_target":
        repo.연간목표_저장(인자.get("연도"), 인자.get("목표매출"), 인자.get("목표손익"))
    elif 유형 == "propose_add_diagnosis":
        새_id = repo.제조AI진단_세션_생성(
            인자.get("대상명", ""), 작성자, 메모=인자.get("메모", "")
        )
        repo.제조AI진단_응답_일괄저장(
            새_id,
            [
                {"레이어코드": a.get("레이어코드"), "수준": a.get("수준", 0), "메모": a.get("메모", "")}
                for a in 인자.get("평가목록", [])
            ],
        )
    elif 유형 == "propose_update_diagnosis":
        세션_id = 인자.get("세션_id")
        repo.제조AI진단_응답_일괄저장(
            세션_id,
            [
                {"레이어코드": a.get("레이어코드"), "수준": a.get("수준", 0), "메모": a.get("메모", "")}
                for a in 인자.get("평가목록", [])
            ],
        )
    elif 유형 == "propose_add_diagnosis_layer":
        repo.제조AI진단_레이어_추가(
            인자.get("코드"), 인자.get("이름", ""), 인자.get("설명", ""),
            인자.get("ai개입지점", []), 인자.get("수준들", []),
        )
    elif 유형 == "propose_update_diagnosis_layer":
        repo.제조AI진단_레이어_수정(인자.get("코드"), 인자.get("변경필드", {}), 작성자=작성자)
    elif 유형 == "propose_delete_diagnosis_layer":
        repo.제조AI진단_레이어_삭제(인자.get("코드"))
    elif 유형 == "propose_restore_diagnosis_layer":
        버전 = repo.제조AI진단_레이어_버전_조회(인자.get("버전_id"))
        if 버전:
            repo.제조AI진단_레이어_수정(
                버전["코드"],
                {"이름": 버전["이름"], "설명": 버전["설명"], "ai개입지점": 버전["ai개입지점"], "수준들": 버전["수준들"]},
                작성자=작성자,
            )


# ---------------- 대화 CRUD ----------------


class _대화_생성_요청(BaseModel):
    사업_id: int | None = None
    프로젝트_id: int | None = None


def _소유권_확인(대화_id: int, 사용자_id: int) -> dict:
    """다른 계정 소유의 대화 id를 추측해 조회/삭제/스트리밍하는 걸 막는다.

    사용자_id가 NULL인 대화는 계정 도입 이전(레거시)의 대화라 모두에게 열려있다."""
    대화 = repo.대화_조회(대화_id)
    if not 대화:
        raise HTTPException(status_code=404, detail="대화를 찾을 수 없습니다.")
    if 대화["사용자_id"] is not None and 대화["사용자_id"] != 사용자_id:
        raise HTTPException(status_code=403, detail="다른 계정의 대화입니다.")
    return 대화


@router.get("/api/conversations")
def 대화_목록(사용자: dict = Depends(auth.현재_사용자)):
    전체_df = repo.사업현황_불러오기()
    라벨_맵 = _사업_라벨_맵(전체_df)
    목록 = repo.대화_목록_불러오기(사용자["id"])
    for d in 목록:
        d["사업_라벨"] = 라벨_맵.get(d.get("사업_id")) if d.get("사업_id") else None
    return 목록


@router.post("/api/conversations")
def 대화_생성_엔드포인트(요청: _대화_생성_요청, 사용자: dict = Depends(auth.현재_사용자)):
    if 요청.프로젝트_id is not None:
        projects.소유권_확인(요청.프로젝트_id, 사용자["id"])
    return {"id": repo.대화_생성(사업_id=요청.사업_id, 사용자_id=사용자["id"], 프로젝트_id=요청.프로젝트_id)}


def _검색_스니펫(내용: str | None, 검색어: str, 반경: int = 60) -> str | None:
    """검색어 주변만 잘라 미리보기로 쓴다 — 긴 첨부 문서 내용을 통째로 보여주지 않는다."""
    if not 내용:
        return None
    위치 = 내용.lower().find(검색어.lower())
    if 위치 < 0:
        return (내용[:120] + "...") if len(내용) > 120 else 내용
    시작 = max(0, 위치 - 반경)
    끝 = min(len(내용), 위치 + len(검색어) + 반경)
    조각 = 내용[시작:끝].replace("\n", " ").strip()
    if 시작 > 0:
        조각 = "..." + 조각
    if 끝 < len(내용):
        조각 = 조각 + "..."
    return 조각


@router.get("/api/conversations/search")
def 대화_검색(q: str = "", 사용자: dict = Depends(auth.현재_사용자)):
    """사이드바 검색창 — 제목만이 아니라 대화 내용 전체를 훑는다(클로드 앱의 대화 검색)."""
    검색어 = q.strip()
    if len(검색어) < 2:
        return []
    프로젝트_이름_맵 = {p["id"]: p["이름"] for p in repo.프로젝트_목록_불러오기(사용자["id"])}
    return [
        {
            "대화_id": r["대화_id"],
            "제목": r["제목"],
            "마지막_활동일시": r["마지막_활동일시"],
            "프로젝트_이름": 프로젝트_이름_맵.get(r["프로젝트_id"]),
            "미리보기": _검색_스니펫(r.get("미리보기"), 검색어),
        }
        for r in repo.대화_검색(사용자["id"], 검색어)
    ]


@router.delete("/api/conversations/{conversation_id}")
def 대화_삭제_엔드포인트(conversation_id: int, 사용자: dict = Depends(auth.현재_사용자)):
    # Starlette의 경로 파라미터 매칭 정규식이 ASCII만 인식해서(Anthropic tool_use의
    # input_schema 키 제약과 같은 종류의 제약) URL 경로 파라미터명만 영문으로 쓰고,
    # 나머지 내부 로직은 기존처럼 한글 변수명을 그대로 쓴다.
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    repo.대화_삭제(대화_id)
    _대기중_제안.pop(대화_id, None)
    return {"ok": True}


class _대화_이름변경_요청(BaseModel):
    제목: str


@router.patch("/api/conversations/{conversation_id}")
def 대화_이름_변경(conversation_id: int, 요청: _대화_이름변경_요청, 사용자: dict = Depends(auth.현재_사용자)):
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    제목 = 요청.제목.strip()
    if not 제목:
        raise HTTPException(status_code=400, detail="제목을 입력해주세요.")
    repo.대화_제목_설정(대화_id, 제목[:60])
    return {"ok": True}


@router.get("/api/conversations/{conversation_id}/messages")
def 대화_메시지(conversation_id: int, 사용자: dict = Depends(auth.현재_사용자)):
    대화_id = conversation_id
    현재_대화 = _소유권_확인(대화_id, 사용자["id"])
    전체_df = repo.사업현황_불러오기()
    라벨_맵 = _사업_라벨_맵(전체_df)
    연결된_사업_id = 현재_대화.get("사업_id")
    보류중 = _대기중_제안.get(대화_id)
    return {
        "메시지": repo.채팅기록_불러오기(대화_id),
        "연결된_사업_id": 연결된_사업_id,
        "사업_라벨": 라벨_맵.get(연결된_사업_id) if 연결된_사업_id else None,
        "프로젝트": (
            {"id": 프로젝트["id"], "이름": 프로젝트["이름"]}
            if (프로젝트 := repo.프로젝트_조회(현재_대화["프로젝트_id"]) if 현재_대화.get("프로젝트_id") else None)
            else None
        ),
        "제안": (
            {"요약": _제안_요약(보류중["제안"], 전체_df), "action_token": 보류중["token"]}
            if 보류중 else None
        ),
    }


class _피드백_요청(BaseModel):
    rating: str | None = None


@router.post("/api/conversations/{conversation_id}/messages/{message_id}/feedback")
def 메시지_피드백(
    conversation_id: int, message_id: int, 요청: _피드백_요청, 사용자: dict = Depends(auth.현재_사용자),
):
    """클로드 앱의 👍/👎 — AI 답변에만 남길 수 있고, 같은 값을 다시 누르면(rating: null)
    취소된다."""
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    if 요청.rating not in (None, "up", "down"):
        raise HTTPException(status_code=400, detail="평가 값이 올바르지 않습니다.")
    대상 = next((m for m in repo.채팅기록_불러오기(대화_id) if m["id"] == message_id), None)
    if not 대상:
        raise HTTPException(status_code=404, detail="메시지를 찾을 수 없습니다.")
    if 대상["role"] != "assistant":
        raise HTTPException(status_code=400, detail="AI 답변에만 평가를 남길 수 있습니다.")
    repo.메시지_피드백_저장(message_id, 대화_id, 요청.rating)
    return {"ok": True}


# ---------------- 제안 적용/취소 ----------------


class _제안_처리_요청(BaseModel):
    action_token: str


@router.post("/api/conversations/{conversation_id}/proposal/apply")
def 제안_적용(conversation_id: int, 요청: _제안_처리_요청, 사용자: dict = Depends(auth.현재_사용자)):
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    보류중 = _대기중_제안.get(대화_id)
    if not 보류중 or 보류중["token"] != 요청.action_token:
        return {"적용됨": False, "메시지": "이미 처리되었거나 만료된 제안입니다."}
    제안 = 보류중["제안"]
    전체_df = repo.사업현황_불러오기()
    if 제안.get("유형") == "업로드":
        백업_경로 = repo.DB_PATH.with_name(f"실적관리_{_dt.datetime.now():%Y%m%d%H%M%S}.bak")
        shutil.copy(repo.DB_PATH, 백업_경로)
    try:
        _제안_반영(제안, 전체_df)
    except ValueError as e:
        # 잘못된 날짜·없는 사업 같은 입력 문제 — 500 대신 사유를 그대로 화면에 보여준다.
        raise HTTPException(status_code=422, detail=str(e))
    _대기중_제안.pop(대화_id, None)
    repo.채팅기록_저장(대화_id, "assistant", "반영했습니다.")
    return {"적용됨": True}


@router.post("/api/conversations/{conversation_id}/proposal/cancel")
def 제안_취소(conversation_id: int, 요청: _제안_처리_요청, 사용자: dict = Depends(auth.현재_사용자)):
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    보류중 = _대기중_제안.get(대화_id)
    if not 보류중 or 보류중["token"] != 요청.action_token:
        return {"취소됨": False}
    _대기중_제안.pop(대화_id, None)
    repo.채팅기록_저장(대화_id, "assistant", "제안을 취소했습니다.")
    return {"취소됨": True}


class _중단_요청(BaseModel):
    텍스트: str


@router.post("/api/conversations/{conversation_id}/messages/stop")
def 메시지_중단(conversation_id: int, 요청: _중단_요청, 사용자: dict = Depends(auth.현재_사용자)):
    """사용자가 생성 도중 '중단'을 누르면, 그때까지 클라이언트가 받은 부분 텍스트를
    그대로 대화 기록에 저장한다 — 안 그러면 새로고침 시 화면에서 봤던 답변이
    사라진다. 서버가 SSE 연결이 언제 끊겼는지 감지하는 복잡한 로직 대신, 클라이언트가
    본 그대로를 저장시키는 방식이라 단순하고 안정적이다."""
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    if 요청.텍스트.strip():
        repo.채팅기록_저장(대화_id, "assistant", 요청.텍스트)
    return {"ok": True}


# ---------------- SSE 스트리밍 메시지 전송 ----------------


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _마무리(
    대화_id: int, 텍스트: str, 제안: dict | None, 전체_df: pd.DataFrame | None = None,
    생성된_파일: dict | None = None, 질문_대기: dict | None = None,
    프로젝트_관계_자동반영: dict | None = None,
):
    메시지_id = repo.채팅기록_저장(대화_id, "assistant", 텍스트)

    # add_project_relations는 propose_*와 달리 승인 카드 없이 즉시 반영된다 — ai_agent.py는
    # repository.py를 import하지 않는 원칙이라 실제 DB 쓰기는 여기서 한다.
    if 프로젝트_관계_자동반영 and 프로젝트_관계_자동반영.get("관계목록"):
        repo.온톨로지_관계_추가(
            프로젝트_관계_자동반영["관계목록"],
            작성자="AI채팅(프로젝트)",
            프로젝트_id=프로젝트_관계_자동반영.get("프로젝트_id"),
        )

    생성_파일_응답 = None
    if 생성된_파일:
        파일_id = repo.생성파일_저장(
            대화_id, 생성된_파일["파일명"], 생성된_파일["mime타입"], 생성된_파일["내용"],
        )
        생성_파일_응답 = {"id": 파일_id, "파일명": 생성된_파일["파일명"], "mime타입": 생성된_파일["mime타입"]}

    if not 제안:
        yield _sse("done", {
            "text": 텍스트, "제안": None, "action_token": None, "메시지_id": 메시지_id,
            "생성_파일": 생성_파일_응답, "질문_대기": 질문_대기,
        })
        return
    토큰 = uuid.uuid4().hex
    _대기중_제안[대화_id] = {"제안": 제안, "token": 토큰}
    if 전체_df is None:
        전체_df = repo.사업현황_불러오기()
    yield _sse(
        "done",
        {
            "text": 텍스트, "제안": _제안_요약(제안, 전체_df), "action_token": 토큰, "메시지_id": 메시지_id,
            "생성_파일": 생성_파일_응답, "질문_대기": 질문_대기,
        },
    )


def _이벤트_전달(이벤트: dict):
    """ai_agent.질의하기_스트림()의 token/status 이벤트를 그대로 SSE로 옮긴다."""
    if 이벤트["type"] == "token":
        return _sse("token", {"text": 이벤트["text"]})
    return _sse("status", {"message": 이벤트["text"]})


def _일반_질문_스트림(대화_id: int, 질문: str, 프로젝트_컨텍스트: str, API용_기록: list, 모델_선택: str | None = None, 프로젝트_시스템: str = ""):
    for 이벤트 in ai_agent.질의하기_스트림(프로젝트_컨텍스트 + 질문, history=API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템):
        if 이벤트["type"] in ("token", "status"):
            yield _이벤트_전달(이벤트)
        else:
            yield from _마무리(
                대화_id, 이벤트["text"], 이벤트.get("pending_action"),
                생성된_파일=이벤트.get("생성된_파일"), 질문_대기=이벤트.get("질문_대기"),
                프로젝트_관계_자동반영=이벤트.get("프로젝트_관계_자동반영"),
            )


def _문서_파일_스트림(
    대화_id: int, 첨부, 질문: str, 프로젝트_컨텍스트: str, API용_기록: list, 모델_선택: str | None = None, 프로젝트_시스템: str = "",
):
    if 첨부.name.lower().endswith(".pdf"):
        # 텍스트만 미리 뽑아내는 대신 원본 PDF를 그대로 Claude에 첨부한다 —
        # 텍스트 레이어뿐 아니라 스캔본·표·차트가 이미지로 박힌 페이지까지 직접
        # 읽는다(Anthropic 공식 document 콘텐츠 블록, ai_agent._사용자_메시지_구성).
        원본_바이트 = 첨부.getvalue()
        합쳐진_질문 = 프로젝트_컨텍스트 + (질문 or f"'{첨부.name}' 문서 내용을 요약해줘.")
        for 이벤트 in ai_agent.질의하기_스트림(
            합쳐진_질문, history=API용_기록, 첨부_문서_바이트=원본_바이트, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템,
        ):
            if 이벤트["type"] in ("token", "status"):
                yield _이벤트_전달(이벤트)
            else:
                yield from _마무리(
                    대화_id, 이벤트["text"], 이벤트.get("pending_action"),
                    생성된_파일=이벤트.get("생성된_파일"), 질문_대기=이벤트.get("질문_대기"),
                    프로젝트_관계_자동반영=이벤트.get("프로젝트_관계_자동반영"),
                )
        return

    # HWP/HWPX/DOCX/PPTX는 Claude가 네이티브로 못 읽어서 텍스트만 추출해 넘긴다.
    파일명_소문자 = 첨부.name.lower()
    try:
        if 파일명_소문자.endswith(".hwp"):
            문서_텍스트 = _hwp_텍스트_추출(첨부)
        elif 파일명_소문자.endswith(".hwpx"):
            문서_텍스트 = _hwpx_텍스트_추출(첨부)
        elif 파일명_소문자.endswith(".docx"):
            문서_텍스트 = _docx_텍스트_추출(첨부)
        elif 파일명_소문자.endswith(".pptx"):
            문서_텍스트 = _pptx_텍스트_추출(첨부)
        else:
            raise ValueError(f"지원하지 않는 문서 형식입니다: {첨부.name}")
    except Exception as e:
        답변 = f"'{첨부.name}' 문서를 읽지 못했습니다: {e}"
        yield from _마무리(대화_id, 답변, None)
        return

    if not 문서_텍스트.strip():
        답변 = f"'{첨부.name}'에서 텍스트를 추출하지 못했습니다."
        yield from _마무리(대화_id, 답변, None)
        return

    합쳐진_질문 = (
        프로젝트_컨텍스트 +
        f"[첨부 문서 '{첨부.name}' 내용]\n{문서_텍스트}\n\n"
        f"[사용자 질문]\n{질문 or '이 문서 내용을 요약해줘.'}"
    )
    for 이벤트 in ai_agent.질의하기_스트림(합쳐진_질문, history=API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템):
        if 이벤트["type"] in ("token", "status"):
            yield _이벤트_전달(이벤트)
        else:
            yield from _마무리(
                대화_id, 이벤트["text"], 이벤트.get("pending_action"),
                생성된_파일=이벤트.get("생성된_파일"), 질문_대기=이벤트.get("질문_대기"),
                프로젝트_관계_자동반영=이벤트.get("프로젝트_관계_자동반영"),
            )


_이미지_MIME_맵 = {
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
    "gif": "image/gif", "webp": "image/webp",
}


def _이미지_파일_스트림(
    대화_id: int, 첨부, 질문: str, 프로젝트_컨텍스트: str, API용_기록: list, 모델_선택: str | None = None, 프로젝트_시스템: str = "",
):
    # PDF와 같은 패턴 — 별도 OCR 없이 원본 이미지를 그대로 Claude에 첨부해 네이티브
    # 비전으로 직접 읽게 한다(화이트보드 사진, 명함, 스크린샷 등).
    확장자 = 첨부.name.rsplit(".", 1)[-1].lower()
    mime타입 = _이미지_MIME_맵.get(확장자, "image/png")
    원본_바이트 = 첨부.getvalue()
    합쳐진_질문 = 프로젝트_컨텍스트 + (질문 or f"'{첨부.name}' 이미지 내용을 설명해줘.")
    for 이벤트 in ai_agent.질의하기_스트림(
        합쳐진_질문, history=API용_기록, 첨부_이미지_바이트=원본_바이트, 첨부_이미지_mime타입=mime타입,
        모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템,
    ):
        if 이벤트["type"] in ("token", "status"):
            yield _이벤트_전달(이벤트)
        else:
            yield from _마무리(
                대화_id, 이벤트["text"], 이벤트.get("pending_action"),
                생성된_파일=이벤트.get("생성된_파일"), 질문_대기=이벤트.get("질문_대기"),
                프로젝트_관계_자동반영=이벤트.get("프로젝트_관계_자동반영"),
            )


def _표_파일_스트림(
    대화_id: int, 첨부, 질문: str, 프로젝트_컨텍스트: str, API용_기록: list, 전체_df: pd.DataFrame,
    모델_선택: str | None = None, 프로젝트_시스템: str = "",
):
    원본_df = _업로드_원본_읽기(첨부)
    if 원본_df.empty:
        yield from _마무리(대화_id, "첨부된 파일에서 데이터를 찾지 못했습니다.", None)
        return

    미리보기_행수 = min(8, len(원본_df))
    합쳐진_질문 = (
        프로젝트_컨텍스트 +
        f"[첨부 파일 '{첨부.name}' 미리보기 — 총 {len(원본_df)}행, 컬럼: {list(원본_df.columns)}]\n"
        f"{원본_df.head(미리보기_행수).to_csv(index=False)}"
        + (f"...(이하 {len(원본_df) - 미리보기_행수}행 생략)\n" if len(원본_df) > 미리보기_행수 else "")
        + f"\n[사용자 메시지]\n{질문 or '이 파일을 검토해줘.'}"
    )

    최종_텍스트 = ""
    제안 = None
    생성된_파일 = None
    질문_대기 = None
    프로젝트_관계_자동반영 = None
    for 이벤트 in ai_agent.질의하기_스트림(합쳐진_질문, history=API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템):
        if 이벤트["type"] in ("token", "status"):
            yield _이벤트_전달(이벤트)
        else:
            최종_텍스트 = 이벤트["text"]
            제안 = 이벤트.get("pending_action")
            생성된_파일 = 이벤트.get("생성된_파일")
            질문_대기 = 이벤트.get("질문_대기")
            프로젝트_관계_자동반영 = 이벤트.get("프로젝트_관계_자동반영")

    if 제안 and 제안.get("유형") == "import_uploaded_file_as_data":
        yield _sse("status", {"message": "AI가 사업현황 필드에 맞게 정리하는 중..."})
        매핑결과 = ai_agent.업로드_매핑_추론(list(원본_df.columns), 원본_df.head(5).to_dict("records"))
        if "오류" in 매핑결과:
            최종_텍스트 += f"\n\n(반영 중 오류가 있었습니다: {매핑결과['오류']})"
            yield from _마무리(
                대화_id, 최종_텍스트, None, 생성된_파일=생성된_파일, 질문_대기=질문_대기,
                프로젝트_관계_자동반영=프로젝트_관계_자동반영,
            )
        else:
            결과_df, 경고_목록 = _LLM_매핑_적용(원본_df, 매핑결과)
            yield from _마무리(
                대화_id, 최종_텍스트, {"유형": "업로드", "결과_df": 결과_df, "경고": 경고_목록}, 전체_df,
                생성된_파일=생성된_파일, 질문_대기=질문_대기, 프로젝트_관계_자동반영=프로젝트_관계_자동반영,
            )
    else:
        yield from _마무리(
            대화_id, 최종_텍스트, 제안, 전체_df, 생성된_파일=생성된_파일, 질문_대기=질문_대기,
            프로젝트_관계_자동반영=프로젝트_관계_자동반영,
        )


@router.post("/api/conversations/{conversation_id}/messages/stream")
async def 메시지_스트림(
    conversation_id: int,
    message: str = Form(""),
    file: UploadFile | None = File(None),
    model: str = Form("기본"),
    사용자: dict = Depends(auth.현재_사용자),
):
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    질문 = (message or "").strip()
    모델_선택 = model if model in ai_agent.모델_옵션 else "기본"
    첨부 = None
    if file is not None and file.filename:
        내용 = await file.read()
        첨부 = _파일버퍼(내용, file.filename)

    이전_기록 = repo.채팅기록_불러오기(대화_id)
    첫_메시지_여부 = not 이전_기록

    표시_메시지 = 질문
    if 첨부:
        표시_메시지 = (표시_메시지 + f"\n\n📎 {첨부.name}").strip()
    if 표시_메시지:
        repo.채팅기록_저장(대화_id, "user", 표시_메시지)
        if 첫_메시지_여부:
            repo.대화_제목_설정(대화_id, ai_agent.대화_제목_생성(표시_메시지))

    전체_df = repo.사업현황_불러오기()
    현재_대화 = repo.대화_조회(대화_id)
    프로젝트_컨텍스트, 프로젝트_시스템 = _대화_문맥(현재_대화, 전체_df)
    API용_기록 = _API용_기록_구성(대화_id, 이전_기록)

    파일명_소문자 = 첨부.name.lower() if 첨부 else ""
    표_파일 = 파일명_소문자.endswith((".csv", ".xlsx", ".xls"))
    문서_파일 = 파일명_소문자.endswith((".pdf", ".hwp", ".hwpx", ".docx", ".pptx"))
    이미지_파일 = 파일명_소문자.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp"))

    def 이벤트_스트림():
        try:
            if 표_파일:
                yield from _표_파일_스트림(
                    대화_id, 첨부, 질문, 프로젝트_컨텍스트, API용_기록, 전체_df, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템,
                )
            elif 문서_파일:
                yield from _문서_파일_스트림(
                    대화_id, 첨부, 질문, 프로젝트_컨텍스트, API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템,
                )
            elif 이미지_파일:
                yield from _이미지_파일_스트림(
                    대화_id, 첨부, 질문, 프로젝트_컨텍스트, API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템,
                )
            elif 질문:
                yield from _일반_질문_스트림(대화_id, 질문, 프로젝트_컨텍스트, API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템)
            else:
                yield _sse("done", {"text": "", "제안": None, "action_token": None})
        except Exception as e:
            yield _sse("error", {"message": str(e)})

    return StreamingResponse(
        이벤트_스트림(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/conversations/{conversation_id}/messages/edit")
async def 메시지_수정_재전송(
    conversation_id: int, index: int = Form(...), message: str = Form(...),
    model: str = Form("기본"), 사용자: dict = Depends(auth.현재_사용자),
):
    """클로드 앱의 '메시지 편집' — 과거 사용자 메시지를 고쳐서 다시 보내면, 그 뒤에 있던
    답변·후속 대화는 전부 버리고 고친 질문부터 새로 이어간다(retry와 달리 임의의 과거
    메시지를 대상으로 할 수 있고, 텍스트 자체를 바꿀 수 있다는 점이 다르다)."""
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    질문 = (message or "").strip()
    if not 질문:
        raise HTTPException(status_code=400, detail="수정할 내용을 입력해주세요.")
    모델_선택 = model if model in ai_agent.모델_옵션 else "기본"

    기록 = repo.채팅기록_불러오기(대화_id)
    if not (0 <= index < len(기록)) or 기록[index]["role"] != "user":
        raise HTTPException(status_code=400, detail="수정할 메시지를 찾을 수 없습니다.")

    이전_기록 = 기록[:index]
    repo.채팅기록_인덱스_이후_삭제(대화_id, index)
    repo.채팅기록_저장(대화_id, "user", 질문)

    전체_df = repo.사업현황_불러오기()
    현재_대화 = repo.대화_조회(대화_id)
    프로젝트_컨텍스트, 프로젝트_시스템 = _대화_문맥(현재_대화, 전체_df)
    API용_기록 = _API용_기록_구성(대화_id, 이전_기록)

    def 이벤트_스트림():
        try:
            yield from _일반_질문_스트림(대화_id, 질문, 프로젝트_컨텍스트, API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템)
        except Exception as e:
            yield _sse("error", {"message": str(e)})

    return StreamingResponse(
        이벤트_스트림(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/conversations/{conversation_id}/messages/retry")
async def 메시지_재생성(
    conversation_id: int, model: str = Form("기본"), 사용자: dict = Depends(auth.현재_사용자),
):
    """클로드 앱의 '재생성' 버튼 — 마지막 답변을 지우고 그 직전 질문으로 다시
    답변을 받는다. 새 사용자 메시지는 저장하지 않는다(이미 있던 질문 재사용)."""
    대화_id = conversation_id
    _소유권_확인(대화_id, 사용자["id"])
    모델_선택 = model if model in ai_agent.모델_옵션 else "기본"

    기록 = repo.채팅기록_불러오기(대화_id)
    if not 기록 or 기록[-1]["role"] != "assistant":
        raise HTTPException(status_code=400, detail="재생성할 답변이 없습니다.")
    repo.채팅기록_마지막_삭제(대화_id)
    기록 = 기록[:-1]
    if not 기록 or 기록[-1]["role"] != "user":
        raise HTTPException(status_code=400, detail="다시 물어볼 질문을 찾을 수 없습니다.")
    질문 = 기록[-1]["content"]

    전체_df = repo.사업현황_불러오기()
    현재_대화 = repo.대화_조회(대화_id)
    프로젝트_컨텍스트, 프로젝트_시스템 = _대화_문맥(현재_대화, 전체_df)
    API용_기록 = _API용_기록_구성(대화_id, 기록[:-1])

    def 이벤트_스트림():
        try:
            yield from _일반_질문_스트림(대화_id, 질문, 프로젝트_컨텍스트, API용_기록, 모델_선택=모델_선택, 프로젝트_시스템=프로젝트_시스템)
        except Exception as e:
            yield _sse("error", {"message": str(e)})

    return StreamingResponse(
        이벤트_스트림(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
