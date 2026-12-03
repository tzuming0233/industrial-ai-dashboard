import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import {
  createConversation,
  createProject,
  deleteConversation,
  listProjects,
  updateProject,
  getMe,
  listConversations,
  renameConversation,
  login,
  logout,
  getBusiness,
  getScheduleAlerts,
  signup,
  API오류,
  세션_만료_이벤트,
  오류_메시지,
  type 대화,
  type 사업행,
  type 프로젝트,
  type 프로젝트_상세,
} from './api'
import Sidebar from './components/Sidebar'
import ChatMain, { type 외부_채팅_요청 } from './components/ChatMain'
import ProjectForm from './components/ProjectForm'
import ProjectPage from './components/ProjectPage'
import Icon from './components/Icon'
import AppSidebar from './components/AppSidebar'
import { type Tab, 사업_보기_목록, 옛_탭_위치, 탭_목록, 홈_보기_목록 } from './navTabs'
import {
  type 위치,
  type 상세_보기,
  위치_주소,
  주소_해석,
  올바른_사업_보기,
  올바른_홈_보기,
  화면이동,
} from './navigation'

// 새로고침해도 보던 탭(과 그 안의 보기) 그대로 있도록 로컬에 기억해둔다.
const _탭_저장키 = 'kpc-selected-tab'
const _홈_보기_저장키 = 'kpc-home-view'
const _사업_보기_저장키 = 'kpc-business-view'
const _도우미_저장키 = 'kpc-assistant'
const _메뉴_저장키 = 'kpc-sidebar'

// 처음 쓰는 사람은 '홈'(오늘 확인할 것)에서 시작한다. 예전 메뉴 이름이 저장돼 있으면 새 위치로 옮긴다.
function 저장된_위치_불러오기(): 위치 {
  const 저장값 = localStorage.getItem(_탭_저장키) ?? ''
  const 홈값 = localStorage.getItem(_홈_보기_저장키)
  const 사업값 = localStorage.getItem(_사업_보기_저장키)
  const 기본: 위치 = {
    탭: (탭_목록 as string[]).includes(저장값) ? (저장값 as Tab) : '홈',
    홈: 올바른_홈_보기(홈값) ? 홈값 : 홈_보기_목록[0],
    사업: 올바른_사업_보기(사업값) ? 사업값 : 사업_보기_목록[0],
    사업_id: null,
    상세: '개요',
  }
  const 옛 = 옛_탭_위치[저장값]
  if (옛) return { ...기본, 탭: 옛.탭, 홈: 옛.홈 ?? 기본.홈, 사업: 옛.사업 ?? 기본.사업 }
  return 기본
}

// 주소(#/...)가 있으면 그 화면을, 없으면 마지막으로 보던 화면을 연다.
function 처음_위치(): 위치 {
  const 저장 = 저장된_위치_불러오기()
  return 주소_해석(window.location.hash, 저장) ?? 저장
}

// plotly.js가 커서(gzip 1MB+) 기본 탭(AI 채팅)에서는 안 실리도록 차트 페이지만 지연 로드한다.
const Dashboard = lazy(() => import('./pages/Dashboard'))
const RevenueTable = lazy(() => import('./pages/RevenueTable'))
const Milestone = lazy(() => import('./pages/Milestone'))
const Schedule = lazy(() => import('./pages/Schedule'))
const Today = lazy(() => import('./pages/Today'))
const BusinessDetail = lazy(() => import('./pages/BusinessDetail'))
const Notes = lazy(() => import('./pages/Notes'))
const DataManagement = lazy(() => import('./pages/DataManagement'))
const AiDiagnosis = lazy(() => import('./pages/AiDiagnosis'))

