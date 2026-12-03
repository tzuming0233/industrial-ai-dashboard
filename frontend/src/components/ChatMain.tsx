import { isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  applyProposal,
  cancelProposal,
  createConversation,
  downloadGeneratedFile,
  editMessage,
  fileDownloadUrl,
  getMessages,
  retryMessage,
  sendFeedback,
  stopMessage,
  streamMessage,
  type 대기중_제안,
  type 메시지,
  type 명확화_질문,
  type 생성_파일,
} from '../api'
import ProposalCard from './ProposalCard'
import QuestionCard from './QuestionCard'
import Icon from './Icon'
import MermaidDiagram from './MermaidDiagram'
import { useSpeechRecognition } from '../hooks/useSpeechRecognition'
import { 허용_확장자, 허용된_파일인가 } from '../attachments'

type Props = {
  // null이면 아직 서버에 만들어지지 않은 "새 대화" 초안 상태 — 클로드 앱처럼 첫 메시지를
  // 실제로 보낼 때 그제서야 대화가 생긴다(빈 대화가 사이드바에 쌓이는 걸 막기 위함).
  conversationId: number | null
  onActivity: () => void
  사용자_이름: string | null
  // 프로젝트 페이지 입력창에서 시작한 새 대화의 첫 질문(+선택적으로 첨부한 파일) —
  // 열리자마자 한 번만 자동 전송한다.
  초기_질문: string | null
  초기_파일: File | null
  onInitialConsumed: () => void
  onOpenProject: (id: number) => void
  // 초안 상태에서 첫 메시지를 보내 실제로 대화가 생성되면 부모에게 알려 현재 선택/목록을
  // 갱신하게 한다.
  onConversationCreated: (id: number) => void
  // 다른 탭(일정 등)에서 '이걸 AI에게 맡기기'를 눌렀을 때 넘어오는 요청 — 번호가 바뀔 때마다
  // 한 번 처리한다. 바로_보내기면 지금 대화로 즉시 보내고, 아니면 입력창에 채워두고
  // 사용자가 나머지를 이어 쓰게 한다(응답 생성 중이면 끊지 않도록 항상 채워두기만).
  외부_요청?: 외부_채팅_요청 | null
}

export type 외부_채팅_요청 = { 번호: number; 텍스트: string; 바로_보내기: boolean }

// 클로드 앱처럼 시간대별로 다른 인사말 + 이름.
function 인사말_생성(이름: string | null): string {
  const 시 = new Date().getHours()
  const 시간대 = 시 < 12 ? '좋은 아침이에요' : 시 < 18 ? '안녕하세요' : '늦은 시간까지 고생 많아요'
  return 이름 ? `${시간대}, ${이름}님` : 시간대
}

const 예시_프롬프트_목록 = [
  '이번달 종료되는 사업은?',
  '사업단계별로 몇 건씩이야?',
  // 특정 회사명을 박아두면 그 사업이 없는 DB에서는 엉뚱한 답이 나온다 — 어느 데이터에서나
  // 통하는 수정 예시로. 수정은 항상 확인 카드(ProposalCard)를 거쳐야 실제로 반영된다.
  '종료일이 지난 사업의 진행률을 100%로 바꿔줘',
  '최근 계약된 사업 요약해줘',
]

// 스크롤이 바닥에서 이만큼 이내면 "바닥을 보고 있는 중"으로 본다.
const _바닥_허용_px = 80

// 새로고침해도 마지막에 고른 모델 그대로 유지되도록 로컬에 기억해둔다.
const _모델_저장키 = 'kpc-chat-model'
type 모델선택 = '기본' | '빠른'

function 저장된_모델_불러오기(): 모델선택 {
  return localStorage.getItem(_모델_저장키) === '빠른' ? '빠른' : '기본'
}

