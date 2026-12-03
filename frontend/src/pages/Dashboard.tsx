import Plot from 'react-plotly.js'
import { getDashboardSummary, getScheduleAlerts, type 일정_알림 } from '../api'
import LoadError from '../components/LoadError'
import MetricCard from '../components/MetricCard'
import StatusBadge from '../components/StatusBadge'
import { useApiData } from '../hooks/useApiData'
import {
  useDarkMode,
  단조_색상맵,
  상태_차트_색상,
  전기블루,
  차트_공통레이아웃,
  차트_글자색,
  사업단계_옵션,
  축_라벨_말줄임,
} from '../theme'

// 대시보드 맨 위 '다가오는 일정' 카드 — 지연된 것부터, 최대 6건만 보여주고 나머지는 일정 탭으로.
function ScheduleAlertCard({ 알림, onOpenSchedule }: { 알림: 일정_알림; onOpenSchedule?: () => void }) {
  const 목록 = [...알림.지연, ...알림.다가오는]
  return (
    <div className="schedule-alert-card">
      <div className="schedule-alert-head">
        <h3 className="chart-title">다가오는 일정</h3>
        <span className="schedule-sub">
          지연 {알림.지연.length}건 · 7일 이내 {알림.다가오는.length}건
        </span>
        {onOpenSchedule && (
          <button type="button" className="btn btn-secondary schedule-alert-more" onClick={onOpenSchedule}>
            일정 탭에서 보기
          </button>
        )}
      </div>
      {목록.length === 0 ? (
        <p className="schedule-sub">지연되었거나 7일 안에 다가오는 일정이 없습니다.</p>
      ) : (
        <ul className="schedule-alert-list">
          {목록.slice(0, 6).map((s) => (
            <li key={s.id} className={s.상태 === '지연' ? 'schedule-alert-late' : undefined}>
              <span className={`schedule-dday schedule-dday-${s.상태}`}>
                {s.D_day === 0 ? '오늘' : s.D_day > 0 ? `D-${s.D_day}` : `${-s.D_day}일 지남`}
              </span>
              <span className="schedule-name">{s.일정명}</span>
              <span className="schedule-biz">{s.사업명}</span>
              <span className="schedule-sub">{s.담당자 || ''}</span>
            </li>
          ))}
          {목록.length > 6 && <li className="schedule-sub">외 {목록.length - 6}건</li>}
        </ul>
      )}
    </div>
  )
}

