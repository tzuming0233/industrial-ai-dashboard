"""사업현황/대화/채팅기록/온톨로지/이력/투입인력/연간목표 DB 접근 계층.

Streamlit import가 전혀 없다 — app.py(Streamlit)와 backend(FastAPI)가 이 모듈을
동시에 import해서 쓴다. 두 스택이 따로 도는 동안 DB 스키마·쿼리 로직이
어긋나지 않게 하는 것이 이 모듈을 분리한 유일한 목적이므로, 함수를 옮길 때
로직을 절대 바꾸지 않는다(한글 이름도 그대로 유지).
"""

import datetime as _dt
import importlib.util
import json
import re
import sqlite3
from pathlib import Path

import pandas as pd

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DB_PATH = BASE_DIR / "db" / "실적관리.db"

금액_컬럼들 = ["계약금액", "기수입금액", "당해년도수입금액"]
편집_컬럼순서 = [
    "id", "구분", "업체명", "용역명", "사업구분", "담당자", "주관참여구분", "사업단계", "진행률",
    "시작일", "종료일", "계약금액", "기수입금액", "당해년도수입금액",
]
# 사업단계: 사업 발굴 -> 수주 계획 -> 제안 진행 -> 계약 체결 -> 사업 수행. '미분류'는 옛 진행상태에서
# 자동으로 매핑할 수 없어 남겨둔 임시값 — 담당자가 직접 재분류해야 한다.
사업단계_옵션 = ["미분류", "사업 발굴", "수주 계획", "제안 진행", "계약 체결", "사업 수행"]
주관참여구분_옵션 = ["", "주관", "참여"]


def _캐시(func):
    """st.cache_data 대체용 최소 캐시 — 같은 .clear() API를 유지해 호출부를 안 바꿔도 되게 한다.

    st.cache_data처럼 DataFrame을 반환하기 전에 복사본을 내줘서, 호출한 쪽에서
    반환값을 그대로 변형해도 캐시된 원본이 오염되지 않게 한다.
    """
    저장소: dict = {}

    def wrapper(*args, **kwargs):
        키 = (args, tuple(sorted(kwargs.items())))
        if 키 not in 저장소:
            저장소[키] = func(*args, **kwargs)
        값 = 저장소[키]
        return 값.copy() if hasattr(값, "copy") else 값

    def clear():
        저장소.clear()

    wrapper.clear = clear
    return wrapper


def _이관_모듈_불러오기():
    spec = importlib.util.spec_from_file_location(
        "이관스크립트", BASE_DIR / "scripts" / "01_excel_SQLite_transport.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def DB_준비():
    """db/실적관리.db 가 없으면 data 폴더의 원본 데이터를 이관해 최초 1회 생성한다."""
    if DB_PATH.exists():
        return
    이관 = _이관_모듈_불러오기()
    df = 이관.원본_데이터_읽기()
    이관.SQLite로_적재(df)


def _사업연결_대화를_프로젝트로_이관(conn: sqlite3.Connection) -> None:
    """프로젝트가 독립 개념이 되기 전엔 '프로젝트 = 대화에 걸린 사업 하나'였다. 그때
    사업에 묶어둔 대화들이 계속 같은 묶음으로 보이도록, (사용자, 사업) 조합마다 사업 연결
    프로젝트를 하나씩 만들어 옮겨 담는다(대화의 사업_id는 그대로 둔다)."""
    조합들 = conn.execute(
        "SELECT DISTINCT 사업_id, 사용자_id FROM 대화 WHERE 사업_id IS NOT NULL"
    ).fetchall()
    지금 = _dt.datetime.now().isoformat(timespec="seconds")
    for 사업_id, 사용자_id in 조합들:
        이름 = f"사업 #{사업_id}"
        try:
            행 = conn.execute("SELECT 업체명, 용역명 FROM 사업현황 WHERE id = ?", (사업_id,)).fetchone()
            if 행:
                이름 = f"{행[0] or ''} · {행[1] or ''}".strip(" ·") or 이름
        except sqlite3.OperationalError:
            pass  # 사업현황 테이블이 아직 없는 환경 — 번호 이름으로 둔다.
        cur = conn.execute(
            "INSERT INTO 프로젝트 (사용자_id, 이름, 사업_id, 생성일시, 수정일시) VALUES (?, ?, ?, ?, ?)",
            (사용자_id, 이름, 사업_id, 지금, 지금),
        )
        conn.execute(
            "UPDATE 대화 SET 프로젝트_id = ? WHERE 사업_id = ? AND 사용자_id IS ?",
            (cur.lastrowid, 사업_id, 사용자_id),
        )


def 채팅_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 채팅기록 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                role TEXT,
                content TEXT,
                생성일시 TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 대화 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                제목 TEXT,
                생성일시 TEXT,
                마지막_활동일시 TEXT
            )
            """
        )
        기존_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(채팅기록)")}
        if "대화_id" not in 기존_컬럼:
            conn.execute("ALTER TABLE 채팅기록 ADD COLUMN 대화_id INTEGER")
            남은_행수 = conn.execute("SELECT COUNT(*) FROM 채팅기록 WHERE 대화_id IS NULL").fetchone()[0]
            if 남은_행수:
                지금 = _dt.datetime.now().isoformat(timespec="seconds")
                cur = conn.execute(
                    "INSERT INTO 대화 (제목, 생성일시, 마지막_활동일시) VALUES (?, ?, ?)",
                    ("이전 대화", 지금, 지금),
                )
                conn.execute("UPDATE 채팅기록 SET 대화_id = ? WHERE 대화_id IS NULL", (cur.lastrowid,))
        # Claude 프로젝트처럼, 대화를 사업현황의 특정 사업과 1:1로 묶을 수 있게 하는 연결 컬럼.
        # NULL이면 특정 사업과 무관한 일반 대화.
        기존_대화_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(대화)")}
        if "사업_id" not in 기존_대화_컬럼:
            conn.execute("ALTER TABLE 대화 ADD COLUMN 사업_id INTEGER")
        # 긴 대화에서 API에 매번 보내는 최근 20개 밖의 오래된 부분을 담아두는 요약.
        # 요약_메시지수는 지금까지 이 요약에 반영된 메시지가 몇 개인지 — 다음번에 새로
        # "오래된" 취급을 받게 된 메시지만 델타로 요약에 덧붙이기 위한 커서 역할을 한다.
        if "요약" not in 기존_대화_컬럼:
            conn.execute("ALTER TABLE 대화 ADD COLUMN 요약 TEXT")
        if "요약_메시지수" not in 기존_대화_컬럼:
            conn.execute("ALTER TABLE 대화 ADD COLUMN 요약_메시지수 INTEGER DEFAULT 0")
        # 계정 도입 이전에 만들어진 대화는 사용자_id가 NULL로 남는다 — 특정 계정에
        # 억지로 귀속시키지 않고, 조회 시 "누구에게나 보이는 레거시 대화"로 취급한다.
        if "사용자_id" not in 기존_대화_컬럼:
            conn.execute("ALTER TABLE 대화 ADD COLUMN 사용자_id INTEGER")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_채팅기록_대화_id ON 채팅기록 (대화_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_대화_사용자_id ON 대화 (사용자_id)")

        # Claude 프로젝트처럼 이름·설명·지침·지식 파일을 가진 독립 작업공간. 사업_id는 선택 —
        # 걸어두면 그 사업의 현황 데이터가 프로젝트 대화마다 자동 컨텍스트로 붙는다.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 프로젝트 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                사용자_id INTEGER,
                이름 TEXT NOT NULL,
                설명 TEXT,
                지침 TEXT,
                사업_id INTEGER,
                생성일시 TEXT,
                수정일시 TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 프로젝트_지식 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                프로젝트_id INTEGER NOT NULL,
                파일명 TEXT NOT NULL,
                내용 TEXT NOT NULL,
                글자수 INTEGER NOT NULL,
                추가일시 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_프로젝트_사용자_id ON 프로젝트 (사용자_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_프로젝트_지식_프로젝트_id ON 프로젝트_지식 (프로젝트_id)")
        if "프로젝트_id" not in 기존_대화_컬럼:
            conn.execute("ALTER TABLE 대화 ADD COLUMN 프로젝트_id INTEGER")
            _사업연결_대화를_프로젝트로_이관(conn)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_대화_프로젝트_id ON 대화 (프로젝트_id)")

        # 클로드 앱의 👍/👎 — 답변 하나당 평가 하나(메시지_id가 그대로 PK라 다시 누르면 덮어쓴다).
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 메시지_피드백 (
                메시지_id INTEGER PRIMARY KEY,
                대화_id INTEGER NOT NULL,
                rating TEXT NOT NULL CHECK (rating IN ('up', 'down')),
                생성일시 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_메시지_피드백_대화_id ON 메시지_피드백 (대화_id)")
        conn.commit()
    finally:
        conn.close()


def 계정_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 계정 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                이름 TEXT UNIQUE NOT NULL,
                비밀번호_해시 TEXT NOT NULL,
                생성일시 TEXT
            )
            """
        )
        # 일정 알림 메일용 — 기존 DB에는 컬럼만 덧붙인다(데이터 유지).
        기존_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(계정)")}
        if "이메일" not in 기존_컬럼:
            conn.execute("ALTER TABLE 계정 ADD COLUMN 이메일 TEXT DEFAULT ''")
        if "일정알림_범위" not in 기존_컬럼:
            conn.execute("ALTER TABLE 계정 ADD COLUMN 일정알림_범위 TEXT DEFAULT '내 담당'")
        conn.commit()
    finally:
        conn.close()


def 계정_생성(이름: str, 비밀번호_해시: str) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 계정 (이름, 비밀번호_해시, 생성일시) VALUES (?, ?, ?)",
            (이름, 비밀번호_해시, 지금),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def 계정_이름으로_조회(이름: str) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM 계정 WHERE 이름 = ?", (이름,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 사업현황_컬럼_보강():
    """기존 DB에 없는 컬럼을 추가하고, 옛 상태값을 새 파이프라인 값으로 옮긴다 (데이터 유지)."""
    conn = sqlite3.connect(DB_PATH)
    try:
        기존_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(사업현황)")}
        if "진행상태" not in 기존_컬럼:
            conn.execute("ALTER TABLE 사업현황 ADD COLUMN 진행상태 TEXT DEFAULT 'RFP접수'")
        if "진행률" not in 기존_컬럼:
            conn.execute("ALTER TABLE 사업현황 ADD COLUMN 진행률 INTEGER DEFAULT 0")
        if "담당자" not in 기존_컬럼:
            conn.execute("ALTER TABLE 사업현황 ADD COLUMN 담당자 TEXT DEFAULT ''")
        # 예전 3단계(진행중/완료/보류) 데이터를 새 파이프라인 값으로 이관.
        # '진행중'은 이미 수주해 진행 중이던 건이라는 뜻이므로 '수행'으로 옮긴다 — 실제로 더 이른
        # 단계(제출/평가 등)에 있어야 할 건이 있다면 데이터 관리 탭에서 개별적으로 다시 확인 필요.
        conn.execute("UPDATE 사업현황 SET 진행상태 = '수행' WHERE 진행상태 = '진행중'")
        # 진행상태(7단계)를 사업단계(5단계+미분류)로 전면 교체한다. 기존 진행상태 값은 이 5단계 중
        # 어디에도 정확히 대응하지 않으므로(예: '완료'가 사업 수행 완료인지 계약 체결 완료인지 알 수
        # 없음) 억지로 자동 매핑하지 않고 '미분류'로 두어 담당자가 건별로 직접 재분류하게 한다.
        # 진행상태 컬럼 자체는 지우지 않고 남겨둔다(안전한 되돌리기용, 화면에서는 더 이상 안 씀).
        if "사업단계" not in 기존_컬럼:
            conn.execute("ALTER TABLE 사업현황 ADD COLUMN 사업단계 TEXT DEFAULT '미분류'")
        if "주관참여구분" not in 기존_컬럼:
            conn.execute("ALTER TABLE 사업현황 ADD COLUMN 주관참여구분 TEXT DEFAULT ''")
        conn.commit()
    finally:
        conn.close()


