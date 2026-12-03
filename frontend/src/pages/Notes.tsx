import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  createNote,
  deleteNote,
  fileDownloadUrl,
  getNote,
  getNotes,
  getNoteVersions,
  getOntologyNodes,
  getOntologyRelations,
  organizeNote,
  restoreNoteVersion,
  updateNote,
  uploadNoteAttachment,
  type 노트,
  type 노트_버전행,
  type 노트_요약,
  type 온톨로지_관계,
  type 온톨로지_노드,
  오류_메시지,
} from '../api'
import Icon from '../components/Icon'
import LoadError from '../components/LoadError'
import OntologyGraph, { type 그래프_노드, type 그래프_엣지 } from '../components/OntologyGraph'
import OntologyView from '../components/OntologyView'
import { useSpeechRecognition } from '../hooks/useSpeechRecognition'

type Props = {
  데이터_갱신_신호?: number
}

// `[[제목]]`은 그래프로 자동 연결되는 위키링크로, 본문에 쓴 `#태그`는 자동 인식되는
// 태그로 각각 클릭 가능한 링크로 바꿔서 보여준다 — 대괄호 안쪽은 통째로 먼저 매치되므로
// `[[제목#섹션]]`처럼 안에 #이 있어도 태그 규칙과 섞이지 않는다.
const 위키_렌더_패턴 = /\[\[([^\]]+)\]\]|#(?!\s)([\w가-힣]+)/g

function 위키텍스트_전처리(md: string): string {
  return md.replace(위키_렌더_패턴, (_match, 위키링크?: string, 태그?: string) => {
    if (위키링크 !== undefined) {
      const 표시 = 위키링크.split('|')[0].trim()
      const 링크제목 = 표시.split('#')[0].trim()
      return `[${표시}](#wikilink/${encodeURIComponent(링크제목)})`
    }
    return `[#${태그}](#tagchip/${encodeURIComponent(태그 ?? '')})`
  })
}

