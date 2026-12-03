import { useMemo, useState } from 'react'
import {
  getBusiness,
  getScheduleAlerts,
  getSchedules,
  일정_분류_목록,
  type 사업행,
  type 일정행,
} from '../api'
import Icon from '../components/Icon'
import BusinessLink from '../components/BusinessLink'
import LoadError from '../components/LoadError'
import MetricCard from '../components/MetricCard'
import NotifySettings from '../components/NotifySettings'
import { useApiData } from '../hooks/useApiData'

// 사업 일정 — 보기 전용 화면. 추가·수정·완료 처리는 AI 도우미에 말하면 확인 카드로
// 반영된다(문서에서 추출, 표준 일정 제안 포함). 그래서 이 화면의 버튼들은 전부 "AI에게
// 이렇게 요청하기"로 이어진다.

type 보기 = '진행 중' | '완료' | '전체'
type 묶음 = { 제목: string; 강조?: 'danger' | 'today'; 항목: 일정행[] }

const 빈_일정: 일정행[] = []
const 빈_사업: 사업행[] = []

// 일정이 아직 없을 때 표준 일정을 제안해 볼 만한 사업 — 계약이 됐거나 수행 중인 것.
const 일정_대상_단계 = ['계약 체결', '사업 수행']

function 일정_데이터_불러오기() {
  return Promise.all([getSchedules(), getScheduleAlerts(), getBusiness()])
}