def 연간목표_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 연간목표 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                연도 INTEGER UNIQUE,
                목표매출 INTEGER,
                목표손익 INTEGER
            )
            """
        )
        conn.commit()
    finally:
        conn.close()


@_캐시
def 연간목표_불러오기() -> pd.DataFrame:
    conn = sqlite3.connect(DB_PATH)
    try:
        return pd.read_sql("SELECT * FROM 연간목표 ORDER BY 연도 DESC", conn)
    finally:
        conn.close()


def 연간목표_저장(연도: int, 목표매출: int, 목표손익: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "INSERT INTO 연간목표 (연도, 목표매출, 목표손익) VALUES (?, ?, ?) "
            "ON CONFLICT(연도) DO UPDATE SET 목표매출 = excluded.목표매출, 목표손익 = excluded.목표손익",
            (int(연도), int(목표매출), int(목표손익)),
        )
        conn.commit()
    finally:
        conn.close()
    연간목표_불러오기.clear()


def 투입인력_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 투입인력 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                사업_id INTEGER,
                이름 TEXT,
                역할 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_투입인력_사업_id ON 투입인력 (사업_id)")
        conn.commit()
    finally:
        conn.close()


@_캐시
def 투입인력_불러오기(사업_id: int) -> pd.DataFrame:
    conn = sqlite3.connect(DB_PATH)
    try:
        return pd.read_sql("SELECT * FROM 투입인력 WHERE 사업_id = ? ORDER BY id", conn, params=(int(사업_id),))
    finally:
        conn.close()


def 투입인력_저장(사업_id: int, 이름: str, 역할: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "INSERT INTO 투입인력 (사업_id, 이름, 역할) VALUES (?, ?, ?)", (int(사업_id), 이름, 역할)
        )
        conn.commit()
    finally:
        conn.close()
    투입인력_불러오기.clear()


def 투입인력_삭제(인력_id: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("DELETE FROM 투입인력 WHERE id = ?", (int(인력_id),))
        conn.commit()
    finally:
        conn.close()
    투입인력_불러오기.clear()


def 투입인력_단건조회(인력_id: int) -> dict | None:
    """AI 채팅의 인력 삭제 제안 미리보기 — id만으로 이름/역할을 보여주기 위함."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT id, 사업_id, 이름, 역할 FROM 투입인력 WHERE id = ?", (int(인력_id),)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 이력_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 이력 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                사업_id INTEGER,
                사업명 TEXT,
                유형 TEXT,
                내용 TEXT,
                작성자 TEXT,
                작성일시 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_이력_사업_id ON 이력 (사업_id)")
        conn.commit()
    finally:
        conn.close()


