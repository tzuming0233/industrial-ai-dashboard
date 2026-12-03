import { useMemo } from 'react'
import {
  getBusiness,
  getHistory,
  getSchedules,
  getStaffing,
  type 사업행,
  type 이력행,
  type 일정행,
  type 투입인력행,
} from '../api'
import Icon from '../components/Icon'
import LoadError from '../components/LoadError'
import StatusBadge from '../components/StatusBadge'
import { useApiData } from '../hooks/useApiData'
import { type 상세_보기, 상세_보기_목록 } from '../navigation'

// 사업 상세 — 목록에서 사업을 누르면 들어오는 화면. 개요·일정·투입 인력·변경 이력으로 한 단계 더
// 파고든다. 주소(#/business/3/schedule)에 위치가 남아 뒤로 가기·공유가 된다. 수정은 지금처럼
// AI 채팅(확인 카드)이나 사업 > 데이터 편집에서 한다.

type Props = {
  사업_id: number
  상세: 상세_보기
  목록_이름: string
  데이터_갱신_신호?: number
  onChangeView: (상세: 상세_보기) => void
  onOpen: (사업_id: number) => void
  onBack: () => void
  onAskAI: (텍스트: string, 바로_보내기: boolean) => void
}

const 하루 = 86400000

function 오늘_문자열(): string {
  // 'sv-SE' 형식이 YYYY-MM-DD라 브라우저 현지(한국) 날짜를 그대로 얻는다.
  return new Date().toLocaleDateString('sv-SE')
}

function 날짜값(d: string): number {
  return new Date(`${d.slice(0, 10)}T00:00:00Z`).getTime()
}

function 원(v: number | null | undefined): string {
  return `${Math.round(v ?? 0).toLocaleString()}원`
}

