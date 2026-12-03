import { useMemo, useState } from 'react'
import { getBusiness, getScheduleAlerts, type 사업행, type 일정행 } from '../api'
import Icon from '../components/Icon'
import BusinessLink from '../components/BusinessLink'
import LoadError from '../components/LoadError'
import StatusBadge from '../components/StatusBadge'
import { useApiData } from '../hooks/useApiData'
import type { Tab, 사업_보기, 홈_보기 } from '../navTabs'

// 홈 > 오늘 — 매일 들어와서 "지금 챙길 것"만 보는 화면. 통계·차트는 홈 > 통계로 내렸다.
// 기본은 로그인한 이름이 담당자에 들어간 것만(내 담당), 전환 버튼 하나로 팀 전체.

type 범위 = '내 담당' | '팀 전체'
const _범위_저장키 = 'kpc-today-scope'
const 임박_일수 = 30
const 최대_줄 = 8

function 오늘_데이터_불러오기() {
  return Promise.all([getScheduleAlerts(), getBusiness()])
}

function 디데이(d: number): string {
  return d === 0 ? '오늘' : d > 0 ? `D-${d}` : `${-d}일 지남`
}

function 날짜_차이(종료일: string, 오늘: string): number {
  return Math.round(
    (new Date(`${종료일}T00:00:00Z`).getTime() - new Date(`${오늘}T00:00:00Z`).getTime()) / 86400000,
  )
}