def 온톨로지_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 온톨로지_노드 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                유형 TEXT NOT NULL,
                이름 TEXT NOT NULL,
                사업_id INTEGER,
                생성일시 TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 온톨로지_관계 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                출발_노드_id INTEGER NOT NULL,
                도착_노드_id INTEGER NOT NULL,
                관계유형 TEXT NOT NULL,
                설명 TEXT,
                작성자 TEXT,
                생성일시 TEXT
            )
            """
        )
        # 노트 위키링크([[제목]])로 자동 생성되는 노드를 실제 노트와 안정적으로 연결하기 위한
        # 컬럼 — 이름(제목)만으로 매칭하면 노트 제목을 바꿀 때 그래프 연결이 끊긴다.
        기존_노드_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(온톨로지_노드)")}
        if "노트_id" not in 기존_노드_컬럼:
            conn.execute("ALTER TABLE 온톨로지_노드 ADD COLUMN 노트_id INTEGER")
        # 프로젝트별 독립 온톨로지 — 이 값이 NULL이면 기존 전역(노트 페이지) 그래프에 속한
        # 노드, 값이 있으면 그 프로젝트만의 격리된 그래프에 속한 노드다.
        if "프로젝트_id" not in 기존_노드_컬럼:
            conn.execute("ALTER TABLE 온톨로지_노드 ADD COLUMN 프로젝트_id INTEGER")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_온톨로지_노드_사업_id ON 온톨로지_노드 (사업_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_온톨로지_노드_노트_id ON 온톨로지_노드 (노트_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_온톨로지_노드_프로젝트_id ON 온톨로지_노드 (프로젝트_id)")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_온톨로지_관계_출발_노드_id ON 온톨로지_관계 (출발_노드_id)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_온톨로지_관계_도착_노드_id ON 온톨로지_관계 (도착_노드_id)"
        )
        conn.commit()
    finally:
        conn.close()


@_캐시
def 사업현황_불러오기() -> pd.DataFrame:
    conn = sqlite3.connect(DB_PATH)
    try:
        return pd.read_sql("SELECT * FROM 사업현황", conn)
    finally:
        conn.close()


def _sqlite호환값(값):
    if pd.isna(값):
        return None
    if isinstance(값, (int, float, str)):
        return 값
    return 값.item() if hasattr(값, "item") else str(값)


def _이력_저장(conn: sqlite3.Connection, 사업_id, 사업명: str, 유형: str, 내용: str, 작성자: str) -> None:
    conn.execute(
        "INSERT INTO 이력 (사업_id, 사업명, 유형, 내용, 작성자, 작성일시) VALUES (?, ?, ?, ?, ?, ?)",
        (
            int(사업_id) if 사업_id is not None else None,
            사업명,
            유형,
            내용,
            작성자 or "미상",
            _dt.datetime.now().isoformat(timespec="seconds"),
        ),
    )


def 사업현황_저장(편집_df: pd.DataFrame, 원본_df: pd.DataFrame, 작성자: str = "") -> None:
    """데이터 관리 탭에서 편집한 결과를 원본과 비교해 SQLite에 반영하고, 변경 이력을 함께 남긴다."""
    편집_df = 편집_df.dropna(subset=["업체명", "용역명"], how="all").copy()
    for 컬럼 in 금액_컬럼들:
        편집_df[컬럼] = pd.to_numeric(편집_df[컬럼], errors="coerce").fillna(0).astype(int)
    편집_df["진행률"] = pd.to_numeric(편집_df["진행률"], errors="coerce").fillna(0).clip(0, 100).astype(int)
    편집_df["사업단계"] = 편집_df["사업단계"].fillna("미분류")
    편집_df["담당자"] = 편집_df["담당자"].fillna("")
    편집_df["주관참여구분"] = 편집_df["주관참여구분"].fillna("")
    for 컬럼 in ["시작일", "종료일"]:
        편집_df[컬럼] = pd.to_datetime(편집_df[컬럼], errors="coerce").dt.strftime("%Y-%m-%d")

    원본_id_별로 = {int(row["id"]): row.to_dict() for _, row in 원본_df.iterrows()}
    원본_id_집합 = set(원본_id_별로.keys())
    편집_id_집합 = set(편집_df["id"].dropna().astype(int))

    conn = sqlite3.connect(DB_PATH)
    try:
        삭제할_id = 원본_id_집합 - 편집_id_집합
        for id_ in 삭제할_id:
            원본행 = 원본_id_별로[id_]
            conn.execute("DELETE FROM 사업현황 WHERE id = ?", (int(id_),))
            _이력_저장(
                conn, id_, f"{원본행['업체명']} · {원본행['용역명']}",
                "삭제", "사업이 삭제되었습니다.", 작성자,
            )

        나머지_컬럼 = [c for c in 편집_컬럼순서 if c != "id"]
        for _, row in 편집_df.iterrows():
            값들 = [_sqlite호환값(row[c]) for c in 나머지_컬럼]
            사업명 = f"{row['업체명']} · {row['용역명']}"
            if pd.isna(row["id"]):
                cur = conn.execute(
                    f"INSERT INTO 사업현황 ({', '.join(나머지_컬럼)}) VALUES ({', '.join(['?'] * len(나머지_컬럼))})",
                    값들,
                )
                _이력_저장(conn, cur.lastrowid, 사업명, "추가", "신규 사업이 등록되었습니다.", 작성자)
            else:
                id_ = int(row["id"])
                원본행 = 원본_id_별로.get(id_, {})
                변경내용 = []
                for 컬럼 in 나머지_컬럼:
                    이전값 = _sqlite호환값(원본행.get(컬럼))
                    새값 = _sqlite호환값(row[컬럼])
                    if 이전값 != 새값:
                        변경내용.append(f"{컬럼}: {이전값} → {새값}")
                if 변경내용:
                    set절 = ", ".join(f"{c} = ?" for c in 나머지_컬럼)
                    conn.execute(f"UPDATE 사업현황 SET {set절} WHERE id = ?", 값들 + [id_])
                    _이력_저장(conn, id_, 사업명, "수정", "; ".join(변경내용), 작성자)
        conn.commit()
    finally:
        conn.close()
    사업현황_불러오기.clear()
    전체_이력_불러오기.clear()


# ---------- 사업현황 단일 행 전용 함수 ----------
# 사업현황_저장()은 "데이터 관리" 탭의 스프레드시트 편집처럼 전체 테이블을 diff해서
# 삭제까지 감지해야 하는 벌크 편집에 맞춰져 있다 — id 하나가 편집_df에 없으면 삭제로
# 간주하므로 부분 목록을 넘길 수 없고, 매번 원본_df.iterrows()로 전체를 훑는다. AI 제안
# (propose_add/update/delete_business)은 항상 딱 한 행만 바뀌는데도 매번 이 전체 diff를
# 태워야 했다 — 아래 세 함수는 그 경우만을 위한 경량 경로로, 전체 테이블을 안 읽고 해당
# 행만 INSERT/UPDATE/DELETE + 이력 기록한다. 데이터 관리 탭/사업현황_저장은 그대로 둔다.


def 사업현황_행_추가(값: dict, 작성자: str = "") -> int:
    나머지_컬럼 = [c for c in 편집_컬럼순서 if c != "id"]
    conn = sqlite3.connect(DB_PATH)
    try:
        값들 = [_sqlite호환값(값.get(c)) for c in 나머지_컬럼]
        cur = conn.execute(
            f"INSERT INTO 사업현황 ({', '.join(나머지_컬럼)}) VALUES ({', '.join(['?'] * len(나머지_컬럼))})",
            값들,
        )
        사업명 = f"{값.get('업체명', '')} · {값.get('용역명', '')}"
        _이력_저장(conn, cur.lastrowid, 사업명, "추가", "신규 사업이 등록되었습니다.", 작성자)
        conn.commit()
        새_id = cur.lastrowid
    finally:
        conn.close()
    사업현황_불러오기.clear()
    전체_이력_불러오기.clear()
    return 새_id


def 사업현황_행_수정(id_: int, 변경필드: dict, 작성자: str = "") -> None:
    나머지_컬럼 = [c for c in 편집_컬럼순서 if c != "id"]
    반영할_필드 = {k: v for k, v in 변경필드.items() if k in 나머지_컬럼}
    if not 반영할_필드:
        return
    conn = sqlite3.connect(DB_PATH)
    try:
        기존행 = conn.execute(
            f"SELECT {', '.join(나머지_컬럼)} FROM 사업현황 WHERE id = ?", (int(id_),)
        ).fetchone()
        if 기존행 is None:
            return
        기존_맵 = dict(zip(나머지_컬럼, 기존행))
        변경내용, set절_컬럼, 값들 = [], [], []
        for 컬럼, 새값 in 반영할_필드.items():
            이전값 = _sqlite호환값(기존_맵.get(컬럼))
            새값 = _sqlite호환값(새값)
            if 이전값 != 새값:
                변경내용.append(f"{컬럼}: {이전값} → {새값}")
                set절_컬럼.append(컬럼)
                값들.append(새값)
        if not 변경내용:
            return
        set절 = ", ".join(f"{c} = ?" for c in set절_컬럼)
        conn.execute(f"UPDATE 사업현황 SET {set절} WHERE id = ?", 값들 + [int(id_)])
        사업명 = f"{기존_맵.get('업체명', '')} · {기존_맵.get('용역명', '')}"
        _이력_저장(conn, id_, 사업명, "수정", "; ".join(변경내용), 작성자)
        conn.commit()
    finally:
        conn.close()
    사업현황_불러오기.clear()
    전체_이력_불러오기.clear()


def 사업현황_행_삭제(id_: int, 작성자: str = "") -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        원본행 = conn.execute("SELECT 업체명, 용역명 FROM 사업현황 WHERE id = ?", (int(id_),)).fetchone()
        if 원본행 is None:
            return
        conn.execute("DELETE FROM 사업현황 WHERE id = ?", (int(id_),))
        _이력_저장(conn, id_, f"{원본행[0]} · {원본행[1]}", "삭제", "사업이 삭제되었습니다.", 작성자)
        conn.commit()
    finally:
        conn.close()
    사업현황_불러오기.clear()
    전체_이력_불러오기.clear()


def 이력_불러오기(사업_id: int) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT 유형, 내용, 작성자, 작성일시 FROM 이력 WHERE 사업_id = ? ORDER BY id DESC",
            (int(사업_id),),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


@_캐시
def 전체_이력_불러오기() -> pd.DataFrame:
    conn = sqlite3.connect(DB_PATH)
    try:
        return pd.read_sql("SELECT 사업_id, 유형, 내용, 작성일시 FROM 이력", conn)
    finally:
        conn.close()


def 이력_저장(사업_id: int, 유형: str, 내용: str, 작성자: str, 사업명: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        _이력_저장(conn, 사업_id, 사업명, 유형, 내용, 작성자)
        conn.commit()
    finally:
        conn.close()
    전체_이력_불러오기.clear()


def 대화_목록_불러오기(사용자_id: int | None = None) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 제목, 생성일시, 마지막_활동일시, 사업_id, 사용자_id, 프로젝트_id FROM 대화 "
            "WHERE 사용자_id = ? OR 사용자_id IS NULL ORDER BY 마지막_활동일시 DESC",
            (사용자_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 대화_조회(대화_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT id, 제목, 생성일시, 마지막_활동일시, 사업_id, 사용자_id, 프로젝트_id FROM 대화 WHERE id = ?",
            (대화_id,),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 대화_생성(사업_id: int | None = None, 사용자_id: int | None = None, 프로젝트_id: int | None = None) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 대화 (제목, 생성일시, 마지막_활동일시, 사업_id, 사용자_id, 프로젝트_id) VALUES (?, ?, ?, ?, ?, ?)",
            (None, 지금, 지금, 사업_id, 사용자_id, 프로젝트_id),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def 대화_제목_설정(대화_id: int, 제목: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("UPDATE 대화 SET 제목 = ? WHERE id = ?", (제목, 대화_id))
        conn.commit()
    finally:
        conn.close()


def 대화_요약_불러오기(대화_id: int) -> tuple[str | None, int]:
    conn = sqlite3.connect(DB_PATH)
    try:
        row = conn.execute("SELECT 요약, 요약_메시지수 FROM 대화 WHERE id = ?", (대화_id,)).fetchone()
        if not row:
            return None, 0
        return row[0], row[1] or 0
    finally:
        conn.close()


def 대화_요약_저장(대화_id: int, 요약: str, 메시지수: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "UPDATE 대화 SET 요약 = ?, 요약_메시지수 = ? WHERE id = ?", (요약, 메시지수, 대화_id)
        )
        conn.commit()
    finally:
        conn.close()


# ---------------- 프로젝트 ----------------

_프로젝트_수정_허용_필드 = {"이름", "설명", "지침", "사업_id"}


def 프로젝트_목록_불러오기(사용자_id: int | None) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT p.id, p.이름, p.설명, p.사업_id, p.생성일시, p.수정일시,
                   (SELECT COUNT(*) FROM 대화 WHERE 프로젝트_id = p.id) AS 대화수,
                   (SELECT COUNT(*) FROM 프로젝트_지식 WHERE 프로젝트_id = p.id) AS 지식수,
                   COALESCE((SELECT MAX(마지막_활동일시) FROM 대화 WHERE 프로젝트_id = p.id), p.수정일시) AS 최근_활동
            FROM 프로젝트 p
            WHERE p.사용자_id = ? OR p.사용자_id IS NULL
            ORDER BY 최근_활동 DESC
            """,
            (사용자_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 프로젝트_조회(프로젝트_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM 프로젝트 WHERE id = ?", (프로젝트_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 프로젝트_생성(사용자_id: int | None, 이름: str, 설명: str = "", 지침: str = "", 사업_id: int | None = None) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 프로젝트 (사용자_id, 이름, 설명, 지침, 사업_id, 생성일시, 수정일시) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (사용자_id, 이름, 설명, 지침, 사업_id, 지금, 지금),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def 프로젝트_수정(프로젝트_id: int, 변경: dict) -> None:
    변경 = {k: v for k, v in 변경.items() if k in _프로젝트_수정_허용_필드}
    if not 변경:
        return
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        set절 = ", ".join(f"{k} = ?" for k in 변경) + ", 수정일시 = ?"
        conn.execute(f"UPDATE 프로젝트 SET {set절} WHERE id = ?", (*변경.values(), 지금, 프로젝트_id))
        conn.commit()
    finally:
        conn.close()


def 프로젝트_삭제(프로젝트_id: int) -> None:
    """프로젝트와 지식 파일만 지우고, 속했던 대화는 일반 대화로 남긴다(대화를 잃지 않게)."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("UPDATE 대화 SET 프로젝트_id = NULL WHERE 프로젝트_id = ?", (프로젝트_id,))
        conn.execute("DELETE FROM 프로젝트_지식 WHERE 프로젝트_id = ?", (프로젝트_id,))
        conn.execute("DELETE FROM 프로젝트 WHERE id = ?", (프로젝트_id,))
        conn.commit()
    finally:
        conn.close()


def 프로젝트_지식_목록(프로젝트_id: int) -> list[dict]:
    """내용 본문은 빼고 목록 표시에 필요한 메타만 — 본문은 크다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 파일명, 글자수, 추가일시 FROM 프로젝트_지식 WHERE 프로젝트_id = ? ORDER BY id",
            (프로젝트_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 프로젝트_지식_본문_불러오기(프로젝트_id: int) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 파일명, 내용, 글자수 FROM 프로젝트_지식 WHERE 프로젝트_id = ? ORDER BY id",
            (프로젝트_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 프로젝트_지식_추가(프로젝트_id: int, 파일명: str, 내용: str) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 프로젝트_지식 (프로젝트_id, 파일명, 내용, 글자수, 추가일시) VALUES (?, ?, ?, ?, ?)",
            (프로젝트_id, 파일명, 내용, len(내용), 지금),
        )
        conn.execute("UPDATE 프로젝트 SET 수정일시 = ? WHERE id = ?", (지금, 프로젝트_id))
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def 프로젝트_지식_삭제(프로젝트_id: int, 지식_id: int) -> bool:
    conn = sqlite3.connect(DB_PATH)
    try:
        cur = conn.execute(
            "DELETE FROM 프로젝트_지식 WHERE id = ? AND 프로젝트_id = ?", (지식_id, 프로젝트_id)
        )
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def 프로젝트_지식_총글자수(프로젝트_id: int) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        return conn.execute(
            "SELECT COALESCE(SUM(글자수), 0) FROM 프로젝트_지식 WHERE 프로젝트_id = ?", (프로젝트_id,)
        ).fetchone()[0]
    finally:
        conn.close()


def 대화_삭제(대화_id: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "DELETE FROM 메시지_피드백 WHERE 메시지_id IN (SELECT id FROM 채팅기록 WHERE 대화_id = ?)",
            (대화_id,),
        )
        conn.execute("DELETE FROM 채팅기록 WHERE 대화_id = ?", (대화_id,))
        conn.execute("DELETE FROM 대화 WHERE id = ?", (대화_id,))
        conn.commit()
    finally:
        conn.close()


def 채팅기록_불러오기(대화_id: int) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT c.id, c.role, c.content, f.rating FROM 채팅기록 c "
            "LEFT JOIN 메시지_피드백 f ON f.메시지_id = c.id "
            "WHERE c.대화_id = ? ORDER BY c.id",
            (대화_id,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 채팅기록_마지막_삭제(대화_id: int) -> None:
    """가장 최근 메시지 1개를 지운다 — 응답 재생성(retry) 시 이전 답변을 지우고
    같은 질문으로 다시 받기 위해 쓴다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        row = conn.execute(
            "SELECT id FROM 채팅기록 WHERE 대화_id = ? ORDER BY id DESC LIMIT 1", (대화_id,)
        ).fetchone()
        if row:
            conn.execute("DELETE FROM 메시지_피드백 WHERE 메시지_id = ?", (row[0],))
            conn.execute("DELETE FROM 채팅기록 WHERE id = ?", (row[0],))
        conn.commit()
    finally:
        conn.close()


def 채팅기록_인덱스_이후_삭제(대화_id: int, 인덱스: int) -> None:
    """채팅기록_불러오기가 주는 순서(0-based) 기준으로 그 인덱스 이후 메시지를 전부 지운다.

    클로드 앱의 '메시지 편집'에 쓴다 — 과거 사용자 메시지를 고쳐서 다시 보내면 그 뒤에
    있던 오래된 답변·후속 대화는 버리고 고친 질문부터 새로 이어간다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        ids = [row[0] for row in conn.execute(
            "SELECT id FROM 채팅기록 WHERE 대화_id = ? ORDER BY id", (대화_id,)
        ).fetchall()]
        지울_id들 = ids[인덱스:]
        if 지울_id들:
            conn.executemany("DELETE FROM 메시지_피드백 WHERE 메시지_id = ?", [(i,) for i in 지울_id들])
            conn.executemany("DELETE FROM 채팅기록 WHERE id = ?", [(i,) for i in 지울_id들])
            conn.commit()
    finally:
        conn.close()


def 메시지_피드백_저장(메시지_id: int, 대화_id: int, rating: str | None) -> None:
    """클로드 앱의 👍/👎 — 같은 메시지에 다시 누르면 덮어쓰고, None이면(같은 값을 다시
    눌러 취소) 평가를 지운다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        if rating is None:
            conn.execute("DELETE FROM 메시지_피드백 WHERE 메시지_id = ?", (메시지_id,))
        else:
            지금 = _dt.datetime.now().isoformat(timespec="seconds")
            conn.execute(
                "INSERT INTO 메시지_피드백 (메시지_id, 대화_id, rating, 생성일시) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(메시지_id) DO UPDATE SET rating = excluded.rating, 생성일시 = excluded.생성일시",
                (메시지_id, 대화_id, rating, 지금),
            )
        conn.commit()
    finally:
        conn.close()


def _LIKE_이스케이프(값: str) -> str:
    return 값.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def 대화_검색(사용자_id: int | None, 검색어: str, 최대개수: int = 30) -> list[dict]:
    """사이드바 검색 — 제목뿐 아니라 채팅 내용 전문까지 훑는다(Claude.ai의 대화 검색과 동일).
    대화당 검색어가 등장하는 가장 최근 메시지 하나만 미리보기로 돌려준다."""
    패턴 = f"%{_LIKE_이스케이프(검색어)}%"
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        본문_매치 = conn.execute(
            """
            SELECT c.id AS 대화_id, c.제목, c.마지막_활동일시, c.프로젝트_id,
                   m.content AS 미리보기
            FROM 채팅기록 m
            JOIN 대화 c ON c.id = m.대화_id
            WHERE (c.사용자_id = ? OR c.사용자_id IS NULL)
              AND m.content LIKE ? ESCAPE '\\'
              AND m.id = (
                  SELECT MAX(m2.id) FROM 채팅기록 m2
                  WHERE m2.대화_id = m.대화_id AND m2.content LIKE ? ESCAPE '\\'
              )
            ORDER BY c.마지막_활동일시 DESC
            LIMIT ?
            """,
            (사용자_id, 패턴, 패턴, 최대개수),
        ).fetchall()
        결과 = [dict(row) for row in 본문_매치]

        제목_매치 = conn.execute(
            "SELECT id AS 대화_id, 제목, 마지막_활동일시, 프로젝트_id FROM 대화 "
            "WHERE (사용자_id = ? OR 사용자_id IS NULL) AND 제목 LIKE ? ESCAPE '\\'",
            (사용자_id, 패턴),
        ).fetchall()
        이미_있음 = {r["대화_id"] for r in 결과}
        for row in 제목_매치:
            d = dict(row)
            if d["대화_id"] not in 이미_있음:
                d["미리보기"] = None
                결과.append(d)

        결과.sort(key=lambda r: r["마지막_활동일시"], reverse=True)
        return 결과[:최대개수]
    finally:
        conn.close()


def 채팅기록_저장(대화_id: int, role: str, content: str) -> int:
    """저장한 행의 id를 돌려준다 — 스트리밍 응답이 방금 저장한 assistant 메시지에
    바로 👍/👎를 달 수 있으려면(새로고침 없이) 프론트가 그 id를 알아야 한다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 채팅기록 (role, content, 생성일시, 대화_id) VALUES (?, ?, ?, ?)",
            (role, content, 지금, 대화_id),
        )
        conn.execute("UPDATE 대화 SET 마지막_활동일시 = ? WHERE id = ?", (지금, 대화_id))
        if role == "user":
            row = conn.execute("SELECT 제목 FROM 대화 WHERE id = ?", (대화_id,)).fetchone()
            if row and not row[0]:
                제목 = content.strip().splitlines()[0][:30]
                conn.execute("UPDATE 대화 SET 제목 = ? WHERE id = ?", (제목, 대화_id))
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


@_캐시
def 온톨로지_노드_불러오기(프로젝트_id: int | None = None) -> pd.DataFrame:
    """프로젝트_id가 None이면 기존 전역 그래프(노트 페이지), 값이 있으면 그 프로젝트만의
    격리된 그래프를 돌려준다. 기존 행은 모두 프로젝트_id가 NULL이라 인자 없이 부르던
    기존 호출부의 동작은 그대로 유지된다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        if 프로젝트_id is None:
            return pd.read_sql("SELECT * FROM 온톨로지_노드 WHERE 프로젝트_id IS NULL", conn)
        return pd.read_sql(
            "SELECT * FROM 온톨로지_노드 WHERE 프로젝트_id = ?", conn, params=(int(프로젝트_id),)
        )
    finally:
        conn.close()


@_캐시
def 온톨로지_관계_불러오기(프로젝트_id: int | None = None) -> pd.DataFrame:
    """관계 테이블 자체엔 프로젝트_id가 없어 출발 노드의 프로젝트_id로 스코프를 가른다 —
    관계를 만들 때 항상 같은 스코프의 두 노드끼리만 잇기 때문에 출발 쪽만 봐도 충분하다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        조건 = "n.프로젝트_id IS NULL" if 프로젝트_id is None else "n.프로젝트_id = ?"
        인자 = () if 프로젝트_id is None else (int(프로젝트_id),)
        return pd.read_sql(
            f"""
            SELECT r.* FROM 온톨로지_관계 r
            JOIN 온톨로지_노드 n ON n.id = r.출발_노드_id
            WHERE {조건}
            """,
            conn,
            params=인자,
        )
    finally:
        conn.close()


def _온톨로지_노드_획득(
    conn: sqlite3.Connection, 노드: dict, 전체_df: pd.DataFrame | None = None, 프로젝트_id: int | None = None
) -> int:
    """노드 설명(유형/이름/사업_id)에 해당하는 온톨로지 노드를 찾고, 없으면 새로 만든다.

    프로젝트_id가 있으면(프로젝트 전용 자동 온톨로지) 사업 연결 없이 유형+이름만으로
    그 프로젝트 스코프 안에서 매칭한다 — 다른 프로젝트나 전역 그래프의 같은 이름 노드와
    절대 섞이지 않는다."""
    유형 = (노드.get("유형") or "개념").strip()
    이름 = (노드.get("이름") or "").strip()

    if 프로젝트_id is not None:
        row = conn.execute(
            "SELECT id FROM 온톨로지_노드 WHERE 유형 = ? AND 이름 = ? AND 프로젝트_id = ?",
            (유형, 이름, int(프로젝트_id)),
        ).fetchone()
        if row:
            return row[0]
        cur = conn.execute(
            "INSERT INTO 온톨로지_노드 (유형, 이름, 사업_id, 프로젝트_id, 생성일시) VALUES (?, ?, NULL, ?, ?)",
            (유형, 이름, int(프로젝트_id), _dt.datetime.now().isoformat(timespec="seconds")),
        )
        return cur.lastrowid

    사업_id = 노드.get("사업_id")

    if 사업_id:
        row = conn.execute("SELECT id FROM 온톨로지_노드 WHERE 사업_id = ?", (int(사업_id),)).fetchone()
        if row:
            return row[0]
        if not 이름:
            사업행 = 전체_df[전체_df["id"] == int(사업_id)]
            이름 = 사업행.iloc[0]["용역명"] if not 사업행.empty else f"사업#{사업_id}"
        cur = conn.execute(
            "INSERT INTO 온톨로지_노드 (유형, 이름, 사업_id, 생성일시) VALUES (?, ?, ?, ?)",
            ("사업", 이름, int(사업_id), _dt.datetime.now().isoformat(timespec="seconds")),
        )
        return cur.lastrowid

    row = conn.execute(
        "SELECT id FROM 온톨로지_노드 WHERE 유형 = ? AND 이름 = ? AND 사업_id IS NULL", (유형, 이름)
    ).fetchone()
    if row:
        return row[0]
    cur = conn.execute(
        "INSERT INTO 온톨로지_노드 (유형, 이름, 사업_id, 생성일시) VALUES (?, ?, ?, ?)",
        (유형, 이름, None, _dt.datetime.now().isoformat(timespec="seconds")),
    )
    return cur.lastrowid


_위키링크_패턴 = re.compile(r"\[\[([^\]]+)\]\]")


def _노트_노드_획득(conn: sqlite3.Connection, 노트_id: int, 제목: str) -> int:
    """노트_id로 연결된 온톨로지 노드를 찾고, 없으면 만든다.

    AI 채팅의 propose_add_relations가 예전부터 노트를 유형='노트'+이름 매칭만으로
    다뤄왔으므로, 노트_id로 못 찾으면 이름으로 한 번 더 찾아 그 노드에 노트_id를
    백필한다(중복 노드 생성 방지). 제목이 바뀌었으면(=노트_id는 같은데 저장된
    이름이 다름) 노드 이름도 같이 갱신한다.
    """
    row = conn.execute("SELECT id, 이름 FROM 온톨로지_노드 WHERE 노트_id = ?", (int(노트_id),)).fetchone()
    if row:
        if row[1] != 제목:
            conn.execute("UPDATE 온톨로지_노드 SET 이름 = ? WHERE id = ?", (제목, row[0]))
        return row[0]

    row = conn.execute(
        "SELECT id FROM 온톨로지_노드 WHERE 유형 = '노트' AND 이름 = ? AND 노트_id IS NULL", (제목,)
    ).fetchone()
    if row:
        conn.execute("UPDATE 온톨로지_노드 SET 노트_id = ? WHERE id = ?", (int(노트_id), row[0]))
        return row[0]

    cur = conn.execute(
        "INSERT INTO 온톨로지_노드 (유형, 이름, 사업_id, 노트_id, 생성일시) VALUES ('노트', ?, NULL, ?, ?)",
        (제목, int(노트_id), _dt.datetime.now().isoformat(timespec="seconds")),
    )
    return cur.lastrowid


def _위키링크_대상_노드_획득(conn: sqlite3.Connection, 링크제목: str) -> int:
    """위키링크가 가리키는 제목에 실제 노트가 있으면 그 노드로, 없으면(옵시디언의
    "아직 안 쓴 노트" 링크처럼) 노트_id 없는 팬텀 개념 노드로 연결한다."""
    노트행 = conn.execute("SELECT id FROM 노트 WHERE 제목 = ?", (링크제목,)).fetchone()
    if 노트행:
        return _노트_노드_획득(conn, 노트행[0], 링크제목)

    row = conn.execute(
        "SELECT id FROM 온톨로지_노드 WHERE 유형 = '노트' AND 이름 = ? AND 노트_id IS NULL", (링크제목,)
    ).fetchone()
    if row:
        return row[0]
    cur = conn.execute(
        "INSERT INTO 온톨로지_노드 (유형, 이름, 사업_id, 노트_id, 생성일시) VALUES ('노트', ?, NULL, NULL, ?)",
        (링크제목, _dt.datetime.now().isoformat(timespec="seconds")),
    )
    return cur.lastrowid


def 노트_위키링크_동기화(노트_id: int, 제목: str, 내용: str) -> None:
    """노트 본문의 [[다른 노트]] 표기를 그래프 엣지와 동기화한다(옵시디언 위키링크).

    매번 이 노트에서 나간 '위키링크' 작성자 엣지 전체를 최신 본문 기준으로 다시
    계산해 diff한다 — AI 채팅이 propose_add_relations로 만든 엣지(작성자='AI채팅')나
    그래프에서 직접 이은 엣지(작성자='그래프클릭')는 작성자가 달라 절대 건드리지
    않는다.
    """
    링크제목들 = {
        조각.split("|", 1)[0].split("#", 1)[0].strip()
        for 조각 in _위키링크_패턴.findall(내용 or "")
    }
    링크제목들 = {t for t in 링크제목들 if t and t != 제목}

    conn = sqlite3.connect(DB_PATH)
    try:
        출발_노드_id = _노트_노드_획득(conn, 노트_id, 제목)
        목표_노드id_집합 = {_위키링크_대상_노드_획득(conn, t) for t in 링크제목들}

        기존_엣지들 = conn.execute(
            "SELECT id, 도착_노드_id FROM 온톨로지_관계 "
            "WHERE 출발_노드_id = ? AND 관계유형 = '위키링크' AND 작성자 = '위키링크'",
            (출발_노드_id,),
        ).fetchall()
        기존_도착id_맵 = {도착: id_ for id_, 도착 in 기존_엣지들}

        지울_엣지id들 = [id_ for 도착, id_ in 기존_도착id_맵.items() if 도착 not in 목표_노드id_집합]
        for 엣지id in 지울_엣지id들:
            conn.execute("DELETE FROM 온톨로지_관계 WHERE id = ?", (엣지id,))

        추가할_도착id들 = 목표_노드id_집합 - set(기존_도착id_맵.keys())
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        for 도착_노드id in 추가할_도착id들:
            conn.execute(
                "INSERT INTO 온톨로지_관계 (출발_노드_id, 도착_노드_id, 관계유형, 설명, 작성자, 생성일시) "
                "VALUES (?, ?, '위키링크', '', '위키링크', ?)",
                (출발_노드_id, 도착_노드id, 지금),
            )

        if 지울_엣지id들:
            _온톨로지_고아노드_정리(conn)
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def 온톨로지_관계_추가(
    관계목록: list[dict], 전체_df: pd.DataFrame | None = None, 작성자: str = "AI채팅",
    프로젝트_id: int | None = None,
) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        for 관계 in 관계목록:
            노드1_id = _온톨로지_노드_획득(
                conn,
                {"유형": 관계.get("노드1_유형"), "이름": 관계.get("노드1_이름"), "사업_id": 관계.get("노드1_사업_id")},
                전체_df,
                프로젝트_id,
            )
            노드2_id = _온톨로지_노드_획득(
                conn,
                {"유형": 관계.get("노드2_유형"), "이름": 관계.get("노드2_이름"), "사업_id": 관계.get("노드2_사업_id")},
                전체_df,
                프로젝트_id,
            )
            conn.execute(
                "INSERT INTO 온톨로지_관계 (출발_노드_id, 도착_노드_id, 관계유형, 설명, 작성자, 생성일시) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    노드1_id, 노드2_id, 관계.get("관계유형", ""), 관계.get("설명", ""),
                    작성자, _dt.datetime.now().isoformat(timespec="seconds"),
                ),
            )
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def _온톨로지_고아노드_정리(conn: sqlite3.Connection) -> None:
    """어떤 관계에도 더 이상 연결되지 않은 노드를 정리한다."""
    conn.execute(
        """
        DELETE FROM 온톨로지_노드
        WHERE id NOT IN (SELECT 출발_노드_id FROM 온톨로지_관계)
          AND id NOT IN (SELECT 도착_노드_id FROM 온톨로지_관계)
        """
    )


def 온톨로지_관계_삭제(관계_id: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("DELETE FROM 온톨로지_관계 WHERE id = ?", (int(관계_id),))
        _온톨로지_고아노드_정리(conn)
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def 온톨로지_관계_수정(관계_id: int, 변경필드: dict) -> None:
    """관계유형/설명만 고친다 — 어느 노드끼리 연결됐는지(출발/도착) 자체를 바꾸는
    건 지원하지 않는다(그건 삭제 후 재생성이 더 명확함)."""
    허용_필드 = {"관계유형", "설명"}
    반영할_필드 = {k: v for k, v in 변경필드.items() if k in 허용_필드 and v is not None}
    if not 반영할_필드:
        return
    conn = sqlite3.connect(DB_PATH)
    try:
        set절 = ", ".join(f"{c} = ?" for c in 반영할_필드)
        conn.execute(f"UPDATE 온톨로지_관계 SET {set절} WHERE id = ?", [*반영할_필드.values(), int(관계_id)])
        conn.commit()
    finally:
        conn.close()
    온톨로지_관계_불러오기.clear()


def 온톨로지_초기화(프로젝트_id: int | None = None) -> None:
    """프로젝트_id가 없으면(기존 동작 그대로) 전역 그래프만, 있으면 그 프로젝트 그래프만 지운다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        조건 = "프로젝트_id IS NULL" if 프로젝트_id is None else "프로젝트_id = ?"
        인자 = () if 프로젝트_id is None else (int(프로젝트_id),)
        conn.execute(
            f"DELETE FROM 온톨로지_관계 WHERE 출발_노드_id IN (SELECT id FROM 온톨로지_노드 WHERE {조건})",
            인자,
        )
        conn.execute(f"DELETE FROM 온톨로지_노드 WHERE {조건}", 인자)
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def 온톨로지_관계_프로젝트_id_조회(관계_id: int) -> int | None:
    """관계 하나가 어느 프로젝트 그래프에 속하는지(전역이면 None) — 소유권 검사용."""
    conn = sqlite3.connect(DB_PATH)
    try:
        row = conn.execute(
            "SELECT n.프로젝트_id FROM 온톨로지_관계 r JOIN 온톨로지_노드 n ON n.id = r.출발_노드_id WHERE r.id = ?",
            (int(관계_id),),
        ).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def 온톨로지_노드_프로젝트_id_조회(노드_id: int) -> int | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        row = conn.execute("SELECT 프로젝트_id FROM 온톨로지_노드 WHERE id = ?", (int(노드_id),)).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def 온톨로지_관계_직접추가(노드1_id: int, 노드2_id: int, 관계유형: str, 설명: str, 작성자: str) -> None:
    """그래프에서 이미 존재하는 두 노드를 클릭으로 골라 바로 관계를 잇는다(신규 노드 생성 없음)."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "INSERT INTO 온톨로지_관계 (출발_노드_id, 도착_노드_id, 관계유형, 설명, 작성자, 생성일시) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (int(노드1_id), int(노드2_id), 관계유형, 설명, 작성자, _dt.datetime.now().isoformat(timespec="seconds")),
        )
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def 온톨로지_검색(검색어: str | None = None) -> list[dict]:
    """노드/관계유형/설명에서 검색어로 관계를 찾는다. 검색어가 없으면 전체를 반환한다."""
    노드_df = 온톨로지_노드_불러오기()
    관계_df = 온톨로지_관계_불러오기()
    if 노드_df.empty or 관계_df.empty:
        return []

    노드_이름표 = 노드_df[["id", "이름", "유형"]]
    표시용_df = (
        관계_df.merge(
            노드_이름표.rename(columns={"id": "출발_노드_id", "이름": "출발", "유형": "출발유형"}),
            on="출발_노드_id", how="left",
        ).merge(
            노드_이름표.rename(columns={"id": "도착_노드_id", "이름": "도착", "유형": "도착유형"}),
            on="도착_노드_id", how="left",
        )
    )

    if 검색어:
        조건 = (
            표시용_df["출발"].str.contains(검색어, case=False, na=False)
            | 표시용_df["도착"].str.contains(검색어, case=False, na=False)
            | 표시용_df["관계유형"].str.contains(검색어, case=False, na=False)
            | 표시용_df["설명"].fillna("").str.contains(검색어, case=False, na=False)
        )
        표시용_df = 표시용_df[조건]

    return 표시용_df[["id", "출발", "관계유형", "도착", "설명", "작성자", "생성일시"]].to_dict("records")


def 노트_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 노트 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                제목 TEXT NOT NULL,
                내용 TEXT,
                위키_내용 TEXT,
                태그 TEXT,
                생성일시 TEXT,
                수정일시 TEXT
            )
            """
        )
        기존_노트_컬럼 = {row[1] for row in conn.execute("PRAGMA table_info(노트)")}
        # 고정컨텍스트: 이 노트를 AI 채팅의 모든 요청에 항상 참고시킬지 여부(CLAUDE.md 스타일).
        if "고정컨텍스트" not in 기존_노트_컬럼:
            conn.execute("ALTER TABLE 노트 ADD COLUMN 고정컨텍스트 INTEGER DEFAULT 0")
        # 최근수정자: 사람이 직접 편집("직접 편집")했는지 AI 채팅("AI채팅")이 만들었는지 구분 표시용.
        if "최근수정자" not in 기존_노트_컬럼:
            conn.execute("ALTER TABLE 노트 ADD COLUMN 최근수정자 TEXT")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 노트_버전 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                노트_id INTEGER NOT NULL,
                제목 TEXT,
                내용 TEXT,
                태그 TEXT,
                저장일시 TEXT,
                작성자 TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 노트_임베딩 (
                노트_id INTEGER PRIMARY KEY,
                벡터 BLOB NOT NULL,
                갱신일시 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_노트_버전_노트_id ON 노트_버전 (노트_id)")
        conn.commit()
    finally:
        conn.close()


_본문_태그_패턴 = re.compile(r"#(?!\s)(\w+)")


def _본문_태그_추출(내용: str) -> set[str]:
    """본문의 '#태그' 표기를 태그로 인식한다(마크다운 제목 '# 제목'은 '#' 뒤에 공백이
    있어 매칭되지 않음 — 옵시디언과 같은 인라인 태그 방식)."""
    return set(_본문_태그_패턴.findall(내용 or ""))


def _태그_병합(기존_태그: str, 내용: str) -> str:
    기존_집합 = {t.strip() for t in (기존_태그 or "").split(",") if t.strip()}
    병합_집합 = 기존_집합 | _본문_태그_추출(내용)
    return ",".join(sorted(병합_집합))


@_캐시
def 노트_목록_불러오기() -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 제목, 태그, 생성일시, 수정일시 FROM 노트 ORDER BY 수정일시 DESC"
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 노트_불러오기(노트_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM 노트 WHERE id = ?", (int(노트_id),)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 노트_생성(제목: str, 내용: str = "", 태그: str = "", 작성자: str = "직접 편집") -> int:
    태그 = _태그_병합(태그, 내용)
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 노트 (제목, 내용, 위키_내용, 태그, 생성일시, 수정일시, 최근수정자) "
            "VALUES (?, ?, NULL, ?, ?, ?, ?)",
            (제목, 내용, 태그, 지금, 지금, 작성자),
        )
        conn.commit()
        새_id = cur.lastrowid
    finally:
        conn.close()
    노트_목록_불러오기.clear()
    노트_위키링크_동기화(새_id, 제목, 내용)
    return 새_id


def 노트_수정(노트_id: int, 변경필드: dict, 작성자: str = "직접 편집") -> None:
    허용_필드 = {"제목", "내용", "위키_내용", "태그", "고정컨텍스트"}
    반영할_필드 = {k: v for k, v in 변경필드.items() if k in 허용_필드}
    if not 반영할_필드:
        return
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        현재행 = conn.execute(
            "SELECT 제목, 내용, 태그, 최근수정자 FROM 노트 WHERE id = ?", (int(노트_id),)
        ).fetchone()
        if not 현재행:
            return

        # 이번 수정으로 사라질 이전 상태를, 실제로 그걸 썼던 사람(또는 AI) 이름으로
        # 스냅샷해둔다 — 나중에 이 시점으로 되돌릴 수 있는 지점이 된다.
        conn.execute(
            "INSERT INTO 노트_버전 (노트_id, 제목, 내용, 태그, 저장일시, 작성자) VALUES (?, ?, ?, ?, ?, ?)",
            (
                int(노트_id), 현재행["제목"], 현재행["내용"], 현재행["태그"],
                _dt.datetime.now().isoformat(timespec="seconds"),
                현재행["최근수정자"] or "직접 편집",
            ),
        )

        효과적_내용 = 반영할_필드.get("내용", 현재행["내용"] or "")
        효과적_태그 = 반영할_필드.get("태그", 현재행["태그"] or "")
        반영할_필드["태그"] = _태그_병합(효과적_태그, 효과적_내용)
        반영할_필드["수정일시"] = _dt.datetime.now().isoformat(timespec="seconds")
        반영할_필드["최근수정자"] = 작성자

        set절 = ", ".join(f"{c} = ?" for c in 반영할_필드)
        conn.execute(f"UPDATE 노트 SET {set절} WHERE id = ?", [*반영할_필드.values(), int(노트_id)])
        conn.commit()
        # 제목/내용 중 이번에 안 바뀐 쪽은 최신 행에서 읽어와, 위키링크 동기화는
        # 항상 현재 제목·본문 기준으로 돌린다.
        최신행 = conn.execute("SELECT 제목, 내용 FROM 노트 WHERE id = ?", (int(노트_id),)).fetchone()
    finally:
        conn.close()
    노트_목록_불러오기.clear()
    if 최신행:
        노트_위키링크_동기화(노트_id, 최신행["제목"], 최신행["내용"] or "")


def 노트_버전_목록(노트_id: int) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 제목, 저장일시, 작성자 FROM 노트_버전 WHERE 노트_id = ? ORDER BY id DESC",
            (int(노트_id),),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 노트_버전_불러오기(버전_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM 노트_버전 WHERE id = ?", (int(버전_id),)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 고정컨텍스트_노트_목록() -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT 제목, 내용 FROM 노트 WHERE 고정컨텍스트 = 1 ORDER BY 수정일시 DESC"
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 노트_임베딩_저장(노트_id: int, 벡터: bytes) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "INSERT INTO 노트_임베딩 (노트_id, 벡터, 갱신일시) VALUES (?, ?, ?) "
            "ON CONFLICT(노트_id) DO UPDATE SET 벡터 = excluded.벡터, 갱신일시 = excluded.갱신일시",
            (int(노트_id), 벡터, _dt.datetime.now().isoformat(timespec="seconds")),
        )
        conn.commit()
    finally:
        conn.close()


def 전체_노트_임베딩_불러오기() -> list[tuple[int, bytes]]:
    conn = sqlite3.connect(DB_PATH)
    try:
        rows = conn.execute("SELECT 노트_id, 벡터 FROM 노트_임베딩").fetchall()
        return [(row[0], row[1]) for row in rows]
    finally:
        conn.close()


def 노트_삭제(노트_id: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("DELETE FROM 노트 WHERE id = ?", (int(노트_id),))
        conn.commit()
    finally:
        conn.close()
    노트_목록_불러오기.clear()
    conn = sqlite3.connect(DB_PATH)
    try:
        # 노드 자체는 바로 안 지운다 — 다른 노트가 이 제목을 계속 링크하고 있을 수
        # 있으므로, 엣지가 하나도 안 남을 때만 고아 정리로 자연스럽게 없어지게 둔다.
        _온톨로지_고아노드_정리(conn)
        conn.commit()
    finally:
        conn.close()
    온톨로지_노드_불러오기.clear()
    온톨로지_관계_불러오기.clear()


def 노트_검색(검색어: str | None = None) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        if 검색어:
            rows = conn.execute(
                "SELECT id, 제목, 태그, 생성일시, 수정일시 FROM 노트 "
                "WHERE 제목 LIKE ? OR 내용 LIKE ? OR 태그 LIKE ? ORDER BY 수정일시 DESC",
                (f"%{검색어}%", f"%{검색어}%", f"%{검색어}%"),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, 제목, 태그, 생성일시, 수정일시 FROM 노트 ORDER BY 수정일시 DESC"
            ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 생성파일_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 생성파일 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                대화_id INTEGER,
                파일명 TEXT,
                mime타입 TEXT,
                내용 BLOB,
                생성일시 TEXT
            )
            """
        )
        conn.commit()
    finally:
        conn.close()


