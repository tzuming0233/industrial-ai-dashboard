import { fetchEventSource } from '@microsoft/fetch-event-source'

export const API_BASE = import.meta.env.VITE_API_BASE_URL as string

// 서버가 준 상태 코드를 함께 들고 다니는 오류 — 화면에서는 message(서버의 detail)를 그대로
// 보여주고, 401처럼 상태에 따라 다르게 다뤄야 할 때 status를 본다.
export class API오류 extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'API오류'
    this.status = status
  }
}

// 로그인 세션이 만료되면(다른 기기에서 로그아웃, 서버 재시작 등) 어느 화면에서 호출했든
// App이 로그인 화면으로 돌아가도록 전역 이벤트로 알린다.
export const 세션_만료_이벤트 = 'kpc:session-expired'

const _상태_기본_메시지: Record<number, string> = {
  401: '로그인이 필요합니다.',
  403: '권한이 없습니다.',
  404: '요청한 항목을 찾을 수 없습니다.',
  413: '파일이 너무 큽니다.',
  500: '서버 내부 오류가 발생했습니다.',
  502: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
  503: '서버가 일시적으로 응답하지 않습니다. 잠시 후 다시 시도해 주세요.',
}

// FastAPI 오류 응답 본문({detail: string} 또는 422의 {detail: [{msg}]})에서 사람이 읽을 메시지를 꺼낸다.
async function _오류_메시지_추출(res: Response): Promise<string> {
  const 기본 = _상태_기본_메시지[res.status] ?? `요청이 실패했습니다 (${res.status})`
  try {
    const body = await res.json()
    const detail = body?.detail
    if (typeof detail === 'string' && detail) return detail
    if (Array.isArray(detail)) {
      const 메시지들 = detail.map((d) => (typeof d?.msg === 'string' ? d.msg : '')).filter(Boolean)
      if (메시지들.length) return 메시지들.join(' / ')
    }
  } catch {
    // JSON이 아닌 오류 응답(프록시 502 HTML 등) — 상태 코드 기본 메시지로.
  }
  return 기본
}

// 응답이 실패면 API오류로 바꿔 던진다. 로그인/회원가입 요청 자체의 401(비밀번호 불일치)은
// 세션 만료가 아니므로 세션_만료_알림=false로 부른다.
async function _응답_확인(res: Response, 세션_만료_알림 = true): Promise<void> {
  if (res.ok) return
  if (res.status === 401 && 세션_만료_알림) window.dispatchEvent(new Event(세션_만료_이벤트))
  throw new API오류(res.status, await _오류_메시지_추출(res))
}

// fetch 자체가 실패(서버 꺼짐, 네트워크 끊김)하면 브라우저는 영어 'Failed to fetch'만 준다.
async function _fetch(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new API오류(0, '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.')
  }
}

export function 오류_메시지(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await _fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options.headers },
  })
  await _응답_확인(res)
  return res.json()
}