function App() {
  const [인증됨, set인증됨] = useState<boolean | null>(null)
  const [내_이름, set내_이름] = useState<string | null>(null)
  const [모드, set모드] = useState<'로그인' | '회원가입'>('로그인')
  const [이름_입력, set이름_입력] = useState('')
  const [비밀번호, set비밀번호] = useState('')
  const [로그인에러, set로그인에러] = useState('')
  const [위치값, set위치값] = useState<위치>(처음_위치)
  const { 탭, 홈: 홈보기, 사업: 사업보기 } = 위치값
  const main_ref = useRef<HTMLDivElement>(null)
  // AI 채팅이 아닌 화면의 오른쪽 'AI 도우미' 패널 — 업무 화면을 넓게 쓰도록 기본은 닫혀 있고,
  // 오른쪽 아래 버튼·Ctrl+K·각 화면의 'AI에게 요청'으로 연다. 열고 닫은 상태는 기억한다.
  const [채팅_접힘, set채팅_접힘] = useState(() => localStorage.getItem(_도우미_저장키) !== 'open')
  // 왼쪽 메뉴를 아이콘만 남기고 접은 상태(사용자가 고른 값). AI 채팅 화면에서는 항상 접는다.
  const [메뉴_접힘, set메뉴_접힘] = useState(() => localStorage.getItem(_메뉴_저장키) === 'collapsed')

  useEffect(() => {
    localStorage.setItem(_도우미_저장키, 채팅_접힘 ? 'closed' : 'open')
  }, [채팅_접힘])
  useEffect(() => {
    localStorage.setItem(_메뉴_저장키, 메뉴_접힘 ? 'collapsed' : 'open')
  }, [메뉴_접힘])

  useEffect(() => {
    localStorage.setItem(_탭_저장키, 탭)
    localStorage.setItem(_홈_보기_저장키, 홈보기)
    localStorage.setItem(_사업_보기_저장키, 사업보기)
  }, [탭, 홈보기, 사업보기])

  // 브라우저 뒤로/앞으로 가기·주소 직접 입력을 화면에 반영한다.
  useEffect(() => {
    function 주소_바뀜() {
      set위치값((지금) => 주소_해석(window.location.hash, 지금) ?? 지금)
    }
    window.addEventListener('hashchange', 주소_바뀜)
    // 첫 화면도 주소에 남겨 둔다(기록을 새로 쌓지 않고 바꿔치기).
    if (!window.location.hash) {
      window.history.replaceState(null, '', 위치_주소(처음_위치()))
    }
    return () => window.removeEventListener('hashchange', 주소_바뀜)
  }, [])

  // 다른 화면으로 가면 스크롤을 맨 위로 — 긴 목록 아래에서 상세로 들어갔을 때 중간부터 보이지 않게.
  const 지금_주소 = 위치_주소(위치값)
  useEffect(() => {
    main_ref.current?.scrollTo({ top: 0 })
  }, [지금_주소])

  // 화면 이동은 주소를 바꾸는 것으로 한다 — 그래야 뒤로 가기 기록이 쌓인다.
  const 위치_ref = useRef(위치값)
  useEffect(() => {
    위치_ref.current = 위치값
  })
  const 이동 = useCallback((바꿀: Partial<위치>) => {
    const 다음 = { ...위치_ref.current, ...바꿀 }
    const 주소 = 위치_주소(다음)
    if (window.location.hash !== 주소) window.history.pushState(null, '', 주소)
    위치_ref.current = 다음
    set위치값(다음)
  }, [])

  // 다른 화면에서 '사업 목록'·'전체 일정' 등으로 갈 때는 열려 있던 사업 상세를 닫는다.
  const 열기 = useCallback((p: Partial<위치>) => 이동({ 사업_id: null, ...p }), [이동])
  const 탭_바꾸기 = useCallback((t: Tab) => 이동({ 탭: t, 사업_id: null }), [이동])
  const 화면이동_값 = useMemo(
    () => ({ 사업_열기: (id: number, 상세: 상세_보기 = '개요') => 이동({ 탭: '사업', 사업_id: id, 상세 }) }),
    [이동],
  )

  const [conversations, setConversations] = useState<대화[]>([])
  const [businesses, setBusinesses] = useState<사업행[]>([])
  const [currentId, setCurrentId] = useState<number | null>(null)
  const [projects, setProjects] = useState<프로젝트[]>([])
  // 값이 있으면 AI 채팅 탭의 본문에 채팅 대신 그 프로젝트 페이지를 보여준다.
  const [보는_프로젝트_id, set보는_프로젝트_id] = useState<number | null>(null)
  // 프로젝트 페이지 입력창에서 시작한 새 대화의 첫 질문(+선택적 첨부 파일) — ChatMain이
  // 열리자마자 한 번 보낸다.
  const [초기_질문, set초기_질문] = useState<string | null>(null)
  const [초기_파일, set초기_파일] = useState<File | null>(null)
  const [프로젝트_폼, set프로젝트_폼] = useState<
    { 모드: '새로'; } | { 모드: '편집'; 상세: 프로젝트_상세 } | null
  >(null)
  const [초기화중, set초기화중] = useState(true)
  // 사이드 채팅에서 메시지 전송·제안 적용/취소가 끝날 때마다 증가 — 지금 보고 있는
  // 탭(예: 위키의 그래프 뷰)이 DB 변경을 놓치지 않고 다시 불러오게 하는 공용 신호.
  const [데이터_갱신_신호, set데이터_갱신_신호] = useState(0)
  // 일정 탭 등에서 'AI에게 요청'한 내용을 사이드 채팅으로 넘기는 통로(번호가 바뀔 때마다 한 번 처리).
  const [외부_채팅_요청값, set외부_채팅_요청값] = useState<외부_채팅_요청 | null>(null)
  // 상단 알림 종 — 지연·오늘 마감 일정 수. 데이터가 바뀌거나 10분마다 다시 센다.
  const [일정_알림, set일정_알림] = useState<{ 지연: number; 다가오는: number } | null>(null)
  // 클로드 앱 단축키: Ctrl/Cmd+K로 대화 검색에 포커스, Ctrl/Cmd+Shift+O로 새 대화.
  // Sidebar가 검색창을 소유하고 있어 "포커스해라" 신호를 boolean으로 내려보낸다 — 탭을
  // 클릭해서 Sidebar가 그냥 새로 마운트될 때는 포커스를 훔치면 안 되므로, 카운터가 아니라
  // "지금 막 Ctrl+K를 눌렀다"는 값 자체를 true/false로 들고 있다가 Sidebar가 다 쓰면
  // (onSearchFocused) 곧바로 false로 되돌린다.
  const [검색에_포커스할지, set검색에_포커스할지] = useState(false)
  // ChatMain을 언제 완전히 새로 마운트할지 결정하는 key — currentId 그 자체를 key로 쓰면
  // "초안 대화에서 첫 메시지를 보내 방금 대화가 생성"되는 경우(null → 실제 id)에도
  // 리마운트가 일어나 스트리밍 중이던 응답을 잃어버린다. 그래서 진짜 "다른 대화로
  // 전환"할 때만(새 대화 시작·다른 대화 선택·삭제 후 전환) 이 값을 올리고, 초안이
  // 스스로 실제 대화로 바뀌는 순간은 건드리지 않는다.
  const [세션_키, set세션_키] = useState(0)
  // 초기 목록 불러오기가 실패했을 때 '불러오는 중...'에 영원히 멈춰 있지 않도록 사유를 보여준다.
  const [초기화_오류, set초기화_오류] = useState<string | null>(null)
  const [초기화_재시도, set초기화_재시도] = useState(0)
  // 대화 삭제·이름 변경 등 어느 화면에서 난 실패든 하단 알림으로 알린다.
  const [알림, set알림] = useState<string | null>(null)

  const 알림_띄우기 = useCallback((e: unknown) => {
    // 세션 만료(401)는 로그인 화면으로 돌아가며 따로 안내하므로 알림을 겹쳐 띄우지 않는다.
    if (e instanceof API오류 && e.status === 401) return
    set알림(오류_메시지(e))
  }, [])

  useEffect(() => {
    if (!알림) return
    const 타이머 = window.setTimeout(() => set알림(null), 6000)
    return () => window.clearTimeout(타이머)
  }, [알림])

  // 세션이 끊기면 어느 탭에 있든 로그인 화면으로 돌려보낸다.
  useEffect(() => {
    function 세션_만료() {
      set인증됨(false)
      set내_이름(null)
      set초기화중(true)
      set로그인에러('로그인이 만료되었습니다. 다시 로그인해 주세요.')
    }
    window.addEventListener(세션_만료_이벤트, 세션_만료)
    return () => window.removeEventListener(세션_만료_이벤트, 세션_만료)
  }, [])

  // 개별 화면이 미처 잡지 못한 API 실패(버튼 클릭 후 조용히 실패 등)를 마지막으로 받아낸다.
  useEffect(() => {
    function 미처리_거부(e: PromiseRejectionEvent) {
      if (e.reason instanceof API오류) 알림_띄우기(e.reason)
    }
    window.addEventListener('unhandledrejection', 미처리_거부)
    return () => window.removeEventListener('unhandledrejection', 미처리_거부)
  }, [알림_띄우기])

  async function 내_세션_불러오기() {
    try {
      const r = await getMe()
      set인증됨(r.인증됨)
      set내_이름(r.이름)
    } catch {
      set인증됨(false)
      set내_이름(null)
    }
  }

  useEffect(() => {
    내_세션_불러오기()
  }, [])

  useEffect(() => {
    if (!인증됨) return
    let 취소됨 = false
    ;(async () => {
      try {
        const [convList, bizList, projectList] = await Promise.all([
          listConversations(),
          getBusiness(),
          listProjects(),
        ])
        if (취소됨) return
        setBusinesses(bizList)
        setProjects(projectList)
        setConversations(convList)
        // 대화가 하나도 없어도 미리 만들어두지 않는다 — currentId를 null(초안)로 두면
        // ChatMain이 빈 화면을 보여주고, 사용자가 실제로 첫 메시지를 보낼 때만 생긴다.
        setCurrentId(convList.length > 0 ? convList[0].id : null)
        set초기화_오류(null)
        set초기화중(false)
      } catch (e) {
        if (!취소됨) set초기화_오류(오류_메시지(e))
      }
    })()
    return () => {
      취소됨 = true
    }
  }, [인증됨, 초기화_재시도])

  useEffect(() => {
    if (!인증됨) return
    let 취소됨 = false
    function 불러오기() {
      getScheduleAlerts()
        .then((r) => {
          if (!취소됨) set일정_알림({ 지연: r.지연.length, 다가오는: r.다가오는.length })
        })
        .catch(() => {
          /* 알림 종은 보조 정보라 실패해도 조용히 넘어간다(일정 탭에서 오류를 보여준다) */
        })
    }
    불러오기()
    const 타이머 = window.setInterval(불러오기, 10 * 60 * 1000)
    return () => {
      취소됨 = true
      window.clearInterval(타이머)
    }
  }, [인증됨, 데이터_갱신_신호])

  const AI에게_요청 = useCallback((텍스트: string, 바로_보내기: boolean) => {
    set채팅_접힘(false)
    set외부_채팅_요청값((prev) => ({ 번호: (prev?.번호 ?? 0) + 1, 텍스트, 바로_보내기 }))
  }, [])

  async function refreshConversations() {
    // 대화가 생기거나 지워지면 프로젝트별 대화 수도 달라지므로 함께 갱신한다.
    const [convList, projectList] = await Promise.all([listConversations(), listProjects()])
    setConversations(convList)
    setProjects(projectList)
  }

  function onNew() {
    // 여기서 바로 대화를 만들지 않는다 — "+"를 눌러놓고 아무것도 안 보내면 빈 대화가
    // 사이드바에 계속 쌓이는 문제가 있었다. 초안(null) 상태만 만들고, ChatMain이
    // 첫 메시지를 보낼 때 실제로 생성한다(onConversationCreated).
    set세션_키((v) => v + 1)
    set보는_프로젝트_id(null)
    setCurrentId(null)
  }

  function onSelectConversation(id: number) {
    set세션_키((v) => v + 1)
    set보는_프로젝트_id(null)
    setCurrentId(id)
  }

  // ChatMain이 초안 상태에서 첫 메시지를 보내 실제로 대화를 만들었을 때 호출된다 —
  // 세션_키는 올리지 않아 ChatMain이 그대로 유지된 채(리마운트 없이) 스트리밍이
  // 이어지고, 목록/현재 선택만 새 대화를 반영하도록 갱신한다.
  async function onConversationCreated(id: number) {
    setCurrentId(id)
    await refreshConversations()
  }

  async function onStartProjectConversation(프로젝트_id: number, 첫_질문: string, 파일: File | null) {
    try {
      const { id } = await createConversation(프로젝트_id)
      set초기_질문(첫_질문)
      set초기_파일(파일)
      await refreshConversations()
      set세션_키((v) => v + 1)
      set보는_프로젝트_id(null)
      setCurrentId(id)
    } catch (e) {
      알림_띄우기(e)
    }
  }

  // 사업 목록은 로그인 때 한 번만 받아오면 그 뒤 데이터 관리 탭이나 AI 채팅에서 추가된 사업이
  // 프로젝트 폼 선택지에 안 보인다 — 폼을 열 때마다 새로 받는다.
  function 프로젝트_폼_열기(폼: { 모드: '새로' } | { 모드: '편집'; 상세: 프로젝트_상세 }) {
    set프로젝트_폼(폼)
    getBusiness().then(setBusinesses).catch(() => {
      /* 실패해도 기존 목록으로 폼은 계속 쓸 수 있다 */
    })
  }

  async function onSubmitProjectForm(값: { 이름: string; 설명: string; 사업_id: number | null }) {
    if (!프로젝트_폼) return
    if (프로젝트_폼.모드 === '새로') {
      const { id } = await createProject(값)
      await refreshConversations()
      set프로젝트_폼(null)
      set보는_프로젝트_id(id)
    } else {
      await updateProject(프로젝트_폼.상세.id, 값)
      await refreshConversations()
      set프로젝트_폼(null)
    }
  }

  async function onRename(id: number, 제목: string) {
    try {
      await renameConversation(id, 제목)
      await refreshConversations()
    } catch (e) {
      알림_띄우기(e)
    }
  }

  // 프로젝트 폼 모달이 떠 있을 때는 끼어들지 않는다(모달 안 입력 중 단축키가 튀는 걸 방지).
  useEffect(() => {
    if (!인증됨 || 프로젝트_폼) return
    function 키다운(e: KeyboardEvent) {
      const 조합키 = e.metaKey || e.ctrlKey
      if (!조합키) return
      const 키 = e.key.toLowerCase()
      if (키 === 'k') {
        e.preventDefault()
        // AI 채팅 화면에서는 대화 검색, 다른 화면에서는 오른쪽 AI 도우미를 열고 입력창으로.
        if (위치_ref.current.탭 === 'AI 채팅') set검색에_포커스할지(true)
        else AI에게_요청('', false)
      } else if (e.shiftKey && 키 === 'o') {
        e.preventDefault()
        탭_바꾸기('AI 채팅')
        onNew()
      }
    }
    document.addEventListener('keydown', 키다운)
    return () => document.removeEventListener('keydown', 키다운)
  }, [인증됨, 프로젝트_폼, 탭_바꾸기, AI에게_요청])

  async function onDelete(id: number) {
    try {
      await deleteConversation(id)
      const list = await listConversations()
      setConversations(list)
      setProjects(await listProjects())
      if (currentId === id) {
        // 지운 대화를 보고 있었으면 다른 대화로(또는 대화가 하나도 안 남았으면 새 초안으로)
        // 넘어가는 것도 진짜 "전환"이니 리마운트되게 세션_키를 올린다.
        set세션_키((v) => v + 1)
        setCurrentId(list.length > 0 ? list[0].id : null)
      }
    } catch (e) {
      알림_띄우기(e)
    }
  }

  const 로그인또는가입 = async (e: React.FormEvent) => {
    e.preventDefault()
    set로그인에러('')
    try {
      await (모드 === '로그인' ? login : signup)(이름_입력.trim(), 비밀번호)
      await 내_세션_불러오기()
    } catch (err) {
      set로그인에러(err instanceof Error ? err.message : String(err))
    }
  }

  async function 로그아웃() {
    try {
      await logout()
    } catch {
      // 서버가 응답하지 않아도 화면은 새로고침해 로그인 상태를 다시 확인한다.
    }
    window.location.reload()
  }

  if (인증됨 === null) return <p style={{ padding: 24 }}>확인 중...</p>

  if (!인증됨) {
    return (
      <div className="login-page">
        <div className="login-card">
          <h2>산업AI팀 사업 통합관리</h2>
          <div className="segmented" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={`segmented-item ${모드 === '로그인' ? 'segmented-item-active' : ''}`}
              onClick={() => { set모드('로그인'); set로그인에러('') }}
            >
              로그인
            </button>
            <button
              type="button"
              className={`segmented-item ${모드 === '회원가입' ? 'segmented-item-active' : ''}`}
              onClick={() => { set모드('회원가입'); set로그인에러('') }}
            >
              회원가입
            </button>
          </div>
          <form onSubmit={로그인또는가입}>
            <input
              type="text"
              className="text-input"
              value={이름_입력}
              onChange={(e) => set이름_입력(e.target.value)}
              placeholder="이름"
              autoComplete="username"
            />
            <input
              type="password"
              className="text-input"
              value={비밀번호}
              onChange={(e) => set비밀번호(e.target.value)}
              placeholder="비밀번호"
              autoComplete={모드 === '로그인' ? 'current-password' : 'new-password'}
            />
            <button type="submit" className="btn btn-primary btn-block">
              {모드}
            </button>
          </form>
          {로그인에러 && <p className="proposal-error">{로그인에러}</p>}
        </div>
      </div>
    )
  }

  if (초기화중) {
    if (초기화_오류) {
      return (
        <div className="login-page">
          <div className="login-card">
            <h2>데이터를 불러오지 못했습니다</h2>
            <p className="proposal-error">{초기화_오류}</p>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => {
                set초기화_오류(null)
                set초기화_재시도((v) => v + 1)
              }}
            >
              다시 시도
            </button>
          </div>
        </div>
      )
    }
    return <p style={{ padding: 24 }}>불러오는 중...</p>
  }

  const AI채팅_탭 = 탭 === 'AI 채팅'
  // 사업 상세를 보는 중에 AI 도우미를 열면 '이 사업'을 바로 물어볼 수 있게 맨 위에 띄운다.
  const 보는_사업 =
    탭 === '사업' && 위치값.사업_id !== null ? (businesses.find((b) => b.id === 위치값.사업_id) ?? null) : null
  const 도우미_열림 = !AI채팅_탭 && !채팅_접힘

  return (
    <div className="app-shell">
      <AppSidebar
        탭={탭}
        홈={홈보기}
        사업={사업보기}
        상세_중={탭 === '사업' && 위치값.사업_id !== null}
        접힘={메뉴_접힘 || AI채팅_탭}
        onToggle={AI채팅_탭 ? undefined : () => set메뉴_접힘((v) => !v)}
        onTab={탭_바꾸기}
        onHome={(v) => 열기({ 탭: '홈', 홈: v })}
        onBusiness={(v) => 열기({ 탭: '사업', 사업: v })}
        사용자_이름={내_이름}
        onLogout={로그아웃}
        일정_알림={일정_알림}
        onOpenSchedule={() => 열기({ 탭: '홈', 홈: '오늘' })}
      />
      <div className="app-body">
        {AI채팅_탭 ? (
          <Sidebar
            conversations={conversations}
            currentId={currentId}
            onSelect={onSelectConversation}
            onNew={onNew}
            shouldFocusSearch={검색에_포커스할지}
            onSearchFocused={() => set검색에_포커스할지(false)}
            projects={projects}
            현재_프로젝트_id={보는_프로젝트_id}
            onOpenProject={set보는_프로젝트_id}
            onNewProject={() => 프로젝트_폼_열기({ 모드: '새로' })}
            onDelete={onDelete}
            onRename={onRename}
          />
        ) : (
          <div ref={main_ref} className={`main-pane ${탭 === '위키' ? '' : 'main-pane-scroll'}`}>
            <화면이동.Provider value={화면이동_값}>
            <Suspense fallback={<p className="page-loading">불러오는 중...</p>}>
              {탭 === '홈' && 홈보기 === '오늘' && (
                <Today 데이터_갱신_신호={데이터_갱신_신호} 내_이름={내_이름} onAskAI={AI에게_요청} onOpen={열기} />
              )}
              {탭 === '홈' && 홈보기 === '일정' && (
                <Schedule 데이터_갱신_신호={데이터_갱신_신호} 내_이름={내_이름} onAskAI={AI에게_요청} />
              )}
              {탭 === '홈' && 홈보기 === '통계' && <Dashboard 데이터_갱신_신호={데이터_갱신_신호} />}
              {탭 === '사업' &&
                (위치값.사업_id !== null ? (
                  <BusinessDetail
                    key={위치값.사업_id}
                    사업_id={위치값.사업_id}
                    상세={위치값.상세}
                    목록_이름={사업보기}
                    데이터_갱신_신호={데이터_갱신_신호}
                    onChangeView={(상세) => 이동({ 상세 })}
                    onOpen={(id) => 이동({ 사업_id: id, 상세: 위치값.상세 })}
                    onBack={() => 이동({ 사업_id: null })}
                    onAskAI={AI에게_요청}
                  />
                ) : (
                  <>
                    {사업보기 === '매출 현황' && <RevenueTable 데이터_갱신_신호={데이터_갱신_신호} />}
                    {사업보기 === '타임라인' && <Milestone 데이터_갱신_신호={데이터_갱신_신호} />}
                    {사업보기 === '데이터 편집' && <DataManagement 데이터_갱신_신호={데이터_갱신_신호} />}
                  </>
                ))}
              {탭 === '위키' && <Notes 데이터_갱신_신호={데이터_갱신_신호} />}
              {탭 === 'AI수준진단' && <AiDiagnosis 데이터_갱신_신호={데이터_갱신_신호} />}
            </Suspense>
            </화면이동.Provider>
          </div>
        )}

        {/* 탭을 옮겨도 스트리밍 중인 응답이 끊기지 않도록 ChatMain은 항상 마운트된 채로
            유지한다. AI 채팅 화면에서는 넓게, 다른 화면에서는 오른쪽 'AI 도우미' 패널로 —
            닫으면 폭이 0이 될 뿐 대화는 그대로 남아 있다. */}
        <div
          className={`chat-panel ${
            AI채팅_탭 ? 'chat-panel-wide' : 채팅_접힘 ? 'chat-panel-collapsed' : 'chat-panel-narrow'
          }`}
          aria-hidden={!AI채팅_탭 && 채팅_접힘 ? true : undefined}
        >
          {도우미_열림 && (
            <div className="assistant-head">
              <span className="assistant-title">
                <Icon name="sparkles" size={15} /> AI 도우미
              </span>
              <button
                type="button"
                className="assistant-icon-btn"
                onClick={() => 탭_바꾸기('AI 채팅')}
                title="AI 채팅 화면에서 크게 보기(대화 기록 포함)"
                aria-label="AI 채팅 화면에서 크게 보기"
              >
                <Icon name="expand" size={15} />
              </button>
              <button
                type="button"
                className="assistant-icon-btn"
                onClick={() => set채팅_접힘(true)}
                title="AI 도우미 닫기"
                aria-label="AI 도우미 닫기"
              >
                <Icon name="x" size={15} />
              </button>
            </div>
          )}
          {도우미_열림 && 보는_사업 && (
            <div className="assistant-context">
              <span className="assistant-context-label">보고 있는 사업</span>
              <span className="assistant-context-name" title={`${보는_사업.업체명} · ${보는_사업.용역명}`}>
                {보는_사업.용역명}
              </span>
              <div className="assistant-context-actions">
                <button
                  type="button"
                  className="tag-chip"
                  onClick={() =>
                    AI에게_요청(
                      `사업 id ${보는_사업.id} '${보는_사업.용역명}'(${보는_사업.업체명})의 현황을 진행률·수금·일정 위주로 요약해줘`,
                      true,
                    )
                  }
                >
                  현황 요약
                </button>
                <button
                  type="button"
                  className="tag-chip"
                  onClick={() =>
                    AI에게_요청(
                      `사업 id ${보는_사업.id} '${보는_사업.용역명}'(${보는_사업.업체명})의 지연·다가오는 일정을 점검하고 지금 챙길 것을 알려줘`,
                      true,
                    )
                  }
                >
                  일정 점검
                </button>
                <button
                  type="button"
                  className="tag-chip"
                  onClick={() => AI에게_요청(`사업 id ${보는_사업.id} '${보는_사업.용역명}'에 대해 `, false)}
                >
                  직접 묻기
                </button>
              </div>
            </div>
          )}
          {AI채팅_탭 && 보는_프로젝트_id !== null && (
            <ProjectPage
              프로젝트_id={보는_프로젝트_id}
              conversations={conversations}
              onClose={() => set보는_프로젝트_id(null)}
              onOpenConversation={onSelectConversation}
              onStartConversation={onStartProjectConversation}
              onEdit={(상세) => 프로젝트_폼_열기({ 모드: '편집', 상세 })}
              onChanged={refreshConversations}
              onDeleted={() => {
                set보는_프로젝트_id(null)
                refreshConversations()
              }}
              데이터_갱신_신호={데이터_갱신_신호}
            />
          )}
          <div
            className={`chat-panel-body ${
              (!AI채팅_탭 && 채팅_접힘) || (AI채팅_탭 && 보는_프로젝트_id !== null) ? 'chat-panel-body-hidden' : ''
            }`}
          >
            <ChatMain
              key={세션_키}
              conversationId={currentId}
              onConversationCreated={onConversationCreated}
              외부_요청={외부_채팅_요청값}
              사용자_이름={내_이름}
              초기_질문={초기_질문}
              초기_파일={초기_파일}
              onInitialConsumed={() => {
                set초기_질문(null)
                set초기_파일(null)
              }}
              onOpenProject={(id) => {
                탭_바꾸기('AI 채팅')
                set보는_프로젝트_id(id)
              }}
              onActivity={() => {
                refreshConversations()
                set데이터_갱신_신호((v) => v + 1)
              }}
            />
          </div>
        </div>
      </div>

      {!AI채팅_탭 && 채팅_접힘 && (
        <button
          type="button"
          className="assistant-fab"
          onClick={() => AI에게_요청('', false)}
          title="AI 도우미 열기 (Ctrl+K)"
        >
          <Icon name="sparkles" size={17} />
          <span>AI 도우미</span>
          <kbd>Ctrl K</kbd>
        </button>
      )}

      {프로젝트_폼 && (
        <ProjectForm
          제목={프로젝트_폼.모드 === '새로' ? '새 프로젝트' : '프로젝트 편집'}
          확인_라벨={프로젝트_폼.모드 === '새로' ? '만들기' : '저장'}
          초기값={
            프로젝트_폼.모드 === '새로'
              ? { 이름: '', 설명: '', 사업_id: null }
              : { 이름: 프로젝트_폼.상세.이름, 설명: 프로젝트_폼.상세.설명, 사업_id: 프로젝트_폼.상세.사업_id }
          }
          businesses={businesses}
          onSubmit={onSubmitProjectForm}
          onClose={() => set프로젝트_폼(null)}
        />
      )}

      {알림 && (
        <div className="app-toast" role="alert">
          <span>{알림}</span>
          <button type="button" className="app-toast-close" onClick={() => set알림(null)} aria-label="알림 닫기">
            ×
          </button>
        </div>
      )}
    </div>
  )
}

export default App