def 생성파일_저장(대화_id: int | None, 파일명: str, mime타입: str, 내용: bytes) -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 생성파일 (대화_id, 파일명, mime타입, 내용, 생성일시) VALUES (?, ?, ?, ?, ?)",
            (대화_id, 파일명, mime타입, 내용, 지금),
        )
        conn.commit()
        새_id = cur.lastrowid
    finally:
        conn.close()
    return 새_id


def 생성파일_불러오기(파일_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT id, 대화_id, 파일명, mime타입, 내용 FROM 생성파일 WHERE id = ?", (int(파일_id),)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


# "풀스택 AI팩토리" 참조 문서의 L1~L9 정의 — 최초 DB_준비 때 제조AI진단_레이어
# 테이블이 비어 있으면 이 값으로 시드한다. 시드 이후에는 DB가 진짜 출처이고,
# AI 채팅의 propose_update_diagnosis_layer 등으로 계속 수정될 수 있다.
_기본_제조AI진단_레이어들 = [
    {
        "코드": "L1",
        "이름": "고객·비즈니스",
        "설명": "수요·주문·SLA·비즈니스 가치를 정의하는 의도의 출발점",
        "ai개입지점": ["수요예측 AI (계절성·프로모션·외부지표)", "주문 옵션 추천·구성 검증 AI", "가격·납기 견적 AI"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "주문·SLA 데이터 표준화, ERP 연계"},
            {"수준": 2, "이름": "P2 추상화", "설명": "기계가독 주문 스키마 → 온톨로지(L6) 매핑"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "고객 옵션 변경이 L5를 통해 즉시 제조에 반영"},
        ],
    },
    {
        "코드": "L2",
        "이름": "제품·엔지니어링",
        "설명": "제품을 기계가독 형태로 정의 — 제조기술서(L5)의 입력",
        "ai개입지점": ["생성형 설계 지원·변형 설계 자동화", "DfM(제조성) 검토 AI", "BOP 자동 초안 생성"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "PLM–ERP–MES 마스터데이터 통합"},
            {"수준": 2, "이름": "P2 추상화", "설명": "표준 제품기술서 스키마·BOP 자동 초안"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "ECO → 영향 공정·설비 자동 식별 → 재배포"},
        ],
    },
    {
        "코드": "L3",
        "이름": "기업 애플리케이션",
        "설명": "계획·기록·재무·품질의 기준 시스템(SoR)",
        "ai개입지점": ["APS ↔ Planning AI 연동", "품질 원인분석·CAPA 추천 AI", "자재 소요·재고 예측 AI"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "ERP·MES·PLM 데이터 통합, UNS 발행"},
            {"수준": 2, "이름": "P2 추상화", "설명": "MES 실행 기능 → L5 이관 시작(워크플로·스케줄)"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "앱은 얇게 — 화면·승인·기록만"},
        ],
    },
    {
        "코드": "L4",
        "이름": "AI·제조 인텔리전스",
        "설명": "판단을 만드는 레이어 — 모델은 제안만, 실행은 L5를 거침",
        "ai개입지점": [
            "ms급 추론은 L8 엣지로 위임, 분·시간급 판단만 여기서",
            "에이전트 간 협업 프로토콜·에스컬레이션 규칙",
            "드리프트·편향 모니터링과 자동 롤백",
        ],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "Quick-win 모델 1~2종(비전·이상감지)"},
            {"수준": 2, "이름": "P2 추상화", "설명": "MLOps 기반 + 모델 3~5종 + 온톨로지 접지"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "에이전트 오케스트레이션·승인 등급화"},
        ],
    },
    {
        "코드": "L5",
        "이름": "제조 컨트롤 플레인",
        "설명": "의도를 실행으로 번역·검증·배포하는 경계면(SoE)",
        "ai개입지점": ["Process Planner에 생성 AI(제조기술서 초안)", "Scheduler에 최적화·강화학습 모델", "예외 감지 → 에이전트 재계획 요청"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "워크플로 오케스트레이터·이벤트매니저(기존 MES 위)"},
            {"수준": 2, "이름": "P2 추상화", "설명": "스킬·레시피 매니저·캐퍼빌리티 매처·검증 게이트"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "제조기술서 자동생성·OTA 배포 전면 적용"},
        ],
    },
    {
        "코드": "L6",
        "이름": "의미·지식",
        "설명": "모든 레이어가 공유하는 의미 체계",
        "ai개입지점": ["LLM·에이전트의 접지(환각 없는 계획·조회)", "그래프 기반 영향분석(ECO·설비고장 → 영향주문)", "AAS 인스턴스 자동 링크·스킬 추론"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "마스터데이터·자산목록 정비, 명명 규칙"},
            {"수준": 2, "이름": "P2 추상화", "설명": "온톨로지 v1·AAS 등록·스킬 카탈로그"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "협력사 AAS 연동·변환 규칙 자동화"},
        ],
    },
    {
        "코드": "L7",
        "이름": "데이터 패브릭·디지털트윈",
        "설명": "단일 데이터 접점(UNS)과 가상 검증(디지털트윈)",
        "ai개입지점": ["스트리밍 이상감지(UNS 구독)", "트윈 기반 What-if·가상 커미셔닝", "합성데이터로 비전 모델 학습 보강"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "UNS·레이크하우스·히스토리안"},
            {"수준": 2, "이름": "P2 추상화", "설명": "운영 트윈·피처 스토어·데이터 품질 SLA"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "트윈 자동 검증이 OTA 배포의 필수 게이트"},
        ],
    },
    {
        "코드": "L8",
        "이름": "엣지·제어",
        "설명": "ms급 실시간 제어와 엣지 추론, 제어 추상화(SDC)",
        "ai개입지점": ["엣지 추론: 비전 검사·이상감지(ms급)", "로봇 정책 모델 실행(학습은 L4)", "추론 ↔ 학습의 분리 — 모델 갱신은 OTA로 수신"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "게이트웨이·OPC UA 노출, 데이터 수집"},
            {"수준": 2, "이름": "P2 추상화", "설명": "스킬 인터페이스·소프트 PLC 파일럿 셀"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "OTA 수신·롤백, 벤더 교체 실증"},
        ],
    },
    {
        "코드": "L9",
        "이름": "물리 실행",
        "설명": "실제 가공·조립·이송·검사, 피지컬 AI 실행",
        "ai개입지점": ["피지컬 AI: 로봇 정책 학습 결과 실행", "센서·비전 데이터가 학습 루프의 원천", "휴머노이드로 비정형·다품종 공정 커버"],
        "수준들": [
            {"수준": 1, "이름": "P1 통합", "설명": "센서·I/O 계장, 자산목록(AAS 후보)"},
            {"수준": 2, "이름": "P2 추상화", "설명": "파일럿 셀 모듈화·레시피 외부화"},
            {"수준": 3, "이름": "P3 디커플링", "설명": "SD-capable 장비 발주 기준·휴머노이드 도입"},
        ],
    },
]