function 오늘_표시(오늘: string): string {
  const d = new Date(`${오늘}T00:00:00Z`)
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${'일월화수목금토'[d.getUTCDay()]})`
}

type Props = {
  데이터_갱신_신호?: number
  내_이름?: string | null
  onAskAI: (텍스트: string, 바로_보내기: boolean) => void
  onOpen: (위치: { 탭: Tab; 홈?: 홈_보기; 사업?: 사업_보기 }) => void
}

export default function Today({ 데이터_갱신_신호 = 0, 내_이름 = null, onAskAI, onOpen }: Props) {
  const { data, error, loading, 다시_시도 } = useApiData(오늘_데이터_불러오기, 데이터_갱신_신호)
  const [고른_범위, set고른_범위] = useState<범위 | null>(
    () => (localStorage.getItem(_범위_저장키) as 범위 | null) ?? null,
  )

  const 알림 = data?.[0]
  const 사업 = data?.[1]
  const 오늘 = 알림?.오늘 ?? new Date().toISOString().slice(0, 10)

  const 내것 = (담당자: string | null | undefined) => !!내_이름 && (담당자 ?? '').includes(내_이름)

  // 처음엔 내 이름이 담당자로 한 번이라도 나오면 '내 담당', 아니면 '팀 전체'로 시작한다.
  const 범위값: 범위 = useMemo(() => {
    if (고른_범위) return 고른_범위
    const 담당자들 = [
      ...(알림 ? [...알림.지연, ...알림.다가오는].map((s) => s.담당자) : []),
      ...(사업 ?? []).map((b) => b.담당자),
    ]
    return 담당자들.some((m) => 내것(m)) ? '내 담당' : '팀 전체'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [고른_범위, 알림, 사업, 내_이름])

  function 범위_바꾸기(v: 범위) {
    set고른_범위(v)
    localStorage.setItem(_범위_저장키, v)
  }

  const 일정목록 = useMemo<일정행[]>(() => {
    if (!알림) return []
    const 전체 = [...알림.지연, ...알림.다가오는]
    return 범위값 === '내 담당' ? 전체.filter((s) => 내것(s.담당자)) : 전체
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [알림, 범위값, 내_이름])

  // 대시보드의 '마감 임박'과 같은 기준: 진행률 100% 미만 중 종료일 30일 이내 또는 이미 지남.
  const 임박사업 = useMemo(() => {
    if (!사업) return []
    return 사업
      .filter((b) => b.종료일 && (b.진행률 ?? 0) < 100)
      .map((b) => ({ ...b, D: 날짜_차이(b.종료일!, 오늘) }))
      .filter((b) => b.D <= 임박_일수)
      .filter((b) => 범위값 === '팀 전체' || 내것(b.담당자))
      .sort((a, b) => a.D - b.D)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [사업, 오늘, 범위값, 내_이름])

  if (loading) {
    return (
      <div className="page">
        <div className="skeleton skeleton-line" style={{ width: 240 }} />
        <div className="today-columns">
          <div className="skeleton skeleton-chart" />
          <div className="skeleton skeleton-chart" />
        </div>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="page">
        <LoadError message={`오늘 화면을 불러오지 못했습니다. ${error ?? ''}`} onRetry={다시_시도} />
      </div>
    )
  }

  const 지연수 = 일정목록.filter((s) => s.상태 === '지연').length
  const 사업라벨 = (b: 사업행) => `${b.업체명} · ${b.용역명}`

  return (
    <div className="page">
      {error && <LoadError message={`최신 데이터로 갱신하지 못했습니다. ${error}`} onRetry={다시_시도} />}

      <div className="today-header">
        <div>
          <h2 className="page-title">{내_이름 ? `${내_이름}님, 오늘 확인할 것` : '오늘 확인할 것'}</h2>
          <p className="schedule-sub">
            {오늘_표시(오늘)} · 일정 {일정목록.length}건{지연수 > 0 && <b className="today-late"> (지연 {지연수})</b>} ·
            마감 임박 사업 {임박사업.length}건
          </p>
        </div>
        <div className="segmented" role="group" aria-label="보는 범위">
          {(['내 담당', '팀 전체'] as 범위[]).map((v) => (
            <button
              key={v}
              type="button"
              className={`segmented-item ${범위값 === v ? 'segmented-item-active' : ''}`}
              onClick={() => 범위_바꾸기(v)}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <div className="today-columns">
        <section className="today-card">
          <div className="today-card-head">
            <h3 className="chart-title">지연 · 7일 이내 일정</h3>
            <button type="button" className="today-more" onClick={() => onOpen({ 탭: '홈', 홈: '일정' })}>
              전체 일정 <Icon name="chevron" size={12} />
            </button>
          </div>
          {일정목록.length === 0 ? (
            <div className="today-empty">
              <p>
                {범위값 === '내 담당'
                  ? '내 담당으로 지연되었거나 7일 안에 다가오는 일정이 없습니다.'
                  : '지연되었거나 7일 안에 다가오는 일정이 없습니다.'}
              </p>
              <div className="today-empty-actions">
                {범위값 === '내 담당' && (
                  <button type="button" className="tag-chip" onClick={() => 범위_바꾸기('팀 전체')}>
                    팀 전체 보기
                  </button>
                )}
                <button
                  type="button"
                  className="tag-chip"
                  onClick={() => onAskAI('계약서나 공고문에서 사업 일정을 뽑아 등록하고 싶어. ', false)}
                >
                  AI에게 일정 등록 요청
                </button>
              </div>
            </div>
          ) : (
            <ul className="today-list">
              {일정목록.slice(0, 최대_줄).map((s) => (
                <li key={s.id} className="today-row">
                  <span className={`today-dday schedule-dday-${s.상태}`}>{디데이(s.D_day)}</span>
                  <span className="today-main">
                    <span className="today-name">{s.일정명}</span>
                    <span className="today-sub">
                      <BusinessLink id={s.사업_id}>{s.사업명}</BusinessLink>
                      {범위값 === '팀 전체' && s.담당자 ? ` · ${s.담당자}` : ''}
                    </span>
                  </span>
                  <span className="today-actions">
                    <button
                      type="button"
                      className="schedule-action-btn"
                      title="오늘 날짜로 완료 처리하도록 AI에게 요청합니다(확인 카드가 뜹니다)"
                      onClick={() =>
                        onAskAI(`일정 id ${s.id} '${s.일정명}'(${s.사업명})을 오늘 날짜로 완료 처리해줘`, true)
                      }
                    >
                      <Icon name="check" size={13} /> 완료
                    </button>
                    <button
                      type="button"
                      className="schedule-action-btn"
                      title="이 일정을 어떻게 바꿀지 채팅 입력창에 이어서 쓰세요"
                      onClick={() => onAskAI(`일정 id ${s.id} '${s.일정명}'(${s.사업명})을 `, false)}
                    >
                      <Icon name="edit" size={13} /> 변경
                    </button>
                  </span>
                </li>
              ))}
              {일정목록.length > 최대_줄 && (
                <li className="today-row today-row-more">
                  <button type="button" className="today-more" onClick={() => onOpen({ 탭: '홈', 홈: '일정' })}>
                    외 {일정목록.length - 최대_줄}건 더 보기
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>

        <section className="today-card">
          <div className="today-card-head">
            <h3 className="chart-title">마감 임박 사업</h3>
            <button
              type="button"
              className="today-more"
              onClick={() => onOpen({ 탭: '사업', 사업: '매출 현황' })}
            >
              사업 목록 <Icon name="chevron" size={12} />
            </button>
          </div>
          {임박사업.length === 0 ? (
            <div className="today-empty">
              <p>
                {범위값 === '내 담당' ? '내 담당 사업 중 ' : ''}종료일이 30일 안에 다가오거나 지난, 진행 중인 사업이
                없습니다.
              </p>
              {범위값 === '내 담당' && (
                <button type="button" className="tag-chip" onClick={() => 범위_바꾸기('팀 전체')}>
                  팀 전체 보기
                </button>
              )}
            </div>
          ) : (
            <ul className="today-list">
              {임박사업.slice(0, 최대_줄).map((b) => (
                <li key={b.id} className="today-row">
                  <span className={`today-dday ${b.D < 0 ? 'schedule-dday-지연' : ''}`}>{디데이(b.D)}</span>
                  <span className="today-main">
                    <span className="today-name">
                      <BusinessLink id={b.id}>{사업라벨(b)}</BusinessLink>
                    </span>
                    <span className="today-sub">
                      종료 {b.종료일} · 진행률 {b.진행률 ?? 0}%
                      {범위값 === '팀 전체' && b.담당자 ? ` · ${b.담당자}` : ''}
                    </span>
                  </span>
                  <span className="today-badge">
                    <StatusBadge value={b.사업단계 || '미분류'} />
                  </span>
                </li>
              ))}
              {임박사업.length > 최대_줄 && (
                <li className="today-row today-row-more">
                  <span className="today-sub">외 {임박사업.length - 최대_줄}건</span>
                </li>
              )}
            </ul>
          )}
        </section>
      </div>

      <section className="today-ask">
        <p className="today-ask-title">
          <Icon name="sparkles" size={14} /> 오른쪽 AI 채팅에 이렇게 말해 보세요
        </p>
        <div className="today-ask-list">
          {[
            { t: '이번 주 내 일정과 마감 임박 사업을 정리해줘', 바로: true },
            { t: '마감 임박 사업들의 진행 상황을 요약해줘', 바로: true },
            { t: '(계약서·공고문 첨부) 일정 뽑아서 등록해줘', 바로: false },
          ].map(({ t, 바로 }) => (
            <button
              key={t}
              type="button"
              className="chat-hero-prompt-card"
              onClick={() => onAskAI(t.replace(/^\(.+?\)\s*/, ''), 바로)}
            >
              {t}
            </button>
          ))}
        </div>
      </section>

      <button type="button" className="today-more today-stats-link" onClick={() => onOpen({ 탭: '홈', 홈: '통계' })}>
        <Icon name="chart" size={13} /> 사업 통계·차트 보기
      </button>
    </div>
  )
}
