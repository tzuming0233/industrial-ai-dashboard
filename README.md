# 산업AI팀 사업 통합관리 대시보드

산업AI팀 전용 사업·실적 관리 웹앱입니다. 실적 데이터를 SQLite에 담아 대시보드·표·마일스톤으로
보여주고, 데이터 관리 탭에서 직접 입력·수정하며, AI 채팅으로 자연어 질의와 데이터 수정을 할 수
있습니다.

- **프론트엔드:** React + TypeScript + Vite (`frontend/`)
- **백엔드:** FastAPI (`backend/app/`), 계정별 로그인 쿠키 인증
- **DB:** SQLite (`db/실적관리.db`)
- **AI:** Anthropic API tool-use (`ai_agent.py`)

> 예전 Streamlit 앱(`app.py`, `service/install_service.ps1`)도 저장소에 남아 있습니다. 백엔드가 같은
> `backend/app/repository.py`를 쓰므로 DB는 공유하지만, 현재 주 화면은 React 앱입니다.

## 폴더 구조

```
industrial_ai_dashboard/
├─ frontend/                  # React 앱
│  └─ src/
│     ├─ App.tsx              # 로그인·탭 전환·전역 알림(토스트)·세션 만료 처리
│     ├─ api.ts               # 백엔드 호출 공통 함수(오류 메시지·401 처리)
│     ├─ theme.ts             # 색상·차트 공통 레이아웃(다크모드 포함)
│     ├─ pages/               # 대시보드·매출현황 표·마일스톤·위키·데이터 관리·AI수준진단
│     ├─ components/          # AI 채팅(ChatMain), 사이드바, 프로젝트, 지식 그래프 등
│     └─ hooks/               # useApiData(불러오기·오류·다시 시도), 음성 입력 등
├─ backend/
│  ├─ app/
│  │  ├─ main.py              # FastAPI 진입점(인증·대시보드·사업 API, 라우터 등록)
│  │  ├─ repository.py        # DB 스키마·조회 로직(Streamlit 앱과 공유)
│  │  ├─ chat.py              # AI 채팅(대화·SSE 스트리밍·수정 제안 적용/취소)
│  │  ├─ projects.py, notes.py, ontology.py, ai_diagnosis.py, data_management.py, files.py
│  │  └─ auth.py              # 서명 쿠키 로그인
│  ├─ tests/                  # pytest
│  └─ requirements.txt        # 백엔드 패키지 목록
├─ ai_agent.py                # Anthropic API tool-use 질의 로직
├─ data/실적데이터.csv         # 예시(가상) 데이터 — DB가 없을 때 초기 시드
├─ scripts/01_excel_SQLite_transport.py  # data/ 원본 -> db/실적관리.db 이관
├─ db/실적관리.db              # 최초 실행 시 자동 생성(git 제외)
├─ app.py, requirements.txt   # (예전) Streamlit 앱
└─ .env.example               # 환경변수 예시
```

## 주요 화면

- **AI 채팅:** 자연어 질문 → DB 조회 도구로 답변. 데이터 추가·수정·삭제는 확인 카드에서 "적용"을
  눌러야 반영됩니다. 파일 첨부(CSV·엑셀·PDF·HWP 등), 프로젝트별 지침·지식 자료를 지원합니다.
- **대시보드:** 마감 임박 사업, 사업구분·구분·사업단계·담당자별 건수, 올해 목표 달성률
- **매출현황 표 / 마일스톤:** 필터·엑셀 내보내기, 사업 기간 타임라인과 사업단계 전환 이력
- **위키 / 지식 그래프:** 노트 작성·버전 관리, 사업·노트 간 관계 그래프(2D/3D)
- **데이터 관리:** 사업현황·투입인력·연간목표를 표에서 직접 편집
- **AI수준진단:** 진단 세션 작성·비교

AI 채팅에서 데이터가 바뀌면 다른 탭도 자동으로 다시 불러옵니다.

## 준비 사항

1. Python 3.10 이상, Node.js 20.19 이상(또는 22.12 이상)
2. 백엔드 패키지 설치
   ```
   pip install -r backend/requirements.txt
   ```
3. 프론트엔드 패키지 설치
   ```
   npm --prefix frontend install
   ```
4. `.env.example`을 복사해 `.env`로 저장하고 값을 채웁니다(`.env`는 git에 올리지 않습니다).
   - `AUTH_SECRET_KEY` — 로그인 쿠키 서명용 무작위 긴 문자열(필수)
   - `ANTHROPIC_API_KEY` — AI 채팅용
   - `COOKIE_SECURE` — 로컬 http 테스트에서만 `false`, 운영(https)은 `true`
   - (선택) `FRONTEND_ORIGIN` — 프론트 주소(쉼표로 여러 개). 기본값 `http://localhost:5173,http://127.0.0.1:5173`
   - (선택) `COOKIE_DOMAIN` — 프론트·백엔드가 서로 다른 서브도메인일 때 공유할 쿠키 도메인
   - (선택) `VOYAGE_API_KEY` — 위키 노트 의미 검색용 임베딩(없으면 이 기능만 꺼짐)
5. `frontend/.env.local`에 백엔드 주소를 적습니다.
   ```
   VITE_API_BASE_URL=http://localhost:8000
   ```

## 로컬 실행

저장소 루트에서 백엔드와 프론트엔드를 각각 실행합니다.

```
uvicorn backend.app.main:app --port 8000
```

```
npm --prefix frontend run dev
```

브라우저에서 http://localhost:5173 을 열고 회원가입 후 로그인합니다.

최초 실행 시 `db/실적관리.db`가 없으면 `data/실적데이터.csv`를 읽어 SQLite에 적재합니다.
데이터를 처음부터 다시 넣으려면 DB 파일을 지우고 다시 실행하거나 이관 스크립트를 직접 실행합니다.

```
python scripts/01_excel_SQLite_transport.py
```

## 검사

```
npm --prefix frontend run lint
```

```
npm --prefix frontend run build
```

```
python -m pytest backend/tests
```

## 배포

- 프론트엔드: `npm --prefix frontend run build`로 만든 `frontend/dist/`를 웹서버(nginx 등)로 서빙합니다.
  빌드 전에 `VITE_API_BASE_URL`을 운영 백엔드 주소로 설정해야 합니다.
- 백엔드: `uvicorn backend.app.main:app`을 단일 워커로 실행합니다(확인 대기 중인 AI 수정 제안을
  프로세스 메모리에 보관하므로 `--workers 1`). 운영에서는 `FRONTEND_ORIGIN`, `COOKIE_DOMAIN`,
  `COOKIE_SECURE=true`를 맞춰 설정합니다.
- 저장소에 자동 배포(CI)는 없습니다. `main`에 병합한 뒤 서버에서 직접 빌드·재시작해야 반영됩니다.

## 데이터 관련 참고

`data/실적데이터.csv`에는 실제 거래처·계약 정보 대신 가상의 예시 데이터만 들어 있습니다.
실제 운영 데이터는 `db/실적관리.db`에만 쌓이며 이 파일은 git에 커밋되지 않습니다.

- `.env`(API 키), `db/*.db`(실제 데이터), `myenv/`(가상환경)는 `.gitignore`로 제외되어 있습니다.
- 저장소를 공유하기 전에 `db/` 밑에 실제 데이터가 담긴 `.db` 파일이 남아 있지 않은지 확인하세요.