def 제조AI진단_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 제조AI진단_세션 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                대상명 TEXT NOT NULL,
                사업_id INTEGER,
                작성자 TEXT,
                메모 TEXT,
                생성일시 TEXT,
                수정일시 TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 제조AI진단_응답 (
                세션_id INTEGER NOT NULL,
                레이어코드 TEXT NOT NULL,
                수준 INTEGER NOT NULL DEFAULT 0,
                메모 TEXT,
                PRIMARY KEY (세션_id, 레이어코드)
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_제조AI진단_응답_세션_id ON 제조AI진단_응답 (세션_id)")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 제조AI진단_레이어 (
                코드 TEXT PRIMARY KEY,
                이름 TEXT NOT NULL,
                설명 TEXT,
                ai개입지점 TEXT,
                수준들 TEXT,
                순서 INTEGER
            )
            """
        )
        레이어_있음 = conn.execute("SELECT COUNT(*) FROM 제조AI진단_레이어").fetchone()[0]
        if not 레이어_있음:
            conn.executemany(
                "INSERT INTO 제조AI진단_레이어 (코드, 이름, 설명, ai개입지점, 수준들, 순서) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    (
                        레이어["코드"], 레이어["이름"], 레이어["설명"],
                        json.dumps(레이어["ai개입지점"], ensure_ascii=False),
                        json.dumps(레이어["수준들"], ensure_ascii=False),
                        순서,
                    )
                    for 순서, 레이어 in enumerate(_기본_제조AI진단_레이어들)
                ],
            )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 제조AI진단_레이어_버전 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                코드 TEXT NOT NULL,
                이름 TEXT,
                설명 TEXT,
                ai개입지점 TEXT,
                수준들 TEXT,
                저장일시 TEXT,
                작성자 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_제조AI진단_레이어_버전_코드 ON 제조AI진단_레이어_버전 (코드)")
        conn.commit()
    finally:
        conn.close()


@_캐시
def 제조AI진단_레이어_목록() -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT 코드, 이름, 설명, ai개입지점, 수준들 FROM 제조AI진단_레이어 ORDER BY 순서"
        ).fetchall()
        결과 = []
        for row in rows:
            항목 = dict(row)
            항목["ai개입지점"] = json.loads(항목["ai개입지점"] or "[]")
            항목["수준들"] = json.loads(항목["수준들"] or "[]")
            결과.append(항목)
        return 결과
    finally:
        conn.close()


def 제조AI진단_레이어_조회(코드: str) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT 코드, 이름, 설명, ai개입지점, 수준들 FROM 제조AI진단_레이어 WHERE 코드 = ?", (코드,)
        ).fetchone()
        if not row:
            return None
        항목 = dict(row)
        항목["ai개입지점"] = json.loads(항목["ai개입지점"] or "[]")
        항목["수준들"] = json.loads(항목["수준들"] or "[]")
        return 항목
    finally:
        conn.close()


def 제조AI진단_레이어_추가(코드: str, 이름: str, 설명: str, ai개입지점: list[str], 수준들: list[dict]) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        순서 = conn.execute("SELECT COALESCE(MAX(순서), -1) + 1 FROM 제조AI진단_레이어").fetchone()[0]
        conn.execute(
            "INSERT INTO 제조AI진단_레이어 (코드, 이름, 설명, ai개입지점, 수준들, 순서) VALUES (?, ?, ?, ?, ?, ?)",
            (코드, 이름, 설명, json.dumps(ai개입지점, ensure_ascii=False), json.dumps(수준들, ensure_ascii=False), 순서),
        )
        conn.commit()
    finally:
        conn.close()
    제조AI진단_레이어_목록.clear()


def 제조AI진단_레이어_수정(코드: str, 변경필드: dict, 작성자: str = "직접 편집") -> None:
    허용_필드 = {"이름", "설명", "ai개입지점", "수준들"}
    반영할_필드 = {k: v for k, v in 변경필드.items() if k in 허용_필드}
    if not 반영할_필드:
        return
    if "ai개입지점" in 반영할_필드:
        반영할_필드["ai개입지점"] = json.dumps(반영할_필드["ai개입지점"], ensure_ascii=False)
    if "수준들" in 반영할_필드:
        반영할_필드["수준들"] = json.dumps(반영할_필드["수준들"], ensure_ascii=False)
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        현재행 = conn.execute(
            "SELECT 이름, 설명, ai개입지점, 수준들 FROM 제조AI진단_레이어 WHERE 코드 = ?", (코드,)
        ).fetchone()
        if not 현재행:
            return
        # 노트_수정과 같은 관례 — 사라질 이전 상태를 UPDATE 직전에 스냅샷해 되돌릴 지점을 남긴다.
        conn.execute(
            "INSERT INTO 제조AI진단_레이어_버전 (코드, 이름, 설명, ai개입지점, 수준들, 저장일시, 작성자) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                코드, 현재행["이름"], 현재행["설명"], 현재행["ai개입지점"], 현재행["수준들"],
                _dt.datetime.now().isoformat(timespec="seconds"), 작성자,
            ),
        )
        설정절 = ", ".join(f"{k} = ?" for k in 반영할_필드)
        conn.execute(
            f"UPDATE 제조AI진단_레이어 SET {설정절} WHERE 코드 = ?",
            (*반영할_필드.values(), 코드),
        )
        conn.commit()
    finally:
        conn.close()
    제조AI진단_레이어_목록.clear()


def 제조AI진단_레이어_버전_목록(코드: str) -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 코드, 이름, 저장일시, 작성자 FROM 제조AI진단_레이어_버전 WHERE 코드 = ? ORDER BY id DESC",
            (코드,),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 제조AI진단_레이어_버전_조회(버전_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT * FROM 제조AI진단_레이어_버전 WHERE id = ?", (int(버전_id),)
        ).fetchone()
        if not row:
            return None
        항목 = dict(row)
        항목["ai개입지점"] = json.loads(항목["ai개입지점"] or "[]")
        항목["수준들"] = json.loads(항목["수준들"] or "[]")
        return 항목
    finally:
        conn.close()


def 제조AI진단_레이어_삭제(코드: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("DELETE FROM 제조AI진단_응답 WHERE 레이어코드 = ?", (코드,))
        conn.execute("DELETE FROM 제조AI진단_레이어 WHERE 코드 = ?", (코드,))
        conn.commit()
    finally:
        conn.close()
    제조AI진단_레이어_목록.clear()


@_캐시
def 제조AI진단_세션_목록() -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 대상명, 사업_id, 작성자, 메모, 생성일시, 수정일시 "
            "FROM 제조AI진단_세션 ORDER BY 수정일시 DESC"
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def 제조AI진단_세션_생성(대상명: str, 작성자: str, 사업_id: int | None = None, 메모: str = "") -> int:
    conn = sqlite3.connect(DB_PATH)
    try:
        지금 = _dt.datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            "INSERT INTO 제조AI진단_세션 (대상명, 사업_id, 작성자, 메모, 생성일시, 수정일시) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (대상명, 사업_id, 작성자, 메모, 지금, 지금),
        )
        conn.commit()
        새_id = cur.lastrowid
    finally:
        conn.close()
    제조AI진단_세션_목록.clear()
    return 새_id


def 제조AI진단_세션_조회(세션_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        세션 = conn.execute(
            "SELECT id, 대상명, 사업_id, 작성자, 메모, 생성일시, 수정일시 "
            "FROM 제조AI진단_세션 WHERE id = ?", (int(세션_id),)
        ).fetchone()
        if not 세션:
            return None
        응답들 = conn.execute(
            "SELECT 레이어코드, 수준, 메모 FROM 제조AI진단_응답 WHERE 세션_id = ?", (int(세션_id),)
        ).fetchall()
        결과 = dict(세션)
        결과["응답"] = [dict(row) for row in 응답들]
        return 결과
    finally:
        conn.close()


def 제조AI진단_세션_수정(세션_id: int, 대상명: str | None = None, 메모: str | None = None) -> None:
    반영할_필드 = {}
    if 대상명 is not None:
        반영할_필드["대상명"] = 대상명
    if 메모 is not None:
        반영할_필드["메모"] = 메모
    if not 반영할_필드:
        return
    반영할_필드["수정일시"] = _dt.datetime.now().isoformat(timespec="seconds")
    conn = sqlite3.connect(DB_PATH)
    try:
        설정절 = ", ".join(f"{k} = ?" for k in 반영할_필드)
        conn.execute(
            f"UPDATE 제조AI진단_세션 SET {설정절} WHERE id = ?",
            (*반영할_필드.values(), int(세션_id)),
        )
        conn.commit()
    finally:
        conn.close()
    제조AI진단_세션_목록.clear()


def 제조AI진단_세션_삭제(세션_id: int) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("DELETE FROM 제조AI진단_응답 WHERE 세션_id = ?", (int(세션_id),))
        conn.execute("DELETE FROM 제조AI진단_세션 WHERE id = ?", (int(세션_id),))
        conn.commit()
    finally:
        conn.close()
    제조AI진단_세션_목록.clear()


def 제조AI진단_응답_일괄저장(세션_id: int, 응답_리스트: list[dict]) -> None:
    """레이어 9개를 한 번에 upsert — 진단 화면의 '저장' 버튼 한 번으로 전체 반영."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.executemany(
            "INSERT INTO 제조AI진단_응답 (세션_id, 레이어코드, 수준, 메모) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(세션_id, 레이어코드) DO UPDATE SET 수준 = excluded.수준, 메모 = excluded.메모",
            [
                (int(세션_id), 응답["레이어코드"], int(응답["수준"]), 응답.get("메모", ""))
                for 응답 in 응답_리스트
            ],
        )
        conn.execute(
            "UPDATE 제조AI진단_세션 SET 수정일시 = ? WHERE id = ?",
            (_dt.datetime.now().isoformat(timespec="seconds"), int(세션_id)),
        )
        conn.commit()
    finally:
        conn.close()
    제조AI진단_세션_목록.clear()


