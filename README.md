# 산업AI팀 사업 통합관리

산업AI팀 전용 사업·실적 관리 웹앱입니다. 사업 현황·일정·인력·이력을 한곳에서 보고,
AI 도우미에게 자연어로 묻거나 데이터 수정·일정 등록을 요청할 수 있습니다(수정은 확인 카드에서
"적용"을 눌러야 반영).

- **화면:** React + TypeScript + Vite (`frontend/`)
- **서버:** FastAPI (`backend/app/`), 계정별 로그인(서명 쿠키)
- **DB:** SQLite (`db/실적관리.db`, git 제외)
- **AI:** Anthropic API tool-use (`ai_agent.py`)

> 서버 접속 정보·비밀키·운영 절차는 이 저장소에 두지 않고, 별도로 전달되는 인수인계 문서에 있습니다.

## 화면 구성

왼쪽 메뉴 + 오른쪽 아래 **AI 도우미**(Ctrl+K) 구조입니다. 화면 위치는 주소(`#/business/3/schedule` 등)에
남아 뒤로 가기·새로고침·주소 공유가 됩니다.

| 메뉴 | 내용 |
| --- | --- |
| 홈 › 오늘 | 내 담당/팀 전체의 지연·7일 이내 일정, 마감 임박 사업 |
| 홈 › 일정 | 사업 일정 전체(제안·입찰 / 계약·착수 / 정산·종료) |
| 홈 › 통계 | 건수·목표 달성률 등 차트 |
| 사업 › 매출 현황 · 타임라인 · 데이터 편집 | 사업 목록, 기간 타임라인, 표 직접 편집 |
| 사업 상세 | 사업 이름을 누르면 열림 — 개요·일정·투입 인력·변경 이력 |
| 위키 | 노트·버전 관리, 지식 그래프 |
| AI수준진단 | 진단 세션 작성·비교 |
| AI 채팅 | 대화 기록·프로젝트(지침·자료)까지 보는 전체 화면 |

## 폴더 구조

```
├─ frontend/            화면 (src/pages: 화면별, src/components: 공용, navigation.ts: 주소 이동)
├─ backend/app/         서버 API (main.py 진입점, repository.py DB, chat.py AI 채팅, schedule.py 일정, notify.py 알림 메일)
├─ backend/tests/       pytest
├─ ai_agent.py          AI 질의·도구 정의
├─ deploy/              배포 스크립트 (package.sh → server_deploy.sh / server_rollback.sh)
├─ data/실적데이터.csv   예시(가상) 데이터 — DB가 없을 때 첫 실행 시 자동 적재
├─ scripts/             data/ → DB 이관 스크립트
├─ app.py, service/, static/, .streamlit/, requirements.txt   (예전) Streamlit 앱 — 서버에서 같은 DB로 아직 실행 중
└─ .env.example         환경변수 예시
```

## 처음 설치 (Windows 기준)

필요: Python 3.10+, Node.js 20.19+ (또는 22.12+), Git

```
python -m venv myenv
myenv\Scripts\pip install -r backend/requirements.txt
npm --prefix frontend install
```

`.env.example`을 `.env`로 복사해 값을 채웁니다. 로컬에서는 `COOKIE_SECURE=false`.
`frontend/.env.local`에 `VITE_API_BASE_URL=http://localhost:8000`을 적습니다.

## 로컬 실행

```
myenv\Scripts\uvicorn backend.app.main:app --port 8000
```

```
npm --prefix frontend run dev
```

http://localhost:5173 에서 회원가입 후 로그인합니다. `db/실적관리.db`가 없으면 예시 데이터로 자동 생성됩니다.

## 검사 (PR 전에)

```
npm --prefix frontend run lint
npm --prefix frontend run build
myenv\Scripts\python -m pytest backend/tests
```

## 개발 → 배포 흐름

1. `main`에서 브랜치를 만들어 작업 → 위 검사 통과 → PR → `main`에 병합 (자동 배포·CI 없음)
2. `main` 최신 상태에서 배포 파일 만들기 (Git Bash):
   ```
   bash deploy/package.sh frontend   # 화면만 / backend: 서버 코드만 / all: 둘 다
   ```
3. `deploy/out/*.tar.gz`와 `deploy/server_deploy.sh`를 서버 홈 폴더에 올리고 서버에서
   `bash ~/server_deploy.sh frontend|backend|all` 실행 — DB·코드·화면을 자동 백업한 뒤 교체하고,
   서버 코드가 안 뜨면 자동으로 되돌립니다.
4. 문제가 있으면 `bash ~/server_rollback.sh ~/backups/<시각> frontend|backend|all`

서버 주소·접속 방법은 인수인계 문서를 보세요.

## 참고

- 서버(uvicorn)는 **워커 1개**로 실행해야 합니다 — 확인 대기 중인 AI 수정 제안을 프로세스 메모리에 둡니다.
- 일정 알림 메일은 `.env`에 `SMTP_HOST`가 있을 때만 켜집니다(`.env.example` 참고).
- `.env`, `db/*.db`, `*.pem`, 가상환경·빌드 결과물은 `.gitignore`로 제외되어 있습니다. 이 저장소는 공개 상태이므로
  실제 데이터·비밀값·서버 접속 정보를 커밋하지 마세요.