function 억_만(v: number | null | undefined): string {
  const n = v ?? 0
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(n % 1e8 === 0 ? 0 : 1)}억`
  if (Math.abs(n) >= 1e4) return `${Math.round(n / 1e4).toLocaleString()}만`
  return n.toLocaleString()
}

function 디데이(d: number): string {
  return d === 0 ? '오늘' : d > 0 ? `D-${d}` : `${-d}일 지남`
}

function 일시(v: string): string {
  return v.slice(0, 16).replace('T', ' ')
}

export default function BusinessDetail({
  사업_id,
  상세,
  목록_이름,
  데이터_갱신_신호 = 0,
  onChangeView,
  onOpen,
  onBack,
  onAskAI,
}: Props) {
  const { data, error, loading, 다시_시도 } = useApiData(
    () => Promise.all([getBusiness(), getSchedules(사업_id), getHistory(), getStaffing(사업_id)]),
    데이터_갱신_신호,
  )
  const 사업목록: 사업행[] = useMemo(() => data?.[0] ?? [], [data])
  const 일정: 일정행[] = useMemo(() => data?.[1] ?? [], [data])
  const 이력: 이력행[] = useMemo(
    () =>
      (data?.[2] ?? [])
        .filter((h) => h.사업_id === 사업_id)
        .sort((a, b) => b.작성일시.localeCompare(a.작성일시)),
    [data, 사업_id],
  )
  const 인력: 투입인력행[] = data?.[3] ?? []
  const 사업 = 사업목록.find((b) => b.id === 사업_id) ?? null

  // 목록 순서(종료일 순) 기준 이전/다음 사업 — 상세에서 바로 옆 사업으로 넘어갈 수 있게.
  const 순서 = useMemo(
    () => [...사업목록].sort((a, b) => (a.종료일 ?? '9999').localeCompare(b.종료일 ?? '9999') || a.id - b.id),
    [사업목록],
  )
  const 순번 = 순서.findIndex((b) => b.id === 사업_id)
  const 이전 = 순번 > 0 ? 순서[순번 - 1] : null
  const 다음 = 순번 >= 0 && 순번 < 순서.length - 1 ? 순서[순번 + 1] : null

  if (loading && !data) {
    return (
      <div className="page">
        <div className="skeleton skeleton-line" style={{ width: 280 }} />
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-chart" />
      </div>
    )
  }
  if (!data) {
    return (
      <div className="page">
        <LoadError message={`사업 정보를 불러오지 못했습니다. ${error ?? ''}`} onRetry={다시_시도} />
      </div>
    )
  }
  if (!사업) {
    return (
      <div className="page">
        <div className="alert alert-warning alert-with-action">
          <span>사업 id {사업_id}을(를) 찾을 수 없습니다. 삭제되었거나 주소가 잘못되었을 수 있습니다.</span>
          <button type="button" className="btn btn-secondary" onClick={onBack}>
            사업 목록으로
          </button>
        </div>
      </div>
    )
  }

  const 라벨 = `${사업.업체명} · ${사업.용역명}`
  const 진행률 = Math.min(Math.max(사업.진행률 ?? 0, 0), 100)
  const 계약 = 사업.계약금액 ?? 0
  const 수입 = 사업.기수입금액 ?? 0
  const 수금률 = 계약 ? Math.round((수입 / 계약) * 1000) / 10 : 0
  const 오늘 = 오늘_문자열()
  const 남은일 = 사업.종료일 ? Math.round((날짜값(사업.종료일) - 날짜값(오늘)) / 하루) : null
  const 미완료_일정 = 일정.filter((s) => s.상태 !== '완료')
  const 지연_일정 = 미완료_일정.filter((s) => s.상태 === '지연')

  const 탭_수: Partial<Record<상세_보기, number>> = {
    일정: 일정.length,
    '투입 인력': 인력.length,
    '변경 이력': 이력.length,
  }

  const 사업_요청 = (뒤: string) => `사업 id ${사업.id} '${라벨}'${뒤}`

  return (
    <div className="page detail-page">
      {error && <LoadError message={`최신 데이터로 갱신하지 못했습니다. ${error}`} onRetry={다시_시도} />}

      <nav className="breadcrumb" aria-label="현재 위치">
        <button type="button" onClick={onBack}>
          사업
        </button>
        <Icon name="chevron" size={11} />
        <button type="button" onClick={onBack}>
          {목록_이름}
        </button>
        <Icon name="chevron" size={11} />
        <span className="breadcrumb-current">{사업.업체명}</span>
        {상세 !== '개요' && (
          <>
            <Icon name="chevron" size={11} />
            <span className="breadcrumb-current">{상세}</span>
          </>
        )}
      </nav>

      <header className="detail-header">
        <div className="detail-title-block">
          <p className="detail-company">{사업.업체명}</p>
          <h2 className="detail-title">{사업.용역명}</h2>
          <div className="detail-tags">
            <StatusBadge value={사업.사업단계 || '미분류'} />
            {[사업.구분, 사업.사업구분, 사업.주관참여구분].filter(Boolean).map((t) => (
              <span key={t} className="detail-tag">
                {t}
              </span>
            ))}
            {사업.담당자 && (
              <span className="detail-tag">
                <b>담당</b> {사업.담당자}
              </span>
            )}
          </div>
        </div>
        <div className="detail-header-actions">
          <div className="detail-pager">
            <button
              type="button"
              className="detail-pager-btn"
              disabled={!이전}
              onClick={() => 이전 && onOpen(이전.id)}
              title={이전 ? `이전 사업: ${이전.업체명} · ${이전.용역명}` : '처음 사업입니다'}
              aria-label="이전 사업"
            >
              <span className="detail-pager-flip">
                <Icon name="chevron" size={14} />
              </span>
            </button>
            <span className="detail-pager-pos">
              {순번 + 1} / {순서.length}
            </span>
            <button
              type="button"
              className="detail-pager-btn"
              disabled={!다음}
              onClick={() => 다음 && onOpen(다음.id)}
              title={다음 ? `다음 사업: ${다음.업체명} · ${다음.용역명}` : '마지막 사업입니다'}
              aria-label="다음 사업"
            >
              <Icon name="chevron" size={14} />
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary detail-ai-btn"
            onClick={() =>
              onAskAI(사업_요청('의 현황(진행률·일정·수금·최근 변경)을 요약하고 지금 챙겨야 할 점을 알려줘'), true)
            }
          >
            <Icon name="sparkles" size={14} /> AI 현황 요약
          </button>
          <button
            type="button"
            className="btn btn-secondary detail-ai-btn"
            onClick={() => onAskAI(사업_요청('에 대해 '), false)}
          >
            AI에게 묻기
          </button>
        </div>
      </header>

      <div className="detail-kpis">
        <div className="detail-kpi">
          <span className="detail-kpi-label">진행률</span>
          <span className="detail-kpi-value">{진행률}%</span>
          <span className="detail-meter">
            <span className="detail-meter-fill" style={{ width: `${진행률}%` }} />
          </span>
        </div>
        <div className="detail-kpi">
          <span className="detail-kpi-label">사업 기간</span>
          <span className="detail-kpi-value detail-kpi-small">
            {사업.시작일 ?? '-'} ~ {사업.종료일 ?? '-'}
          </span>
          {남은일 !== null && (
            <span className={`detail-kpi-sub ${남은일 < 0 && 진행률 < 100 ? 'detail-kpi-danger' : ''}`}>
              {남은일 < 0 ? `종료 ${-남은일}일 지남` : `종료까지 ${남은일}일`}
            </span>
          )}
        </div>
        <div className="detail-kpi">
          <span className="detail-kpi-label">계약금액</span>
          <span className="detail-kpi-value" title={원(계약)}>
            {억_만(계약)}
          </span>
          <span className="detail-kpi-sub">당해년도 수입 {억_만(사업.당해년도수입금액)}</span>
        </div>
        <div className="detail-kpi">
          <span className="detail-kpi-label">수금</span>
          <span className="detail-kpi-value" title={`${원(수입)} / ${원(계약)}`}>
            {수금률}%
          </span>
          <span className="detail-meter">
            <span className="detail-meter-fill detail-meter-money" style={{ width: `${Math.min(수금률, 100)}%` }} />
          </span>
          <span className="detail-kpi-sub">미수금 {억_만(계약 - 수입)}</span>
        </div>
        <div className="detail-kpi">
          <span className="detail-kpi-label">남은 일정</span>
          <span className="detail-kpi-value">{미완료_일정.length}건</span>
          <span className={`detail-kpi-sub ${지연_일정.length ? 'detail-kpi-danger' : ''}`}>
            {지연_일정.length ? `지연 ${지연_일정.length}건` : '지연 없음'}
          </span>
        </div>
      </div>

      <div className="detail-tabs" role="tablist" aria-label="사업 상세">
        {상세_보기_목록.map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={v === 상세}
            className={`detail-tab ${v === 상세 ? 'detail-tab-active' : ''}`}
            onClick={() => onChangeView(v)}
          >
            {v}
            {탭_수[v] !== undefined && <span className="detail-tab-count">{탭_수[v]}</span>}
          </button>
        ))}
      </div>

      <div key={상세} className="detail-body">
        {상세 === '개요' && (
          <Overview
            사업={사업}
            일정={일정}
            이력={이력}
            진행률={진행률}
            오늘={오늘}
            onChangeView={onChangeView}
          />
        )}
        {상세 === '일정' && <ScheduleList 일정={일정} 사업_요청={사업_요청} onAskAI={onAskAI} />}
        {상세 === '투입 인력' && <StaffList 인력={인력} 사업_요청={사업_요청} onAskAI={onAskAI} />}
        {상세 === '변경 이력' && <HistoryList 이력={이력} />}
      </div>
    </div>
  )
}

function Overview({
  사업,
  일정,
  이력,
  진행률,
  오늘,
  onChangeView,
}: {
  사업: 사업행
  일정: 일정행[]
  이력: 이력행[]
  진행률: number
  오늘: string
  onChangeView: (v: 상세_보기) => void
}) {
  const 기간 =
    사업.시작일 && 사업.종료일 && 날짜값(사업.종료일) > 날짜값(사업.시작일)
      ? { 시작: 날짜값(사업.시작일), 끝: 날짜값(사업.종료일) }
      : null
  const 위치 = (d: string) =>
    기간 ? Math.min(Math.max(((날짜값(d) - 기간.시작) / (기간.끝 - 기간.시작)) * 100, 0), 100) : 0
  const 경과 = 기간 ? Math.round(위치(오늘)) : null
  // 기간이 흐른 만큼 진행률이 따라오지 못하면 알린다(15%p 넘게 뒤처질 때).
  const 뒤처짐 = 경과 !== null && 진행률 < 100 && 경과 - 진행률 > 15
  const 다가오는 = 일정.filter((s) => s.상태 !== '완료').slice(0, 5)
  const 계약 = 사업.계약금액 ?? 0
  const 수입 = 사업.기수입금액 ?? 0

  return (
    <>
      {기간 && (
        <section className="detail-card">
          <div className="detail-card-head">
            <h3 className="chart-title">사업 기간과 일정</h3>
            <span className={`detail-pace ${뒤처짐 ? 'detail-pace-late' : ''}`}>
              기간 경과 {경과}% · 진행률 {진행률}%{뒤처짐 ? ' — 기간 대비 진행이 늦습니다' : ''}
            </span>
          </div>
          <div className="period-track">
            <div className="period-elapsed" style={{ width: `${경과}%` }} />
            <div className="period-progress" style={{ width: `${진행률}%` }} />
            {일정.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`period-dot period-dot-${s.상태}`}
                style={{ left: `${위치(s.예정일)}%` }}
                title={`${s.예정일} ${s.일정명} (${s.상태})`}
                aria-label={`${s.예정일} ${s.일정명} ${s.상태}`}
                onClick={() => onChangeView('일정')}
              />
            ))}
            <div className={`period-today ${(경과 ?? 0) > 85 ? 'period-today-end' : ''}`} style={{ left: `${경과}%` }}>
              <span>오늘</span>
            </div>
          </div>
          <div className="period-ends">
            <span>{사업.시작일}</span>
            <span className="period-legend">
              <i className="period-legend-elapsed" /> 기간 경과 <i className="period-legend-progress" /> 진행률
              <i className="period-dot-legend" /> 일정
            </span>
            <span>{사업.종료일}</span>
          </div>
        </section>
      )}

      <div className="detail-columns">
        <section className="detail-card">
          <div className="detail-card-head">
            <h3 className="chart-title">다가오는 일정</h3>
            <button type="button" className="today-more" onClick={() => onChangeView('일정')}>
              전체 일정 <Icon name="chevron" size={12} />
            </button>
          </div>
          {다가오는.length === 0 ? (
            <p className="detail-empty">남은 일정이 없습니다.</p>
          ) : (
            <ul className="today-list">
              {다가오는.map((s) => (
                <li key={s.id} className="today-row">
                  <span className={`today-dday schedule-dday-${s.상태}`}>{디데이(s.D_day)}</span>
                  <span className="today-main">
                    <span className="today-name">{s.일정명}</span>
                    <span className="today-sub">
                      {s.예정일} · {s.분류}
                      {s.담당자 ? ` · ${s.담당자}` : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="detail-card">
          <div className="detail-card-head">
            <h3 className="chart-title">최근 변경</h3>
            <button type="button" className="today-more" onClick={() => onChangeView('변경 이력')}>
              전체 이력 <Icon name="chevron" size={12} />
            </button>
          </div>
          {이력.length === 0 ? (
            <p className="detail-empty">기록된 변경이 없습니다.</p>
          ) : (
            <ul className="today-list">
              {이력.slice(0, 5).map((h, i) => (
                <li key={i} className="today-row">
                  <span className="detail-history-type">{h.유형}</span>
                  <span className="today-main">
                    <span className="today-name detail-history-text">{h.내용}</span>
                    <span className="today-sub">{일시(h.작성일시)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="detail-card">
        <div className="detail-card-head">
          <h3 className="chart-title">기본 정보</h3>
        </div>
        <dl className="detail-info">
          {(
            [
              ['구분', 사업.구분],
              ['사업구분', 사업.사업구분],
              ['주관/참여', 사업.주관참여구분],
              ['담당자', 사업.담당자],
              ['사업단계', 사업.사업단계],
              ['시작일', 사업.시작일],
              ['종료일', 사업.종료일],
              ['계약금액', 원(계약)],
              ['기수입금액', 원(수입)],
              ['미수금', 원(계약 - 수입)],
              ['당해년도 수입', 원(사업.당해년도수입금액)],
            ] as [string, string | null | undefined][]
          ).map(([k, v]) => (
            <div key={k} className="detail-info-item">
              <dt>{k}</dt>
              <dd>{v || '-'}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  )
}

function ScheduleList({
  일정,
  사업_요청,
  onAskAI,
}: {
  일정: 일정행[]
  사업_요청: (뒤: string) => string
  onAskAI: (텍스트: string, 바로_보내기: boolean) => void
}) {
  return (
    <section className="detail-card">
      <div className="detail-card-head">
        <h3 className="chart-title">이 사업의 일정</h3>
        <div className="detail-card-actions">
          {일정.length === 0 && (
            <button type="button" className="tag-chip" onClick={() => onAskAI(사업_요청('의 표준 일정을 제안해줘'), true)}>
              표준 일정 제안받기
            </button>
          )}
          <button type="button" className="tag-chip" onClick={() => onAskAI(사업_요청('에 일정을 추가해줘: '), false)}>
            <Icon name="plus" size={11} /> 일정 추가 요청
          </button>
        </div>
      </div>
      {일정.length === 0 ? (
        <p className="detail-empty">
          등록된 일정이 없습니다. 계약서·공고문을 채팅에 첨부하고 “일정 뽑아줘”라고 하면 근거와 함께 제안해 드립니다.
        </p>
      ) : (
        <ul className="today-list">
          {일정.map((s) => (
            <li key={s.id} className={`today-row ${s.상태 === '완료' ? 'detail-row-done' : ''}`}>
              <span className={`today-dday schedule-dday-${s.상태}`}>{s.상태 === '완료' ? '완료' : 디데이(s.D_day)}</span>
              <span className="today-main">
                <span className="today-name">{s.일정명}</span>
                <span className="today-sub">
                  {s.예정일}
                  {s.완료일 ? ` (완료 ${s.완료일})` : ''} · {s.분류}
                  {s.담당자 ? ` · ${s.담당자}` : ''}
                  {s.근거 ? ` · 근거: ${s.근거}` : ''}
                  {s.메모 ? ` · ${s.메모}` : ''}
                </span>
              </span>
              <span className="today-actions">
                {s.상태 !== '완료' && (
                  <button
                    type="button"
                    className="schedule-action-btn"
                    title="오늘 날짜로 완료 처리하도록 AI에게 요청합니다(확인 카드가 뜹니다)"
                    onClick={() => onAskAI(`일정 id ${s.id} '${s.일정명}'을 오늘 날짜로 완료 처리해줘`, true)}
                  >
                    <Icon name="check" size={13} /> 완료
                  </button>
                )}
                <button
                  type="button"
                  className="schedule-action-btn"
                  title="이 일정을 어떻게 바꿀지 채팅 입력창에 이어서 쓰세요"
                  onClick={() => onAskAI(`일정 id ${s.id} '${s.일정명}'을 `, false)}
                >
                  <Icon name="edit" size={13} /> 변경
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function StaffList({
  인력,
  사업_요청,
  onAskAI,
}: {
  인력: 투입인력행[]
  사업_요청: (뒤: string) => string
  onAskAI: (텍스트: string, 바로_보내기: boolean) => void
}) {
  return (
    <section className="detail-card">
      <div className="detail-card-head">
        <h3 className="chart-title">투입 인력</h3>
        <button type="button" className="tag-chip" onClick={() => onAskAI(사업_요청('에 투입 인력을 추가해줘: '), false)}>
          <Icon name="plus" size={11} /> 인력 추가 요청
        </button>
      </div>
      {인력.length === 0 ? (
        <p className="detail-empty">등록된 투입 인력이 없습니다.</p>
      ) : (
        <div className="staff-grid">
          {인력.map((p) => (
            <div key={p.id} className="staff-card">
              <span className="staff-avatar">{p.이름.replace(/^\(.*?\)/, '').slice(0, 1) || '?'}</span>
              <span className="today-main">
                <span className="today-name">{p.이름}</span>
                <span className="today-sub">{p.역할 || '역할 미지정'}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function HistoryList({ 이력 }: { 이력: 이력행[] }) {
  if (이력.length === 0) {
    return (
      <section className="detail-card">
        <p className="detail-empty">기록된 변경이 없습니다. 데이터 편집이나 AI 채팅으로 바꾼 내용이 여기에 쌓입니다.</p>
      </section>
    )
  }
  return (
    <section className="detail-card">
      <ol className="history-timeline">
        {이력.map((h, i) => (
          <li key={i} className="history-item">
            <span className="history-dot" />
            <div className="history-head">
              <span className="detail-history-type">{h.유형}</span>
              <span className="today-sub">{일시(h.작성일시)}</span>
            </div>
            <ul className="history-lines">
              {h.내용
                .split(/;\s*/)
                .filter(Boolean)
                .map((줄, j) => (
                  <li key={j}>{줄}</li>
                ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  )
}