# ---------------- 사업 일정 ----------------
# 사업마다 시작일·종료일 외에 제안 마감·계약·착수·정산 같은 세부 일정을 여러 개 둔다.
# 입력은 주로 AI 채팅의 제안(문서 추출·표준 일정·대화)으로 들어오고, 화면은 조회 위주다.

일정_분류_옵션 = ["제안·입찰", "계약·착수", "정산·종료", "기타"]

# 서버(AWS)는 UTC로 돌기 때문에 date.today()를 그대로 쓰면 한국 시간 00~09시에 하루가
# 어긋난다. 한국은 서머타임이 없으므로 고정 +9시간으로 계산한다(tzdata 패키지 불필요).
_한국시간 = _dt.timezone(_dt.timedelta(hours=9))


def 오늘_한국() -> _dt.date:
    return _dt.datetime.now(_한국시간).date()


def 사업일정_DB_준비():
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 사업일정 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                사업_id INTEGER NOT NULL,
                일정명 TEXT NOT NULL,
                분류 TEXT DEFAULT '기타',
                예정일 TEXT NOT NULL,
                완료일 TEXT,
                담당자 TEXT DEFAULT '',
                메모 TEXT DEFAULT '',
                근거 TEXT DEFAULT '',
                작성자 TEXT,
                생성일시 TEXT,
                수정일시 TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_사업일정_사업_id ON 사업일정 (사업_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_사업일정_예정일 ON 사업일정 (예정일)")
        # 일정 요약 메일을 같은 날 두 번 보내지 않도록(서버 재시작·여러 프로세스) 발송 전에
        # 먼저 (계정, 날짜, 종류) 자리를 선점한다.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS 메일발송로그 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                계정_id INTEGER NOT NULL,
                날짜 TEXT NOT NULL,
                종류 TEXT NOT NULL,
                발송일시 TEXT,
                결과 TEXT,
                UNIQUE (계정_id, 날짜, 종류)
            )
            """
        )
        conn.commit()
    finally:
        conn.close()


def _날짜_정규화(값) -> str | None:
    """'2026-03-05', '2026.3.5', '2026/03/05', datetime 등을 'YYYY-MM-DD'로 맞춘다.
    해석할 수 없으면 ValueError — 잘못된 날짜가 조용히 저장돼 정렬·지연 판정이 틀어지는 걸 막는다."""
    if 값 is None or (isinstance(값, str) and not 값.strip()):
        return None
    if isinstance(값, _dt.datetime):
        return 값.date().isoformat()
    if isinstance(값, _dt.date):
        return 값.isoformat()
    텍스트 = str(값).strip()
    m = re.match(r"^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})", 텍스트)
    if not m:
        raise ValueError(f"날짜 형식을 알 수 없습니다: {값}")
    return _dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()


def 일정_상태(예정일: str | None, 완료일: str | None, 오늘: _dt.date | None = None) -> str:
    """완료 / 지연(예정일이 지났는데 미완료) / 오늘 / 예정."""
    if 완료일:
        return "완료"
    if not 예정일:
        return "예정"
    오늘 = 오늘 or 오늘_한국()
    날짜 = _dt.date.fromisoformat(예정일)
    if 날짜 < 오늘:
        return "지연"
    if 날짜 == 오늘:
        return "오늘"
    return "예정"


def 사업일정_목록(
    사업_id: int | None = None,
    시작: str | None = None,
    끝: str | None = None,
    미완료만: bool = False,
    담당자: str | None = None,
) -> list[dict]:
    """일정 목록 + 사업 이름·사업 담당자·상태·D-day를 붙여 돌려준다(예정일 순).
    일정 담당자가 비어 있으면 사업 담당자를 담당자로 본다."""
    조건, 값들 = [], []
    if 사업_id is not None:
        조건.append("s.사업_id = ?")
        값들.append(int(사업_id))
    if 시작:
        조건.append("s.예정일 >= ?")
        값들.append(_날짜_정규화(시작))
    if 끝:
        조건.append("s.예정일 <= ?")
        값들.append(_날짜_정규화(끝))
    if 미완료만:
        조건.append("(s.완료일 IS NULL OR s.완료일 = '')")
    if 담당자:
        조건.append("COALESCE(NULLIF(s.담당자, ''), b.담당자, '') LIKE ?")
        값들.append(f"%{담당자}%")
    where = f"WHERE {' AND '.join(조건)}" if 조건 else ""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            f"""
            SELECT s.*, b.업체명, b.용역명, b.사업단계,
                   COALESCE(NULLIF(s.담당자, ''), b.담당자, '') AS 실담당자
            FROM 사업일정 s LEFT JOIN 사업현황 b ON b.id = s.사업_id
            {where}
            ORDER BY s.예정일, s.id
            """,
            값들,
        ).fetchall()
    finally:
        conn.close()
    오늘 = 오늘_한국()
    결과 = []
    for row in rows:
        항목 = dict(row)
        항목["담당자"] = 항목.pop("실담당자")
        항목["사업명"] = f"{항목.get('업체명') or ''} · {항목.get('용역명') or ''}".strip(" ·")
        항목["상태"] = 일정_상태(항목["예정일"], 항목.get("완료일"), 오늘)
        항목["D_day"] = (_dt.date.fromisoformat(항목["예정일"]) - 오늘).days
        결과.append(항목)
    return 결과


def 사업일정_단건조회(일정_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            """
            SELECT s.*, b.업체명, b.용역명 FROM 사업일정 s
            LEFT JOIN 사업현황 b ON b.id = s.사업_id WHERE s.id = ?
            """,
            (int(일정_id),),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _사업명_조회(conn: sqlite3.Connection, 사업_id: int) -> str | None:
    행 = conn.execute("SELECT 업체명, 용역명 FROM 사업현황 WHERE id = ?", (int(사업_id),)).fetchone()
    if 행 is None:
        return None
    return f"{행[0] or ''} · {행[1] or ''}".strip(" ·")


def _분류_정규화(값) -> str:
    값 = (값 or "").strip()
    return 값 if 값 in 일정_분류_옵션 else "기타"


def 사업일정_추가(항목: dict, 작성자: str = "") -> int:
    """일정 1건 추가. 사업이 없거나 날짜가 잘못되면 ValueError."""
    예정일 = _날짜_정규화(항목.get("예정일"))
    if not 예정일:
        raise ValueError("예정일이 필요합니다.")
    일정명 = (항목.get("일정명") or "").strip()
    if not 일정명:
        raise ValueError("일정명이 필요합니다.")
    지금 = _dt.datetime.now().isoformat(timespec="seconds")
    conn = sqlite3.connect(DB_PATH)
    try:
        사업명 = _사업명_조회(conn, 항목.get("사업_id"))
        if 사업명 is None:
            raise ValueError(f"사업#{항목.get('사업_id')}을(를) 찾을 수 없습니다.")
        cur = conn.execute(
            """
            INSERT INTO 사업일정 (사업_id, 일정명, 분류, 예정일, 완료일, 담당자, 메모, 근거,
                                  작성자, 생성일시, 수정일시)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(항목["사업_id"]), 일정명, _분류_정규화(항목.get("분류")), 예정일,
                _날짜_정규화(항목.get("완료일")), 항목.get("담당자") or "", 항목.get("메모") or "",
                항목.get("근거") or "", 작성자 or "미상", 지금, 지금,
            ),
        )
        _이력_저장(conn, 항목["사업_id"], 사업명, "일정", f"일정 추가: {일정명} ({예정일})", 작성자)
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