// 회원가입/로그인은 실패 사유(이름 중복 409, 비밀번호 불일치 401 등)를 화면에 그대로 보여준다.
async function _인증_요청(path: string, 이름: string, 비밀번호: string): Promise<{ ok: boolean; 이름: string }> {
  const res = await _fetch(`${API_BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 이름, 비밀번호 }),
  })
  await _응답_확인(res, false)
  return res.json()
}

export const signup = (이름: string, 비밀번호: string) => _인증_요청('/api/signup', 이름, 비밀번호)

export const login = (이름: string, 비밀번호: string) => _인증_요청('/api/login', 이름, 비밀번호)

export const logout = () => api<{ ok: boolean }>('/api/logout', { method: 'POST' })

export const getMe = () => api<{ 인증됨: boolean; 이름: string | null }>('/api/me')

export type 대화 = {
  id: number
  제목: string | null
  생성일시: string
  마지막_활동일시: string
  사업_id: number | null
  사업_라벨: string | null
  프로젝트_id: number | null
}

export type 메시지 = {
  role: 'user' | 'assistant'
  content: string
  // 서버가 채팅기록 조회 시 함께 주는 값 — 스트리밍이 막 끝나 화면에만 추가된
  // 메시지에는 아직 없다(새로고침해서 다시 불러오면 채워진다).
  id?: number
  rating?: 'up' | 'down' | null
}

export type 제안요약 = {
  유형: string
  경고?: string[]
  행?: Record<string, unknown>[]
  변경?: { 필드: string; 이전값: unknown; 새값: unknown }[]
  관계?: { 노드1: string; 노드2: string; 관계유형: string; 설명: string }[]
  대상id?: number
  제목?: string
  오류?: string
}

export type 대기중_제안 = { 요약: 제안요약; action_token: string }

export type 사업행 = {
  id: number
  구분: string
  업체명: string
  용역명: string
  사업구분: string
  담당자?: string
  주관참여구분?: string
  사업단계: string
  진행률: number
  시작일?: string | null
  종료일?: string | null
  계약금액: number
  기수입금액: number
  당해년도수입금액: number
}

// '데이터 관리' 탭의 편집 테이블용 — 저장 전 새 행은 id가 아직 없다.
export type 편집_사업행 = Omit<사업행, 'id'> & { id: number | null }

export type 연간목표행 = { id: number; 연도: number; 목표매출: number; 목표손익: number }

export type 투입인력행 = { id: number; 사업_id: number; 이름: string; 역할: string | null }

export type 건수행 = { 건수: number; [key: string]: unknown }

export type 마감임박행 = {
  업체명: string
  용역명: string
  종료일: string
  'D-day': number
  사업단계: string
}

export type 대시보드요약 = {
  전체_건수: number
  사업구분_수: number
  구분_수: number
  평균_진행률: number
  올해_목표: {
    연도: number
    목표매출: number | null
    실적_매출: number
    매출_달성률: number | null
  }
  사업구분별_건수: 건수행[]
  구분별_건수: 건수행[]
  사업단계별_건수: 건수행[]
  담당자별_건수: 건수행[]
  마감임박: 마감임박행[]
}

export type 이력행 = { 사업_id: number; 유형: string; 내용: string; 작성일시: string }

export type 온톨로지_노드 = {
  id: number
  유형: string
  이름: string
  사업_id: number | null
  노트_id: number | null
  생성일시: string
}

export type 온톨로지_관계 = {
  id: number
  출발_노드_id: number
  도착_노드_id: number
  관계유형: string
  설명: string | null
  작성자: string | null
  생성일시: string
}

export type 노트_요약 = {
  id: number
  제목: string
  태그: string | null
  생성일시: string
  수정일시: string
}

export type 노트 = 노트_요약 & {
  내용: string | null
  위키_내용: string | null
  고정컨텍스트?: number | boolean
  최근수정자?: string | null
}

export type 노트_버전행 = {
  id: number
  제목: string
  저장일시: string
  작성자: string
}

export const getNotes = () => api<노트_요약[]>('/api/notes')

export const getNote = (id: number) => api<노트>(`/api/notes/${id}`)

export const createNote = (제목: string, 내용 = '', 태그 = '') =>
  api<{ id: number }>('/api/notes', {
    method: 'POST',
    body: JSON.stringify({ 제목, 내용, 태그 }),
  })

export const updateNote = (
  id: number,
   변경: Partial<{
    제목: string
    내용: string
    위키_내용: string | null
    태그: string
    고정컨텍스트: boolean
  }>,
) =>
  api<{ ok: boolean }>(`/api/notes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(변경),
  })

export const deleteNote = (id: number) => api<{ ok: boolean }>(`/api/notes/${id}`, { method: 'DELETE' })

export const organizeNote = (id: number) =>
  api<{ 위키_내용: string }>(`/api/notes/${id}/organize`, { method: 'POST' })

export const getNoteVersions = (id: number) => api<노트_버전행[]>(`/api/notes/${id}/versions`)

export const restoreNoteVersion = (noteId: number, versionId: number) =>
  api<{ ok: boolean }>(`/api/notes/${noteId}/versions/${versionId}/restore`, { method: 'POST' })