function HTML_이스케이프(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// 원본 문자열 길이·줄바꿈을 한 글자도 안 건드리고 [[..]]/#태그/#제목 구간에만
// <span>을 씌운다 — 그래야 뒤에 나오는 투명 textarea의 실제 글자 위치와 한 글자도
// 안 어긋난다(글자를 지우거나 축약하면 그 뒤로 커서·글자가 전부 밀려버린다).
function 인라인_강조(줄: string): string {
  return 줄.replace(위키_렌더_패턴, (match) => `<span class="hl-token">${match}</span>`)
}

function 하이라이트_HTML(text: string): string {
  return text
    .split('\n')
    .map((rawLine) => {
      const 줄 = HTML_이스케이프(rawLine)
      if (/^#{1,6}\s/.test(줄)) {
        return `<span class="hl-heading">${인라인_강조(줄)}</span>`
      }
      return 인라인_강조(줄)
    })
    .join('\n')
}

export type 강조_에디터_핸들 = {
  // 선택 영역을 marker로 감싼다(굵게/기울임/취소선/인라인코드) — 선택이 없으면
  // 마커 쌍만 넣고 커서를 그 사이에 둔다.
  감싸기: (marker: string) => void
  // 현재 줄 맨 앞에 접두어를 넣는다(제목/목록/인용).
  줄앞에_삽입: (prefix: string) => void
  // 커서 위치에 텍스트를 끼워 넣는다(표 템플릿, 구분선, 이미지 링크).
  커서에_삽입: (text: string) => void
  // 그 글자 위치로 커서를 옮긴다(목차 클릭 시 해당 제목 줄로 이동).
  줄로_이동: (charOffset: number) => void
}

const _목록_줄_패턴 = {
  체크: /^(\s*)-\s\[[ xX]\]\s(.*)$/,
  번호: /^(\s*)(\d+)\.\s(.*)$/,
  글머리: /^(\s*)([-*+])\s(.*)$/,
}

// 진짜 <textarea>는 그대로 두고(한글 조합 입력이 브라우저 기본 처리를 그대로 타서
// 안전함) 글자를 투명하게 만든 뒤, 뒤에 색칠된 사본을 겹쳐서 타이핑하는 자리에서
// 바로 [[링크]]/#태그/#제목이 눈에 띄게 만든다 — 커서·IME는 전부 textarea가
// 실제로 처리하고, 뒤 레이어는 순수 시각 효과라 입력 동작에 관여하지 않는다.
const HighlightEditor = forwardRef<
  강조_에디터_핸들,
  {
    value: string
    onChange: (v: string) => void
    placeholder?: string
    onDropFile?: (file: File) => void
  }
>(function HighlightEditor({ value, onChange, placeholder, onDropFile }, ref) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const [드래그중, set드래그중] = useState(false)

  function 스크롤_동기화() {
    if (textareaRef.current && backdropRef.current) {
      backdropRef.current.scrollTop = textareaRef.current.scrollTop
      backdropRef.current.scrollLeft = textareaRef.current.scrollLeft
    }
  }

  function 커서_설정(start: number, end: number) {
    // value가 반영된 다음 프레임에 맞춰야 커서가 어긋나지 않는다(state 업데이트가
    // 실제 DOM value로 반영되기 전에 setSelectionRange를 하면 옛 길이 기준으로 계산됨).
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(start, end)
    })
  }

  function 감싸기(marker: string) {
    const el = textareaRef.current
    if (!el) return
    const s = el.selectionStart
    const e = el.selectionEnd
    onChange(value.slice(0, s) + marker + value.slice(s, e) + marker + value.slice(e))
    커서_설정(s + marker.length, e + marker.length)
  }

  function 줄앞에_삽입(prefix: string) {
    const el = textareaRef.current
    if (!el) return
    const s = el.selectionStart
    const 줄시작 = value.lastIndexOf('\n', s - 1) + 1
    onChange(value.slice(0, 줄시작) + prefix + value.slice(줄시작))
    커서_설정(s + prefix.length, s + prefix.length)
  }

  function 커서에_삽입(text: string) {
    const el = textareaRef.current
    if (!el) return
    const s = el.selectionStart
    const e = el.selectionEnd
    onChange(value.slice(0, s) + text + value.slice(e))
    커서_설정(s + text.length, s + text.length)
  }

  // 메서드들이 매 렌더의 value를 읽으므로 의존성 배열 없이 매번 최신 핸들로 교체한다
  // (객체 하나 만드는 비용뿐이라 부담 없음).
  useImperativeHandle(ref, () => ({
    감싸기,
    줄앞에_삽입,
    커서에_삽입,
    줄로_이동: (offset: number) => 커서_설정(offset, offset),
  }))

  function 키다운(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return // 한글 자모 조합 중엔 아무 것도 가로채지 않는다.
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault()
      감싸기('**')
      return
    }
    if (mod && e.key.toLowerCase() === 'i') {
      e.preventDefault()
      감싸기('*')
      return
    }
    if (e.key !== 'Enter') return

    const el = e.currentTarget
    const s = el.selectionStart
    if (s !== el.selectionEnd) return // 선택 영역이 있으면 기본 동작에 맡긴다.
    const 줄시작 = value.lastIndexOf('\n', s - 1) + 1
    const 현재줄 = value.slice(줄시작, s)

    let 다음접두어: string | null = null
    let 내용있음 = false
    const 체크 = _목록_줄_패턴.체크.exec(현재줄)
    const 번호 = _목록_줄_패턴.번호.exec(현재줄)
    const 글머리 = _목록_줄_패턴.글머리.exec(현재줄)
    if (체크) {
      다음접두어 = `${체크[1]}- [ ] `
      내용있음 = 체크[2].trim() !== ''
    } else if (번호) {
      다음접두어 = `${번호[1]}${Number(번호[2]) + 1}. `
      내용있음 = 번호[3].trim() !== ''
    } else if (글머리) {
      다음접두어 = `${글머리[1]}${글머리[2]} `
      내용있음 = 글머리[3].trim() !== ''
    }
    if (다음접두어 === null) return

    e.preventDefault()
    if (!내용있음) {
      // 빈 목록 항목에서 Enter — 접두어를 지우고 목록을 빠져나간다.
      onChange(value.slice(0, 줄시작) + value.slice(s))
      커서_설정(줄시작, 줄시작)
    } else {
      const 새커서 = s + 1 + 다음접두어.length
      onChange(value.slice(0, s) + '\n' + 다음접두어 + value.slice(s))
      커서_설정(새커서, 새커서)
    }
  }

  return (
    <div
      className={`notes-highlight-editor ${드래그중 ? 'notes-highlight-editor-dragover' : ''}`}
      onDragOver={(e) => {
        if (!onDropFile) return
        e.preventDefault()
        set드래그중(true)
      }}
      onDragLeave={() => set드래그중(false)}
      onDrop={(e) => {
        if (!onDropFile) return
        e.preventDefault()
        set드래그중(false)
        const file = e.dataTransfer.files?.[0]
        if (file) onDropFile(file)
      }}
    >
      <div
        ref={backdropRef}
        className="notes-highlight-layer notes-highlight-backdrop"
        aria-hidden="true"
        // 사용자가 입력한 텍스트를 그대로 옮겨 색만 입히는 용도라 XSS 위험이 없다
        // (HTML_이스케이프로 <, >, & 를 먼저 escape한 뒤에만 <span>을 끼워 넣는다).
        dangerouslySetInnerHTML={{ __html: 하이라이트_HTML(value) + (value.endsWith('\n') ? '​' : '') }}
      />
      <textarea
        ref={textareaRef}
        className="notes-highlight-layer notes-highlight-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={스크롤_동기화}
        onKeyDown={키다운}
        placeholder={placeholder}
        spellCheck={false}
      />
    </div>
  )
})