_일정_수정_가능_필드 = ["일정명", "분류", "예정일", "완료일", "담당자", "메모", "근거"]


def 사업일정_수정(일정_id: int, 변경필드: dict, 작성자: str = "") -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        기존 = conn.execute("SELECT * FROM 사업일정 WHERE id = ?", (int(일정_id),)).fetchone()
        if 기존 is None:
            raise ValueError(f"일정#{일정_id}을(를) 찾을 수 없습니다.")
        기존 = dict(기존)
        변경내용, set절, 값들 = [], [], []
        for 필드 in _일정_수정_가능_필드:
            if 필드 not in 변경필드:
                continue
            새값 = 변경필드[필드]
            if 필드 in ("예정일", "완료일"):
                새값 = _날짜_정규화(새값)
                if 필드 == "예정일" and not 새값:
                    raise ValueError("예정일은 비울 수 없습니다.")
            elif 필드 == "분류":
                새값 = _분류_정규화(새값)
            else:
                새값 = (새값 or "").strip() if isinstance(새값, str) or 새값 is None else str(새값)
            if (기존.get(필드) or None) != (새값 or None):
                변경내용.append(f"{필드}: {기존.get(필드) or '-'} → {새값 or '-'}")
                set절.append(f"{필드} = ?")
                값들.append(새값)
        if not set절:
            return
        set절.append("수정일시 = ?")
        값들.append(_dt.datetime.now().isoformat(timespec="seconds"))
        conn.execute(f"UPDATE 사업일정 SET {', '.join(set절)} WHERE id = ?", 값들 + [int(일정_id)])
        사업명 = _사업명_조회(conn, 기존["사업_id"]) or f"사업#{기존['사업_id']}"
        _이력_저장(
            conn, 기존["사업_id"], 사업명, "일정",
            f"일정 수정({기존['일정명']}): " + "; ".join(변경내용), 작성자,
        )
        conn.commit()
    finally:
        conn.close()