export const listConversations = () => api<대화[]>('/api/conversations')

export const createConversation = (프로젝트_id: number | null = null) =>
  api<{ id: number }>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ 프로젝트_id }),
  })

export const deleteConversation = (id: number) =>
  api<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' })

export const renameConversation = (id: number, 제목: string) =>
  api<{ ok: boolean }>(`/api/conversations/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 제목 }),
  })

// 클로드 앱의 👍/👎 — 같은 값을 다시 누르면 rating: null로 보내 평가를 취소한다.
export const sendFeedback = (대화_id: number, 메시지_id: number, rating: 'up' | 'down' | null) =>
  api<{ ok: boolean }>(`/api/conversations/${대화_id}/messages/${메시지_id}/feedback`, {
    method: 'POST',
    body: JSON.stringify({ rating }),
  })

export const getMessages = (id: number) =>
  api<{
    메시지: 메시지[]
    연결된_사업_id: number | null
    사업_라벨: string | null
    프로젝트: { id: number; 이름: string } | null
    제안: 대기중_제안 | null
  }>(`/api/conversations/${id}/messages`)

export const applyProposal = (id: number, action_token: string) =>
  api<{ 적용됨: boolean; 메시지?: string }>(`/api/conversations/${id}/proposal/apply`, {
    method: 'POST',
    body: JSON.stringify({ action_token }),
  })

export const cancelProposal = (id: number, action_token: string) =>
  api<{ 취소됨: boolean }>(`/api/conversations/${id}/proposal/cancel`, {
    method: 'POST',
    body: JSON.stringify({ action_token }),
  })

// 생성 중단 버튼 — 그때까지 받은 부분 텍스트를 대화 기록에 저장시킨다(안 그러면
// 새로고침 시 화면에서 봤던 답변이 사라짐).
export const stopMessage = (id: number, 텍스트: string) =>
  api<{ ok: boolean }>(`/api/conversations/${id}/messages/stop`, {
    method: 'POST',
    body: JSON.stringify({ 텍스트 }),
  })

export const getBusiness = () => api<사업행[]>('/api/business')

export const getDashboardSummary = () => api<대시보드요약>('/api/dashboard-summary')

export const getHistory = () => api<이력행[]>('/api/history')

export const getOntologyNodes = (projectId?: number) =>
  api<온톨로지_노드[]>(`/api/ontology/nodes${projectId != null ? `?project_id=${projectId}` : ''}`)

export const getOntologyRelations = (projectId?: number) =>
  api<온톨로지_관계[]>(`/api/ontology/relations${projectId != null ? `?project_id=${projectId}` : ''}`)

export const addOntologyRelationDirect = (
  node1_id: number,
  node2_id: number,
  relation_type: string,
  projectId?: number,
) =>
  api<{ ok: boolean }>('/api/ontology/relations/direct', {
    method: 'POST',
    body: JSON.stringify({ node1_id, node2_id, relation_type, project_id: projectId ?? null }),
  })

export const deleteOntologyRelation = (id: number) =>
  api<{ ok: boolean }>(`/api/ontology/relations/${id}`, { method: 'DELETE' })

export const resetOntology = (projectId?: number) =>
  api<{ ok: boolean }>('/api/ontology/reset', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId ?? null }),
  })

export const saveBusinessRows = (행: 편집_사업행[], 작성자: string) =>
  api<{ ok: boolean }>('/api/business/save', {
    method: 'POST',
    body: JSON.stringify({ 행, 작성자 }),
  })

export const getAnnualTargets = () => api<연간목표행[]>('/api/targets')

export const saveAnnualTarget = (연도: number, 목표매출: number, 목표손익: number) =>
  api<{ ok: boolean }>('/api/targets', {
    method: 'POST',
    body: JSON.stringify({ 연도, 목표매출, 목표손익 }),
  })

export const getStaffing = (사업_id: number) => api<투입인력행[]>(`/api/staffing/${사업_id}`)

export const addStaffing = (사업_id: number, 이름: string, 역할: string) =>
  api<{ ok: boolean }>('/api/staffing', {
    method: 'POST',
    body: JSON.stringify({ 사업_id, 이름, 역할 }),
  })

export const deleteStaffing = (id: number) => api<{ ok: boolean }>(`/api/staffing/${id}`, { method: 'DELETE' })

export async function exportXlsx(행: Record<string, unknown>[], 파일명: string): Promise<void> {
  const res = await _fetch(`${API_BASE}/api/export/xlsx`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 행 }),
  })
  await _응답_확인(res)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 파일명
  a.click()
  URL.revokeObjectURL(url)
}

export function exportCsv(행: Record<string, unknown>[], 파일명: string): void {
  if (행.length === 0) return
  const 컬럼 = Object.keys(행[0])
  const 줄들 = [
    컬럼.join(','),
    ...행.map((row) =>
      컬럼.map((c) => `"${String(row[c] ?? '').replace(/"/g, '""')}"`).join(','),
    ),
  ]
  const csv = '﻿' + 줄들.join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 파일명
  a.click()
  URL.revokeObjectURL(url)
}