export default function Notes({ 데이터_갱신_신호 }: Props) {
  const [보기_모드, set보기_모드] = useState<'노트' | '그래프'>('노트')
  const [목록, set목록] = useState<노트_요약[]>([])
  const [loading, setLoading] = useState(true)
  const [검색어, set검색어] = useState('')
  const [선택id, set선택id] = useState<number | null>(null)
  const [선택된_노트, set선택된_노트] = useState<노트 | null>(null)
  const [상세_로딩, set상세_로딩] = useState(false)

  const [제목_입력, set제목_입력] = useState('')
  const [내용_입력, set내용_입력] = useState('')
  const [태그_입력, set태그_입력] = useState('')
  const [저장중, set저장중] = useState(false)

  const [뷰_모드, set뷰_모드] = useState<'원본' | '위키'>('원본')
  const [정리중, set정리중] = useState(false)
  const [정리_미리보기, set정리_미리보기] = useState<string | null>(null)

  const [삭제확인, set삭제확인] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 목록·본문 불러오기 실패는 편집 오류(error)와 따로 둔다 — 안 그러면 실패가 '노트가 없습니다'나
  // 끝나지 않는 '불러오는 중...'으로 보인다.
  const [목록_오류, set목록_오류] = useState<string | null>(null)
  const [상세_오류, set상세_오류] = useState<string | null>(null)

  const [고정컨텍스트, set고정컨텍스트] = useState(false)
  const [버전목록, set버전목록] = useState<노트_버전행[]>([])
  const [이력_열림, set이력_열림] = useState(false)
  const [복원중, set복원중] = useState<number | null>(null)

  const [온톨로지_노드_목록, set온톨로지_노드_목록] = useState<온톨로지_노드[]>([])
  const [온톨로지_관계_목록, set온톨로지_관계_목록] = useState<온톨로지_관계[]>([])

  const [첨부중, set첨부중] = useState(false)
  const 에디터ref = useRef<강조_에디터_핸들>(null)
  const 파일input_ref = useRef<HTMLInputElement>(null)

  const { 지원됨: 음성지원, 듣는중, 토글: 음성_토글 } = useSpeechRecognition((text) => {
    set내용_입력((prev) => (prev ? `${prev} ${text}` : text))
  })

  async function 목록_새로고침() {
    const data = await getNotes()
    set목록(data)
    set목록_오류(null)
    return data
  }

  useEffect(() => {
    목록_새로고침()
      .catch((e) => set목록_오류(오류_메시지(e)))
      .finally(() => setLoading(false))
  }, [])

  async function 온톨로지_새로고침() {
    const [n, r] = await Promise.all([getOntologyNodes(), getOntologyRelations()])
    set온톨로지_노드_목록(n)
    set온톨로지_관계_목록(r)
  }

  useEffect(() => {
    온톨로지_새로고침()
  }, [])

  const 온톨로지_첫_렌더_완료 = useRef(false)
  useEffect(() => {
    if (!온톨로지_첫_렌더_완료.current) {
      온톨로지_첫_렌더_완료.current = true
      return
    }
    온톨로지_새로고침()
  }, [데이터_갱신_신호])

  useEffect(() => {
    if (선택id === null) {
      set선택된_노트(null)
      return
    }
    set상세_로딩(true)
    set정리_미리보기(null)
    set삭제확인(false)
    set뷰_모드('원본')
    set이력_열림(false)
    set상세_오류(null)
    getNote(선택id)
      .then((n) => {
        set선택된_노트(n)
        set제목_입력(n.제목)
        set내용_입력(n.내용 ?? '')
        set태그_입력(n.태그 ?? '')
        set고정컨텍스트(Boolean(n.고정컨텍스트))
      })
      .catch((e) => set상세_오류(오류_메시지(e)))
      .finally(() => set상세_로딩(false))
    getNoteVersions(선택id)
      .then(set버전목록)
      .catch(() => {
        /* 버전 이력은 부가 정보 — 실패해도 본문 편집은 그대로 가능 */
      })
  }, [선택id])

  const 미니그래프 = useMemo(() => {
    if (선택id === null) return null
    const 노드 = 온톨로지_노드_목록.find((n) => n.노트_id === 선택id)
    if (!노드) return null
    const 관계 = 온톨로지_관계_목록.filter((r) => r.출발_노드_id === 노드.id || r.도착_노드_id === 노드.id)
    if (관계.length === 0) return null

    const 노드맵 = new Map(온톨로지_노드_목록.map((n) => [n.id, n]))
    const 연결된_id = new Set([노드.id, ...관계.map((r) => r.출발_노드_id), ...관계.map((r) => r.도착_노드_id)])

    const 그래프_노드들: 그래프_노드[] = [...연결된_id].map((id) => {
      const n = 노드맵.get(id)
      const 원본이름 = n?.이름 ?? '?'
      const 표시 = n?.유형 === '사업' && 원본이름.includes(' · ') ? 원본이름.split(' · ').slice(1).join(' · ') : 원본이름
      return {
        id,
        label: 표시.length <= 14 ? 표시 : 표시.slice(0, 14) + '…',
        title: n ? `${n.유형}: ${n.이름}` : '',
        color: id === 노드.id ? '#1478d6' : '#8c8c8c',
        shape: n?.유형 === '사업' ? 'box' : 'dot',
        size: id === 노드.id ? 28 : 20,
        borderWidth: id === 노드.id ? 3 : 1,
      }
    })
    const 그래프_엣지들: 그래프_엣지[] = 관계.map((r) => ({
      id: r.id,
      from: r.출발_노드_id,
      to: r.도착_노드_id,
      label: r.관계유형,
      title: r.설명 || '',
      color: '#FC5356',
    }))
    return { 노드들: 그래프_노드들, 엣지들: 그래프_엣지들, 노드맵 }
  }, [선택id, 온톨로지_노드_목록, 온톨로지_관계_목록])

  const 태그_목록 = useMemo(() => {
    const 전체 = new Set<string>()
    for (const n of 목록) {
      for (const t of (n.태그 ?? '').split(',')) {
        const trimmed = t.trim()
        if (trimmed) 전체.add(trimmed)
      }
    }
    return [...전체].sort()
  }, [목록])

  const 필터된_목록 = useMemo(() => {
    const q = 검색어.trim().toLowerCase()
    if (!q) return 목록
    return 목록.filter(
      (n) => n.제목.toLowerCase().includes(q) || (n.태그 ?? '').toLowerCase().includes(q),
    )
  }, [목록, 검색어])

  // 위키피디아 문서 상단 목차처럼, 지금 쓰고 있는 원본에서 제목 줄만 뽑아 클릭하면
  // 그 줄로 커서가 이동하게 만든다(렌더링된 문서에 앵커를 붙이는 방식이 아니라
  // 편집 중인 textarea 안에서 이동 — 새 의존성 없이 되는 방식).
  const 목차 = useMemo(() => {
    const 결과: { 단계: number; 텍스트: string; 오프셋: number }[] = []
    let 오프셋 = 0
    for (const 줄 of 내용_입력.split('\n')) {
      const m = /^(#{1,6})\s+(.*)$/.exec(줄)
      if (m) 결과.push({ 단계: m[1].length, 텍스트: m[2].trim(), 오프셋 })
      오프셋 += 줄.length + 1
    }
    return 결과
  }, [내용_입력])

  function 위키링크_클릭(제목: string) {
    const 대상 = 목록.find((n) => n.제목 === 제목)
    if (대상) set선택id(대상.id)
  }

  const 마크다운_링크_컴포넌트 = {
    a: ({ href, children }: { href?: string; children?: ReactNode }) => {
      if (href?.startsWith('#wikilink/')) {
        const 제목 = decodeURIComponent(href.slice('#wikilink/'.length))
        return (
          <a
            href="#"
            className="wikilink"
            onClick={(e) => {
              e.preventDefault()
              위키링크_클릭(제목)
            }}
          >
            {children}
          </a>
        )
      }
      if (href?.startsWith('#tagchip/')) {
        const 태그 = decodeURIComponent(href.slice('#tagchip/'.length))
        return (
          <a
            href="#"
            className="tag-chip-inline"
            onClick={(e) => {
              e.preventDefault()
              set검색어(태그)
            }}
          >
            {children}
          </a>
        )
      }
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      )
    },
    // 프론트(app.*)와 백엔드(api.*)가 서로 다른 서브도메인이라, 이 옵션이 없으면
    // 브라우저가 <img> 요청에 로그인 쿠키를 안 실어 보내 인증 필요한 파일이
    // 깨진 이미지로 뜬다 — fetch()가 쓰는 credentials:'include'의 <img> 버전.
    img: ({ src, alt }: { src?: string; alt?: string }) => (
      // eslint-disable-next-line jsx-a11y/alt-text
      <img src={src} alt={alt ?? ''} crossOrigin="use-credentials" style={{ maxWidth: '100%' }} />
    ),
  }

  // 노션의 할 일 목록처럼, 원본 미리보기에서 체크박스를 클릭하면 그 줄의 [ ]/[x]가
  // 실제로 토글된다(react-markdown이 넘겨주는 mdast node의 줄 번호로 원본 텍스트
  // 몇 번째 줄인지 찾는다). AI가 정리한 "위키" 요약 뷰는 원본과 다른 텍스트라 건드리지 않음.
  function 체크리스트_토글(줄번호: number | undefined) {
    if (!줄번호) return
    const 줄들 = 내용_입력.split('\n')
    const idx = 줄번호 - 1
    if (idx < 0 || idx >= 줄들.length) return
    줄들[idx] = 줄들[idx].replace(/\[([ xX])\]/, (_m, c: string) => (c === ' ' ? '[x]' : '[ ]'))
    set내용_입력(줄들.join('\n'))
  }

  const 원본_미리보기_컴포넌트 = {
    ...마크다운_링크_컴포넌트,
    input: (props: ComponentProps<'input'> & { node?: { position?: { start?: { line?: number } } } }) => {
      const { node, checked, type, ...rest } = props
      if (type !== 'checkbox') return <input {...rest} type={type} />
      return (
        <input
          {...rest}
          type="checkbox"
          checked={Boolean(checked)}
          onChange={() => 체크리스트_토글(node?.position?.start?.line)}
        />
      )
    },
  }

  async function 파일_첨부_처리(file: File) {
    setError(null)
    set첨부중(true)
    try {
      const 결과 = await uploadNoteAttachment(file)
      const url = fileDownloadUrl(결과.id)
      const 마크다운 = 결과.mime타입.startsWith('image/') ? `![${결과.파일명}](${url})` : `[${결과.파일명}](${url})`
      에디터ref.current?.커서에_삽입(마크다운)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      set첨부중(false)
    }
  }

  async function 새_노트() {
    const { id } = await createNote('새 노트', '', '')
    await 목록_새로고침()
    set선택id(id)
  }

  async function 저장() {
    if (선택id === null) return
    setError(null)
    set저장중(true)
    try {
      await updateNote(선택id, { 제목: 제목_입력, 내용: 내용_입력, 태그: 태그_입력, 고정컨텍스트 })
      await 목록_새로고침()
      const 최신 = await getNote(선택id)
      set선택된_노트(최신)
      set버전목록(await getNoteVersions(선택id))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      set저장중(false)
    }
  }

  async function 버전_복원_실행(버전_id: number) {
    if (선택id === null) return
    set복원중(버전_id)
    try {
      await restoreNoteVersion(선택id, 버전_id)
      const 최신 = await getNote(선택id)
      set선택된_노트(최신)
      set제목_입력(최신.제목)
      set내용_입력(최신.내용 ?? '')
      set태그_입력(최신.태그 ?? '')
      set버전목록(await getNoteVersions(선택id))
      await 목록_새로고침()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      set복원중(null)
    }
  }

  async function 삭제_실행() {
    if (선택id === null) return
    await deleteNote(선택id)
    set선택id(null)
    set삭제확인(false)
    await 목록_새로고침()
  }

  async function AI로_정리() {
    if (선택id === null || !내용_입력.trim()) return
    setError(null)
    set정리중(true)
    try {
      const { 위키_내용 } = await organizeNote(선택id)
      set정리_미리보기(위키_내용)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      set정리중(false)
    }
  }

  async function 정리본_적용() {
    if (선택id === null || 정리_미리보기 === null) return
    setError(null)
    set저장중(true)
    try {
      await updateNote(선택id, { 위키_내용: 정리_미리보기 })
      const 최신 = await getNote(선택id)
      set선택된_노트(최신)
      set정리_미리보기(null)
      set뷰_모드('위키')
      await 목록_새로고침()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      set저장중(false)
    }
  }

  if (loading) return <p className="page-loading">불러오는 중...</p>

  return (
    <div className="notes-page-wrap">
      <div className="notes-page-header">
        <h2 className="page-title">위키</h2>
        <div className="segmented">
          <button
            className={`segmented-item ${보기_모드 === '노트' ? 'segmented-item-active' : ''}`}
            onClick={() => set보기_모드('노트')}
          >
            노트
          </button>
          <button
            className={`segmented-item ${보기_모드 === '그래프' ? 'segmented-item-active' : ''}`}
            onClick={() => set보기_모드('그래프')}
          >
            그래프
          </button>
        </div>
      </div>

      {보기_모드 === '그래프' ? (
        <div className="notes-graph-wrap">
          <OntologyView
            데이터_갱신_신호={데이터_갱신_신호}
            onOpenNote={(노트_id) => {
              set보기_모드('노트')
              set선택id(노트_id)
            }}
          />
        </div>
      ) : (
    <div className="notes-page">
      <div className="notes-sidebar">
        <button className="btn btn-primary btn-block sidebar-action-btn" onClick={새_노트}>
          <Icon name="plus" size={15} />
          새 노트
        </button>
        <div className="search-input-wrap">
          <Icon name="search" size={14} />
          <input
            className="text-input search-input"
            placeholder="제목·태그 검색"
            value={검색어}
            onChange={(e) => set검색어(e.target.value)}
          />
        </div>
        {태그_목록.length > 0 && (
          <div className="tag-chip-row">
            {태그_목록.map((t) => (
              <button
                key={t}
                className={`tag-chip ${검색어 === t ? 'tag-chip-active' : ''}`}
                onClick={() => set검색어((prev) => (prev === t ? '' : t))}
              >
                #{t}
              </button>
            ))}
          </div>
        )}
        <details className="notes-syntax-help">
          <summary>
            <Icon name="book" size={13} />
            문법 안내
          </summary>
          <ul>
            <li>
              <code>[[노트 제목]]</code> — 다른 노트로 연결되는 위키링크. 저장하면 그래프에 관계가
              자동으로 생기고, 미리보기에서 클릭하면 바로 그 노트로 이동합니다. 아직 없는 제목을
              써도 일단 그래프에 팬텀 노드로 생기고, 나중에 같은 제목으로 노트를 만들면 자동 연결됩니다.
            </li>
            <li>
              <code>[[노트 제목|별칭]]</code> — 연결은 "노트 제목"으로 되지만 화면엔 "별칭"으로 보입니다.
            </li>
            <li>
              <code>#태그</code> — 띄어쓰기 없이 붙여 쓰면 자동으로 태그로 인식되어 저장 시 태그
              목록에 추가됩니다(왼쪽 태그 칩에서 검색 가능).
            </li>
            <li>
              <code># 제목</code>, <code>## 소제목</code>, <code>### 소소제목</code> — <code>#</code>{' '}
              뒤에 띄어쓰기를 넣으면 태그가 아니라 마크다운 제목으로 인식됩니다.
            </li>
            <li>
              그 밖에 표준 마크다운도 그대로 됩니다: <code>**굵게**</code>, <code>*기울임*</code>,{' '}
              <code>- 목록</code>, <code>&gt; 인용</code>, <code>`코드`</code>, 표(<code>|칸|칸|</code>).
            </li>
          </ul>
        </details>
        <div className="conv-list">
          {목록_오류 ? (
            <p className="proposal-error">노트 목록을 불러오지 못했습니다. {목록_오류}</p>
          ) : (
            필터된_목록.length === 0 && <p className="sidebar-caption">노트가 없습니다.</p>
          )}
          {필터된_목록.map((n) => (
            <div key={n.id} className={`conv-row ${n.id === 선택id ? 'conv-row-active' : ''}`}>
              <button className="conv-row-title" onClick={() => set선택id(n.id)}>
                {n.제목 || '(제목 없음)'}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="notes-editor">
        {선택id === null ? (
          <p className="chat-empty-hint">왼쪽에서 노트를 선택하거나 새 노트를 만들어보세요.</p>
        ) : 상세_오류 && !상세_로딩 ? (
          <LoadError message={`노트를 불러오지 못했습니다. ${상세_오류}`} />
        ) : 상세_로딩 || !선택된_노트 ? (
          <p className="page-loading">불러오는 중...</p>
        ) : (
          <>
            <div className="notes-editor-header">
              <input
                className="text-input notes-title-input"
                value={제목_입력}
                onChange={(e) => set제목_입력(e.target.value)}
                placeholder="제목"
              />
              <button
                className="btn btn-secondary"
                onClick={() => set삭제확인(true)}
                title="노트 삭제"
                aria-label={`'${선택된_노트.제목 || '제목 없음'}' 노트 삭제`}
              >
                <Icon name="trash" size={15} />
              </button>
            </div>

            <div className="notes-meta-row">
              {선택된_노트.최근수정자 && (
                <span className="sidebar-caption">최근 수정: {선택된_노트.최근수정자}</span>
              )}
              <label className="radio-label notes-pin-toggle">
                <input
                  type="checkbox"
                  checked={고정컨텍스트}
                  onChange={(e) => set고정컨텍스트(e.target.checked)}
                />
                이 노트를 AI에게 항상 알려주기(규칙·용어집 등)
              </label>
              {버전목록.length > 0 && (
                <button className="btn btn-secondary notes-history-toggle" onClick={() => set이력_열림((v) => !v)}>
                  <Icon name="clock" size={13} />
                  이력 {버전목록.length}건
                </button>
              )}
            </div>

            {이력_열림 && (
              <div className="notes-history-box">
                {버전목록.map((v) => (
                  <div key={v.id} className="notes-history-row">
                    <span className="sidebar-caption">
                      {v.저장일시} · {v.작성자}
                    </span>
                    <button
                      className="btn btn-secondary"
                      disabled={복원중 === v.id}
                      onClick={() => 버전_복원_실행(v.id)}
                    >
                      이 버전으로 복원
                    </button>
                  </div>
                ))}
              </div>
            )}

            {미니그래프 && (
              <div className="notes-mini-graph-box">
                <p className="sidebar-caption">
                  이 노트와 연결된 노드 {미니그래프.엣지들.length}건 — 다른 노트를 클릭하면 바로 이동합니다.
                </p>
                <OntologyGraph
                  nodes={미니그래프.노드들}
                  edges={미니그래프.엣지들}
                  height={180}
                  compact
                  onNodeClick={(id) => {
                    const n = 미니그래프.노드맵.get(id)
                    if (n?.노트_id != null && n.노트_id !== 선택id) set선택id(n.노트_id)
                  }}
                />
              </div>
            )}

            {삭제확인 && (
              <div className="delete-confirm">
                <p className="proposal-warning">이 노트를 삭제할까요? 되돌릴 수 없습니다.</p>
                <div className="proposal-actions">
                  <button className="btn btn-primary" onClick={삭제_실행}>
                    삭제
                  </button>
                  <button className="btn btn-secondary" onClick={() => set삭제확인(false)}>
                    취소
                  </button>
                </div>
              </div>
            )}

            <input
              className="text-input"
              value={태그_입력}
              onChange={(e) => set태그_입력(e.target.value)}
              placeholder="태그 (콤마로 구분)"
            />

            {선택된_노트.위키_내용 && (
              <div className="segmented">
                <button
                  className={`segmented-item ${뷰_모드 === '원본' ? 'segmented-item-active' : ''}`}
                  onClick={() => set뷰_모드('원본')}
                >
                  원본
                </button>
                <button
                  className={`segmented-item ${뷰_모드 === '위키' ? 'segmented-item-active' : ''}`}
                  onClick={() => set뷰_모드('위키')}
                >
                  위키
                </button>
              </div>
            )}

            {뷰_모드 === '원본' || !선택된_노트.위키_내용 ? (
              <>
                {목차.length > 0 && (
                  <details className="notes-syntax-help">
                    <summary>목차 ({목차.length})</summary>
                    <ul className="notes-toc-list">
                      {목차.map((항목, i) => (
                        <li key={i} style={{ marginLeft: (항목.단계 - 1) * 12 }}>
                          <button
                            type="button"
                            className="notes-toc-item"
                            onClick={() => 에디터ref.current?.줄로_이동(항목.오프셋)}
                          >
                            {항목.텍스트 || '(제목 없음)'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                <div className="notes-format-toolbar">
                  <button type="button" className="btn btn-secondary notes-format-btn" title="굵게 (Ctrl+B)" onClick={() => 에디터ref.current?.감싸기('**')}>
                    <b>B</b>
                  </button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="기울임 (Ctrl+I)" onClick={() => 에디터ref.current?.감싸기('*')}>
                    <i>I</i>
                  </button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="취소선" onClick={() => 에디터ref.current?.감싸기('~~')}>
                    <s>S</s>
                  </button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="제목 1" onClick={() => 에디터ref.current?.줄앞에_삽입('# ')}>H1</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="제목 2" onClick={() => 에디터ref.current?.줄앞에_삽입('## ')}>H2</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="제목 3" onClick={() => 에디터ref.current?.줄앞에_삽입('### ')}>H3</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="글머리 목록" onClick={() => 에디터ref.current?.줄앞에_삽입('- ')}>•</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="번호 목록" onClick={() => 에디터ref.current?.줄앞에_삽입('1. ')}>1.</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="체크리스트" onClick={() => 에디터ref.current?.줄앞에_삽입('- [ ] ')}>할일</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="인용" onClick={() => 에디터ref.current?.줄앞에_삽입('> ')}>"</button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="코드" onClick={() => 에디터ref.current?.감싸기('`')}>{'`'}</button>
                  <button
                    type="button"
                    className="btn btn-secondary notes-format-btn"
                    title="표 삽입"
                    onClick={() => 에디터ref.current?.커서에_삽입('\n| 제목1 | 제목2 |\n| --- | --- |\n| 내용1 | 내용2 |\n')}
                  >
                    표
                  </button>
                  <button type="button" className="btn btn-secondary notes-format-btn" title="구분선" onClick={() => 에디터ref.current?.커서에_삽입('\n---\n')}>―</button>
                  <button
                    type="button"
                    className="btn btn-secondary notes-format-btn"
                    title="이미지/파일 첨부"
                    aria-label="이미지/파일 첨부"
                    disabled={첨부중}
                    onClick={() => 파일input_ref.current?.click()}
                  >
                    <Icon name="paperclip" size={13} />
                  </button>
                  <input
                    ref={파일input_ref}
                    type="file"
                    className="notes-hidden-file-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) 파일_첨부_처리(file)
                      e.target.value = ''
                    }}
                  />
                </div>
                {첨부중 && <p className="typing-indicator">파일 업로드하는 중...</p>}

                <HighlightEditor
                  ref={에디터ref}
                  value={내용_입력}
                  onChange={set내용_입력}
                  onDropFile={파일_첨부_처리}
                  placeholder="노트 내용을 마크다운으로 작성하세요... [[다른 노트 제목]]을 쓰면 그래프에 자동으로 연결되고, #태그·# 제목도 씁니다. 타이핑한 자리에 바로 색이 입혀지고, 이미지를 드래그해서 넣을 수도 있습니다."
                />
                <div className="notes-live-preview">
                  <p className="sidebar-caption">미리보기 — 타이핑하는 대로 바로 반영됩니다</p>
                  <div className="notes-wiki-view assistant-text">
                    {내용_입력.trim() ? (
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={원본_미리보기_컴포넌트}>
                        {위키텍스트_전처리(내용_입력)}
                      </ReactMarkdown>
                    ) : (
                      <p className="sidebar-caption">내용을 입력하면 여기 미리보기가 뜹니다.</p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="notes-wiki-view assistant-text">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={마크다운_링크_컴포넌트}>
                  {위키텍스트_전처리(선택된_노트.위키_내용)}
                </ReactMarkdown>
              </div>
            )}

            <div className="notes-toolbar">
              <button className="btn btn-primary" disabled={저장중} onClick={저장}>
                저장
              </button>
              <button className="btn btn-secondary" disabled={정리중 || !내용_입력.trim()} onClick={AI로_정리}>
                <Icon name="sparkles" size={14} />
                AI로 위키 정리
              </button>
              {음성지원 && (뷰_모드 === '원본' || !선택된_노트.위키_내용) && (
                <button
                  className={`btn btn-secondary ${듣는중 ? 'mic-btn-active' : ''}`}
                  onClick={음성_토글}
                  title={듣는중 ? '음성 입력 중지' : '음성으로 입력'}
                >
                  <Icon name="mic" size={14} />
                  {듣는중 ? '듣는 중...' : '음성으로 입력'}
                </button>
              )}
            </div>

            {정리중 && <p className="typing-indicator">AI가 노트를 정리하는 중...</p>}

            {정리_미리보기 !== null && (
              <div className="proposal-card notes-organize-preview">
                <p className="proposal-caption">AI가 정리한 위키 버전 (원본은 그대로 유지됩니다)</p>
                <div className="notes-wiki-view assistant-text">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={마크다운_링크_컴포넌트}>
                    {위키텍스트_전처리(정리_미리보기)}
                  </ReactMarkdown>
                </div>
                <div className="proposal-actions">
                  <button className="btn btn-primary" disabled={저장중} onClick={정리본_적용}>
                    적용
                  </button>
                  <button className="btn btn-secondary" onClick={() => set정리_미리보기(null)}>
                    취소
                  </button>
                </div>
              </div>
            )}

            {error && <p className="proposal-error">오류: {error}</p>}
          </>
        )}
      </div>
    </div>
      )}
    </div>
  )
}
