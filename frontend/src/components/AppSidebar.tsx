import Icon, { type IconName } from './Icon'
import { type Tab, type 사업_보기, type 홈_보기, 사업_보기_목록, 홈_보기_목록 } from '../navTabs'

// 왼쪽 메뉴 — 사내 업무 시스템처럼 큰 영역(홈·사업·위키·진단)을 세로로 두고, 홈·사업은
// 그 아래 보기(오늘·일정·통계 / 매출 현황·타임라인·데이터 편집)를 펼쳐 보여준다.
// 예전엔 상단 탭 + 화면 안 보기 전환 줄의 두 단이었는데, 메뉴를 한곳에 모아 화면 위쪽을 비웠다.
// 접으면 아이콘만 남는다(AI 채팅 화면에서는 대화 목록이 따로 있어 자동으로 접힌다).

const 탭_아이콘: Record<Tab, IconName> = {
  홈: 'home',
  'AI 채팅': 'sparkles',
  사업: 'folder',
  위키: 'book',
  AI수준진단: 'gauge',
}

const 보기_아이콘: Record<홈_보기 | 사업_보기, IconName> = {
  오늘: 'check',
  일정: 'calendar-check',
  통계: 'chart',
  '매출 현황': 'table',
  타임라인: 'calendar',
  '데이터 편집': 'edit',
}

type Props = {
  탭: Tab
  홈: 홈_보기
  사업: 사업_보기
  // 사업 상세를 보고 있으면 목록 보기 항목은 '현재'가 아니라 '지나온 곳'으로만 표시한다.
  상세_중: boolean
  접힘: boolean
  // 없으면(AI 채팅 화면) 접기 버튼을 숨긴다.
  onToggle?: () => void
  onTab: (t: Tab) => void
  onHome: (v: 홈_보기) => void
  onBusiness: (v: 사업_보기) => void
  사용자_이름?: string | null
  onLogout?: () => void
  일정_알림?: { 지연: number; 다가오는: number } | null
  onOpenSchedule?: () => void
}

export default function AppSidebar({
  탭,
  홈,
  사업,
  상세_중,
  접힘,
  onToggle,
  onTab,
  onHome,
  onBusiness,
  사용자_이름,
  onLogout,
  일정_알림,
  onOpenSchedule,
}: Props) {
  const 알림_건수 = (일정_알림?.지연 ?? 0) + (일정_알림?.다가오는 ?? 0)
  const 알림_설명 = 일정_알림 ? `지연 ${일정_알림.지연}건 · 7일 이내 ${일정_알림.다가오는}건` : '일정 알림'

  function 메뉴(t: Tab) {
    const 현재 = t === 탭
    return (
      <button
        type="button"
        className={`side-item ${현재 ? 'side-item-active' : ''}`}
        onClick={() => onTab(t)}
        aria-current={현재 && !(t === '사업' && 상세_중) ? 'page' : undefined}
        title={접힘 ? t : undefined}
        aria-label={t}
      >
        <Icon name={탭_아이콘[t]} size={17} />
        <span className="side-label">{t}</span>
      </button>
    )
  }

  function 하위<T extends 홈_보기 | 사업_보기>(목록: readonly T[], 값: T, 열림: boolean, 고르기: (v: T) => void) {
    if (접힘) return null
    return (
      <div className="side-sub" role="group">
        {목록.map((v) => {
          const 현재 = 열림 && v === 값
          return (
            <button
              key={v}
              type="button"
              className={`side-subitem ${현재 ? (상세_중 ? 'side-subitem-trail' : 'side-subitem-active') : ''}`}
              onClick={() => 고르기(v)}
              aria-current={현재 && !상세_중 ? 'page' : undefined}
            >
              <Icon name={보기_아이콘[v]} size={14} />
              <span>{v}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <aside className={`side ${접힘 ? 'side-collapsed' : ''}`}>
      <div className="side-brand">
        <span className="side-logo" aria-hidden="true">
          KPC
        </span>
        <span className="side-title">산업AI팀 사업 통합관리</span>
      </div>

      <nav className="side-nav" aria-label="주요 메뉴">
        {메뉴('홈')}
        {하위(홈_보기_목록, 홈, 탭 === '홈', onHome)}
        {메뉴('사업')}
        {하위(사업_보기_목록, 사업, 탭 === '사업', onBusiness)}
        {메뉴('위키')}
        {메뉴('AI수준진단')}
        <div className="side-divider" />
        {메뉴('AI 채팅')}
      </nav>

      <div className="side-footer">
        {onOpenSchedule && (
          <button
            type="button"
            className={`side-item side-bell ${일정_알림?.지연 ? 'side-bell-danger' : ''}`}
            onClick={onOpenSchedule}
            title={알림_설명}
            aria-label={`일정 알림: ${알림_설명}`}
          >
            <span className="side-bell-icon">
              <Icon name="bell" size={17} />
              {알림_건수 > 0 && <span className="side-bell-count">{알림_건수 > 99 ? '99+' : 알림_건수}</span>}
            </span>
            <span className="side-label">일정 알림</span>
          </button>
        )}
        {사용자_이름 && (
          <div className="side-account">
            <span className="side-avatar" title={`${사용자_이름}님`}>
              {사용자_이름.slice(0, 1)}
            </span>
            <span className="side-label side-name">{사용자_이름}님</span>
            <button type="button" className="side-logout" onClick={onLogout} aria-label="로그아웃" title="로그아웃">
              <Icon name="logout" size={15} />
            </button>
          </div>
        )}
        {onToggle && (
          <button
            type="button"
            className="side-item side-toggle"
            onClick={onToggle}
            aria-label={접힘 ? '메뉴 펼치기' : '메뉴 접기'}
            title={접힘 ? '메뉴 펼치기' : '메뉴 접기'}
            aria-expanded={!접힘}
          >
            <span className="side-toggle-icon">
              <Icon name="chevron" size={15} />
            </span>
            <span className="side-label">메뉴 접기</span>
          </button>
        )}
      </div>
    </aside>
  )
}