// 클로드 앱처럼 여러 줄 코드블록마다 복사 버튼을 붙인다 — 스트리밍 도중에도(코드
// 블록 자체가 완성됐다면) 바로 눌러 복사할 수 있다.
function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null)
  // react-markdown은 ```python 같은 펜스를 <pre><code className="language-python">으로 넘긴다.
  const 코드_요소 = isValidElement(children)
    ? (children as ReactElement<{ className?: string; children?: ReactNode }>)
    : null
  const 언어 = /language-([\w+#-]+)/.exec(코드_요소?.props.className ?? '')?.[1]
  const [복사됨, set복사됨] = useState(false)

  if (언어 === 'mermaid') {
    const 원본_children = 코드_요소?.props.children
    const 원본 = Array.isArray(원본_children) ? 원본_children.join('') : String(원본_children ?? '')
    return <MermaidDiagram code={원본} />
  }

  async function 복사() {
    const text = ref.current?.textContent ?? ''
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      set복사됨(true)
      setTimeout(() => set복사됨(false), 1500)
    } catch {
      // 클립보드 권한이 없는 환경 — 버튼은 그대로 두고 조용히 무시.
    }
  }

  return (
    <div className="code-block-wrap">
      {언어 && <span className="code-lang-label">{언어}</span>}
      <button type="button" className="code-copy-btn" onClick={복사}>
        <Icon name={복사됨 ? 'check' : 'copy'} size={12} />
        {복사됨 ? '복사됨' : '복사'}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  )
}

const 마크다운_컴포넌트 = { pre: CodeBlock }

// 클로드 앱의 '메시지 편집' 입력창 — 사용자 말풍선 자리에서 그대로 고쳐 다시 보낸다.
function UserMessageEditor({
  초기값,
  비활성,
  onSubmit,
  onCancel,
}: {
  초기값: string
  비활성: boolean
  onSubmit: (값: string) => void
  onCancel: () => void
}) {
  const [값, set값] = useState(초기값)
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    // 마운트 시 한 번만 — 이후 높이 조절은 onChange 핸들러가 담당한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function 제출() {
    const 다듬은값 = 값.trim()
    if (!다듬은값 || 비활성) return
    onSubmit(다듬은값)
  }

  return (
    <div className="user-msg-edit">
      <textarea
        ref={ref}
        className="text-input user-msg-edit-input"
        value={값}
        onChange={(e) => {
          set값(e.target.value)
          e.target.style.height = 'auto'
          e.target.style.height = `${e.target.scrollHeight}px`
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            제출()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onCancel()
          }
        }}
        disabled={비활성}
        rows={1}
      />
      <div className="user-msg-edit-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={비활성}>
          취소
        </button>
        <button type="button" className="btn btn-primary" onClick={제출} disabled={비활성 || !값.trim()}>
          저장하고 다시 전송
        </button>
      </div>
    </div>
  )
}

// 답변 전체를 클로드 앱처럼 한 번에 복사 — 스트리밍이 끝난 완성된 메시지에만 붙인다.
function AnswerCopyButton({ text }: { text: string }) {
  const [복사됨, set복사됨] = useState(false)

  async function 복사() {
    try {
      await navigator.clipboard.writeText(text)
      set복사됨(true)
      setTimeout(() => set복사됨(false), 1500)
    } catch {
      // 클립보드 권한이 없는 환경 — 버튼은 그대로 두고 조용히 무시.
    }
  }

  return (
    <button type="button" className="assistant-action-btn" onClick={복사} title="답변 복사">
      <Icon name={복사됨 ? 'check' : 'copy'} size={13} />
      {복사됨 ? '복사됨' : '복사'}
    </button>
  )
}

// 클로드 앱의 👍/👎 — 같은 버튼을 다시 누르면 평가를 취소한다.
function 피드백_버튼들({
  rating,
  onRate,
}: {
  rating: 'up' | 'down' | null | undefined
  onRate: (값: 'up' | 'down') => void
}) {
  return (
    <>
      <button
        type="button"
        className={`assistant-action-btn feedback-btn ${rating === 'up' ? 'feedback-btn-up-active' : ''}`}
        onClick={() => onRate('up')}
        title="좋은 답변이에요"
        aria-pressed={rating === 'up'}
      >
        <Icon name="thumbs-up" size={13} />
      </button>
      <button
        type="button"
        className={`assistant-action-btn feedback-btn ${rating === 'down' ? 'feedback-btn-down-active' : ''}`}
        onClick={() => onRate('down')}
        title="아쉬운 답변이에요"
        aria-pressed={rating === 'down'}
      >
        <Icon name="thumbs-down" size={13} />
      </button>
    </>
  )
}