export default function Dashboard({
  데이터_갱신_신호 = 0,
  onOpenSchedule,
}: {
  데이터_갱신_신호?: number
  onOpenSchedule?: () => void
}) {
  const { data, error, loading, 다시_시도 } = useApiData(getDashboardSummary, 데이터_갱신_신호)
  // 일정 알림은 보조 정보 — 실패해도 대시보드 본문은 그대로 보여준다.
  const { data: 일정알림 } = useApiData(getScheduleAlerts, 데이터_갱신_신호)
  const 다크 = useDarkMode()
  const 보조텍스트색 = 차트_글자색(다크).보조
  const 레이아웃 = (showlegend = false) => 차트_공통레이아웃(showlegend, 다크)

  if (loading) {
    return (
      <div className="page">
        <div className="metric-row">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="skeleton skeleton-card" />)}
        </div>
        <div className="metric-row">
          {Array.from({ length: 2 }).map((_, i) => <div key={i} className="skeleton skeleton-card" />)}
        </div>
        <div className="chart-row">
          {Array.from({ length: 3 }).map((_, i) => <div key={i} className="skeleton skeleton-chart" />)}
        </div>
        <div className="skeleton skeleton-chart" />
      </div>
    )
  }
  if (!data) {
    return (
      <div className="page">
        <LoadError message={`대시보드를 불러오지 못했습니다. ${error ?? ''}`} onRetry={다시_시도} />
      </div>
    )
  }

  const 구분_목록 = [...new Set(data.구분별_건수.map((d) => String(d.구분)))]
  const 구분_색상맵 = 단조_색상맵(구분_목록, 다크)
  const 사업구분_이름 = data.사업구분별_건수.map((d) => String(d.사업구분)).reverse()

  return (
    <div className="page">
      {error && <LoadError message={`최신 데이터로 갱신하지 못했습니다. ${error}`} onRetry={다시_시도} />}
      {일정알림 && <ScheduleAlertCard 알림={일정알림} onOpenSchedule={onOpenSchedule} />}
      {data.마감임박.length === 0 ? (
        <div className="alert alert-success">30일 이내 마감 임박 사업이 없습니다.</div>
      ) : (
        <>
          <div className="alert alert-warning">
            마감 임박 {data.마감임박.length}건 (진행률 100% 미달 사업 중 종료일 30일 이내 또는 기한 초과)
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>업체명</th>
                  <th>용역명</th>
                  <th>종료일</th>
                  <th className="num">D-day</th>
                  <th>사업단계</th>
                </tr>
              </thead>
              <tbody>
                {data.마감임박.map((row, i) => (
                  <tr key={i}>
                    <td>{row.업체명}</td>
                    <td>{row.용역명}</td>
                    <td>{row.종료일}</td>
                    <td className="num">{row['D-day']}</td>
                    <td>
                      <StatusBadge value={row.사업단계} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="metric-row">
        <MetricCard label="전체 건수" value={String(data.전체_건수)} icon="folder" />
        <MetricCard label="사업구분 수" value={String(data.사업구분_수)} icon="network" />
        <MetricCard label="구분(신규/이월) 수" value={String(data.구분_수)} icon="clock" />
        <MetricCard label="평균 진행률" value={`${data.평균_진행률.toFixed(0)}%`} icon="chart" />
      </div>

      <div className="metric-row">
        <MetricCard
          label={`${data.올해_목표.연도}년 매출 달성률`}
          value={data.올해_목표.매출_달성률 !== null ? `${data.올해_목표.매출_달성률.toFixed(1)}%` : '목표 미설정'}
          icon="chart"
          muted={data.올해_목표.매출_달성률 === null}
          help={
            data.올해_목표.목표매출
              ? `실적 ${data.올해_목표.실적_매출.toLocaleString()}원 / 목표 ${data.올해_목표.목표매출.toLocaleString()}원`
              : undefined
          }
        />
        <MetricCard
          label={`${data.올해_목표.연도}년 손익 달성률`}
          value="데이터 없음"
          icon="chart"
          muted
          help="원가/비용 데이터가 아직 없어 계산할 수 없습니다."
        />
      </div>

      <div className="chart-row">
        <div className="chart-box">
          <h3 className="chart-title">사업구분별 건수</h3>
          <Plot
            data={[
              {
                type: 'bar',
                orientation: 'h',
                x: data.사업구분별_건수.map((d) => d.건수).reverse(),
                y: 사업구분_이름,
                text: data.사업구분별_건수.map((d) => String(d.건수)).reverse(),
                textposition: 'outside',
                textfont: { color: 보조텍스트색, size: 11 },
                cliponaxis: false,
                hovertemplate: '%{y}: %{x}건<extra></extra>',
                marker: { color: 전기블루 },
              },
            ]}
            layout={{
              ...레이아웃(),
              height: 260,
              yaxis: { ...레이아웃().yaxis, showgrid: false, ...축_라벨_말줄임(사업구분_이름) },
            }}
            config={{ displayModeBar: false, responsive: true }}
            style={{ width: '100%', height: '100%', flex: 1, minHeight: 0 }}
          />
        </div>
        <div className="chart-box">
          <h3 className="chart-title">구분(신규/이월)별 건수</h3>
          <Plot
            data={data.구분별_건수.map((d) => ({
              type: 'bar',
              x: [String(d.구분)],
              y: [d.건수],
              text: [String(d.건수)],
              textposition: 'outside',
              textfont: { color: 보조텍스트색, size: 11 },
              marker: { color: 구분_색상맵[String(d.구분)] },
              name: String(d.구분),
              showlegend: false,
            }))}
            layout={{
              ...레이아웃(false),
              height: 260,
              xaxis: { ...레이아웃(false).xaxis, showgrid: false },
            }}
            config={{ displayModeBar: false, responsive: true }}
            style={{ width: '100%', height: '100%', flex: 1, minHeight: 0 }}
          />
        </div>
        <div className="chart-box">
          <h3 className="chart-title">사업단계별 건수</h3>
          <Plot
            data={사업단계_옵션.map((단계) => {
              const 항목 = data.사업단계별_건수.find((d) => d.사업단계 === 단계)
              return {
                type: 'bar' as const,
                x: [단계],
                y: [항목?.건수 ?? 0],
                text: [String(항목?.건수 ?? 0)],
                textposition: 'outside' as const,
                textfont: { color: 보조텍스트색, size: 11 },
                marker: { color: 상태_차트_색상[단계] },
                name: 단계,
                showlegend: false,
              }
            })}
            layout={{
              ...레이아웃(false),
              height: 260,
              xaxis: { ...레이아웃(false).xaxis, tickangle: -20, showgrid: false },
            }}
            config={{ displayModeBar: false, responsive: true }}
            style={{ width: '100%', height: '100%', flex: 1, minHeight: 0 }}
          />
        </div>
      </div>

      {data.담당자별_건수.length > 0 && (
        <div className="chart-box chart-box-full">
          <h3 className="chart-title">담당자(PM)별 투입 건수</h3>
          <Plot
            data={[
              {
                type: 'bar',
                orientation: 'h',
                x: [...data.담당자별_건수].reverse().map((d) => d.건수),
                y: [...data.담당자별_건수].reverse().map((d) => String(d.담당자)),
                text: [...data.담당자별_건수].reverse().map((d) => String(d.건수)),
                textposition: 'outside',
                textfont: { color: 보조텍스트색, size: 11 },
                marker: { color: 전기블루 },
              },
            ]}
            layout={{
              ...레이아웃(),
              height: Math.max(300, data.담당자별_건수.length * 32),
              yaxis: { ...레이아웃().yaxis, showgrid: false },
            }}
            config={{ displayModeBar: false, responsive: true }}
            style={{ width: '100%', height: '100%', flex: 1, minHeight: 0 }}
          />
        </div>
      )}
    </div>
  )
}