// 'YYYY-MM-DD'끼리의 날짜 계산 — 브라우저 시간대에 흔들리지 않게 UTC 자정으로만 다룬다.
function 날짜_더하기(날짜: string, 일수: number): string {
  const d = new Date(`${날짜}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 일수)
  return d.toISOString().slice(0, 10)
}

function 요일(날짜: string): string {
  return '일월화수목금토'[new Date(`${날짜}T00:00:00Z`).getUTCDay()]
}

function 디데이_표시(s: 일정행): string {
  if (s.상태 === '완료') return '완료'
  if (s.D_day === 0) return '오늘'
  return s.D_day > 0 ? `D-${s.D_day}` : `${-s.D_day}일 지남`
}

function 진행중_묶기(목록: 일정행[], 오늘: string): 묶음[] {
  // 이번 주 = 오늘부터 이번 주 일요일까지(월요일 시작 기준).
  const 월요일부터 = (new Date(`${오늘}T00:00:00Z`).getUTCDay() + 6) % 7
  const 이번주_끝 = 날짜_더하기(오늘, 6 - 월요일부터)
  const 다음주_끝 = 날짜_더하기(이번주_끝, 7)
  const 묶음들: 묶음[] = [
    { 제목: '지연', 강조: 'danger', 항목: [] },
    { 제목: '오늘', 강조: 'today', 항목: [] },
    { 제목: '이번 주', 항목: [] },
    { 제목: '다음 주', 항목: [] },
    { 제목: '이후', 항목: [] },
  ]
  for (const s of 목록) {
    if (s.상태 === '지연') 묶음들[0].항목.push(s)
    else if (s.상태 === '오늘') 묶음들[1].항목.push(s)
    else if (s.예정일 <= 이번주_끝) 묶음들[2].항목.push(s)
    else if (s.예정일 <= 다음주_끝) 묶음들[3].항목.push(s)
    else 묶음들[4].항목.push(s)
  }
  return 묶음들.filter((g) => g.항목.length > 0)
}

type Props = {
  데이터_갱신_신호?: number
  내_이름?: string | null
  // 텍스트를 AI 채팅으로 넘긴다 — 바로_보내기=false면 입력창에 채워두기만 한다.
  onAskAI: (텍스트: string, 바로_보내기: boolean) => void
}

export default function Schedule({ 데이터_갱신_신호 = 0, 내_이름 = null, onAskAI }: Props) {
  const { data, error, loading, 다시_시도 } = useApiData(일정_데이터_불러오기, 데이터_갱신_신호)
  const 일정 = data?.[0] ?? 빈_일정
  const 오늘 = data?.[1].오늘 ?? new Date().toISOString().slice(0, 10)
  const 사업 = data?.[2] ?? 빈_사업

  const [보기상태, set보기상태] = useState<보기>('진행 중')
  const [분류, set분류] = useState<string | null>(null)
  const [담당자, set담당자] = useState('')
  const [사업_id, set사업_id] = useState<number | null>(null)
  const [메일설정_열림, set메일설정_열림] = useState(false)

  const 담당자_목록 = useMemo(
    () => [...new Set(일정.map((s) => s.담당자).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko')),
    [일정],
  )
  const 일정있는_사업 = useMemo(() => {
    const 맵 = new Map<number, string>()
    for (const s of 일정) 맵.set(s.사업_id, s.사업명)
    return [...맵.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ko'))
  }, [일정])

  const 필터됨 = useMemo(
    () =>
      일정.filter(
        (s) =>
          (보기상태 === '전체' || (보기상태 === '완료') === (s.상태 === '완료')) &&
          (!분류 || s.분류 === 분류) &&
          (!담당자 || s.담당자 === 담당자) &&
          (사업_id === null || s.사업_id === 사업_id),
      ),
    [일정, 보기상태, 분류, 담당자, 사업_id],
  )

  const 묶음들 = useMemo<묶음[]>(() => {
    if (보기상태 === '완료') {
      const 정렬 = [...필터됨].sort((a, b) => (b.완료일 ?? '').localeCompare(a.완료일 ?? ''))
      return 정렬.length ? [{ 제목: '완료', 항목: 정렬 }] : []
    }
    const 진행 = 진행중_묶기(
      필터됨.filter((s) => s.상태 !== '완료'),
      오늘,
    )
    if (보기상태 === '전체') {
      const 완료 = 필터됨.filter((s) => s.상태 === '완료')
      if (완료.length) 진행.push({ 제목: '완료', 항목: 완료 })
    }
    return 진행
  }, [필터됨, 보기상태, 오늘])

  const 요약 = useMemo(() => {
    const 이번주_끝 = 날짜_더하기(오늘, 7)
    const 미완료 = 일정.filter((s) => s.상태 !== '완료')
    return {
      지연: 미완료.filter((s) => s.상태 === '지연').length,
      오늘: 미완료.filter((s) => s.상태 === '오늘').length,
      칠일: 미완료.filter((s) => s.상태 === '예정' && s.예정일 <= 이번주_끝).length,
      미완료: 미완료.length,
    }
  }, [일정, 오늘])

  // 계약됐는데 일정이 하나도 없는 사업 — 표준 일정 제안을 권한다.
  const 일정없는_계약사업 = useMemo(() => {
    const 있음 = new Set(일정.map((s) => s.사업_id))
    return 사업.filter((b) => 일정_대상_단계.includes(b.사업단계) && !있음.has(b.id))
  }, [사업, 일정])

  if (loading) {
    return (
      <div className="page">
        <div className="metric-row">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="skeleton skeleton-card" />)}
        </div>
        <div className="skeleton skeleton-chart" />
      </div>
    )
  }
  if (!data) {
    return (
      <div className="page">
        <LoadError message={`일정을 불러오지 못했습니다. ${error ?? ''}`} onRetry={다시_시도} />
      </div>
    )
  }

  const 사업라벨 = (b: 사업행) => `${b.업체명} · ${b.용역명}`
  const 필터_켜짐 = 분류 !== null || 담당자 !== '' || 사업_id !== null

  return (
    <div className="page">
      {error && <LoadError message={`최신 일정으로 갱신하지 못했습니다. ${error}`} onRetry={다시_시도} />}

      <div className="schedule-header">
        <div>
          <h2 className="page-title">사업 일정</h2>
          <p className="schedule-sub">
            일정 추가·변경·완료 처리는 AI 도우미(오른쪽 아래 버튼)에 말하면 확인 카드로 반영됩니다. 공고문·계약서를
            첨부하고 “일정 뽑아줘”라고 해도 됩니다.
          </p>
        </div>
        <div className="schedule-header-actions">
          <button
            type="button"
            className={`btn btn-secondary ${메일설정_열림 ? 'btn-toggled' : ''}`}
            onClick={() => set메일설정_열림((v) => !v)}
            aria-expanded={메일설정_열림}
          >
            <Icon name="bell" size={14} /> 메일 알림
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onAskAI('사업 일정을 추가하고 싶어. ', false)}
          >
            <Icon name="plus" size={14} /> 일정 추가 요청
          </button>
          {내_이름 && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onAskAI(`${내_이름} 담당 일정 중 지연되었거나 이번 주까지인 것을 정리해줘`, true)}
            >
              <Icon name="sparkles" size={14} /> 내 일정 브리핑
            </button>
          )}
        </div>
      </div>

      {메일설정_열림 && <NotifySettings onClose={() => set메일설정_열림(false)} />}

      <div className="metric-row">
        <MetricCard label="지연" value={`${요약.지연}건`} icon="clock" muted={요약.지연 === 0} />
        <MetricCard label="오늘" value={`${요약.오늘}건`} icon="calendar-check" muted={요약.오늘 === 0} />
        <MetricCard label="7일 이내" value={`${요약.칠일}건`} icon="calendar" muted={요약.칠일 === 0} />
        <MetricCard label="남은 일정 전체" value={`${요약.미완료}건`} icon="folder" />
      </div>

      {일정없는_계약사업.length > 0 && (
        <div className="schedule-suggest">
          <p className="schedule-suggest-title">
            일정이 아직 없는 계약 사업 {일정없는_계약사업.length}건 — 표준 일정(계약 체결·착수계·착수보고·대금
            청구·종료·정산)을 시작일/종료일 기준으로 제안받을 수 있습니다.
          </p>
          <div className="schedule-suggest-list">
            {일정없는_계약사업.slice(0, 8).map((b) => (
              <button
                key={b.id}
                type="button"
                className="tag-chip"
                title={`${사업라벨(b)} (사업 id ${b.id})`}
                onClick={() =>
                  onAskAI(`사업 id ${b.id} '${사업라벨(b)}'의 표준 일정을 제안해줘`, true)
                }
              >
                {사업라벨(b)}
              </button>
            ))}
            {일정없는_계약사업.length > 8 && (
              <span className="schedule-sub">외 {일정없는_계약사업.length - 8}건</span>
            )}
          </div>
        </div>
      )}

      <div className="schedule-filters">
        <div className="segmented" role="group" aria-label="완료 여부">
          {(['진행 중', '완료', '전체'] as 보기[]).map((v) => (
            <button
              key={v}
              type="button"
              className={`segmented-item ${보기상태 === v ? 'segmented-item-active' : ''}`}
              onClick={() => set보기상태(v)}
            >
              {v}
            </button>
          ))}
        </div>
        <div className="tag-chip-row" role="group" aria-label="분류">
          <button
            type="button"
            className={`tag-chip ${분류 === null ? 'tag-chip-active' : ''}`}
            onClick={() => set분류(null)}
          >
            전체 분류
          </button>
          {일정_분류_목록.map((c) => (
            <button
              key={c}
              type="button"
              className={`tag-chip ${분류 === c ? 'tag-chip-active' : ''}`}
              onClick={() => set분류(분류 === c ? null : c)}
            >
              {c}
            </button>
          ))}
        </div>
        <select
          className="text-input schedule-select"
          value={담당자}
          onChange={(e) => set담당자(e.target.value)}
          aria-label="담당자"
        >
          <option value="">담당자 전체</option>
          {담당자_목록.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select
          className="text-input schedule-select"
          value={사업_id ?? ''}
          onChange={(e) => set사업_id(e.target.value ? Number(e.target.value) : null)}
          aria-label="사업"
        >
          <option value="">사업 전체</option>
          {일정있는_사업.map(([id, 이름]) => (
            <option key={id} value={id}>
              {이름}
            </option>
          ))}
        </select>
        {필터_켜짐 && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              set분류(null)
              set담당자('')
              set사업_id(null)
            }}
          >
            필터 해제
          </button>
        )}
      </div>

      {일정.length === 0 ? (
        <div className="schedule-empty">
          <Icon name="calendar-check" size={28} />
          <p className="schedule-empty-title">아직 등록된 일정이 없습니다</p>
          <p className="schedule-sub">AI 도우미에서 이렇게 시작해 보세요.</p>
          <div className="schedule-empty-examples">
            {[
              '(공고문 첨부) 이 공고의 제안서 마감·발표 평가 일정을 등록해줘',
              '(계약서 첨부) 계약서에 나온 착수·중간·완료 일정을 뽑아줘',
              '계약 체결된 사업들의 표준 일정을 제안해줘',
            ].map((t) => (
              <button key={t} type="button" className="chat-hero-prompt-card" onClick={() => onAskAI(t.replace(/^\(.+?\)\s*/, ''), false)}>
                {t}
              </button>
            ))}
          </div>
        </div>
      ) : 묶음들.length === 0 ? (
        <div className="alert alert-success">
          {보기상태 === '완료' ? '조건에 맞는 완료 일정이 없습니다.' : '조건에 맞는 남은 일정이 없습니다.'}
        </div>
      ) : (
        묶음들.map((g) => (
          <section key={g.제목} className="schedule-group">
            <h3 className={`schedule-group-title ${g.강조 ? `schedule-group-${g.강조}` : ''}`}>
              {g.제목} <span className="schedule-group-count">{g.항목.length}</span>
            </h3>
            <div className="table-wrap">
              <table className="data-table schedule-table">
                {/* 묶음마다 표가 따로라 열 폭을 고정해 위아래 표의 열이 나란히 서게 한다. */}
                <colgroup>
                  <col className="schedule-col-date" />
                  <col className="schedule-col-dday" />
                  <col />
                  <col className="schedule-col-category" />
                  <col className="schedule-col-biz" />
                  <col className="schedule-col-manager" />
                  <col className="schedule-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th>예정일</th>
                    <th className="num">D-day</th>
                    <th>일정</th>
                    <th>분류</th>
                    <th>사업</th>
                    <th>담당자</th>
                    <th aria-label="AI에게 요청" />
                  </tr>
                </thead>
                <tbody>
                  {g.항목.map((s) => (
                    <tr key={s.id} className={s.상태 === '지연' ? 'row-delayed' : undefined}>
                      <td className="schedule-date">
                        {s.예정일} ({요일(s.예정일)})
                        {s.완료일 && <span className="schedule-done-date">완료 {s.완료일}</span>}
                      </td>
                      <td className={`num schedule-dday schedule-dday-${s.상태}`}>{디데이_표시(s)}</td>
                      <td>
                        <span className="schedule-name">{s.일정명}</span>
                        {(s.메모 || s.근거) && (
                          <span className="schedule-note">
                            {[s.메모, s.근거 && `근거: ${s.근거}`].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="schedule-category">{s.분류}</span>
                      </td>
                      <td className="schedule-biz">
                        <BusinessLink id={s.사업_id}>{s.사업명}</BusinessLink>
                      </td>
                      <td>{s.담당자 || '-'}</td>
                      <td className="schedule-actions">
                        {s.상태 !== '완료' && (
                          <button
                            type="button"
                            className="schedule-action-btn"
                            title="오늘 날짜로 완료 처리하도록 AI에게 요청합니다(확인 카드가 뜹니다)"
                            onClick={() =>
                              onAskAI(
                                `일정 id ${s.id} '${s.일정명}'(${s.사업명})을 오늘 날짜로 완료 처리해줘`,
                                true,
                              )
                            }
                          >
                            <Icon name="check" size={13} /> 완료
                          </button>
                        )}
                        <button
                          type="button"
                          className="schedule-action-btn"
                          title="이 일정을 어떻게 바꿀지 채팅 입력창에 이어서 쓰세요"
                          onClick={() => onAskAI(`일정 id ${s.id} '${s.일정명}'(${s.사업명})을 `, false)}
                        >
                          <Icon name="edit" size={13} /> 변경
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </div>
  )
}