export type 생성_파일 = { id: number; 파일명: string; mime타입: string }

export const fileDownloadUrl = (id: number) => `${API_BASE}/api/files/${id}`

// html/svg/이미지는 백엔드가 미리보기용으로 항상 Content-Disposition: inline을
// 내려서, 그냥 <a href download>로는(특히 프론트/백엔드가 다른 서브도메인이라
// 크로스 오리진이라) 새 탭 열람으로만 동작하고 다운로드가 안 될 수 있다 —
// exportXlsx/exportCsv와 같은 방식으로 fetch해 blob으로 직접 저장한다.
export async function downloadGeneratedFile(id: number, 파일명: string): Promise<void> {
  const res = await _fetch(fileDownloadUrl(id), { credentials: 'include' })
  await _응답_확인(res)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 파일명
  a.click()
  URL.revokeObjectURL(url)
}

export async function uploadNoteAttachment(file: File): Promise<생성_파일> {
  const form = new FormData()
  form.append('file', file)
  const res = await _fetch(`${API_BASE}/api/notes/attachments`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  await _응답_확인(res)
  return res.json()
}

export type 명확화_선택지 = { label: string; description?: string }
export type 명확화_질문 = { 질문: string; 선택지: 명확화_선택지[] }

type 스트림_done = {
  text: string
  제안: 제안요약 | null
  action_token: string | null
  생성_파일: 생성_파일 | null
  질문_대기: 명확화_질문 | null
  // 방금 저장된 assistant 메시지의 id — 새로고침 없이 바로 👍/👎를 달 수 있게 해준다.
  // 빈 응답(질문도 파일도 없던 요청) 같은 일부 경로에서는 안 실려 올 수 있다.
  메시지_id?: number | null
}

type 스트림_핸들러 = {
  onToken: (text: string) => void
  onStatus?: (message: string) => void
  onDone: (data: 스트림_done) => void
  onError: (message: string) => void
}

// streamMessage/retryMessage/editMessage 셋 다 SSE 이벤트 처리는 완전히 같고, 요청 경로와
// body만 다르다 — 공용 부분을 여기 하나로 모은다.
function _스트림_요청(path: string, form: FormData, handlers: 스트림_핸들러, signal?: AbortSignal): Promise<void> {
  return fetchEventSource(`${API_BASE}${path}`, {
    method: 'POST',
    body: form,
    credentials: 'include',
    openWhenHidden: true,
    signal,
    async onopen(res) {
      await _응답_확인(res)
    },
    onmessage(ev) {
      if (ev.event === 'token') handlers.onToken((JSON.parse(ev.data) as { text: string }).text)
      else if (ev.event === 'status') handlers.onStatus?.((JSON.parse(ev.data) as { message: string }).message)
      else if (ev.event === 'done') handlers.onDone(JSON.parse(ev.data) as 스트림_done)
      else if (ev.event === 'error') handlers.onError((JSON.parse(ev.data) as { message: string }).message)
    },
    onerror(err) {
      handlers.onError(
        err instanceof TypeError ? '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.' : 오류_메시지(err),
      )
      throw err // fetch-event-source의 무한 재시도를 막는다 — 채팅 요청은 1회성이라 재시도 불필요.
    },
  })
}

export function streamMessage(
  대화_id: number,
  message: string,
  file: File | null,
  handlers: 스트림_핸들러,
  signal?: AbortSignal,
  model?: string,
): Promise<void> {
  const form = new FormData()
  form.append('message', message)
  if (file) form.append('file', file)
  if (model) form.append('model', model)
  return _스트림_요청(`/api/conversations/${대화_id}/messages/stream`, form, handlers, signal)
}

// 클로드 앱의 '재생성' 버튼 — 새 사용자 메시지를 보내지 않는다는 점만 다르다
// (서버가 마지막 질문을 재사용).
export function retryMessage(
  대화_id: number,
  handlers: 스트림_핸들러,
  signal?: AbortSignal,
  model?: string,
): Promise<void> {
  const form = new FormData()
  if (model) form.append('model', model)
  return _스트림_요청(`/api/conversations/${대화_id}/messages/retry`, form, handlers, signal)
}

// 클로드 앱의 '메시지 편집' — 과거 사용자 메시지(0-based 인덱스)를 고쳐서 다시 보내면
// 그 뒤 대화는 버려지고 고친 질문부터 새로 이어간다.
export function editMessage(
  대화_id: number,
  index: number,
  message: string,
  handlers: 스트림_핸들러,
  signal?: AbortSignal,
  model?: string,
): Promise<void> {
  const form = new FormData()
  form.append('index', String(index))
  form.append('message', message)
  if (model) form.append('model', model)
  return _스트림_요청(`/api/conversations/${대화_id}/messages/edit`, form, handlers, signal)
}

export type 대화_검색_결과 = {
  대화_id: number
  제목: string | null
  마지막_활동일시: string
  프로젝트_이름: string | null
  미리보기: string | null
}

export const searchConversations = (q: string) =>
  api<대화_검색_결과[]>(`/api/conversations/search?q=${encodeURIComponent(q)}`)

// ---------------- 프로젝트 ----------------

export type 프로젝트 = {
  id: number
  이름: string
  설명: string | null
  사업_id: number | null
  사업_라벨: string | null
  대화수: number
  지식수: number
  최근_활동: string
}

export type 지식_파일 = { id: number; 파일명: string; 글자수: number; 추가일시: string }

export type 프로젝트_상세 = {
  id: number
  이름: string
  설명: string
  지침: string
  사업_id: number | null
  사업_라벨: string | null
  지식: 지식_파일[]
  지식_글자수: number
  지식_한도: number
  대화: 대화[]
}

// 프로젝트 요청은 FormData(지식 파일 업로드)도 보내므로 Content-Type을 조건부로 붙인다.
async function 프로젝트_요청<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData
  const res = await _fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: isForm ? init.headers : { 'Content-Type': 'application/json', ...init.headers },
  })
  await _응답_확인(res)
  return res.json()
}