def 사업일정_삭제(일정_id: int, 작성자: str = "") -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        기존 = conn.execute(
            "SELECT 사업_id, 일정명, 예정일 FROM 사업일정 WHERE id = ?", (int(일정_id),)
        ).fetchone()
        if 기존 is None:
            return
        conn.execute("DELETE FROM 사업일정 WHERE id = ?", (int(일정_id),))
        사업명 = _사업명_조회(conn, 기존[0]) or f"사업#{기존[0]}"
        _이력_저장(conn, 기존[0], 사업명, "일정", f"일정 삭제: {기존[1]} ({기존[2]})", 작성자)
        conn.commit()
    finally:
        conn.close()


# 표준 일정 초안 — KPC 실제 관행에 맞춰 조정이 필요한 기본값이다. 기준일(계약일=시작일,
# 종료일)로부터의 일수로 정의하고, AI가 사업에 맞게 계산해 '제안'만 한다(사용자가 확인해야 등록).
# 제안·입찰 일정은 사업마다 공고문에 따라 제각각이라 고정 간격을 두지 않고, 공고문·RFP에서
# 날짜를 뽑아 등록하도록 안내한다.
표준_일정_템플릿 = [
    {"일정명": "계약 체결", "분류": "계약·착수", "기준": "시작일", "일수": 0},
    {"일정명": "착수계 제출", "분류": "계약·착수", "기준": "시작일", "일수": 7},
    {"일정명": "착수보고", "분류": "계약·착수", "기준": "시작일", "일수": 14},
    {"일정명": "대금 청구", "분류": "정산·종료", "기준": "종료일", "일수": 0},
    {"일정명": "사업 종료", "분류": "정산·종료", "기준": "종료일", "일수": 0},
    {"일정명": "정산 서류 제출", "분류": "정산·종료", "기준": "종료일", "일수": 14},
]


def 표준_일정_계산(사업_id: int) -> dict:
    """사업의 시작일·종료일로 표준 일정 초안을 계산한다. 이미 같은 이름의 일정이 있으면 뺀다."""
    conn = sqlite3.connect(DB_PATH)
    try:
        행 = conn.execute(
            "SELECT 업체명, 용역명, 시작일, 종료일, 담당자 FROM 사업현황 WHERE id = ?", (int(사업_id),)
        ).fetchone()
        if 행 is None:
            raise ValueError(f"사업#{사업_id}을(를) 찾을 수 없습니다.")
        기존_이름 = {
            r[0] for r in conn.execute("SELECT 일정명 FROM 사업일정 WHERE 사업_id = ?", (int(사업_id),))
        }
    finally:
        conn.close()
    업체명, 용역명, 시작일, 종료일, 담당자 = 행
    기준일 = {}
    for 키, 값 in (("시작일", 시작일), ("종료일", 종료일)):
        try:
            정규 = _날짜_정규화(값)
        except ValueError:
            정규 = None
        if 정규:
            기준일[키] = _dt.date.fromisoformat(정규)
    제안, 건너뜀 = [], []
    for t in 표준_일정_템플릿:
        if t["일정명"] in 기존_이름:
            건너뜀.append(f"{t['일정명']}(이미 있음)")
            continue
        기준 = 기준일.get(t["기준"])
        if 기준 is None:
            건너뜀.append(f"{t['일정명']}({t['기준']} 없음)")
            continue
        제안.append(
            {
                "사업_id": int(사업_id),
                "일정명": t["일정명"],
                "분류": t["분류"],
                "예정일": (기준 + _dt.timedelta(days=t["일수"])).isoformat(),
                "담당자": 담당자 or "",
                "근거": f"표준 일정({t['기준']} {'+' if t['일수'] >= 0 else ''}{t['일수']}일)",
            }
        )
    return {
        "사업명": f"{업체명 or ''} · {용역명 or ''}".strip(" ·"),
        "시작일": 기준일.get("시작일").isoformat() if "시작일" in 기준일 else None,
        "종료일": 기준일.get("종료일").isoformat() if "종료일" in 기준일 else None,
        "제안_일정": 제안,
        "건너뜀": 건너뜀,
    }


# ---------------- 일정 알림 메일 설정·발송 기록 ----------------

일정알림_범위_옵션 = ["내 담당", "팀 전체"]


def 계정_단건조회(사용자_id: int) -> dict | None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT id, 이름, 이메일, 일정알림_범위 FROM 계정 WHERE id = ?", (사용자_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def 계정_알림설정_저장(사용자_id: int, 이메일: str, 범위: str) -> None:
    if 범위 not in 일정알림_범위_옵션:
        raise ValueError(f"알림 범위는 {', '.join(일정알림_범위_옵션)} 중 하나여야 합니다.")
    이메일 = (이메일 or "").strip()
    if 이메일 and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", 이메일):
        raise ValueError("이메일 주소 형식이 올바르지 않습니다.")
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "UPDATE 계정 SET 이메일 = ?, 일정알림_범위 = ? WHERE id = ?", (이메일, 범위, 사용자_id)
        )
        conn.commit()
    finally:
        conn.close()


def 메일받는_계정_목록() -> list[dict]:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, 이름, 이메일, 일정알림_범위 FROM 계정 WHERE COALESCE(이메일, '') <> '' ORDER BY id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def 메일발송_선점(계정_id: int, 날짜: str, 종류: str) -> bool:
    """오늘 이 계정에 이 종류 메일을 보낼 자리를 잡는다. 이미 누가 잡았으면 False."""
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "INSERT INTO 메일발송로그 (계정_id, 날짜, 종류, 발송일시, 결과) VALUES (?, ?, ?, ?, '발송중')",
            (계정_id, 날짜, 종류, _dt.datetime.now(_한국시간).isoformat(timespec="seconds")),
        )
        conn.commit()
        return True
    except sqlite3.IntegrityError:
        return False
    finally:
        conn.close()


def 메일발송_결과_기록(계정_id: int, 날짜: str, 종류: str, 결과: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            "UPDATE 메일발송로그 SET 결과 = ?, 발송일시 = ? WHERE 계정_id = ? AND 날짜 = ? AND 종류 = ?",
            (결과, _dt.datetime.now(_한국시간).isoformat(timespec="seconds"), 계정_id, 날짜, 종류),
        )
        conn.commit()
    finally:
        conn.close()
