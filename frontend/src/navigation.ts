// 화면 위치를 주소(#/...)와 맞춘다 — 사업 상세로 파고 들어가도 브라우저 뒤로 가기가 되고,
// 주소를 복사해 보내거나 새로고침해도 같은 화면이 열린다. 서버(nginx) 설정 없이 쓰려고
// 해시(#) 주소를 쓴다.
import { createContext, useContext } from 'react'
import { type Tab, type 사업_보기, type 홈_보기, 사업_보기_목록, 홈_보기_목록 } from './navTabs'

export type 상세_보기 = '개요' | '일정' | '투입 인력' | '변경 이력'
export const 상세_보기_목록: 상세_보기[] = ['개요', '일정', '투입 인력', '변경 이력']

export type 위치 = {
  탭: Tab
  홈: 홈_보기
  사업: 사업_보기
  // 값이 있으면 '사업' 탭에서 목록 대신 그 사업의 상세 화면을 연다.
  사업_id: number | null
  상세: 상세_보기
}

const 탭_주소: Record<Tab, string> = {
  홈: 'home',
  'AI 채팅': 'chat',
  사업: 'business',
  위키: 'wiki',
  AI수준진단: 'diagnosis',
}
const 홈_주소: Record<홈_보기, string> = { 오늘: 'today', 일정: 'schedule', 통계: 'stats' }
const 사업_주소: Record<사업_보기, string> = { '매출 현황': 'revenue', 타임라인: 'timeline', '데이터 편집': 'edit' }
const 상세_주소: Record<상세_보기, string> = {
  개요: 'overview',
  일정: 'schedule',
  '투입 인력': 'staff',
  '변경 이력': 'history',
}

function 거꾸로<K extends string>(맵: Record<K, string>): Record<string, K> {
  return Object.fromEntries(Object.entries(맵).map(([k, v]) => [v, k])) as Record<string, K>
}
const 주소_탭 = 거꾸로(탭_주소)
const 주소_홈 = 거꾸로(홈_주소)
const 주소_사업 = 거꾸로(사업_주소)
const 주소_상세 = 거꾸로(상세_주소)

export function 위치_주소(p: 위치): string {
  if (p.탭 === '홈') return `#/home/${홈_주소[p.홈]}`
  if (p.탭 === '사업') {
    if (p.사업_id !== null) {
      return p.상세 === '개요' ? `#/business/${p.사업_id}` : `#/business/${p.사업_id}/${상세_주소[p.상세]}`
    }
    return `#/business/${사업_주소[p.사업]}`
  }
  return `#/${탭_주소[p.탭]}`
}

// 주소를 위치로 — 주소에 없는 부분(예: 홈에 있을 때의 사업 보기)은 지금 값을 그대로 둔다.
// 알 수 없는 주소면 null.
export function 주소_해석(주소: string, 지금: 위치): 위치 | null {
  const 조각 = 주소.replace(/^#\/?/, '').split('/').filter(Boolean)
  const 탭 = 주소_탭[조각[0] ?? '']
  if (!탭) return null
  if (탭 === '홈') {
    return { ...지금, 탭, 홈: 주소_홈[조각[1] ?? ''] ?? 지금.홈 }
  }
  if (탭 === '사업') {
    if (조각[1] && /^\d+$/.test(조각[1])) {
      return { ...지금, 탭, 사업_id: Number(조각[1]), 상세: 주소_상세[조각[2] ?? ''] ?? '개요' }
    }
    return { ...지금, 탭, 사업_id: null, 사업: 주소_사업[조각[1] ?? ''] ?? 지금.사업 }
  }
  return { ...지금, 탭 }
}

export function 올바른_홈_보기(v: string | null): v is 홈_보기 {
  return (홈_보기_목록 as string[]).includes(v ?? '')
}

export function 올바른_사업_보기(v: string | null): v is 사업_보기 {
  return (사업_보기_목록 as string[]).includes(v ?? '')
}

// 어느 화면에서든 사업 이름을 누르면 상세로 들어가도록 App이 내려주는 이동 함수.
type 화면이동_값 = { 사업_열기: (사업_id: number, 상세?: 상세_보기) => void }
export const 화면이동 = createContext<화면이동_값 | null>(null)

export function useOpenBusiness(): ((사업_id: number, 상세?: 상세_보기) => void) | null {
  return useContext(화면이동)?.사업_열기 ?? null
}
