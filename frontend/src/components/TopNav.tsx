import Icon, { type IconName } from './Icon'
import { 탭_목록, type Tab } from '../navTabs'

const 탭_아이콘: Record<Tab, IconName> = {
  'AI 채팅': 'sparkles',
  대시보드: 'chart',
  '매출현황 표': 'table',
  마일스톤: 'calendar',
  위키: 'book',
  '데이터 관리': 'edit',
  AI수준진단: 'gauge',
}

type Props = {
  current: Tab
  onChange: (tab: Tab) => void
  사용자_이름?: string | null
  onLogout?: () => void
}

export default function TopNav({ current, onChange, 사용자_이름, onLogout }: Props) {
  return (
    <div className="top-nav">
      <span className="top-nav-title">산업AI팀 사업 통합관리</span>
      <nav className="top-nav-tabs" aria-label="주요 메뉴">
        {탭_목록.map((tab) => (
          <button
            key={tab}
            className={`top-nav-tab ${tab === current ? 'top-nav-tab-active' : ''}`}
            onClick={() => onChange(tab)}
            aria-current={tab === current ? 'page' : undefined}
            // 좁은 화면에서는 아이콘만 보이므로(App.css) 이름을 툴팁·스크린리더로도 제공한다.
            title={tab}
            aria-label={tab}
          >
            <Icon name={탭_아이콘[tab]} size={15} />
            <span className="top-nav-tab-label">{tab}</span>
          </button>
        ))}
      </nav>
      {사용자_이름 && (
        <div className="top-nav-account">
          <span>{사용자_이름}님</span>
          <button className="btn btn-secondary" onClick={onLogout} aria-label="로그아웃">
            로그아웃
          </button>
        </div>
      )}
    </div>
  )
}