export const listProjects = () => api<프로젝트[]>('/api/projects')

export const getProject = (id: number) => 프로젝트_요청<프로젝트_상세>(`/api/projects/${id}`)

export const createProject = (값: { 이름: string; 설명?: string; 지침?: string; 사업_id?: number | null }) =>
  프로젝트_요청<{ id: number }>('/api/projects', { method: 'POST', body: JSON.stringify(값) })

export const updateProject = (
  id: number,
  변경: { 이름?: string; 설명?: string; 지침?: string; 사업_id?: number | null },
) => 프로젝트_요청<{ ok: boolean }>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(변경) })

export const deleteProject = (id: number) =>
  프로젝트_요청<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' })

export const uploadProjectKnowledge = (id: number, file: File) => {
  const form = new FormData()
  form.append('file', file)
  return 프로젝트_요청<{ id: number; 글자수: number }>(`/api/projects/${id}/knowledge`, {
    method: 'POST',
    body: form,
  })
}

export const deleteProjectKnowledge = (id: number, 지식_id: number) =>
  프로젝트_요청<{ ok: boolean }>(`/api/projects/${id}/knowledge/${지식_id}`, { method: 'DELETE' })

// 제조 AI수준진단 — "풀스택 AI팩토리" 9개 레이어(L1~L9) 참조모델 기반 자가진단.

