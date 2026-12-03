import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addOntologyRelationDirect,
  createNote,
  deleteOntologyRelation,
  getBusiness,
  getNote,
  getOntologyNodes,
  getOntologyRelations,
  resetOntology,
  type 노트,
  type 사업행,
  type 온톨로지_관계,
  type 온톨로지_노드,
  오류_메시지,
} from '../api'
import LoadError from './LoadError'
import OntologyGraph, { type 그래프_노드, type 그래프_엣지 } from './OntologyGraph'
import OntologyGraph3D from './OntologyGraph3D'
import Icon from './Icon'
import { 고정_색상맵, 보조텍스트색 } from '../theme'

function 노드_표시라벨(이름: string, 유형: string, 최대길이 = 16): string {
  const 표시 = 유형 === '사업' && 이름.includes(' · ') ? 이름.split(' · ').slice(1).join(' · ') : 이름
  return 표시.length <= 최대길이 ? 표시 : 표시.slice(0, 최대길이) + '…'
}

type Props = {
  // 사이드 채팅에서 제안을 적용하는 등 DB가 바뀌었을 수 있을 때마다 값이 바뀌는 신호.
  // 이 화면을 보고 있는 동안 사이드 채팅으로 관계를 추가/삭제해도 다시 탭을 오가지
  // 않고 바로 반영되게 하기 위한 것 — 없으면 마운트 시 한 번만 불러온다.
  데이터_갱신_신호?: number
  // 그래프에서 노트에 연결된 노드를 클릭했을 때 "노트 열기"를 누르면 호출된다.
  onOpenNote?: (노트_id: number) => void
  // 지정하면 전역(위키 탭) 그래프 대신 그 프로젝트만의 격리된 그래프를 보여준다 —
  // 사업 필터·노트 관련 UI는 이 스코프에 없는 개념이라 함께 숨긴다.
  프로젝트_id?: number
}