export default function ChatMain({
  conversationId,
  onActivity,
  사용자_이름,
  초기_질문,
  초기_파일,
  onInitialConsumed,
  onOpenProject,
  onConversationCreated,
  외부_요청 = null,
}: Props) {
  const [loading, setLoading] = useState(true)
  const [messages, setMessages] = useState<메시지[]>([])
  const [연결된_사업_라벨, set연결된_사업_라벨] = useState<string | null>(null)
  const [프로젝트_정보, set프로젝트_정보] = useState<{ id: number; 이름: string } | null>(null)
  const [pendingProposal, setPendingProposal] = useState<대기중_제안 | null>(null)
  const [proposalBusy, setProposalBusy] = useState(false)

  const [inputText, setInputText] = useState('')
  const [attachedFile, setAttachedFile] = useState<File | null>(null)
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [최근_생성파일, set최근_생성파일] = useState<생성_파일 | null>(null)
  const [pendingQuestion, setPendingQuestion] = useState<명확화_질문 | null>(null)
  const [모델, set모델] = useState<모델선택>(저장된_모델_불러오기)
  const [바닥에_있음, set바닥에_있음] = useState(true)
  const [드래그_중, set드래그_중] = useState(false)
  // 값이 있으면 그 인덱스의 사용자 메시지가 편집 중 — 한 번에 하나만 편집한다.
  const [편집중_index, set편집중_index] = useState<number | null>(null)

  useEffect(() => {
    localStorage.setItem(_모델_저장키, 모델)
  }, [모델])

  const fileInputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const 스크롤영역_ref = useRef<HTMLDivElement>(null)
  // 스트리밍 effect가 최신 값을 읽도록 ref로도 들고 있는다(스크롤 이벤트마다 리렌더 방지).
  const 바닥_ref = useRef(true)
  // dragenter/leave가 자식 요소마다 번갈아 발생하므로 깊이를 세어 오버레이 깜빡임을 막는다.
  const 드래그_깊이_ref = useRef(0)
  // 사용자가 '중단'을 눌러 일부러 스트림을 끊은 경우, streamMessage의 onError가
  // 이걸 진짜 네트워크 오류로 오인해 화면에 "오류: ..."를 띄우지 않도록 구분한다.
  const 중단_중_ref = useRef(false)
  const 초기_전송함_ref = useRef(false)
  // 보내기()가 초안 상태에서 막 만든 대화_id — 아래 [conversationId] 리셋 effect가
  // 이걸 "새로 골라 들어온 대화"로 착각해 방금 시작한 스트림을 중단시키지 않도록 구분한다.
  const 방금_생성한_id_ref = useRef<number | null>(null)

  // 클로드 앱처럼 여러 줄까지 자동으로 늘어나는 입력창(최대 높이는 CSS에서 캡).
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [inputText])

  const { 지원됨: 음성지원, 듣는중, 토글: 음성_토글 } = useSpeechRecognition((text) => {
    setInputText((prev) => (prev ? `${prev} ${text}` : text))
  })

  useEffect(() => {
    if (conversationId != null && conversationId === 방금_생성한_id_ref.current) {
      // 보내기()가 초안 상태에서 방금 만든 대화라 로컬 상태(메시지·스트리밍)가 이미
      // 최신이다 — 여기서 다시 불러오면 진행 중인 스트림을 중단시켜버리니 건너뛴다.
      방금_생성한_id_ref.current = null
      return
    }

    setLoading(true)
    setError(null)
    setPendingProposal(null)
    setPendingQuestion(null)
    setStreamingText('')
    setIsStreaming(false)
    set최근_생성파일(null)
    set편집중_index(null)
    abortRef.current?.abort()

    if (conversationId == null) {
      // 아직 서버에 만들어지지 않은 새 대화 초안 — 빈 화면만 보여주고 조회할 게 없다.
      setMessages([])
      set연결된_사업_라벨(null)
      set프로젝트_정보(null)
      setLoading(false)
      return
    }

    getMessages(conversationId)
      .then((data) => {
        setMessages(data.메시지)
        set연결된_사업_라벨(data.사업_라벨)
        set프로젝트_정보(data.프로젝트)
        setPendingProposal(data.제안)
      })
      .finally(() => setLoading(false))

    return () => abortRef.current?.abort()
  }, [conversationId])

  // 클로드 앱처럼: 사용자가 위로 스크롤해 지난 내용을 읽는 중이면 새 토큰이 와도
  // 끌어내리지 않고, 바닥 근처일 때만 따라간다.
  useEffect(() => {
    if (바닥_ref.current) bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, streamingText, pendingProposal])

  function 스크롤_감지() {
    const el = 스크롤영역_ref.current
    if (!el) return
    const 가까움 = el.scrollHeight - el.scrollTop - el.clientHeight <= _바닥_허용_px
    바닥_ref.current = 가까움
    set바닥에_있음(가까움)
  }

  function 바닥으로(부드럽게 = true) {
    바닥_ref.current = true
    set바닥에_있음(true)
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 부드럽게 ? 'smooth' : 'auto' })
  }

  // 보내기()/재생성() 둘 다 이벤트 처리는 완전히 같다 — 스트림 소스(신규 전송 vs
  // 재생성)만 다르므로 핸들러 객체를 공유한다.
  function 스트림_핸들러_생성() {
    return {
      onToken: (text: string) => {
        setStreamingText((prev) => prev + text)
        setStreamingStatus(null)
      },
      onStatus: (message: string) => setStreamingStatus(message),
      onDone: (data: {
        text: string
        제안: 대기중_제안['요약'] | null
        action_token: string | null
        생성_파일: 생성_파일 | null
        질문_대기: 명확화_질문 | null
        메시지_id?: number | null
      }) => {
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus(null)
        if (data.text) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: data.text, id: data.메시지_id ?? undefined },
          ])
        }
        if (data.제안 && data.action_token) {
          setPendingProposal({ 요약: data.제안, action_token: data.action_token })
        }
        set최근_생성파일(data.생성_파일 ?? null)
        setPendingQuestion(data.질문_대기 ?? null)
        onActivity()
      },
      onError: (message: string) => {
        if (중단_중_ref.current) {
          // 사용자가 직접 중단한 것 — 이미 중단()에서 상태 정리를 끝냈으니
          // 이걸 오류로 표시하지 않는다.
          중단_중_ref.current = false
          return
        }
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus(null)
        setError(message)
      },
    }
  }

  async function 보내기(질문: string, 파일: File | null) {
    if (isStreaming) return
    if (!질문 && !파일) return
    set편집중_index(null)

    let 표시_메시지 = 질문
    if (파일) 표시_메시지 = (표시_메시지 + `\n\n📎 ${파일.name}`).trim()
    if (표시_메시지) {
      setMessages((prev) => [...prev, { role: 'user', content: 표시_메시지 }])
    }

    바닥_ref.current = true
    set바닥에_있음(true)
    setInputText('')
    setAttachedFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    setPendingProposal(null)
    setPendingQuestion(null)
    setError(null)
    setStreamingStatus(null)
    setStreamingText('')
    set최근_생성파일(null)
    setIsStreaming(true)

    const controller = new AbortController()
    abortRef.current = controller

    let 대상_id = conversationId
    if (대상_id == null) {
      try {
        const 생성됨 = await createConversation()
        대상_id = 생성됨.id
        방금_생성한_id_ref.current = 생성됨.id
        onConversationCreated(생성됨.id)
      } catch (e) {
        setIsStreaming(false)
        setError(e instanceof Error ? e.message : String(e))
        return
      }
    }

    streamMessage(대상_id, 질문, 파일, 스트림_핸들러_생성(), controller.signal, 모델).catch(() => {
      /* onError 핸들러가 이미 상태를 처리함 */
    })
  }

  // 프로젝트 페이지에서 시작한 대화 — 기록 로딩이 끝나 빈 대화로 확인되면 첫 질문을 자동 전송.
  useEffect(() => {
    if (loading || !초기_질문 || 초기_전송함_ref.current || messages.length > 0) return
    초기_전송함_ref.current = true
    onInitialConsumed()
    보내기(초기_질문, 초기_파일)
    // 기록 로딩이 끝나는 순간에만 판단한다 — 나머지 값은 그 시점의 것을 읽으면 충분하고,
    // 한 번만 보내는 건 초기_전송함_ref가 보장한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  const 처리한_외부_요청_ref = useRef<number | null>(null)
  useEffect(() => {
    if (!외부_요청 || loading || 처리한_외부_요청_ref.current === 외부_요청.번호) return
    처리한_외부_요청_ref.current = 외부_요청.번호
    if (외부_요청.바로_보내기 && !isStreaming) {
      보내기(외부_요청.텍스트, null)
      return
    }
    // 빈 텍스트는 'AI 도우미 열기(Ctrl+K)' — 쓰던 입력은 두고 커서만 옮긴다.
    if (외부_요청.텍스트) setInputText(외부_요청.텍스트)
    // 입력값이 반영된 다음 프레임에 커서를 끝으로 — rAF는 탭이 가려져 있으면 멈추므로 setTimeout.
    window.setTimeout(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }, 0)
    // 요청 번호가 바뀌었을 때(또는 기록 로딩이 끝났을 때)만 처리한다 — 같은 요청을 두 번
    // 보내지 않는 건 처리한_외부_요청_ref가 보장한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [외부_요청, loading])

  // 파일을 채팅 화면 어디에나 끌어다 놓아 첨부한다(클로드 앱과 동일한 동작).
  function 첨부_시도(f: File | undefined) {
    if (!f) return
    if (!허용된_파일인가(f)) {
      setError(`지원하지 않는 파일 형식이에요: ${f.name}`)
      return
    }
    setError(null)
    setAttachedFile(f)
  }

  function 드래그_진입(e: React.DragEvent) {
    if (isStreaming || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    드래그_깊이_ref.current += 1
    set드래그_중(true)
  }

  function 드래그_이탈(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    드래그_깊이_ref.current = Math.max(0, 드래그_깊이_ref.current - 1)
    if (드래그_깊이_ref.current === 0) set드래그_중(false)
  }

  function 드롭(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    드래그_깊이_ref.current = 0
    set드래그_중(false)
    if (isStreaming) return
    첨부_시도(e.dataTransfer.files[0])
  }

  // 스크린샷을 클립보드에서 바로 붙여넣기 — 이미지가 있을 때만 가로채고 텍스트는 그대로 둔다.
  function 붙여넣기(e: React.ClipboardEvent) {
    const 이미지 = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'))
    if (!이미지) return
    e.preventDefault()
    if (isStreaming) return
    // 클립보드 이미지는 이름이 'image.png'로 고정이라, 여러 번 붙여도 구분되게 시각을 붙인다.
    const 확장자 = 이미지.type.split('/')[1] || 'png'
    첨부_시도(new File([이미지], `붙여넣은 이미지-${Date.now()}.${확장자}`, { type: 이미지.type }))
  }

  function 전송(e: React.FormEvent) {
    e.preventDefault()
    보내기(inputText.trim(), attachedFile)
  }

  // 클로드 앱의 '재생성' 버튼 — 마지막 답변을 지우고 그 직전 질문으로 다시 받는다.
  // 새 사용자 메시지는 추가하지 않는다(서버가 이미 있던 질문을 재사용).
  function 재생성() {
    if (isStreaming || conversationId == null) return
    set편집중_index(null)
    바닥_ref.current = true
    set바닥에_있음(true)
    setMessages((prev) => prev.slice(0, -1))
    setPendingProposal(null)
    setPendingQuestion(null)
    setError(null)
    setStreamingStatus(null)
    setStreamingText('')
    set최근_생성파일(null)
    setIsStreaming(true)

    const controller = new AbortController()
    abortRef.current = controller

    retryMessage(conversationId, 스트림_핸들러_생성(), controller.signal, 모델).catch(() => {
      /* onError 핸들러가 이미 상태를 처리함 */
    })
  }

  // 클로드 앱의 '메시지 편집' — 과거 사용자 메시지를 고쳐서 다시 보내면, 그 뒤에 있던
  // 답변·후속 대화는 화면에서도 서버에서도 전부 버려지고 고친 질문부터 새로 이어간다.
  function 편집_제출(인덱스: number, 새텍스트: string) {
    if (isStreaming || conversationId == null) return
    set편집중_index(null)
    바닥_ref.current = true
    set바닥에_있음(true)
    setMessages((prev) => [...prev.slice(0, 인덱스), { role: 'user', content: 새텍스트 }])
    setPendingProposal(null)
    setPendingQuestion(null)
    setError(null)
    setStreamingStatus(null)
    setStreamingText('')
    set최근_생성파일(null)
    setIsStreaming(true)

    const controller = new AbortController()
    abortRef.current = controller

    editMessage(conversationId, 인덱스, 새텍스트, 스트림_핸들러_생성(), controller.signal, 모델).catch(() => {
      /* onError 핸들러가 이미 상태를 처리함 */
    })
  }

  // 클로드 앱의 생성 중단 버튼 — 지금까지 받은 부분 텍스트를 그대로 화면에 확정하고
  // 서버에도 저장시킨다(안 그러면 새로고침했을 때 방금 본 답변이 사라진다).
  function 중단() {
    if (conversationId == null) return
    중단_중_ref.current = true
    abortRef.current?.abort()
    const 부분_텍스트 = streamingText
    if (부분_텍스트) {
      setMessages((prev) => [...prev, { role: 'assistant', content: 부분_텍스트 }])
    }
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus(null)
    stopMessage(conversationId, 부분_텍스트).catch(() => {
      /* 화면엔 이미 반영됐으니 저장 실패는 조용히 무시 */
    })
    onActivity()
  }

  // 낙관적으로 먼저 화면을 바꾸고 서버에 저장한다 — 실패해도 되돌리지 않고 다음
  // 새로고침에서 서버 값과 자연히 맞춰지게 둔다(중요도가 낮은 부가 기능).
  async function 피드백(i: number, 메시지_id: number, 값: 'up' | 'down') {
    if (conversationId == null) return
    const 새값 = messages[i].rating === 값 ? null : 값
    setMessages((prev) => prev.map((m, idx) => (idx === i ? { ...m, rating: 새값 } : m)))
    try {
      await sendFeedback(conversationId, 메시지_id, 새값)
    } catch {
      /* 조용히 무시 */
    }
  }

  function 선택지_클릭(label: string) {
    setPendingQuestion(null)
    보내기(label, null)
  }

  async function 제안_적용() {
    if (!pendingProposal || conversationId == null) return
    setProposalBusy(true)
    try {
      const res = await applyProposal(conversationId, pendingProposal.action_token)
      if (!res.적용됨 && res.메시지) setError(res.메시지)
      setPendingProposal(null)
      const data = await getMessages(conversationId)
      setMessages(data.메시지)
      onActivity()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setProposalBusy(false)
    }
  }

  async function 제안_취소() {
    if (!pendingProposal || conversationId == null) return
    setProposalBusy(true)
    try {
      await cancelProposal(conversationId, pendingProposal.action_token)
      setPendingProposal(null)
      const data = await getMessages(conversationId)
      setMessages(data.메시지)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setProposalBusy(false)
    }
  }

  return (
    <div
      className="chat-main"
      onDragEnter={드래그_진입}
      onDragOver={(e) => {
        if (!isStreaming && e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDragLeave={드래그_이탈}
      onDrop={드롭}
    >
      {드래그_중 && (
        <div className="chat-drop-overlay">
          <Icon name="paperclip" size={22} />
          <p>여기에 놓으면 첨부돼요</p>
          <span>{허용_확장자.replaceAll(',', ' ')}</span>
        </div>
      )}
      {(프로젝트_정보 || 연결된_사업_라벨) && (
        <p className="chat-project-caption">
          <Icon name="folder" size={13} />
          {프로젝트_정보 && (
            <button type="button" className="chat-project-link" onClick={() => onOpenProject(프로젝트_정보.id)}>
              {프로젝트_정보.이름}
            </button>
          )}
          {!프로젝트_정보 && 연결된_사업_라벨 && <>연결된 사업: {연결된_사업_라벨}</>}
        </p>
      )}

      <div className="chat-messages" ref={스크롤영역_ref} onScroll={스크롤_감지}>
       <div className="chat-column">
        {loading && <p className="sidebar-caption">불러오는 중...</p>}
        {!loading && messages.length === 0 && !isStreaming && (
          <div className="chat-hero">
            <h2 className="chat-hero-greeting">{인사말_생성(사용자_이름)}</h2>
            <p className="chat-hero-sub">무엇을 도와드릴까요?</p>
            <div className="chat-hero-prompts">
              {예시_프롬프트_목록.map((p) => (
                <button key={p} type="button" className="chat-hero-prompt-card" onClick={() => 보내기(p, null)}>
                  {p}
                </button>
              ))}
            </div>
            <p className="chat-hero-caption">
              엑셀·CSV·PDF·HWP·이미지 파일을 첨부하면 무조건 데이터로 반영하지 않고,
              검토·상의가 필요한지 반영이 필요한지 먼저 판단합니다.
            </p>
          </div>
        )}

        {messages.map((m, i) => {
          if (m.role === 'user') {
            // 편집은 첨부 파일 표시가 없는 메시지에만 — 원본 첨부 바이트는 저장돼 있지
            // 않아 재생성처럼 다시 첨부해 보낼 수 없다.
            const 편집_가능 = !m.content.includes('📎') && !isStreaming
            if (편집중_index === i) {
              return (
                <div key={i} className="bubble-row bubble-row-user">
                  <UserMessageEditor
                    초기값={m.content}
                    비활성={isStreaming}
                    onSubmit={(값) => 편집_제출(i, 값)}
                    onCancel={() => set편집중_index(null)}
                  />
                </div>
              )
            }
            return (
              <div key={i} className="bubble-row bubble-row-user">
                <div className="bubble">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                </div>
                {편집_가능 && (
                  <div className="user-msg-actions">
                    <button
                      type="button"
                      className="assistant-action-btn"
                      onClick={() => set편집중_index(i)}
                      title="메시지 편집"
                    >
                      <Icon name="edit" size={13} />
                      편집
                    </button>
                  </div>
                )}
              </div>
            )
          }
          // 재생성은 마지막 답변에만, 그리고 직전 질문에 파일 첨부가 없었을 때만 —
          // 첨부 파일 원본은 저장돼있지 않아 재생성 시 다시 읽힐 수 없다.
          const 이전_사용자_메시지 = messages[i - 1]
          const 재생성_가능 =
            i === messages.length - 1 && !isStreaming && !이전_사용자_메시지?.content.includes('📎')
          return (
            <div key={i} className="assistant-text">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={마크다운_컴포넌트}>
                {m.content}
              </ReactMarkdown>
              <div className={`assistant-actions ${m.rating ? 'assistant-actions-rated' : ''}`}>
                <AnswerCopyButton text={m.content} />
                {재생성_가능 && (
                  <button type="button" className="assistant-action-btn" onClick={재생성} title="다시 생성">
                    <Icon name="refresh" size={13} />
                    다시 생성
                  </button>
                )}
                {m.id != null && (
                  <피드백_버튼들 rating={m.rating} onRate={(값) => 피드백(i, m.id!, 값)} />
                )}
              </div>
            </div>
          )
        })}

        {!isStreaming && 최근_생성파일 && (
          <>
            {['text/html', 'image/svg+xml'].includes(최근_생성파일.mime타입) ? (
              <div className="generated-file-actions">
                <a
                  className="generated-file-chip"
                  href={fileDownloadUrl(최근_생성파일.id)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="sparkles" size={14} />
                  {최근_생성파일.파일명} 미리보기 (새 탭)
                </a>
                <button
                  type="button"
                  className="generated-file-chip generated-file-download-btn"
                  onClick={() => downloadGeneratedFile(최근_생성파일!.id, 최근_생성파일!.파일명)}
                  title="파일로 다운로드"
                >
                  <Icon name="download" size={14} />
                  다운로드
                </button>
              </div>
            ) : (
              <a
                className="generated-file-chip"
                href={fileDownloadUrl(최근_생성파일.id)}
                download={최근_생성파일.파일명}
              >
                <Icon name="download" size={14} />
                {최근_생성파일.파일명}
              </a>
            )}
          </>
        )}

        {isStreaming && (
          <div className="assistant-text">
            {streamingStatus && (
              <p className="typing-indicator typing-indicator-status">
                <span className="typing-dot" />
                <span className="status-shimmer">{streamingStatus}</span>
              </p>
            )}
            {streamingText ? (
              <>
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={마크다운_컴포넌트}>
                  {streamingText}
                </ReactMarkdown>
                <span className="stream-cursor" />
              </>
            ) : (
              !streamingStatus && <span className="typing-indicator status-shimmer">AI가 답변을 생성 중...</span>
            )}
          </div>
        )}

        {pendingProposal && (
          <ProposalCard
            요약={pendingProposal.요약}
            처리중={proposalBusy}
            onApply={제안_적용}
            onCancel={제안_취소}
          />
        )}

        {!isStreaming && pendingQuestion && (
          <QuestionCard 질문={pendingQuestion} onSelect={선택지_클릭} />
        )}

        {error && <p className="proposal-error">오류: {error}</p>}
        <div ref={bottomRef} />
       </div>
      </div>

      <form className="chat-input-row" onSubmit={전송}>
       {!바닥에_있음 && (
         <button type="button" className="scroll-bottom-btn" onClick={() => 바닥으로()} aria-label="맨 아래로 이동" title="맨 아래로">
           <Icon name="arrow-down" size={16} />
         </button>
       )}
       <div className="chat-column">
        {attachedFile && (
          <div className="attached-file-chip">
            <Icon name="paperclip" size={13} />
            {attachedFile.name}
            <button type="button" onClick={() => setAttachedFile(null)} aria-label="첨부 제거">
              <Icon name="x" size={12} />
            </button>
          </div>
        )}
        <div className="chat-input-controls">
          <input
            ref={fileInputRef}
            type="file"
            accept={허용_확장자}
            style={{ display: 'none' }}
            onChange={(e) => 첨부_시도(e.target.files?.[0])}
          />
          <button
            type="button"
            className={`btn btn-secondary model-toggle-btn ${모델 === '빠른' ? 'model-toggle-fast' : ''}`}
            onClick={() => set모델((m) => (m === '기본' ? '빠른' : '기본'))}
            disabled={isStreaming}
            title={
              모델 === '빠른'
                ? '빠른 답변 모드 — 속도·비용은 아끼지만 복잡한 판단은 기본 모드보다 부정확할 수 있어요. 클릭하면 기본 모드로'
                : '기본 모드 — 클릭하면 단순 조회에 적합한 빠른 답변 모드로 전환'
            }
            aria-pressed={모델 === '빠른'}
          >
            <Icon name="zap" size={14} />
            {모델 === '빠른' ? '빠른 답변' : '기본'}
          </button>
          <button
            type="button"
            className="btn btn-secondary attach-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={isStreaming}
            title="파일 첨부"
            aria-label="파일 첨부"
          >
            <Icon name="paperclip" size={16} />
          </button>
          {음성지원 && (
            <button
              type="button"
              className={`btn btn-secondary attach-btn ${듣는중 ? 'mic-btn-active' : ''}`}
              onClick={음성_토글}
              disabled={isStreaming}
              title={듣는중 ? '음성 입력 중지' : '음성으로 입력'}
              aria-label={듣는중 ? '음성 입력 중지' : '음성으로 입력'}
              aria-pressed={듣는중}
            >
              <Icon name="mic" size={16} />
            </button>
          )}
          <textarea
            ref={textareaRef}
            className="text-input chat-text-input"
            placeholder={듣는중 ? '듣고 있어요...' : '질문을 입력하거나 파일을 첨부하세요'}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onPaste={붙여넣기}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                보내기(inputText.trim(), attachedFile)
              }
            }}
            disabled={isStreaming}
            rows={1}
          />
          <button
            className="btn btn-primary send-btn"
            type={isStreaming ? 'button' : 'submit'}
            onClick={isStreaming ? 중단 : undefined}
            title={isStreaming ? '생성 중단' : '전송'}
            aria-label={isStreaming ? '생성 중단' : '전송'}
          >
            <Icon name={isStreaming ? 'stop' : 'send'} size={16} />
          </button>
        </div>
       </div>
      </form>
    </div>
  )
}