export type AI진단_레이어_수준 = { 수준: number; 이름: string; 설명: string }

export type AI진단_레이어 = {
  코드: string
  이름: string
  설명: string
  ai개입지점: string[]
  수준들: AI진단_레이어_수준[]
}

export type AI진단_종합단계 = { 단계: number; 이름: string; 부제: string }

export type AI진단_응답 = { 레이어코드: string; 수준: number; 메모?: string }

export type AI진단_세션_요약 = {
  id: number
  대상명: string
  사업_id: number | null
  작성자: string | null
  메모: string | null
  생성일시: string
  수정일시: string
  응답: AI진단_응답[]
  종합단계: AI진단_종합단계
}

export const getAiDiagnosisLayers = () => api<AI진단_레이어[]>('/api/ai-diagnosis/layers')

export const listAiDiagnosisSessions = () => api<AI진단_세션_요약[]>('/api/ai-diagnosis/sessions')

export const getAiDiagnosisSession = (id: number) =>
  api<AI진단_세션_요약>(`/api/ai-diagnosis/sessions/${id}`)

export const createAiDiagnosisSession = (대상명: string, 메모 = '') =>
  api<{ id: number }>('/api/ai-diagnosis/sessions', {
    method: 'POST',
    body: JSON.stringify({ 대상명, 메모 }),
  })

export const updateAiDiagnosisSession = (id: number, 변경: { 대상명?: string; 메모?: string }) =>
  api<{ ok: boolean }>(`/api/ai-diagnosis/sessions/${id}`, {
    method: 'PUT',
    body: JSON.stringify(변경),
  })

export const saveAiDiagnosisResponses = (id: number, 응답: AI진단_응답[]) =>
  api<AI진단_세션_요약>(`/api/ai-diagnosis/sessions/${id}/responses`, {
    method: 'PUT',
    body: JSON.stringify({ 응답 }),
  })

export const deleteAiDiagnosisSession = (id: number) =>
  api<{ ok: boolean }>(`/api/ai-diagnosis/sessions/${id}`, { method: 'DELETE' })

// ---------- 사업 일정 ----------
// 일정의 추가·수정·삭제·완료 처리는 AI 채팅의 제안(확인 카드)으로만 들어오고, 여기선 조회만 한다.

export type 일정_상태 = '완료' | '지연' | '오늘' | '예정'

export type 일정행 = {
  id: number
  사업_id: number
  사업명: string
  사업단계: string | null
  일정명: string
  분류: string
  예정일: string
  완료일: string | null
  담당자: string
  메모: string | null
  근거: string | null
  상태: 일정_상태
  D_day: number
}

export type 일정_알림 = { 오늘: string; 지연: 일정행[]; 다가오는: 일정행[] }

export const 일정_분류_목록 = ['제안·입찰', '계약·착수', '정산·종료', '기타'] as const

export const getSchedules = (사업_id?: number) =>
  api<일정행[]>(사업_id === undefined ? '/api/schedule' : `/api/schedule?business_id=${사업_id}`)

export const getScheduleAlerts = () => api<일정_알림>('/api/schedule/alerts')

export type 알림_설정 = {
  이메일: string
  범위: string
  범위_옵션: string[]
  // 서버에 SMTP 설정이 있어야 실제로 메일이 나간다 — 없으면 주소만 저장된다.
  발송_가능: boolean
  발송_시각: number
}

export const getNotifySettings = () => api<알림_설정>('/api/notify/settings')

export const saveNotifySettings = (이메일: string, 범위: string) =>
  api<알림_설정>('/api/notify/settings', { method: 'PUT', body: JSON.stringify({ 이메일, 범위 }) })

export const sendTestNotify = () => api<{ ok: boolean; 받는이: string }>('/api/notify/test', { method: 'POST' })
