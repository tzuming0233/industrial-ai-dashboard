import { useSyncExternalStore } from 'react'

// Streamlit CSS 작업 때 검증한 KPC 팔레트를 그대로 재사용한다 (app.py의 _테마_토큰()과 동일).
export const 남색 = '#1C90FB'
export const 전기블루 = '#1C90FB'
export const 엠버코랄 = '#FC5356'
export const 차트리즈 = '#20C997'
export const 본문색 = '#1D2129'
export const 보조텍스트색 = '#8C8C8C'
export const 차트_격자색 = '#E6E6E6'

export const 카테고리_팔레트 = [
  '#1C90FB', '#5F65FF', '#20C997', '#F0C325', '#F8A457', '#FC5356', '#39B0D2', '#8C8C8C',
]

export const 상태_차트_색상: Record<string, string> = {
  미분류: '#C4C4C4',
  '사업 발굴': '#8C8C8C',
  '수주 계획': '#F0C325',
  '제안 진행': '#1C90FB',
  '계약 체결': '#20C997',
  '사업 수행': '#5F65FF',
}

// App.css가 prefers-color-scheme: dark일 때 배경/글자색을 어둡게 바꾸는데, Plotly·vis-network는
// CSS 변수를 못 읽고 JS로 넘긴 색을 그대로 그린다. 그래서 차트·배지는 아래 훅으로 현재
// 모드를 구독해 같은 시점에 색을 바꿔야 한다(안 그러면 어두운 배경에 어두운 축 라벨이 묻힌다).
const 다크_미디어쿼리 = '(prefers-color-scheme: dark)'

function 다크모드_구독(콜백: () => void) {
  const mq = window.matchMedia(다크_미디어쿼리)
  mq.addEventListener('change', 콜백)
  return () => mq.removeEventListener('change', 콜백)
}

export function useDarkMode(): boolean {
  return useSyncExternalStore(
    다크모드_구독,
    () => window.matchMedia(다크_미디어쿼리).matches,
    () => false,
  )
}

// App.css의 다크 토큰(--본문색/--보조텍스트색/--테두리색)과 같은 값.
export function 차트_글자색(다크: boolean) {
  return 다크
    ? { 본문: '#ECEDEE', 보조: '#9AA0A6', 격자: '#2C2E33' }
    : { 본문: 본문색, 보조: 보조텍스트색, 격자: 차트_격자색 }
}

export const 상태_배지_색상: Record<string, [string, string]> = {
  미분류: ['#F5F5F5', '#8C8C8C'],
  '사업 발굴': ['#F0F0F0', '#5B6B82'],
  '수주 계획': ['#FFF1D6', '#B7791F'],
  '제안 진행': ['#EFF7FF', '#1C90FB'],
  '계약 체결': ['#E6F9F0', '#20C997'],
  '사업 수행': ['#F1EEFF', '#5F65FF'],
}

// 다크 모드에선 연한 배경 대신 같은 색조를 반투명하게 깔고 글자는 한 단계 밝게 올린다.
const 상태_배지_색상_다크: Record<string, [string, string]> = {
  미분류: ['rgba(196, 196, 196, 0.14)', '#B5B9BF'],
  '사업 발굴': ['rgba(140, 160, 190, 0.16)', '#A9B4C4'],
  '수주 계획': ['rgba(240, 195, 37, 0.16)', '#F0C325'],
  '제안 진행': ['rgba(28, 144, 251, 0.18)', '#6BB6FF'],
  '계약 체결': ['rgba(32, 201, 151, 0.16)', '#3FD9AB'],
  '사업 수행': ['rgba(95, 101, 255, 0.2)', '#9A9EFF'],
}

export function 배지_색상(값: string, 다크: boolean): [string, string] {
  if (다크) return 상태_배지_색상_다크[값] ?? ['rgba(196, 196, 196, 0.14)', '#B5B9BF']
  return 상태_배지_색상[값] ?? ['#F5F5F5', '#8C8C8C']
}

export const 사업단계_옵션 = ['미분류', '사업 발굴', '수주 계획', '제안 진행', '계약 체결', '사업 수행']

export function 고정_색상맵(고유값들: string[]): Record<string, string> {
  const 정렬됨 = [...고유값들].sort()
  const 맵: Record<string, string> = {}
  정렬됨.forEach((v, i) => {
    맵[v] = 카테고리_팔레트[i % 카테고리_팔레트.length]
  })
  return 맵
}

// 카테고리를 여러 색으로 흩뿌리지 않고 남색 한 가지 색조의 명암 단계로만 구분한다(app.py의 _단조_색상맵과 동일).
// 다크 모드에선 가장 연한 단계(#EFF7FF)가 배경 위에서 흰 막대처럼 튀므로, 어두운 남색→밝은 하늘색으로 뒤집는다.
export function 단조_색상맵(고유값들: string[], 다크 = false): Record<string, string> {
  const 정렬됨 = [...고유값들].sort()
  const 연한: [number, number, number] = 다크 ? [0x1d, 0x4f, 0x80] : [0xef, 0xf7, 0xff]
  const 진한: [number, number, number] = 다크 ? [0x7c, 0xc0, 0xff] : [0x14, 0x78, 0xd6]
  const n = Math.max(정렬됨.length - 1, 1)
  const 맵: Record<string, string> = {}
  정렬됨.forEach((v, i) => {
    const t = i / n
    const rgb = [0, 1, 2].map((c) => Math.round(연한[c] + (진한[c] - 연한[c]) * t))
    맵[v] = `#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('')}`
  })
  return 맵
}

// 좁은 차트(대시보드 3분할 등)에서 긴 범주 이름이 축 밖으로 잘리지 않도록 눈금 라벨만
// 말줄임한다. 범주 값 자체(tickvals)는 원래 이름 그대로라 앞부분이 같은 두 이름이 한 막대로
// 합쳐지지 않고, 전체 이름은 마우스를 올리면(hover) 보인다.
export function 축_라벨_말줄임(값들: string[], 최대_글자 = 10) {
  return {
    tickmode: 'array' as const,
    tickvals: 값들,
    ticktext: 값들.map((v) => (v.length > 최대_글자 ? `${v.slice(0, 최대_글자 - 1)}…` : v)),
  }
}

// 제목은 Plotly layout.title 대신 .chart-box 안의 커스텀 <h3>가 맡으므로, 상단
// 여백(t)은 제목 공간이 아니라 그냥 숨쉴 틈만 남긴다.
export function 차트_공통레이아웃(showlegend = false, 다크 = false) {
  const 색 = 차트_글자색(다크)
  return {
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    font: { color: 색.본문, family: 'Pretendard, Segoe UI, Malgun Gothic, sans-serif', size: 12 },
    // margin은 최소값일 뿐 — automargin이 긴 한글 라벨(사업구분/담당자/사업명 등)에 맞춰
    // 실제 여백을 늘려준다. automargin 없이는 Plotly가 라벨을 잘라버린다.
    margin: { l: 40, r: 20, t: 12, b: 40 },
    showlegend,
    // bargap을 넉넉히 줘서 막대가 슬롯을 꽉 채우지 않고 얇게(≈24px 이하) 나오게 한다 —
    // 기존엔 이 값이 없어 Plotly 기본 비율대로 막대가 두껍고 무거워 보였다.
    bargap: 0.5,
    xaxis: {
      gridcolor: 색.격자, zerolinecolor: 색.격자, automargin: true, showline: false,
    },
    yaxis: {
      gridcolor: 색.격자, zerolinecolor: 색.격자, automargin: true, showline: false,
    },
  }
}
