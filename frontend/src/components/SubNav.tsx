// 한 메뉴 안에서 보기를 바꾸는 줄(홈: 오늘·일정·통계 / 사업: 매출 현황·타임라인·데이터 편집).
// 상단 메뉴를 줄이면서 예전 탭들을 이 안으로 옮겼다.
export default function SubNav<T extends string>({
  목록,
  값,
  onChange,
  이름,
}: {
  목록: readonly T[]
  값: T
  onChange: (v: T) => void
  이름: string
}) {
  return (
    <div className="subnav">
      <div className="segmented" role="tablist" aria-label={이름}>
        {목록.map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={v === 값}
            className={`segmented-item ${v === 값 ? 'segmented-item-active' : ''}`}
            onClick={() => onChange(v)}
          >
            {v}
          </button>
        ))}
      </div>
    </div>
  )
}