export default function OntologyView({ 데이터_갱신_신호, onOpenNote, 프로젝트_id }: Props) {
  const [businesses, setBusinesses] = useState<사업행[]>([])
  const [nodes, setNodes] = useState<온톨로지_노드[]>([])
  const [relations, setRelations] = useState<온톨로지_관계[]>([])
  const [loading, setLoading] = useState(true)

  const [선택된_사업id, set선택된_사업id] = useState<number[]>([])
  const [필터_열림, set필터_열림] = useState(false)
  const [필터_검색어, set필터_검색어] = useState('')
  const [필터_강조_인덱스, set필터_강조_인덱스] = useState(0)
  const [선택된_관계유형, set선택된_관계유형] = useState<string[]>([])
  const [노트_미리보기_캐시, set노트_미리보기_캐시] = useState<Record<number, 노트>>({})

  const 필터_입력ref = useRef<HTMLInputElement>(null)
  const 필터팝오버_ref = useRef<HTMLDivElement>(null)
  const 필터버튼_ref = useRef<HTMLButtonElement>(null)

  const [클릭된_엣지id, set클릭된_엣지id] = useState<number | null>(null)
  const [클릭된_노드id, set클릭된_노드id] = useState<number | null>(null)
  const [연결대상id, set연결대상id] = useState<number | null>(null)
  const [관계유형입력, set관계유형입력] = useState('')
  const [busy, setBusy] = useState(false)

  const [초기화_확인, set초기화_확인] = useState(false)
  const [노트_생성중, set노트_생성중] = useState(false)
  const [보기_모드, set보기_모드] = useState<'2d' | '3d'>('2d')

  const 새로고침 = useCallback(async () => {
    const [biz, n, r] = await Promise.all([
      프로젝트_id != null ? Promise.resolve([]) : getBusiness(),
      getOntologyNodes(프로젝트_id),
      getOntologyRelations(프로젝트_id),
    ])
    setBusinesses(biz)
    setNodes(n)
    setRelations(r)
  }, [프로젝트_id])

  // 처음 열 때, 프로젝트가 바뀔 때, AI 채팅이 데이터를 바꿨다는 신호가 올 때 다시 불러온다.
  // (예전엔 신호로 인한 갱신의 실패를 아무도 받지 않아 '처리 안 된 오류' 토스트로만 떴다.)
  const [불러오기_오류, set불러오기_오류] = useState<string | null>(null)
  useEffect(() => {
    let 취소됨 = false
    새로고침()
      .then(() => {
        if (!취소됨) set불러오기_오류(null)
      })
      .catch((e) => {
        if (!취소됨) set불러오기_오류(오류_메시지(e))
      })
      .finally(() => {
        if (!취소됨) setLoading(false)
      })
    return () => {
      취소됨 = true
    }
  }, [새로고침, 데이터_갱신_신호])

  const 사업_라벨_목록 = useMemo(
    () =>
      [...businesses]
        .map((b) => ({ id: b.id, 라벨: `${b.업체명} · ${b.용역명} (종료일 ${b.종료일 || '미정'})` }))
        .sort((a, b) => a.라벨.localeCompare(b.라벨)),
    [businesses],
  )

  const 필터_후보 = useMemo(() => {
    const q = 필터_검색어.trim().toLowerCase()
    return q ? 사업_라벨_목록.filter((b) => b.라벨.toLowerCase().includes(q)) : 사업_라벨_목록
  }, [사업_라벨_목록, 필터_검색어])

  useEffect(() => {
    set필터_강조_인덱스(0)
  }, [필터_후보])

  useEffect(() => {
    if (!필터_열림) return
    필터_입력ref.current?.focus()
    function 바깥클릭_처리(e: MouseEvent) {
      if (필터팝오버_ref.current && !필터팝오버_ref.current.contains(e.target as Node)) {
        set필터_열림(false)
      }
    }
    document.addEventListener('mousedown', 바깥클릭_처리)
    return () => document.removeEventListener('mousedown', 바깥클릭_처리)
  }, [필터_열림])

  function 필터_검색_키다운(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      set필터_강조_인덱스((i) => Math.min(i + 1, 필터_후보.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      set필터_강조_인덱스((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const 대상 = 필터_후보[필터_강조_인덱스]
      if (대상) 사업_토글(대상.id)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      set필터_열림(false)
      필터버튼_ref.current?.focus()
    }
  }

  const 관계유형_전체목록 = useMemo(
    () => [...new Set(relations.map((r) => r.관계유형))].sort(),
    [relations],
  )

  const { 표시할_관계, 강조_노드id_집합 } = useMemo(() => {
    let 기본 = relations
    let 강조 = new Set<number>()
    if (선택된_사업id.length > 0) {
      강조 = new Set(nodes.filter((n) => n.사업_id && 선택된_사업id.includes(n.사업_id)).map((n) => n.id))
      기본 = 강조.size ? relations.filter((r) => 강조.has(r.출발_노드_id) || 강조.has(r.도착_노드_id)) : []
    }
    const 관계 = 선택된_관계유형.length > 0 ? 기본.filter((r) => 선택된_관계유형.includes(r.관계유형)) : 기본
    return { 표시할_관계: 관계, 강조_노드id_집합: 강조 }
  }, [nodes, relations, 선택된_사업id, 선택된_관계유형])

  const 표시할_노드 = useMemo(() => {
    const 연결된 = new Set([...표시할_관계.map((r) => r.출발_노드_id), ...표시할_관계.map((r) => r.도착_노드_id)])
    return nodes.filter((n) => 연결된.has(n.id))
  }, [nodes, 표시할_관계])

  const 유형_팔레트 = useMemo(() => 고정_색상맵([...new Set(nodes.map((n) => n.유형))]), [nodes])

  const 노드_이름맵 = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])

  const 그래프_노드들: 그래프_노드[] = useMemo(
    () =>
      표시할_노드.map((n) => {
        const 강조됨 = 강조_노드id_집합.has(n.id)
        const 노트_내용 = n.노트_id != null ? 노트_미리보기_캐시[n.노트_id]?.내용 : null
        const 미리보기 = 노트_내용 ? `\n${노트_내용.slice(0, 120)}${노트_내용.length > 120 ? '...' : ''}` : ''
        return {
          id: n.id,
          label: 노드_표시라벨(n.이름, n.유형),
          title: `${n.유형}: ${n.이름}${미리보기}`,
          color: 유형_팔레트[n.유형] ?? 보조텍스트색,
          shape: n.유형 === '사업' ? 'box' : 'dot',
          size: 강조됨 ? 34 : 22,
          borderWidth: 강조됨 ? 3 : 1,
        }
      }),
    [표시할_노드, 강조_노드id_집합, 유형_팔레트, 노트_미리보기_캐시],
  )

  const 그래프_엣지들: 그래프_엣지[] = useMemo(
    () =>
      표시할_관계.map((r) => ({
        id: r.id,
        from: r.출발_노드_id,
        to: r.도착_노드_id,
        label: r.관계유형,
        title: r.설명 || '',
        color: '#FC5356',
      })),
    [표시할_관계],
  )

  const 백링크 = useMemo(() => {
    if (클릭된_노드id === null) return []
    return relations
      .filter((r) => r.도착_노드_id === 클릭된_노드id)
      .map((r) => ({ 관계: r, 출발_노드: 노드_이름맵.get(r.출발_노드_id) }))
  }, [relations, 클릭된_노드id, 노드_이름맵])

  const 클릭된_엣지 = 클릭된_엣지id !== null ? relations.find((r) => r.id === 클릭된_엣지id) ?? null : null
  const 클릭된_노드 = 클릭된_노드id !== null ? 노드_이름맵.get(클릭된_노드id) ?? null : null

  // 그래프에 보이는 노트 노드들의 본문을, 클릭해서 미리보기를 열거나 hover 툴팁에
  // 쓸 수 있도록 한 번에 미리 받아둔다(이 앱 규모의 노트 수에서는 부담 없음).
  useEffect(() => {
    const 필요한_id들 = [
      ...new Set(
        nodes
          .filter((n) => n.유형 === '노트' && n.노트_id != null && !(n.노트_id in 노트_미리보기_캐시))
          .map((n) => n.노트_id as number),
      ),
    ]
    if (필요한_id들.length === 0) return
    Promise.all(필요한_id들.map((id) => getNote(id).then((n) => [id, n] as const))).then((결과들) => {
      set노트_미리보기_캐시((prev) => {
        const 다음 = { ...prev }
        for (const [id, n] of 결과들) 다음[id] = n
        return 다음
      })
    })
  }, [nodes, 노트_미리보기_캐시])

  function 사업_토글(id: number) {
    set선택된_사업id((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  function 관계유형_토글(t: string) {
    set선택된_관계유형((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
  }

  async function 관계_삭제_실행() {
    if (클릭된_엣지id === null) return
    setBusy(true)
    try {
      await deleteOntologyRelation(클릭된_엣지id)
      set클릭된_엣지id(null)
      await 새로고침()
    } finally {
      setBusy(false)
    }
  }

  async function 관계_추가_실행() {
    if (클릭된_노드id === null || 연결대상id === null || !관계유형입력.trim()) return
    setBusy(true)
    try {
      await addOntologyRelationDirect(클릭된_노드id, 연결대상id, 관계유형입력.trim(), 프로젝트_id)
      set클릭된_노드id(null)
      set관계유형입력('')
      set연결대상id(null)
      await 새로고침()
    } finally {
      setBusy(false)
    }
  }

  async function 팬텀_노트_생성_실행() {
    if (!클릭된_노드 || 클릭된_노드.노트_id != null || !onOpenNote) return
    set노트_생성중(true)
    try {
      const { id } = await createNote(클릭된_노드.이름)
      // 새로 만든 노트가 이 팬텀 노드의 노트_id로 자동 백필되도록(제목이 같으면
      // repository.py의 _노트_노드_획득이 이름으로 매칭해 붙여준다), 그래프를 새로고침한 뒤 연다.
      await 새로고침()
      set클릭된_노드id(null)
      onOpenNote(id)
    } finally {
      set노트_생성중(false)
    }
  }

  async function 전체_초기화_실행() {
    setBusy(true)
    try {
      await resetOntology(프로젝트_id)
      set초기화_확인(false)
      await 새로고침()
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <p className="page-loading">불러오는 중...</p>
  if (불러오기_오류 && nodes.length === 0) {
    return (
      <div className="page">
        <LoadError
          message={`지식 그래프를 불러오지 못했습니다. ${불러오기_오류}`}
          onRetry={() => {
            setLoading(true)
            새로고침()
              .then(() => set불러오기_오류(null))
              .catch((e) => set불러오기_오류(오류_메시지(e)))
              .finally(() => setLoading(false))
          }}
        />
      </div>
    )
  }

  return (
    <div className="page">
      <p className="sidebar-caption">
        {프로젝트_id != null ? (
          <>
            이 프로젝트에서 나눈 대화나 올려둔 지식 파일에서 언급된 개념들의 관계가 여기에 자동으로
            쌓입니다(승인 없이 바로 반영). 그래프에서 <b>노드를 클릭하면 관계 추가</b>,{' '}
            <b>선을 클릭하면 관계 삭제</b>를 할 수 있습니다.
          </>
        ) : (
          <>
            AI 채팅에서 '이 사업은 저 사업의 후속이야', '이 두 사업은 같은 고객사야' 같은 식으로
            이야기하거나, 노트 본문에 <b>[[다른 노트 제목]]</b>을 쓰면 여기에 관계가 자동으로 쌓입니다.
            사업뿐 아니라 노트·고객사·기술·담당자 등 자유로운 개념도 노드가 될 수 있습니다. 그래프에서{' '}
            <b>노드를 클릭하면 관계 추가</b>, <b>선을 클릭하면 관계 삭제</b>를 할 수 있습니다.
          </>
        )}
      </p>

      {프로젝트_id == null && (
      <div className="project-popover-wrap" ref={필터팝오버_ref}>
        <button
          ref={필터버튼_ref}
          className="btn btn-secondary"
          onClick={() => set필터_열림((v) => !v)}
          aria-expanded={필터_열림}
          aria-haspopup="listbox"
        >
          사업 선택 필터 {선택된_사업id.length > 0 ? `(${선택된_사업id.length}건 선택됨)` : ''}
        </button>
        {필터_열림 && (
          <div className="project-popover" style={{ width: 420 }}>
            <p className="sidebar-caption">선택한 사업들 중심으로 그래프를 좁혀서 보여줍니다. 비워두면 전체 표시.</p>
            <input
              ref={필터_입력ref}
              className="text-input"
              placeholder="업체명·용역명 검색 (↑↓로 이동, Enter로 선택)"
              value={필터_검색어}
              onChange={(e) => set필터_검색어(e.target.value)}
              onKeyDown={필터_검색_키다운}
              role="combobox"
              aria-expanded
              aria-controls="ontology-filter-listbox"
              aria-activedescendant={
                필터_후보[필터_강조_인덱스] ? `ontology-filter-candidate-${필터_후보[필터_강조_인덱스].id}` : undefined
              }
            />
            <div className="project-candidate-list" role="listbox" id="ontology-filter-listbox">
              {필터_후보.map((b, i) => (
                <label
                  key={b.id}
                  id={`ontology-filter-candidate-${b.id}`}
                  role="option"
                  aria-selected={선택된_사업id.includes(b.id)}
                  className={`ontology-filter-row ${i === 필터_강조_인덱스 ? 'project-candidate-row-active' : ''}`}
                  onMouseEnter={() => set필터_강조_인덱스(i)}
                >
                  <input type="checkbox" checked={선택된_사업id.includes(b.id)} onChange={() => 사업_토글(b.id)} />
                  {b.라벨}
                </label>
              ))}
            </div>
            {선택된_사업id.length > 0 && (
              <button className="btn btn-secondary" onClick={() => set선택된_사업id([])}>
                선택 초기화
              </button>
            )}
          </div>
        )}
      </div>
      )}

      {관계유형_전체목록.length > 0 && (
        <div className="tag-chip-row">
          {관계유형_전체목록.map((t) => (
            <button
              key={t}
              className={`tag-chip ${선택된_관계유형.includes(t) ? 'tag-chip-active' : ''}`}
              onClick={() => 관계유형_토글(t)}
            >
              {t}
            </button>
          ))}
          {선택된_관계유형.length > 0 && (
            <button className="tag-chip" onClick={() => set선택된_관계유형([])}>
              필터 초기화
            </button>
          )}
        </div>
      )}

      {nodes.length === 0 || 표시할_관계.length === 0 ? (
        <div className="alert alert-info">
          {프로젝트_id != null
            ? '아직 쌓인 지식그래프가 없습니다. 이 프로젝트의 대화에서 개념들을 이야기해보세요.'
            : 선택된_사업id.length > 0
              ? '선택한 사업들에 대해 아직 쌓인 관계가 없습니다. AI 채팅에서 이야기해보세요.'
              : '아직 쌓인 온톨로지가 없습니다. AI 채팅에서 이야기하거나 노트에 [[다른 노트 제목]]을 써보세요.'}
        </div>
      ) : (
        <>
          <div className="tag-chip-row">
            <button
              type="button"
              className={`tag-chip ${보기_모드 === '2d' ? 'tag-chip-active' : ''}`}
              onClick={() => set보기_모드('2d')}
            >
              2D
            </button>
            <button
              type="button"
              className={`tag-chip ${보기_모드 === '3d' ? 'tag-chip-active' : ''}`}
              onClick={() => set보기_모드('3d')}
            >
              3D
            </button>
          </div>

          <div className="chart-box chart-box-full ontology-graph-box">
            {보기_모드 === '2d' ? (
              <OntologyGraph
                nodes={그래프_노드들}
                edges={그래프_엣지들}
                height={460}
                onNodeClick={(id) => {
                  set클릭된_노드id(id)
                  set클릭된_엣지id(null)
                  set연결대상id(null)
                  set관계유형입력('')
                }}
                onEdgeClick={(id) => {
                  set클릭된_엣지id(id)
                  set클릭된_노드id(null)
                }}
                onDragConnect={(fromId, toId) => {
                  set클릭된_노드id(fromId)
                  set연결대상id(toId)
                  set관계유형입력('')
                  set클릭된_엣지id(null)
                }}
              />
            ) : (
              <OntologyGraph3D
                nodes={그래프_노드들}
                edges={그래프_엣지들}
                height={460}
                onNodeClick={(id) => {
                  set클릭된_노드id(id)
                  set클릭된_엣지id(null)
                  set연결대상id(null)
                  set관계유형입력('')
                }}
                onEdgeClick={(id) => {
                  set클릭된_엣지id(id)
                  set클릭된_노드id(null)
                }}
              />
            )}
          </div>

          {클릭된_엣지 && (
            <div className="metric-card ontology-side-panel">
              <p>
                선택한 관계: <b>{노드_이름맵.get(클릭된_엣지.출발_노드_id)?.이름 ?? '?'}</b> —[
                {클릭된_엣지.관계유형}]→ <b>{노드_이름맵.get(클릭된_엣지.도착_노드_id)?.이름 ?? '?'}</b>
              </p>
              <div className="proposal-actions">
                <button className="btn btn-primary" disabled={busy} onClick={관계_삭제_실행}>
                  이 관계 삭제
                </button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => set클릭된_엣지id(null)}>
                  닫기
                </button>
              </div>
            </div>
          )}

          {클릭된_노드 && (
            <div className="metric-card ontology-side-panel">
              <p>
                선택한 노드: <b>{클릭된_노드.이름}</b> ({클릭된_노드.유형}) — 다른 노드와 연결해보세요.
              </p>
              {클릭된_노드.노트_id != null && (
                <div className="ontology-note-preview">
                  {노트_미리보기_캐시[클릭된_노드.노트_id] ? (
                    <p>
                      {(노트_미리보기_캐시[클릭된_노드.노트_id].내용 || '(내용 없음)').slice(0, 300)}
                      {(노트_미리보기_캐시[클릭된_노드.노트_id].내용 || '').length > 300 ? '...' : ''}
                    </p>
                  ) : (
                    <p className="sidebar-caption">노트 미리보기를 불러오는 중...</p>
                  )}
                  {onOpenNote && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => onOpenNote(클릭된_노드.노트_id as number)}
                    >
                      <Icon name="book" size={14} />
                      전체 노트에서 편집
                    </button>
                  )}
                </div>
              )}
              {클릭된_노드.노트_id == null && 클릭된_노드.유형 === '노트' && onOpenNote && (
                <button className="btn btn-secondary" disabled={노트_생성중} onClick={팬텀_노트_생성_실행}>
                  <Icon name="plus" size={14} />
                  이 노트 만들기
                </button>
              )}
              {백링크.length > 0 && (
                <div className="ontology-backlinks">
                  <p className="sidebar-caption">이 노드를 링크한 노드들</p>
                  <ul className="ontology-backlink-list">
                    {백링크.map(({ 관계, 출발_노드 }) => (
                      <li key={관계.id}>
                        <b>{출발_노드?.이름 ?? '?'}</b> —[{관계.관계유형}]→
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <select
                className="text-input"
                value={연결대상id ?? ''}
                onChange={(e) => set연결대상id(Number(e.target.value))}
              >
                <option value="">연결할 대상 선택</option>
                {nodes
                  .filter((n) => n.id !== 클릭된_노드id)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.이름} ({n.유형})
                    </option>
                  ))}
              </select>
              <input
                className="text-input"
                placeholder="관계유형 — 예: 후속사업, 동일고객, 유사기술"
                value={관계유형입력}
                onChange={(e) => set관계유형입력(e.target.value)}
              />
              <div className="proposal-actions">
                <button
                  className="btn btn-primary"
                  disabled={busy || !연결대상id || !관계유형입력.trim()}
                  onClick={관계_추가_실행}
                >
                  관계 추가
                </button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => set클릭된_노드id(null)}>
                  닫기
                </button>
              </div>
            </div>
          )}

          <hr className="divider" />
          <p className="sidebar-caption">관계 {표시할_관계.length}건</p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>출발</th>
                  <th>관계유형</th>
                  <th>도착</th>
                  <th>설명</th>
                  <th>작성자</th>
                  <th>생성일시</th>
                </tr>
              </thead>
              <tbody>
                {[...표시할_관계]
                  .sort((a, b) => b.생성일시.localeCompare(a.생성일시))
                  .map((r) => (
                    <tr key={r.id}>
                      <td>{노드_이름맵.get(r.출발_노드_id)?.이름 ?? '?'}</td>
                      <td>{r.관계유형}</td>
                      <td>{노드_이름맵.get(r.도착_노드_id)?.이름 ?? '?'}</td>
                      <td>{r.설명}</td>
                      <td>{r.작성자}</td>
                      <td>{r.생성일시}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {nodes.length > 0 && (
        <details className="ontology-reset-box">
          <summary>{프로젝트_id != null ? '이 프로젝트 지식그래프 초기화' : '온톨로지 전체 초기화'}</summary>
          <div className="alert alert-warning" style={{ marginTop: 8 }}>
            {프로젝트_id != null
              ? '이 프로젝트의 노드와 관계가 모두 삭제됩니다. 되돌릴 수 없습니다.'
              : '모든 사업/개념/노트 노드와 관계가 삭제됩니다. 되돌릴 수 없습니다(노트 자체는 남습니다).'}
          </div>
          <label className="radio-label" style={{ margin: '8px 0' }}>
            <input type="checkbox" checked={초기화_확인} onChange={(e) => set초기화_확인(e.target.checked)} />
            전체 초기화에 동의합니다.
          </label>
          <div>
            <button className="btn btn-primary" disabled={!초기화_확인 || busy} onClick={전체_초기화_실행}>
              온톨로지 전체 초기화
            </button>
          </div>
        </details>
      )}
    </div>
  )
}
